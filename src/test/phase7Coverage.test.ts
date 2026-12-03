import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readWorkspaceText, resolveWorkspacePath } from "../agent/tools/workspacePath";
import { PRESETS } from "../providers/presets";
import { estimateCost } from "../services/cost";

test("key-requiring presets do not default to plaintext endpoints", () => {
  for (const [id, preset] of Object.entries(PRESETS)) {
    if (preset.requiresApiKey && preset.baseUrl) {
      assert.equal(new URL(preset.baseUrl).protocol, "https:", id);
    }
  }
  for (const local of [PRESETS.ollama, PRESETS.lmstudio]) {
    assert.equal(local.requiresApiKey, false);
    assert.equal(new URL(local.baseUrl!).hostname, "localhost");
  }
});

test("invalid token counts do not discard the valid side of the usage estimate", () => {
  const model = "gpt-5.4-mini";
  for (const invalid of [Infinity, 0.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(estimateCost("openai", model, { inputTokens: invalid, outputTokens: 1e6 }), 4.5);
    assert.equal(estimateCost("openai", model, { inputTokens: 1e6, outputTokens: invalid }), 0.75);
  }
});

test("missing descendants still undergo path validation before an edit", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forge-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { allowMissing: true };
  for (const path of ["new\\.SsH/config", "new/KEY.PFX", "new/.forge-edit-scratch"]) {
    await assert.rejects(resolveWorkspacePath(root, path, options), /protected/, path);
  }
  for (const path of ["new/alias.", "new/alias ", "new/LPT¹.txt", "new/\u202efile"]) {
    await assert.rejects(resolveWorkspacePath(root, path, options), /path/, path);
  }
  assert.deepEqual(await resolveWorkspacePath(root, "new\\./safe.txt", options), {
    absolute: join(await realpath(root), "new", "safe.txt"),
    relative: "new/safe.txt",
    exists: false,
  });
});

test("reading workspace text preserves a UTF-8 BOM and rejects undecodable or binary data", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forge-utf8-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "sample.txt");
  const text = "\uFEFFRésumé\r\n";
  await writeFile(file, text);
  assert.equal((await readWorkspaceText(root, "sample.txt")).text, text);
  for (const bytes of [
    [0x61, 0x00],
    [0xc3, 0x28],
  ]) {
    await writeFile(file, Uint8Array.from(bytes));
    await assert.rejects(readWorkspaceText(root, "sample.txt"), /UTF-8/);
  }
});
