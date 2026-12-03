import assert from "node:assert/strict";
import { ReadableStream } from "node:stream/web";
import { test } from "node:test";
import { ProviderHttpError, streamSse } from "../providers/http";

test("parses split SSE events and retries a 429 before streaming", async (context) => {
  const encoder = new TextEncoder();
  const chunks = ["event: token\r", "\ndata: first\r\ndata: sec", "ond\r\n\r\ndata: last"];
  let requestCount = 0;
  const fetchMock = context.mock.method(
    globalThis,
    "fetch",
    async (_input: unknown, init?: RequestInit) => {
      assert.equal(init?.redirect, "error");
      if (requestCount++ === 0) {
        return new Response(undefined, { status: 429 });
      }
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream);
    },
  );

  const received: { event?: string; data: string }[] = [];
  await streamSse("Test", "https://api.example.invalid", {}, (event) => received.push(event));

  assert.equal(fetchMock.mock.callCount(), 2);
  assert.deepEqual(received, [
    { event: "token", data: "first\nsecond" },
    { event: undefined, data: "last" },
  ]);
});

test("does not retry auth errors or send credentials to plaintext remote endpoints", async (context) => {
  const fetchMock = context.mock.method(
    globalThis,
    "fetch",
    async () => new Response("private request details", { status: 401 }),
  );
  await assert.rejects(
    streamSse("Test", "https://api.example.invalid", {}, () => undefined),
    (error: unknown) => error instanceof ProviderHttpError && error.status === 401,
  );
  await assert.rejects(
    streamSse(
      "Test",
      "http://127.example.invalid",
      { headers: { Authorization: "Bearer fake-test-key" } },
      () => undefined,
    ),
    /requires HTTPS/,
  );
  await assert.rejects(
    streamSse(
      "Test",
      "https://api.example.invalid",
      { headers: { Authorization: "Bearer fake\ninvalid" } },
      () => undefined,
    ),
    { message: "Test request has an invalid header. Check the API key format." },
  );
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("honors cancellation before making a request", async (context) => {
  const fetchMock = context.mock.method(globalThis, "fetch", async () => new Response());
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    streamSse("Test", "https://api.example.invalid", {}, () => undefined, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(fetchMock.mock.callCount(), 0);
});
