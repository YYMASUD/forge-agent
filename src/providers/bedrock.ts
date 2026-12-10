import { BedrockRuntimeClient, ConverseStreamCommand } from "@aws-sdk/client-bedrock-runtime";
import { isIP } from "node:net";
import { bedrockContent } from "./content";
import { ProviderHttpError } from "./http";
import type { LLMProvider, Message, ProviderConfig, Usage } from "./types";

const label = "AWS Bedrock";
const streamErrors = [
  ["internalServerException", "InternalServerException", 500],
  ["modelStreamErrorException", "ModelStreamErrorException", 424],
  ["serviceUnavailableException", "ServiceUnavailableException", 503],
  ["throttlingException", "ThrottlingException", 429],
  ["validationException", "ValidationException", 400],
] as const;

function endpointOverride(baseUrl?: string): string | undefined {
  const value = baseUrl?.trim();
  if (!value) {
    return undefined;
  }
  const invalid = `${label} requires a valid HTTP(S) base URL without credentials, query, or fragment.`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(invalid);
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(invalid);
  }
  const loopback =
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    (isIP(url.hostname) === 4 && url.hostname.startsWith("127."));
  if (url.protocol === "http:" && !loopback) {
    throw new Error(`${label} requires HTTPS for non-loopback endpoints.`);
  }
  return url.href;
}

function abortError(): Error {
  return Object.assign(new Error(`${label} request was canceled.`), { name: "AbortError" });
}

function safeError(error: unknown): Error {
  const details = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } } | undefined;
  if (details?.name === "AbortError") {
    return abortError();
  }
  if (details?.name === "CredentialsProviderError" || details?.name === "TokenProviderError") {
    return new Error(
      `${label} could not load credentials. Configure AWS credentials or a Bedrock API key.`,
    );
  }
  const status =
    error instanceof ProviderHttpError ? error.status : details?.$metadata?.httpStatusCode;
  if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 600) {
    return new ProviderHttpError(label, status);
  }
  const streamStatus = streamErrors.find(
    ([member, name]) => details?.name === name || details?.name === member,
  )?.[2];
  if (streamStatus !== undefined) {
    return new ProviderHttpError(label, streamStatus);
  }
  // SDK errors can contain response bodies, request details, or credential information.
  return new Error(
    `${label} request failed. Check the region, model access, and network settings.`,
  );
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export class BedrockProvider implements LLMProvider {
  private readonly client: BedrockRuntimeClient;
  private readonly model: string;

  constructor(cfg: ProviderConfig) {
    this.model = cfg.model.trim();
    if (!this.model) {
      throw new Error(`${label} requires a model ID or inference profile.`);
    }
    const token = cfg.apiKey.trim();
    this.client = new BedrockRuntimeClient({
      region:
        process.env.AWS_REGION?.trim() || process.env.AWS_DEFAULT_REGION?.trim() || "us-east-1",
      endpoint: endpointOverride(cfg.baseUrl),
      // Validate Forge's own override; don't let SDK endpoint settings bypass that check.
      ignoreConfiguredEndpointUrls: true,
      // A SecretStorage key opts into bearer auth. Otherwise use the default AWS credential chain.
      token: token ? { token } : undefined,
      authSchemePreference: [token ? "httpBearerAuth" : "sigv4"],
      retryMode: "standard",
      maxAttempts: 3,
    });
  }

  async stream(
    system: string,
    messages: Message[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: Usage }> {
    if (signal?.aborted) {
      throw abortError();
    }
    const request = new AbortController();
    const cancel = (): void => request.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    let text = "";
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let complete = false;
    try {
      // SDK retries cover opening the stream, not iteration after text has been emitted.
      const { stream } = await this.client.send(
        new ConverseStreamCommand({
          modelId: this.model,
          system: system ? [{ text: system }] : undefined,
          messages: messages.map(({ role, content }) => ({
            role,
            content: bedrockContent(content),
          })),
        }),
        { abortSignal: request.signal },
      );
      request.signal.throwIfAborted();
      for await (const event of stream ?? []) {
        request.signal.throwIfAborted();
        const failure = streamErrors.find(([member]) => event[member] !== undefined);
        if (failure) {
          throw new ProviderHttpError(label, failure[2]);
        }

        const delta = event.contentBlockDelta?.delta?.text;
        if (typeof delta === "string" && delta) {
          text += delta;
          onToken(delta);
        }
        const counts = event.metadata?.usage;
        if (counts) {
          usage.inputTokens = tokenCount(counts.inputTokens) ?? usage.inputTokens;
          usage.outputTokens = tokenCount(counts.outputTokens) ?? usage.outputTokens;
        }
        if (event.messageStop || event.metadata) {
          complete = true;
        }
      }
      request.signal.throwIfAborted();
    } catch (error) {
      throw request.signal.aborted ? abortError() : safeError(error);
    } finally {
      signal?.removeEventListener("abort", cancel);
      request.abort();
    }
    if (!complete) {
      throw new Error(`${label} stream ended before the message was complete.`);
    }
    return { text, usage };
  }
}
