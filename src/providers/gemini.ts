import { streamSse } from "./http";
import { geminiParts } from "./content";
import type { LLMProvider, Message, ProviderConfig, Usage } from "./types";

function streamEndpoint({ baseUrl, model }: ProviderConfig): URL {
  if (!baseUrl) {
    throw new Error("Gemini API base URL is not configured.");
  }
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl);
  } catch {
    throw new Error("Invalid Gemini API base URL.");
  }
  if (
    (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error("Invalid Gemini API base URL.");
  }

  const modelId = model.trim().replace(/^models\//, "");
  if (!modelId || modelId.includes("/")) {
    throw new Error("Gemini requires a valid model identifier.");
  }
  const basePath = endpoint.pathname.replace(/\/+$/, "");
  endpoint.pathname = `${basePath}/models/${encodeURIComponent(modelId)}:streamGenerateContent`;
  endpoint.searchParams.set("alt", "sse");
  return endpoint;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseChunk(data: string): Record<string, unknown> {
  const message = "Gemini returned an invalid streaming response.";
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

export class GeminiProvider implements LLMProvider {
  constructor(private readonly cfg: ProviderConfig) {}

  async stream(
    system: string,
    messages: Message[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: Usage }> {
    const endpoint = streamEndpoint(this.cfg);
    let headers: Headers;
    try {
      headers = new Headers({
        "content-type": "application/json",
        "x-goog-api-key": this.cfg.apiKey,
      });
    } catch {
      // Header validation errors can include the rejected value.
      throw new Error("Gemini API key is not valid as a request header.");
    }
    const contents = messages.map(({ role, content }) => ({
      role: role === "assistant" ? "model" : "user",
      parts: geminiParts(content),
    }));
    let text = "";
    let inputTokens = 0;
    let candidateTokens = 0;
    let thoughtTokens = 0;

    await streamSse(
      "Gemini",
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents,
        }),
      },
      ({ event, data }) => {
        const apiError = "Gemini returned an API error while streaming.";
        if (event === "error") {
          throw new Error(apiError);
        }
        const payload = data.trim();
        if (!payload || payload === "[DONE]") {
          return;
        }

        const { error, promptFeedback, usageMetadata, candidates } = parseChunk(payload);
        if (error !== undefined) {
          throw new Error(apiError);
        }
        if (isRecord(promptFeedback)) {
          const { blockReason } = promptFeedback;
          if (
            typeof blockReason === "string" &&
            blockReason &&
            blockReason !== "BLOCK_REASON_UNSPECIFIED"
          ) {
            throw new Error("Gemini blocked the prompt.");
          }
        }
        if (isRecord(usageMetadata)) {
          inputTokens = tokenCount(usageMetadata.promptTokenCount) ?? inputTokens;
          candidateTokens = tokenCount(usageMetadata.candidatesTokenCount) ?? candidateTokens;
          thoughtTokens = tokenCount(usageMetadata.thoughtsTokenCount) ?? thoughtTokens;
        }

        // Do not mix alternatives into the same streamed answer.
        const candidate = Array.isArray(candidates)
          ? candidates.find(
              (value: unknown, index): value is Record<string, unknown> =>
                isRecord(value) && (value.index ?? index) === 0,
            )
          : undefined;
        if (!candidate) {
          return;
        }
        const { content, finishReason } = candidate;
        if (
          typeof finishReason === "string" &&
          finishReason &&
          !["FINISH_REASON_UNSPECIFIED", "STOP", "MAX_TOKENS"].includes(finishReason)
        ) {
          throw new Error("Gemini blocked or could not complete the response.");
        }
        if (!isRecord(content) || !Array.isArray(content.parts)) {
          return;
        }
        for (const part of content.parts) {
          signal?.throwIfAborted();
          if (
            isRecord(part) &&
            part.thought !== true &&
            typeof part.text === "string" &&
            part.text
          ) {
            text += part.text;
            onToken(part.text);
          }
        }
      },
      signal,
    );
    signal?.throwIfAborted();

    // Gemini bills thought tokens as output, even though thoughts are not streamed as answer text.
    return { text, usage: { inputTokens, outputTokens: candidateTokens + thoughtTokens } };
  }
}
