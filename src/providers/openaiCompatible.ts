import { streamSse } from "./http";
import { openAIContent } from "./content";
import type { LLMProvider, Message, ProviderConfig, Usage } from "./types";

const chatCompletions = "/chat/completions";
const defaultAzureApiVersion = "2024-10-21";

// OpenRouter, Together, Groq, and Mistral can report usage without this option.
// Some compatible endpoints reject it, so don't send it by default.
const streamUsageProviders = new Set(["openai", "deepseek", "xai", "ollama", "lmstudio"]);

function chatEndpoint(
  { baseUrl, provider, model }: ProviderConfig,
  label: string,
): { endpoint: URL; includeUsage: boolean } {
  const invalidUrl = `${label} needs a valid HTTP or HTTPS base URL without embedded credentials or a fragment.`;
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl ?? "");
  } catch {
    throw new Error(invalidUrl);
  }
  if (
    (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash
  ) {
    throw new Error(invalidUrl);
  }

  const path = endpoint.pathname.replace(/\/+$/, "");
  let prefix = path.endsWith(chatCompletions) ? path.slice(0, -chatCompletions.length) : path;
  let includeUsage = streamUsageProviders.has(provider);
  if (provider === "azure") {
    const isV1 = prefix.endsWith("/openai/v1");
    const versions = endpoint.searchParams.getAll("api-version");
    if (
      versions.length > 1 ||
      [...endpoint.searchParams.keys()].some((key) => key !== "api-version")
    ) {
      throw new Error("Azure OpenAI base URLs allow only one api-version query parameter.");
    }
    const version = versions[0] ?? (isV1 ? undefined : defaultAzureApiVersion);
    const versionPattern = isV1 ? /^(v1|preview)$/ : /^\d{4}-\d{2}-\d{2}(-preview)?$/;
    if (version !== undefined && !versionPattern.test(version)) {
      throw new Error("Azure OpenAI requires a valid api-version.");
    }
    endpoint.search = "";
    if (version !== undefined) {
      endpoint.searchParams.set("api-version", version);
    }

    // A deployment already present in the base URL takes precedence over the model.
    if (!isV1 && !/\/openai\/deployments\/[^/]+$/.test(prefix)) {
      if (model === "." || model === "..") {
        throw new Error("Azure OpenAI requires a valid deployment name.");
      }
      if (!prefix.endsWith("/openai/deployments")) {
        prefix = `${prefix.replace(/\/openai$/, "")}/openai/deployments`;
      }
      prefix += `/${encodeURIComponent(model)}`;
    }
    // Classic Azure gained stream_options in 2024-09-01-preview.
    includeUsage = isV1 || (version !== undefined && version >= "2024-09-01");
  } else if (endpoint.search) {
    throw new Error(`${label} base URLs must not contain query parameters.`);
  } else {
    endpoint.search = "";
  }

  endpoint.hash = "";
  endpoint.pathname = `${prefix}${chatCompletions}`;
  return { endpoint, includeUsage };
}

function requestHeaders(apiKey: string, azure: boolean): Headers {
  const headers = new Headers({
    accept: "text/event-stream",
    "content-type": "application/json",
  });
  const key = apiKey.trim();
  if (key) {
    try {
      headers.set(azure ? "api-key" : "authorization", azure ? key : `Bearer ${key}`);
    } catch {
      // Invalid header errors can contain the header value.
      throw new Error("The API key contains invalid characters.");
    }
  }
  return headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseChunk(data: string, label: string): Record<string, unknown> {
  const message = `${label} returned an invalid streaming event.`;
  let chunk: unknown;
  try {
    chunk = JSON.parse(data);
  } catch {
    throw new Error(message);
  }
  if (!isRecord(chunk)) {
    throw new Error(message);
  }
  return chunk;
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function textDelta(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  let text = "";
  // Mistral can send typed content parts. Don't surface reasoning parts as answer text.
  if (Array.isArray(content)) {
    for (const part of content) {
      if (
        isRecord(part) &&
        (part.type === "text" || part.type === undefined) &&
        typeof part.text === "string"
      ) {
        text += part.text;
      }
    }
  }
  return text;
}

export class OpenAICompatibleProvider implements LLMProvider {
  constructor(private readonly cfg: ProviderConfig) {}

  async stream(
    system: string,
    messages: Message[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: Usage }> {
    signal?.throwIfAborted();
    const azure = this.cfg.provider === "azure";
    const label = azure ? "Azure OpenAI" : "OpenAI-compatible provider";
    const { endpoint, includeUsage } = chatEndpoint(this.cfg, label);
    const headers = requestHeaders(this.cfg.apiKey, azure);
    const errorMessage = `${label} returned an error while streaming.`;
    // The SSE reader cancels its body when a callback throws. Stop at [DONE] even if
    // the server keeps the connection open, without treating normal completion as a failure.
    const done = new Error("Chat completion stream finished.");
    let finished = false;
    let text = "";
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };

    await streamSse(
      label,
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.cfg.model,
          messages: [
            ...(system ? [{ role: "system", content: system }] : []),
            ...messages.map(({ role, content }) => ({ role, content: openAIContent(content) })),
          ],
          stream: true,
          stream_options: includeUsage ? { include_usage: true } : undefined,
        }),
      },
      ({ event, data }) => {
        if (event === "error") {
          throw new Error(errorMessage);
        }
        const payload = data.trim();
        if (payload === "[DONE]") {
          finished = true;
          throw done;
        }
        if (!payload) {
          return;
        }
        const chunk = parseChunk(payload, label);
        // Only display the first completion if the endpoint sends alternatives.
        const choice = Array.isArray(chunk.choices)
          ? chunk.choices.find(
              (value: unknown, index): value is Record<string, unknown> =>
                isRecord(value) && (value.index ?? index) === 0,
            )
          : undefined;
        if (
          chunk.error != null ||
          chunk.type === "error" ||
          chunk.object === "error" ||
          choice?.error != null ||
          choice?.finish_reason === "error"
        ) {
          throw new Error(errorMessage);
        }

        const reported = isRecord(chunk.usage)
          ? chunk.usage
          : isRecord(chunk.x_groq) && isRecord(chunk.x_groq.usage)
            ? chunk.x_groq.usage
            : undefined;
        // Usage updates are totals, not increments. Later chunks may omit individual fields.
        usage.inputTokens =
          tokenCount(reported?.prompt_tokens) ??
          tokenCount(reported?.input_tokens) ??
          usage.inputTokens;
        usage.outputTokens =
          tokenCount(reported?.completion_tokens) ??
          tokenCount(reported?.output_tokens) ??
          usage.outputTokens;

        // Keep reading after finish_reason: usage can arrive in a separate final chunk.
        if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
          finished = true;
        }
        const delta = textDelta(isRecord(choice?.delta) ? choice.delta.content : undefined);
        if (delta) {
          text += delta;
          onToken(delta);
        }
      },
      signal,
    ).catch((error: unknown) => {
      if (error !== done) {
        throw error;
      }
    });

    signal?.throwIfAborted();
    if (!finished) {
      throw new Error(`${label} stream ended before the response was complete.`);
    }
    return { text, usage };
  }
}
