import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Checkpoints } from "../services/checkpoints";

const signal = new AbortController().signal;
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "forge-checkpoint-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "work");
  const storage = join(dir, "storage");
  await mkdir(root);
  return { dir, root, storage, checkpoints: new Checkpoints(storage, root) };
}

test("checkpoints restore only the approved edit without touching workspace Git", async (t) => {
  const { dir, root, storage, checkpoints } = await fixture(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q", "--template=");
  const original = "\uFEFFbefore\r\n";
  const file = join(root, "hello.txt");
  await writeFile(file, original);
  git("add", "hello.txt");
  await writeFile(join(root, ".gitattributes"), "* filter=tripwire\n");
  git("config", "filter.tripwire.clean", "exit 1");
  git("config", "filter.tripwire.required", "true");
  const index = await readFile(join(root, ".git/index"));
  const edit = { path: "hello.txt", original, proposed: "after\n" };
  await writeFile(join(root, "other"), "not part of the approved edit");
  const id = await checkpoints.snapshot(edit, signal);
  const [scope] = await readdir(join(storage, "checkpoints"));
  const shadow = join(storage, "checkpoints", scope);
  assert.equal(git("--git-dir", shadow, "ls-tree", "--name-only", id), "edit.json\n");
  const record = JSON.parse(git("--git-dir", shadow, "show", `${id}:edit.json`));
  assert.deepEqual(Object.keys(record).sort(), ["original", "path", "proposedHash", "root"]);
  assert.equal(record.root, await realpath(root));
  assert.equal(record.original, original);
  await writeFile(file, edit.proposed);
  await writeFile(join(root, "other"), "independent change");
  const reloaded = new Checkpoints(storage, root);
  assert.equal(await reloaded.target(id), edit.path);
  await reloaded.restore(id, signal);
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal(await readFile(join(root, "other"), "utf8"), "independent change");
  assert.deepEqual(await readFile(join(root, ".git/index")), index);
  assert.equal(git("for-each-ref"), "");
  const other = join(dir, "other-workspace");
  await mkdir(other);
  await assert.rejects(new Checkpoints(storage, other).target(id));
});

test("restore checks post-edit content for both replacements and creations", async (t) => {
  const { root, checkpoints } = await fixture(t);
  for (const original of [null, "before"]) {
    const path = original === null ? "created" : "replaced";
    const file = join(root, path);
    if (original !== null) await writeFile(file, original);
    const id = await checkpoints.snapshot({ path, original, proposed: "" }, signal);
    await writeFile(file, "user work");
    await assert.rejects(checkpoints.restore(id, signal), /changed/);
    assert.equal(await readFile(file, "utf8"), "user work");
    await writeFile(file, "");
    await assert.rejects(checkpoints.restore(id, AbortSignal.abort()));
    assert.equal(await readFile(file, "utf8"), "");
    await checkpoints.restore(id, signal);
    if (original === null) await assert.rejects(readFile(file), { code: "ENOENT" });
    else assert.equal(await readFile(file, "utf8"), original);
  }
});

test("snapshot ignores inherited Git redirection and disables shadow repository hooks", async (t) => {
  const { root, storage, checkpoints } = await fixture(t);
  const edit = { path: "new.txt", original: null, proposed: "hello" };
  await checkpoints.snapshot(edit, signal);
  const [scope] = await readdir(join(storage, "checkpoints"));
  const hooks = join(storage, "checkpoints", scope, "hooks");
  await mkdir(hooks);
  await writeFile(join(hooks, "reference-transaction"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const old = process.env.GIT_OBJECT_DIRECTORY;
  process.env.GIT_OBJECT_DIRECTORY = join(root, "nonexistent-objects");
  try {
    const id = await checkpoints.snapshot({ ...edit, proposed: "different" }, signal);
    assert.equal(await checkpoints.target(id), edit.path);
    assert.deepEqual(await readdir(root), []);
  } finally {
    if (old === undefined) delete process.env.GIT_OBJECT_DIRECTORY;
    else process.env.GIT_OBJECT_DIRECTORY = old;
  }
});

test("invalid IDs, unsafe destinations, stale previews, and workspace-local storage are rejected", async (t) => {
  const { dir, root, checkpoints } = await fixture(t);
  const edit = { path: "sub/file", original: null, proposed: "after" };
  for (const path of ["../outside", ".git/config", ".env"]) {
    await assert.rejects(checkpoints.snapshot({ ...edit, path }, signal));
  }
  await assert.rejects(checkpoints.target("HEAD"));
  await assert.rejects(checkpoints.snapshot({ ...edit, original: "missing" }, signal), /changed/);
  await assert.rejects(new Checkpoints(join(root, "storage"), root).snapshot(edit, signal));
  const id = await checkpoints.snapshot(edit, signal);
  await symlink(dir, join(root, "sub"), process.platform === "win32" ? "junction" : "dir");
  await writeFile(join(dir, "file"), "after");
  await assert.rejects(checkpoints.target(id), /links/);
  await assert.rejects(checkpoints.restore(id, signal), /links/);
  assert.equal(await readFile(join(dir, "file"), "utf8"), "after");
});
