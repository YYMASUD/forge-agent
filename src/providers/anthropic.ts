import { streamSse } from "./http";
import { anthropicContent } from "./content";
import type { LLMProvider, Message, ProviderConfig, Usage } from "./types";

function messagesEndpoint(baseUrl: string | undefined): URL {
  if (!baseUrl) {
    throw new Error("Anthropic API base URL is not configured.");
  }

  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Invalid Anthropic API base URL.");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid Anthropic API base URL.");
  }

  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/v1") ? `${path}/messages` : `${path}/v1/messages`;
  return url;
}

function requestHeaders(apiKey: string): Headers {
  try {
    return new Headers({
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      accept: "text/event-stream",
    });
  } catch {
    // Header validation errors can echo the provided key.
    throw new Error("Invalid Anthropic API key format.");
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function parseEvent(data: string): Record<string, unknown> {
  let payload: Record<string, unknown> | undefined;
  try {
    payload = asRecord(JSON.parse(data));
  } catch {
    // JSON parse errors can include part of the response.
  }
  if (!payload) {
    throw new Error("Anthropic returned an invalid streaming event.");
  }
  return payload;
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function cacheWriteTokens(usage: Record<string, unknown>): number | undefined {
  // The top-level cache write count already includes both TTL buckets.
  const total = tokenCount(usage.cache_creation_input_tokens);
  if (total !== undefined) {
    return total;
  }
  const breakdown = asRecord(usage.cache_creation);
  const fiveMinute = tokenCount(breakdown?.ephemeral_5m_input_tokens);
  const oneHour = tokenCount(breakdown?.ephemeral_1h_input_tokens);
  if (fiveMinute !== undefined || oneHour !== undefined) {
    return (fiveMinute ?? 0) + (oneHour ?? 0);
  }
}

export class AnthropicProvider implements LLMProvider {
  constructor(private readonly cfg: ProviderConfig) {}

  async stream(
    system: string,
    messages: Message[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: Usage }> {
    const endpoint = messagesEndpoint(this.cfg.baseUrl);
    let text = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheWrites = 0;
    let cacheReads = 0;
    let stopped = false;

    const updateUsage = (value: unknown): void => {
      const usage = asRecord(value);
      if (!usage) {
        return;
      }
      // Usage updates are cumulative and may omit unchanged fields.
      inputTokens = tokenCount(usage.input_tokens) ?? inputTokens;
      outputTokens = tokenCount(usage.output_tokens) ?? outputTokens;
      cacheWrites = cacheWriteTokens(usage) ?? cacheWrites;
      cacheReads = tokenCount(usage.cache_read_input_tokens) ?? cacheReads;
    };

    await streamSse(
      "Anthropic",
      endpoint,
      {
        method: "POST",
        headers: requestHeaders(this.cfg.apiKey),
        body: JSON.stringify({
          model: this.cfg.model,
          max_tokens: 4096,
          stream: true,
          messages: messages.map(({ role, content }) => ({
            role,
            content: anthropicContent(content),
          })),
          system: system
            ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]
            : undefined,
        }),
      },
      ({ event, data }) => {
        if (event === "error") {
          throw new Error("Anthropic returned an error while streaming.");
        }
        const payload = parseEvent(data);
        const type = payload.type ?? event;
        switch (type) {
          case "error":
            throw new Error("Anthropic returned an error while streaming.");
          case "message_start":
            updateUsage(asRecord(payload.message)?.usage);
            break;
          case "message_delta":
            updateUsage(payload.usage);
            break;
          case "content_block_start":
          case "content_block_delta": {
            const start = type === "content_block_start";
            const part = asRecord(start ? payload.content_block : payload.delta);
            if (
              part?.type === (start ? "text" : "text_delta") &&
              typeof part.text === "string" &&
              part.text
            ) {
              text += part.text;
              onToken(part.text);
            }
            break;
          }
          case "message_stop":
            stopped = true;
            break;
        }
      },
      signal,
    );

    if (!stopped) {
      throw new Error("Anthropic stream ended before the message was complete.");
    }
    return { text, usage: { inputTokens: inputTokens + cacheWrites + cacheReads, outputTokens } };
  }
}
