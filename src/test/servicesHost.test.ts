import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { compileFunction } from "node:vm";
import type { ExtensionToWebview, WebviewToExtension } from "../shared/types";

const checkpoint = "a".repeat(40);
const folder = (name: string) => ({ uri: { scheme: "file", fsPath: resolve(name) } });
const initial = folder("first");
const second = folder("second");

function deferred<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (finish = resolve));
  return { promise, finish };
}

// Use the real host's public view and workspace callbacks; no VS Code process, storage or provider.
function host() {
  let sidebar!: {
    resolveWebviewView(view: unknown): void;
    workspaceChanged(): void;
  };
  const commands = new Map<string, () => unknown>([["forge.sidebar.focus", () => undefined]]);
  const disposable = () => ({ dispose() {} });
  const sent: ExtensionToWebview[] = [];
  const lists: string[] = [];
  const restored: string[] = [];
  const deleted: string[] = [];
  const warnings: { message: string; modal: boolean; action: string }[] = [];
  const workspace = {
    onDidChangeWorkspaceFolders: disposable,
    onDidChangeConfiguration: disposable,
    isTrusted: true,
    workspaceFolders: [initial],
    textDocuments: [] as { isDirty: boolean; uri: string }[],
  };
  const tasks = [{ id: "saved", checkpoints: [checkpoint] }];
  const hooks = {
    list: async (root: string) => (root === initial.uri.fsPath ? tasks : []),
    confirm: async (): Promise<string | undefined> => undefined,
    storageRoot: async (root: string) => root,
  };
  const key = deferred<string>();
  let keyReads = 0;
  const imports: Record<string, unknown> = {
    vscode: {
      commands: {
        registerCommand(name: string, handler: () => unknown) {
          commands.set(name, handler);
          return disposable();
        },
        executeCommand(name: string) {
          const handler = commands.get(name);
          assert.ok(handler, `Command not registered: ${name}`);
          return handler();
        },
      },
      workspace,
      Uri: { file: (path: string) => path },
      window: {
        registerWebviewViewProvider(name: string, provider: typeof sidebar) {
          assert.equal(name, "forge.sidebar");
          sidebar = provider;
          return disposable();
        },
        showWarningMessage(message: string, options: { modal: boolean }, action: string) {
          warnings.push({ message, modal: options.modal, action });
          return hooks.confirm();
        },
        showInformationMessage() {},
      },
    },
    "node:path": { resolve, basename },
    "node:crypto": {},
    "../providers/content": {
      validateImages: (value: unknown) => (Array.isArray(value) ? value : []),
    },
    "../services/history": {
      History: class {
        constructor(
          _: string,
          private roots: string | string[],
        ) {}
        list() {
          const roots = Array.isArray(this.roots) ? this.roots : [this.roots];
          lists.push(...roots);
          return hooks.list(roots[0]);
        }
        async delete(id: string) {
          deleted.push(id);
        }
      },
    },
    "../services/checkpoints": {
      Checkpoints: class {
        async target() {
          return "edited.txt";
        }
        async targetRoot() {
          return initial.uri.fsPath;
        }
        async restore(id: string) {
          restored.push(id);
        }
      },
    },
    "../services/diff": { DiffService: class {} },
    "../services/storage": { assertSeparateStorage: (root: string) => hooks.storageRoot(root) },
    "../services/secrets": {
      readApiKey() {
        keyReads++;
        return key.promise;
      },
    },
    "../agent/Agent": {},
    "../mcp/task": { mcpForTask: async () => undefined },
    "../providers": {},
    "../providers/presets": {},
    "../services/context": {},
    "../services/cost": {},
    "./html": { loadSidebar() {} },
    "./settings": {
      readSettings: () => ({ provider: "openai" }),
      isRecord: (v: unknown) => !!v && typeof v === "object",
    },
  };
  const module = {};
  compileFunction(readFileSync(require.resolve("../webview/ForgeSidebar"), "utf8"), [
    "exports",
    "require",
  ])(module, (name: string) => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
    return imports[name];
  });
  const extension = {} as { activate(context: unknown): void };
  const activationImports: Record<string, unknown> = {
    vscode: imports.vscode,
    "./webview/ForgeSidebar": module,
    "./webview/settings": imports["./settings"],
    "./mcp/config": {},
    "./services/storage": imports["../services/storage"],
    "./services/secrets": imports["../services/secrets"],
    "./completions/provider": {
      InlineCompletions: class {
        dispose() {}
      },
    },
  };
  compileFunction(readFileSync(require.resolve("../extension"), "utf8"), ["exports", "require"])(
    extension,
    (name: string) => {
      assert.ok(Object.hasOwn(activationImports, name), `Unexpected activation import: ${name}`);
      return activationImports[name];
    },
  );
  extension.activate({ globalStorageUri: { fsPath: resolve("storage") }, subscriptions: [] });
  let receive!: (msg: WebviewToExtension) => void;
  sidebar.resolveWebviewView({
    onDidDispose: () => ({ dispose() {} }),
    webview: {
      onDidReceiveMessage(fn: typeof receive) {
        receive = fn;
        return { dispose() {} };
      },
      async postMessage(msg: ExtensionToWebview) {
        sent.push(msg);
        return true;
      },
    },
  });
  async function send(msg: WebviewToExtension) {
    receive(msg);
    await settle();
  }
  return {
    commands,
    send,
    sent,
    workspace,
    sidebar,
    lists,
    restored,
    deleted,
    hooks,
    warnings,
    key,
    keyReads: () => keyReads,
  };
}

