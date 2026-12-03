import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import type { Uri } from "vscode";
import type { DiffService } from "../services/diff";

test("diffs preserve independent, readonly snapshots and release them on close or failure", async () => {
  let provider!: { provideTextDocumentContent(uri: Uri): string };
  let close!: (doc: { uri: Uri }) => void;
  const opened: [Uri, Uri][] = [];
  let fail = false;
  let disposed = 0;
  const disposable = { dispose: () => disposed++ };
  const vscode = {
    workspace: {
      registerTextDocumentContentProvider(scheme: string, p: typeof provider) {
        assert.equal(scheme, "forge-diff");
        provider = p;
        return disposable;
      },
      onDidCloseTextDocument(listener: typeof close) {
        close = listener;
        return disposable;
      },
    },
    Disposable: {
      from: (...items: (typeof disposable)[]) => ({
        dispose: () => items.forEach((x) => x.dispose()),
      }),
    },
    Uri: {
      from: ({ scheme, path }: Uri) => ({ scheme, toString: () => `${scheme}:${path}` }),
    },
    commands: {
      executeCommand(command: string, before: Uri, after: Uri) {
        assert.equal(command, "vscode.diff");
        opened.push([before, after]);
        if (fail) throw new Error("Cannot open diff");
      },
    },
  };
  const file = require.resolve("../services/diff");
  const load = createRequire(file);
  const module = {} as { DiffService: typeof DiffService };
  compileFunction(readFileSync(file, "utf8"), ["exports", "require"])(module, (name: string) =>
    name === "vscode" ? vscode : load(name),
  );
  const diff = new module.DiffService();
  const edit = { path: "same.txt", original: null, proposed: "first" };
  await diff.show(edit);
  edit.proposed = "second";
  await diff.show({ ...edit, original: "original" });
  const text = (uri: Uri) => provider.provideTextDocumentContent(uri);
  assert.deepEqual(
    opened.map((pair) => pair.map(text)),
    [
      ["", "first"],
      ["original", "second"],
    ],
  );
  for (const uri of opened[0]) {
    close({ uri });
    assert.throws(() => text(uri));
  }
  fail = true;
  await assert.rejects(diff.show(edit), /Cannot open diff/);
  for (const uri of opened[2]) assert.throws(() => text(uri));
  assert.equal(text(opened[1][1]), "second");
  fail = false;
  await assert.rejects(diff.show({ ...edit, proposed: "x".repeat(1024 * 1024) }), /too large/);
  for (let i = 0; i < 15; i++) await diff.show(edit);
  await assert.rejects(diff.show(edit), /Close an open/);
  for (const uri of opened[3]) close({ uri });
  await diff.show(edit);
  diff.dispose();
  assert.equal(disposed, 2);
  assert.throws(() => text(opened[1][1]));
  await assert.rejects(diff.show(edit), /disposed/);
});
