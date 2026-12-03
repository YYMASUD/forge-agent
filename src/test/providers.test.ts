import assert from "node:assert/strict";
import { test } from "node:test";
import { createProvider } from "../providers";
import { getPreset, PRESETS } from "../providers/presets";

test("provider presets specify sensible models, and unknown provider IDs are rejected", () => {
  assert.equal(Object.keys(PRESETS).length, 14);
  for (const [id, preset] of Object.entries(PRESETS)) {
    if (id !== "custom" && id !== "azure") {
      assert.ok(preset.models.includes(preset.defaultModel), `missing default model for ${id}`);
    }
  }
  assert.equal(getPreset("toString"), undefined);
  assert.throws(
    () => createProvider({ provider: "openai", apiKey: "", model: "" }),
    /Forge: Set API Key/,
  );
  assert.throws(
    () => createProvider({ provider: "custom", apiKey: "", model: "example" }),
    /API base URL/,
  );
});

test("streams from a local OpenAI-compatible endpoint without a key", async (context) => {
  const fetchMock = context.mock.method(
    globalThis,
    "fetch",
    async (input: unknown, init?: RequestInit) => {
      assert.equal(String(input), "http://localhost:11434/v1/chat/completions");
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      assert.equal(init?.method, "POST");
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"Ready"}}]}\n\n' +
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n' +
          "data: [DONE]\n\n",
      );
    },
  );
  const provider = createProvider({ provider: "ollama", apiKey: "", model: "" });
  const tokens: string[] = [];
  const result = await provider.stream("System", [{ role: "user", content: "Hello" }], (token) =>
    tokens.push(token),
  );
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(tokens, ["Ready"]);
  assert.deepEqual(result, { text: "Ready", usage: { inputTokens: 3, outputTokens: 1 } });
});