test("registered task and settings commands navigate the sidebar to their respective pages", async () => {
  const h = host();
  for (const [command, page] of [
    ["forge.newTask", "newTask"],
    ["forge.openSettings", "settings"],
  ]) {
    const handler = h.commands.get(command);
    assert.ok(handler);
    const start = h.sent.length;
    await handler();
    // The first command may open the view before its ready handshake.
    if (page === "newTask") await h.send({ type: "ready" });
    assert.deepEqual(
      h.sent.slice(start).filter((message) => message.type === "navigate"),
      [{ type: "navigate", page }],
    );
  }
});

test("storage overlap stops history and task startup before reading provider credentials", async () => {
  const h = host();
  h.hooks.storageRoot = async () => {
    throw new Error("overlap");
  };
  await h.send({ type: "ready" });
  await h.send({ type: "newTask", text: "inspect", mode: "plan" });
  assert.deepEqual(h.lists, []);
  assert.equal(h.keyReads(), 0);
  assert.ok(
    h.sent.some(
      (event) => event.type === "error" && event.message.includes("private extension storage"),
    ),
  );
  assert.ok(h.sent.some((event) => event.type === "done"));
});

test("multi-root workspaces advertise folder names and scope history to both roots", async () => {
  const h = host();
  h.workspace.workspaceFolders = [initial, second];
  await h.send({ type: "ready" });
  await settle();
  const workspace = h.sent.filter((m) => m.type === "workspace").at(-1);
  assert.deepEqual(workspace, {
    type: "workspace",
    folders: [
      { name: "first", path: initial.uri.fsPath },
      { name: "second", path: second.uri.fsPath },
    ],
    active: "first",
  });
  assert.deepEqual(h.lists, [initial.uri.fsPath, second.uri.fsPath]);
  h.workspace.workspaceFolders = [second];
  h.sidebar.workspaceChanged();
  await settle();
  assert.deepEqual(h.sent.filter((m) => m.type === "workspace").at(-1), {
    type: "workspace",
    folders: [{ name: "second", path: second.uri.fsPath }],
    active: "second",
  });
});

