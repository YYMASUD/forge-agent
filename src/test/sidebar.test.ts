import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { JSDOM } from "jsdom";
import type { ExtensionToWebview, SidebarSettings, WebviewToExtension } from "../shared/types";

const extensionRoot = resolve(__dirname, "../..");

function sidebarHtml() {
  // Exercise the compiled host loader with local paths in place of webview URIs.
  const host = {
    html: "",
    cspSource: "https://forge.test",
    asWebviewUri: (path: string) => path,
  };
  const loader = {} as { loadSidebar(webview: typeof host, root: string): void };
  const code = readFileSync(require.resolve("../webview/html"), "utf8");
  compileFunction(code, ["exports", "require"])(loader, (name: string) => {
    if (name === "vscode") return { Uri: { joinPath: join } };
    if (name === "node:crypto") return { randomBytes };
    throw new Error(`Unexpected sidebar host import: ${name}`);
  });
  loader.loadSidebar(host, extensionRoot);
  return host.html;
}

test("sidebar host references the packaged JS and CSS with a fresh script nonce", () => {
  const dom = new JSDOM(sidebarHtml());
  try {
    const doc = dom.window.document;
    const script = doc.querySelector("script");
    const style = doc.querySelector('link[rel="stylesheet"]');
    assert.ok(script?.nonce && style);
    for (const [actual, name] of [
      [script.getAttribute("src"), "sidebar.js"],
      [style.getAttribute("href"), "sidebar.css"],
    ] as const) {
      assert.equal(actual, join(extensionRoot, "out/webview-ui", name));
      assert.ok(statSync(actual).size > 0, `${name} is empty`);
    }
    const csp = doc
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute("content");
    assert.ok(csp?.includes(`script-src 'nonce-${script.nonce}'`));
    assert.ok(!sidebarHtml().includes(script.nonce));
  } finally {
    dom.window.close();
  }
});

const settings: SidebarSettings = {
  provider: "openai",
  model: "test-model",
  baseUrl: "",
  defaultMode: "plan",
  autoApproveRead: true,
  autoApproveEdit: false,
  autoApproveCommand: false,
};

async function until(assertion: () => void) {
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      assertion();
      return;
    } catch (err) {
      if (Date.now() >= deadline) throw err;
      await delay(10);
    }
  }
}

