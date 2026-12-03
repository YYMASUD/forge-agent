import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export class ProviderHttpError extends Error {
  constructor(
    label: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    const hint =
      status === 401 || status === 403
        ? " Check your credentials and model access."
        : status === 400 || status === 404
          ? " Check your model and base URL."
          : status === 429
            ? " Check your rate limits and quota."
            : "";
    super(`${label} request failed (HTTP ${status}).${hint}`);
    this.name = "ProviderHttpError";
  }
}

export async function withRetry<T>(action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await action();
    } catch (error) {
      signal?.throwIfAborted();
      if (
        !(error instanceof ProviderHttpError) ||
        attempt >= 2 ||
        !(error.status === 429 || (error.status >= 500 && error.status < 600))
      ) {
        throw error;
      }
      const backoff = 300 * 2 ** attempt + Math.random() * 100;
      await delay(Math.min(30_000, Math.max(backoff, error.retryAfterMs ?? 0)), undefined, {
        signal,
      });
    }
  }
}

export interface SseEvent {
  event?: string;
  data: string;
}

const maxEventLength = 2 * 1024 * 1024;

async function readSse(
  body: NonNullable<Response["body"]>,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let event: string | undefined;
  let data: string[] = [];
  let dataLength = 0;

  const emit = (): void => {
    if (data.length > 0) {
      signal?.throwIfAborted();
      onEvent({ event, data: data.join("\n") });
    }
    data = [];
    dataLength = 0;
    event = undefined;
  };
  const readLine = (line: string): void => {
    if (line === "") {
      emit();
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + (line[colon + 1] === " " ? 2 : 1));
    if (field === "event") {
      event = value;
    } else if (field === "data") {
      dataLength += value.length + 1;
      if (dataLength > maxEventLength) {
        throw new Error("The provider returned an oversized stream event.");
      }
      data.push(value);
    }
  };
  const feed = (chunk: string, eof = false): void => {
    pending += chunk;
    let start = 0;
    for (let index = 0; index < pending.length; index += 1) {
      const char = pending[index];
      if (char !== "\r" && char !== "\n") {
        continue;
      }
      if (char === "\r" && index === pending.length - 1 && !eof) {
        break;
      }
      if (index - start > maxEventLength) {
        throw new Error("The provider returned an oversized stream line.");
      }
      readLine(pending.slice(start, index));
      if (char === "\r" && pending[index + 1] === "\n") {
        index += 1;
      }
      start = index + 1;
    }
    pending = pending.slice(start);
    if (pending.length > maxEventLength) {
      throw new Error("The provider returned an oversized stream line.");
    }
    if (eof) {
      readLine(pending);
      emit();
    }
  };

  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      feed(decoder.decode(value, { stream: true }));
    }
    feed(decoder.decode(), true);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function retryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const ms = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

function checkEndpoint(label: string, endpoint: URL | string, headers: Headers): URL {
  let url: URL;
  try {
    url = new URL(typeof endpoint === "string" ? endpoint : endpoint.href);
  } catch {
    throw new Error(`${label} needs a valid HTTP or HTTPS base URL.`);
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((key) =>
      /^(?:api[_-]?key|key|token|access[_-]?token)$/i.test(key),
    )
  ) {
    throw new Error(`${label} needs an HTTP or HTTPS URL with no embedded credentials.`);
  }
  const loopback =
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    (isIP(url.hostname) === 4 && url.hostname.startsWith("127."));
  if (
    url.protocol === "http:" &&
    !loopback &&
    ["authorization", "x-api-key", "api-key", "x-goog-api-key"].some((key) => headers.has(key))
  ) {
    throw new Error(`${label} requires HTTPS when sending credentials to a non-loopback host.`);
  }
  return url;
}

export async function streamSse(
  label: string,
  endpoint: URL | string,
  init: RequestInit,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let headers: Headers;
  try {
    headers = new Headers(init.headers);
  } catch {
    throw new Error(`${label} request has an invalid header. Check the API key format.`);
  }
  headers.set("accept", "text/event-stream");
  const url = checkEndpoint(label, endpoint, headers);
  const requestSignal = signal ?? init.signal ?? undefined;
  const response = await withRetry(async () => {
    let result: Response;
    try {
      result = await fetch(url, { ...init, headers, signal: requestSignal, redirect: "error" });
    } catch {
      requestSignal?.throwIfAborted();
      throw new Error(`${label} could not connect. Check its base URL and network settings.`);
    }
    if (!result.ok) {
      await result.body?.cancel().catch(() => undefined);
      throw new ProviderHttpError(
        label,
        result.status,
        retryAfter(result.headers.get("retry-after")),
      );
    }
    return result;
  }, requestSignal);
  if (!response.body) {
    throw new Error(`${label} returned no stream.`);
  }
  let received = false;
  await readSse(
    response.body,
    (event) => {
      received = true;
      onEvent(event);
    },
    requestSignal,
  );
  if (!received) {
    throw new Error(`${label} did not return a usable event stream.`);
  }
}
