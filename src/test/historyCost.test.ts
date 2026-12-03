import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { estimateCost } from "../services/cost";
import { History } from "../services/history";
import type { SavedTask } from "../shared/types";

const task: SavedTask = {
  id: "one",
  prompt: "Explain this project",
  mode: "plan",
  modelLabel: "test",
  timestamp: 123,
  summary: "Explanation provided",
  checkpoints: ["first"],
  usage: { inputTokens: 10, outputTokens: 20, cost: 0.01 },
};

test("history persists only summary fields, privately and per workspace", async (t) => {
  const storage = await mkdtemp(join(tmpdir(), "forge-history-"));
  t.after(() => rm(storage, { force: true, recursive: true }));
  const workspace = join(storage, "one");
  const history = new History(storage, workspace);
  const extra = { ...task, rawToolPayload: "must-not-persist" };
  await history.save(extra);
  assert.deepEqual(await new History(storage, workspace).list(), [task]);
  assert.deepEqual(await new History(storage, join(storage, "two")).list(), []);
  const parent = join(storage, "history");
  const dir = join(parent, (await readdir(parent))[0]);
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  const file = join(dir, files[0]);
  assert.doesNotMatch(await readFile(file, "utf8"), /must-not-persist/);
  if (process.platform !== "win32") {
    assert.equal((await stat(file)).mode & 0o077, 0);
    assert.equal((await stat(dir)).mode & 0o077, 0);
  }
  await assert.rejects(history.save({ ...task, timestamp: NaN }));
  await history.save({ ...task, summary: "updated" });
  assert.deepEqual(
    (await history.list()).map((x) => x.summary),
    ["updated"],
  );
  await history.delete(task.id);
  assert.deepEqual(await history.list(), []);
  await writeFile(file, "[{}]");
  await assert.rejects(history.list());
  assert.equal(await readFile(file, "utf8"), "[{}]");
  await history.delete(task.id);
  assert.deepEqual(await history.list(), []);
});

test("concurrent saves retain the most recent 50 tasks", async (t) => {
  const storage = await mkdtemp(join(tmpdir(), "forge-history-"));
  t.after(() => rm(storage, { force: true, recursive: true }));
  const history = new History(storage, storage);
  const second = new History(storage, storage);
  await Promise.all(
    Array.from({ length: 55 }, (_, i) =>
      (i % 2 ? history : second).save({ ...task, timestamp: 55 - i, id: String(i) }),
    ),
  );
  assert.deepEqual(
    (await history.list()).map((x) => x.timestamp),
    Array.from({ length: 50 }, (_, i) => 55 - i),
  );
});

test("cost uses provider-specific rates per million tokens, without inventing missing prices", () => {
  const usage = { inputTokens: 100_000, outputTokens: 10_000 };
  assert.equal(estimateCost("openai", "gpt-5.4-mini", usage), 0.12);
  assert.equal(estimateCost("custom", "gpt-5.4-mini", usage), 0);
  assert.equal(estimateCost("openai", "constructor", usage), 0);
  assert.equal(estimateCost("constructor", "gpt-5.4-mini", usage), 0);
  assert.equal(estimateCost("openai", "gpt-5.4-mini", { inputTokens: NaN, outputTokens: -1 }), 0);
});

test("separate extension hosts save, list, delete and prune in the same workspace", async (t) => {
  const storage = await mkdtemp(join(tmpdir(), "forge-history-"));
  t.after(() => rm(storage, { force: true, recursive: true }));
  const child = `
    const { History } = require(process.argv[1]);
    const h = new History(process.argv[2], process.argv[2]);
    const offset = Number(process.argv[3]);
    const task = JSON.parse(process.argv[4]);
    (async () => {
      for (let i = 0; i < 20; i++) {
        const n = 3 * i + offset;
        await h.save({ ...task, id: String(n), timestamp: n + 1 });
        const temp = 'temp-' + offset;
        await h.save({ ...task, id: temp, timestamp: 0 });
        await Promise.all([h.list(), h.delete(temp)]);
        await h.save({ ...task, id: 'shared', timestamp: 61, summary: String(n) });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  await Promise.all(
    [0, 1, 2].map((offset) =>
      promisify(execFile)(process.execPath, [
        "-e",
        child,
        require.resolve("../services/history"),
        storage,
        String(offset),
        JSON.stringify(task),
      ]),
    ),
  );
  const history = new History(storage, storage);
  assert.deepEqual(
    (await history.list()).map((item) => item.id),
    ["shared", ...Array.from({ length: 49 }, (_, i) => String(59 - i))],
  );
  const parent = join(storage, "history");
  assert.equal((await readdir(join(parent, (await readdir(parent))[0]))).length, 50);
});