async function render(
  t: { after(fn: () => void): void },
  initial: SidebarSettings | null = settings,
) {
  const dom = new JSDOM(sidebarHtml(), { runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  const doc = window.document;
  const sent: WebviewToExtension[] = [];
  window.acquireVsCodeApi = () => ({
    postMessage: (msg: WebviewToExtension) => sent.push(structuredClone(msg)),
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const script = doc.querySelector("script")!.getAttribute("src")!;
  window.eval(readFileSync(script, "utf8"));
  await until(() => assert.deepEqual(sent, [{ type: "ready" }]));
  const send = (data: ExtensionToWebview) =>
    window.dispatchEvent(new window.MessageEvent("message", { data }));
  function input(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
    // Simulate a native edit, bypassing React's per-element value tracker.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  function button(name: RegExp) {
    const found = [...doc.querySelectorAll("button")].find((el) =>
      name.test(el.getAttribute("aria-label") || el.textContent!.trim()),
    );
    assert.ok(found, `missing button ${name}`);
    return found;
  }
  if (initial) send({ type: "settings", settings: initial });
  return { doc, sent, send, input, button, window };
}

test("new-task navigation uses Plan from the immediately preceding settings message", async (t) => {
  const { doc, send, sent, input, button } = await render(t, null);
  send({ type: "settings", settings: { ...settings, defaultMode: "plan" } });
  send({ type: "navigate", page: "newTask" });
  await until(() => assert.equal(doc.querySelector("select")?.value, "plan"));
  input(doc.querySelector("textarea")!, "Review the workspace");
  await until(() => assert.equal(button(/^send$/i).disabled, false));
  button(/^send$/i).click();
  assert.deepEqual(sent.at(-1), { type: "newTask", text: "Review the workspace", mode: "plan" });
});

test("refreshing the model preserves a manually selected Plan for this draft", async (t) => {
  const initial: SidebarSettings = { ...settings, defaultMode: "act" };
  const { doc, send, sent, input, button, window } = await render(t, initial);
  await until(() => assert.match(doc.body.textContent!, /test-model/));
  const mode = doc.querySelector("select")!;
  assert.equal(mode.value, "act");
  mode.value = "plan";
  mode.dispatchEvent(new window.Event("change", { bubbles: true }));
  input(doc.querySelector("textarea")!, "Review the draft");
  send({ type: "settings", settings: { ...initial, model: "updated-model" } });
  // Wait for the settings render, not just the optimistic native select change.
  await until(() => assert.match(doc.body.textContent!, /updated-model/));
  assert.equal(doc.querySelector("select")?.value, "plan");
  button(/^send$/i).click();
  assert.deepEqual(sent.at(-1), { type: "newTask", text: "Review the draft", mode: "plan" });
});

test("MCP approval shows the configured destination and the parsed action", async (t) => {
  const { doc, sent, send, input, button } = await render(t, { ...settings, defaultMode: "act" });
  await until(() => assert.match(doc.body.textContent!, /test-model/));
  input(doc.querySelector("textarea")!, "Query my docs server");
  await until(() => assert.equal(button(/^send$/i).disabled, false));
  button(/^send$/i).click();
  send({
    type: "toolRequest",
    id: "mcp-request",
    tool: { name: "use_mcp_tool", params: { arguments: '{"name":"superseded","name":"actual"}' } },
    preview:
      'Connect via http: https://docs.example/mcp\nCall lookup on MCP server docs\n{"name":"actual"}',
  });
  await until(() => {
    assert.match(doc.body.textContent!, /https:\/\/docs.example\/mcp/);
    assert.match(doc.body.textContent!, /"actual"/);
    assert.doesNotMatch(doc.body.textContent!, /superseded/);
  });
  button(/^deny$/i).click();
  assert.deepEqual(sent.at(-1), { type: "approve", id: "mcp-request", approved: false });
});

test("task streams Markdown, handles approvals once, and preserves completed history", async (t) => {
  const { doc, sent, send, input, button } = await render(t);
  await until(() => assert.equal(doc.querySelector("select")?.value, "plan"));
  input(doc.querySelector("textarea")!, "  Inspect files  ");
  await until(() => assert.equal(button(/^send$/i).disabled, false));
  button(/^send$/i).click();
  await until(() =>
    assert.deepEqual(sent.at(-1), { type: "newTask", text: "Inspect files", mode: "plan" }),
  );
  send({ type: "assistantStart" });
  send({ type: "token", text: "**Look " });
  send({
    type: "token",
    text: "here**\n\n```js\nconst result = 1;\n```\n\n<img src=x> ![pixel](https://example.invalid/x)",
  });
  send({ type: "assistantEnd" });
  send({
    type: "toolRequest",
    id: "one",
    tool: { name: "write_file", params: { path: "example" } },
    preview: "Preview content",
  });
  await until(() => {
    assert.equal(doc.querySelector("article strong")?.textContent, "Look here");
    assert.ok(doc.querySelector("code .hljs-keyword"));
    assert.ok(!doc.querySelector("article img"));
    assert.match(doc.body.textContent!, /Preview content/);
  });
  button(/^deny$/i).click();
  await until(() => {
    assert.deepEqual(sent.at(-1), { type: "approve", id: "one", approved: false });
    assert.match(doc.body.textContent!, /Denied/);
  });
  send({ type: "toolRequest", id: "two", tool: { name: "read_file", params: { path: "sample" } } });
  await until(() => assert.ok(button(/^approve$/i)));
  button(/^approve$/i).click();
  await until(() => assert.deepEqual(sent.at(-1), { type: "approve", id: "two", approved: true }));
  send({ type: "toolResult", tool: "read_file", result: { ok: true, output: "File contents" } });
  send({ type: "usage", inputTokens: 12, outputTokens: 34, cost: 0.0123 });
  button(/cancel/i).click();
  await until(() => {
    assert.deepEqual(sent.at(-1), { type: "cancel" });
    assert.equal(button(/cancel/i).disabled, true);
  });
  send({ type: "done", summary: "Task stopped" });
  await until(() => assert.match(doc.body.textContent!, /Task stopped/));
  button(/^new task$/i).click();
  await until(() => assert.ok(!doc.querySelector("article")));
  button(/^history$/i).click();
  await until(() => assert.ok(button(/Inspect files/)));
  button(/Inspect files/).click();
  await until(() => {
    assert.match(doc.body.textContent!, /File contents/);
    assert.match(doc.body.textContent!, /12 in \/ 34 out · \$0\.0123/);
    assert.match(doc.body.textContent!, /Task stopped/);
    assert.ok(
      ![...doc.querySelectorAll("button")].some((el) => /^(Approve|Deny)$/.test(el.textContent!)),
    );
  });
  assert.equal(sent.filter((msg) => msg.type === "approve").length, 2);
});

test("saved summaries update from the host and cannot restore during a task", async (t) => {
  const { doc, send, sent, input, button } = await render(t);
  send({
    type: "history",
    tasks: [
      {
        id: "saved-one",
        prompt: "Earlier task",
        mode: "act",
        modelLabel: "Saved model",
        summary: "Earlier result",
        timestamp: 1_700_000_000_000,
        usage: { inputTokens: 7, outputTokens: 3, cost: 0.02 },
        checkpoints: ["checkpoint-one"],
      },
    ],
  });
  await until(() => assert.equal(doc.querySelector("select")?.value, "plan"));
  input(doc.querySelector("textarea")!, "Active task");
  await until(() => assert.equal(button(/^send$/i).disabled, false));
  button(/^send$/i).click();
  button(/^history$/i).click();
  await until(() =>
    assert.equal(doc.querySelector("details summary")?.textContent, "Earlier task"),
  );
  doc.querySelector<HTMLElement>("details summary")!.click();
  assert.match(doc.body.textContent!, /Earlier result/);
  assert.match(doc.body.textContent!, /7 in \/ 3 out · \$0\.0200/);
  const restore = button(/restore checkpoint checkpoint-one/i);
  assert.ok(restore.disabled);
  restore.click();
  assert.ok(!sent.some((msg) => msg.type === "restoreCheckpoint"));
  send({ type: "done", summary: "Finished" });
  await until(() => assert.equal(restore.disabled, false));
  restore.click();
  assert.deepEqual(sent.at(-1), { type: "restoreCheckpoint", id: "checkpoint-one" });
  button(/delete saved summary/i).click();
  assert.deepEqual(sent.at(-1), { type: "deleteHistory", id: "saved-one" });
  send({ type: "history", tasks: [] });
  await until(() => assert.doesNotMatch(doc.body.textContent!, /Earlier result/));
  assert.ok(button(/Active task/));
});

test("settings receive host values and send only the current provider's credentials", async (t) => {
  const { doc, sent, send, input, button, window } = await render(t);
  send({ type: "navigate", page: "settings" });
  await until(() => assert.ok(doc.querySelector('input[type="password"]')));
  const password = doc.querySelector<HTMLInputElement>('input[type="password"]')!;
  const model = doc.querySelector<HTMLInputElement>("input[list]")!;
  const provider = [...doc.querySelectorAll("select")].find((el) => el.value === "openai")!;
  assert.equal(model.value, settings.model);
  assert.equal(password.value, "");
  input(password, "dummy-key-for-first-provider");
  provider.value = "ollama";
  provider.dispatchEvent(new window.Event("change", { bubbles: true }));
  await until(() => {
    assert.equal(password.value, "");
    assert.equal(model.value, "");
  });
  input(model, "local-test-model");
  button(/save settings/i).click();
  await until(() =>
    assert.deepEqual(sent.at(-1), {
      type: "saveSettings",
      settings: { ...settings, provider: "ollama", model: "local-test-model" },
    }),
  );
});