test("only a linked checkpoint with affirmative modal confirmation and a clean editor restores", async () => {
  const h = host();
  const restore = { type: "restoreCheckpoint", id: checkpoint } as const;
  await h.send({ type: "ready" });
  await h.send({ ...restore, id: "b".repeat(40) });
  assert.equal(h.warnings.length, 0);
  await h.send(restore);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0].message, /edited\.txt/);
  assert.equal(h.warnings[0].action, "Restore");
  assert.equal(h.warnings[0].modal, true);
  assert.deepEqual(h.restored, []);
  h.hooks.confirm = async () => "Restore";
  h.workspace.textDocuments.push({ isDirty: true, uri: resolve(initial.uri.fsPath, "edited.txt") });
  await h.send(restore);
  assert.deepEqual(h.restored, []);
  h.workspace.textDocuments.length = 0;
  await h.send(restore);
  assert.deepEqual(h.restored, [checkpoint]);
});

test("restore and task startup exclude one another", async () => {
  const h = host();
  const pending = deferred<string | undefined>();
  h.hooks.confirm = () => pending.promise;
  const task = { type: "newTask", text: "test", mode: "plan" } as const;
  const restore = { type: "restoreCheckpoint", id: checkpoint } as const;
  await h.send({ type: "ready" });
  await h.send(restore);
  assert.equal(h.warnings.length, 1);
  await h.send(task);
  assert.equal(h.keyReads(), 0);
  pending.finish(undefined);
  await settle();
  await h.send(task);
  assert.equal(h.keyReads(), 1); // Task remains active during its SecretStorage read.
  await h.send(restore);
  assert.equal(h.warnings.length, 1);
  assert.deepEqual(h.restored, []);
  await h.send({ type: "cancel" });
  h.key.finish("");
  await settle();
});

for (const type of ["restoreCheckpoint", "deleteHistory"] as const) {
  test(`${type} cannot mutate the old workspace after a folder switch during confirmation`, async () => {
    const h = host();
    const pending = deferred<string>();
    h.hooks.confirm = () => pending.promise;
    await h.send({ type: "ready" });
    await h.send({ type, id: type === "deleteHistory" ? "saved" : checkpoint });
    assert.equal(h.warnings.length, 1);
    h.workspace.workspaceFolders = [second];
    h.sidebar.workspaceChanged();
    pending.finish(h.warnings[0].action);
    await settle();
    assert.deepEqual(h.restored, []);
    assert.deepEqual(h.deleted, []);
  });
}

test("deleting a summary requires confirmation and refreshes the current folder", async () => {
  const h = host();
  const remove = { type: "deleteHistory", id: "saved" } as const;
  await h.send({ type: "ready" });
  await h.send(remove);
  assert.deepEqual(h.deleted, []);
  assert.equal(h.warnings[0].modal, true);
  assert.equal(h.warnings[0].action, "Delete");
  h.hooks.confirm = async () => "Delete";
  h.hooks.list = async () => [];
  await h.send(remove);
  assert.deepEqual(h.deleted, ["saved"]);
  assert.deepEqual(h.sent.at(-1), { type: "history", tasks: [] });
});

test("untrusted workspace cannot list, restore or delete history", async () => {
  const h = host();
  h.workspace.isTrusted = false;
  await h.send({ type: "ready" });
  await h.send({ type: "deleteHistory", id: "saved" });
  await h.send({ type: "restoreCheckpoint", id: checkpoint });
  assert.deepEqual(
    h.sent.filter((m) => m.type === "history"),
    [{ type: "history", tasks: [] }],
  );
  assert.deepEqual(h.lists, []);
  assert.deepEqual(h.warnings, []);
  assert.deepEqual(h.deleted, []);
  assert.deepEqual(h.restored, []);
});

test("a late history read for the previous folder never reaches the webview", async () => {
  const h = host();
  const pending = deferred<{ id: string; checkpoints: string[] }[]>();
  h.hooks.list = (root) => (root === initial.uri.fsPath ? pending.promise : Promise.resolve([]));
  await h.send({ type: "ready" });
  h.workspace.workspaceFolders = [second];
  h.sidebar.workspaceChanged();
  pending.finish([{ id: "stale", checkpoints: [] }]);
  await settle();
  assert.deepEqual(h.lists, [initial.uri.fsPath, second.uri.fsPath]);
  const history = h.sent.filter((m) => m.type === "history");
  assert.ok(history.length);
  for (const message of history) assert.deepEqual(message.tasks, []);
});
