import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Diagnostic } from "vscode";
import { collectContext } from "../services/context";

test("without read approval even explicit mentions collect nothing", async () => {
  assert.equal(
    await collectContext("", "@problems @file:private", new AbortController().signal, false, () =>
      assert.fail("editor accessed"),
    ),
    "",
  );
});

test("context filters mentions, tree, tabs and diagnostics with workspace rules", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "forge-context-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, "project");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src/.gitignore"), "hidden\n");
  await writeFile(join(root, "src/a b.ts"), "visible contents");
  await writeFile(join(root, "src/hidden"), "secret1");
  await writeFile(join(root, ".env"), "secret2");
  await writeFile(join(temp, "external"), "secret3");
  await symlink(temp, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  const uri = (file: string) => ({ scheme: "file", fsPath: join(root, file) });
  const tabs = ["src/a b.ts", "src/hidden", ".env", "../external", "link/external"].map(uri);
  const diagnostic = (message: string) =>
    ({ range: { start: { line: 2 } }, message }) as Diagnostic;
  const context = await collectContext(
    root,
    '@file:"src/a b.ts" @folder:src @file:src/hidden @file:.env @file:../external @file:link/external @folder:link @problems',
    new AbortController().signal,
    true,
    () => ({
      tabs: () => tabs,
      problems: () =>
        tabs.map((uri, i) => [
          uri,
          [diagnostic(i === 0 ? "syntax error" : "secret4"), diagnostic(join(temp, "external"))],
        ]),
    }),
  );
  for (const expected of [
    "visible contents",
    "Open tabs:",
    "Requested folder:",
    "Workspace tree:",
    'Problem "src/a b.ts":3: syntax error',
  ])
    assert.ok(context.includes(expected));
  assert.doesNotMatch(context, /secret|hidden|\.env|external|link\//u);
  assert.ok(!context.includes(temp));
});
