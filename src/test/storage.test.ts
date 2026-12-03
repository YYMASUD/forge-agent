import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertSeparateStorage } from "../services/storage";

test("private storage cannot contain the workspace or be created beneath it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forge-separation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "project");
  await mkdir(root);
  await assertSeparateStorage(root, join(dir, "private", "forge"));
  await assert.rejects(assertSeparateStorage(root, join(root, "missing", "forge")));
  await assert.rejects(assertSeparateStorage(root, dir));
  await assert.rejects(assertSeparateStorage(root, root));
  const alias = join(dir, "alias");
  await symlink(root, alias, "junction");
  await assert.rejects(assertSeparateStorage(root, join(alias, "forge")));
  const storage = join(dir, "private");
  await mkdir(storage);
  const pinned = await assertSeparateStorage(alias, storage);
  await unlink(alias);
  await symlink(storage, alias, "junction");
  assert.equal(pinned, await realpath(root));
  await assert.rejects(assertSeparateStorage(alias, storage));
});
