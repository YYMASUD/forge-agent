import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildSystemPrompt } from "../agent/prompt";
import { prepareListFiles } from "../agent/tools/listFiles";
import { prepareReadFile } from "../agent/tools/readFile";
import { resolveToolTarget, splitTarget } from "../agent/tools/roots";
import { prepareSearchFiles } from "../agent/tools/searchFiles";
import type { ToolContext } from "../agent/tools/types";
import { prepareWriteFile } from "../agent/tools/writeFile";
import { Checkpoints } from "../services/checkpoints";
import { collectContext } from "../services/context";
import type { WorkspaceFolder } from "../shared/types";

const signal = new AbortController().signal;

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "forge-multi-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = join(dir, "app");
  const lib = join(dir, "lib");
  const storage = join(dir, "storage");
  await mkdir(join(lib, "src"), { recursive: true });
  await mkdir(app, { recursive: true });
  await writeFile(join(app, "alpha.txt"), "alpha text");
  await writeFile(join(lib, "beta.txt"), "beta text");
  await writeFile(join(lib, "src", "index.ts"), "export const beta = 1;\n");
  const folders: WorkspaceFolder[] = [
    { name: "app", path: await realpath(app) },
    { name: "lib", path: await realpath(lib) },
  ];
  const context: ToolContext = {
    workspaceRoot: folders[0].path,
    workspaceRoots: folders,
    signal,
    commandTimeoutSeconds: 1,
  };
  return { dir, storage, folders, context };
}

test("multi-root paths require a folder prefix and resolve inside that folder", async (t) => {
  const { folders, context } = await fixture(t);
  assert.deepEqual(splitTarget(".", folders), { folder: folders[0], path: "." });
  assert.deepEqual(splitTarget("lib/src/index.ts", folders), {
    folder: folders[1],
    path: "src/index.ts",
  });
  assert.throws(() => splitTarget("src/index.ts", folders), /folder-qualified/);
  await assert.rejects(
    resolveToolTarget(context, "app/../lib/beta.txt"),
    /inside the workspace|valid/,
  );

  const read = await prepareReadFile({ path: "lib/beta.txt" }, context);
  assert.equal(read.preview, "lib/beta.txt");
  assert.deepEqual(await read.run(), { ok: true, output: "beta text" });
  await assert.rejects(
    async () => prepareReadFile({ path: "beta.txt" }, context),
    /folder-qualified/,
  );

  const { target } = await resolveToolTarget(context, "app/alpha.txt");
  assert.equal(target.relative, "alpha.txt");
});

test("list and search prefix results with the folder name", async (t) => {
  const { context } = await fixture(t);
  const listing = await prepareListFiles({ path: "lib", recursive: "true" }, context);
  const listed = await listing.run();
  assert.match(listed.output, /^lib\/beta\.txt$/mu);
  assert.match(listed.output, /^lib\/src\/index\.ts$/mu);

  const search = await prepareSearchFiles({ regex: "beta", path: "lib" }, context);
  assert.match((await search.run()).output, /^lib\/beta\.txt:1: beta text$/mu);
});

test("edits carry their owning folder and land in the correct root", async (t) => {
  const { folders, context } = await fixture(t);
  let previewed: { root?: string; folder?: string } = {};
  const write = await prepareWriteFile(
    { path: "lib/src/new.ts", content: "export const created = true;\n" },
    {
      ...context,
      async beforeEdit(edit) {
        previewed = edit;
      },
    },
  );
  assert.deepEqual(await write.run(), { ok: true, output: "Saved src/new.ts." });
  assert.equal(previewed.folder, "lib");
  assert.equal(previewed.root, folders[1].path);
  assert.equal(
    await readFile(join(folders[1].path, "src", "new.ts"), "utf8"),
    "export const created = true;\n",
  );
  await assert.rejects(readFile(join(folders[0].path, "src", "new.ts"), "utf8"));
});

test("checkpoints restore an edit in a non-primary folder", async (t) => {
  const { storage, folders } = await fixture(t);
  const file = join(folders[1].path, "beta.txt");
  const checkpoints = new Checkpoints(
    storage,
    folders.map((folder) => folder.path),
  );
  const id = await checkpoints.snapshot(
    { path: "beta.txt", root: folders[1].path, original: "beta text", proposed: "BETA" },
    signal,
  );
  assert.equal(await checkpoints.target(id), "beta.txt");
  assert.equal(await checkpoints.targetRoot(id), folders[1].path);
  await writeFile(file, "BETA");
  const reloaded = new Checkpoints(
    storage,
    folders.map((folder) => folder.path),
  );
  await reloaded.restore(id, signal);
  assert.equal(await readFile(file, "utf8"), "beta text");
  // A store scoped to only the primary folder cannot reach that checkpoint.
  await assert.rejects(new Checkpoints(storage, folders[0].path).target(id));
});

test("context mentions and the system prompt describe every folder", async (t) => {
  const { folders, context } = await fixture(t);
  const text = await collectContext(
    folders,
    "@file:lib/beta.txt @folder:lib",
    signal,
    true,
    () => ({ tabs: () => [], problems: () => [] }),
  );
  assert.match(text, /"lib\/beta\.txt"/);
  assert.match(text, /Requested folder \(lib\):/);
  assert.match(text, /Workspace tree \(app\):/);
  assert.match(text, /Workspace tree \(lib\):/);
  assert.match(text, /beta text/);

  const prompt = buildSystemPrompt({
    mode: "act",
    workspaceRoot: context.workspaceRoot,
    workspaceRoots: folders,
  });
  assert.match(prompt, /"app", "lib"/);
  assert.match(prompt, /folder-qualified path/);
});
