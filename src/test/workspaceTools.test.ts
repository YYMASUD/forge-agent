import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareEdit } from "../agent/tools/edit";
import { listWorkspaceEntries } from "../agent/tools/listFiles";
import { prepareRunCommand } from "../agent/tools/runCommand";
import { prepareSearchFiles } from "../agent/tools/searchFiles";
import type { ToolContext } from "../agent/tools/types";
import { readWorkspaceText, resolveWorkspacePath } from "../agent/tools/workspacePath";

async function makeWorkspace(context: { after(fn: () => Promise<void>): void }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "forge-workspace-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("workspace reads reject traversal, credentials, aliases, and symlink ancestors", async (context) => {
  const root = await makeWorkspace(context);
  const outside = await makeWorkspace(context);
  await writeFile(join(root, "readme.md"), "Workspace text\r\n");
  await writeFile(join(root, "prompt.txt"), "private test fixture");
  await mkdir(join(root, "inside"));
  await symlink(outside, join(root, "link"), process.platform === "win32" ? "junction" : "dir");

  assert.equal((await readWorkspaceText(root, "readme.md")).text, "Workspace text\r\n");
  await assert.rejects(resolveWorkspacePath(root, "../readme.md"));
  await assert.rejects(resolveWorkspacePath(root, "inside\\..\\readme.md"));
  await assert.rejects(resolveWorkspacePath(root, "readme.md:stream"));
  await assert.rejects(resolveWorkspacePath(root, "CON.txt", { allowMissing: true }));
  await assert.rejects(readWorkspaceText(root, "prompt.txt"), /protected/);
  await assert.rejects(
    resolveWorkspacePath(root, "link/anything", { allowMissing: true }),
    /links/,
  );
  await assert.rejects(readWorkspaceText(root, "readme.md", { maxBytes: 2 }), /read limit/);
});

test("a prepared edit is inert until run and refuses to overwrite a stale preview", async (context) => {
  const root = await makeWorkspace(context);
  const path = join(root, "sample.txt");
  await writeFile(path, "before");
  let snapshots = 0;
  let committed = 0;
  const tools: ToolContext = {
    workspaceRoot: root,
    signal: new AbortController().signal,
    commandTimeoutSeconds: 1,
    async beforeEdit(edit) {
      assert.equal(await readFile(path, "utf8"), edit.original);
      snapshots += 1;
      return () => {
        committed += 1;
      };
    },
  };
  const prepared = prepareEdit(
    { path: "sample.txt", original: "before", proposed: "after" },
    tools,
  );
  assert.equal(await readFile(path, "utf8"), "before");
  assert.equal(snapshots, 0);
  assert.equal(committed, 0);
  assert.equal((await prepared.run()).ok, true);
  assert.equal(await readFile(path, "utf8"), "after");
  assert.equal(snapshots, 1);
  await assert.rejects(prepared.run(), /file changed/);
  assert.equal(snapshots, 1);
  assert.equal(committed, 1);
});

test("an approved edit can create a new text file in the workspace", async (context) => {
  const root = await makeWorkspace(context);
  const prepared = prepareEdit(
    { path: "nested/deep/file.txt", original: null, proposed: "hello" },
    { workspaceRoot: root, signal: new AbortController().signal, commandTimeoutSeconds: 1 },
  );
  assert.equal((await prepared.run()).ok, true);
  assert.equal(await readFile(join(root, "nested", "deep", "file.txt"), "utf8"), "hello");
});

test("a competing same-content create does not publish an undo checkpoint", async (context) => {
  const root = await makeWorkspace(context);
  let published = false;
  const path = "independent.txt";
  const prepared = prepareEdit(
    { path, original: null, proposed: "identical" },
    {
      workspaceRoot: root,
      signal: new AbortController().signal,
      commandTimeoutSeconds: 1,
      async beforeEdit() {
        await writeFile(join(root, path), "identical", { flag: "wx" });
        return () => {
          published = true;
        };
      },
    },
  );
  await assert.rejects(prepared.run(), /changed/);
  assert.equal(published, false);
  assert.equal(await readFile(join(root, path), "utf8"), "identical");
});

test("an edit revalidates new parents after checkpoint preparation", async (context) => {
  const root = await makeWorkspace(context);
  const outside = await makeWorkspace(context);
  const prepared = prepareEdit(
    { path: "new/file.txt", original: null, proposed: "hello" },
    {
      workspaceRoot: root,
      signal: new AbortController().signal,
      commandTimeoutSeconds: 1,
      async beforeEdit() {
        await symlink(
          outside,
          join(root, "new"),
          process.platform === "win32" ? "junction" : "dir",
        );
      },
    },
  );
  await assert.rejects(prepared.run(), /links/);
  await assert.rejects(readFile(join(outside, "file.txt"), "utf8"));
});

test("listing and search hide ignored and protected files", async (context) => {
  const root = await makeWorkspace(context);
  await writeFile(join(root, ".gitignore"), "ignored.ts\n");
  await writeFile(join(root, "ignored.ts"), "search target");
  await writeFile(join(root, ".env"), "search target");
  await writeFile(join(root, "visible.ts"), "search target");
  const signal = new AbortController().signal;
  const listed = await listWorkspaceEntries(root, ".", { recursive: true, limit: 100, signal });
  const paths = new Set(listed.entries.map(({ path }) => path));
  assert.ok(paths.has("visible.ts"));
  assert.ok(!paths.has("ignored.ts"));
  assert.ok(!paths.has(".env"));

  const search = await prepareSearchFiles(
    { regex: "target", file_pattern: "*.ts" },
    { workspaceRoot: root, signal, commandTimeoutSeconds: 1 },
  );
  const result = await search.run();
  assert.ok(result.ok);
  assert.match(result.output, /visible\.ts:1: search target/);
  assert.doesNotMatch(result.output, /ignored\.ts|\.env/);
});

test("only the built-in pwd query runs without the VS Code terminal", async (context) => {
  const root = await makeWorkspace(context);
  const tools = {
    workspaceRoot: root,
    signal: new AbortController().signal,
    commandTimeoutSeconds: 1,
  };
  const pwd = await prepareRunCommand({ command: "pwd" }, tools);
  assert.deepEqual(await pwd.run(), { ok: true, output: await realpath(root) });
  const shell = await prepareRunCommand({ command: "pwd && pwd" }, tools);
  assert.deepEqual(await shell.run(), {
    ok: false,
    output: "Shell commands must be run inside VS Code.",
  });
  assert.throws(() => prepareRunCommand({ command: "echo \u202Etext" }, tools), /without controls/);
});
