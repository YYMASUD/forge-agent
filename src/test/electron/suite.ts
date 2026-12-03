import assert from "node:assert/strict";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { DiffService } from "../../services/diff";

// Exercise Forge's production preview provider before activation installs the sidebar's
// instance for the same URI scheme. No agent task or provider request is needed.
async function checkDiff(): Promise<void> {
  const service = new DiffService();
  try {
    const edit = { path: "sample.txt", original: "original\n", proposed: "proposed\n" };
    await service.show(edit);
    const activeInput = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    let input = activeInput();
    for (let i = 0; i < 100 && !(input instanceof vscode.TabInputTextDiff); i++) {
      await delay(50);
      input = activeInput();
    }
    assert.ok(input instanceof vscode.TabInputTextDiff, "Expected a real diff editor");
    assert.equal(input.original.scheme, "forge-diff");
    assert.equal(input.modified.scheme, "forge-diff");
    assert.equal(
      (await vscode.workspace.openTextDocument(input.original)).getText(),
      edit.original,
    );
    assert.equal(
      (await vscode.workspace.openTextDocument(input.modified)).getText(),
      edit.proposed,
    );
  } finally {
    service.dispose();
  }
}

export async function run(): Promise<void> {
  const root = process.env.FORGE_TEST_ROOT;
  assert.ok(root, "Use the isolated Electron test runner");
  const folders = vscode.workspace.workspaceFolders;
  assert.ok(folders && folders.length === 1);
  assert.equal(await realpath(folders[0].uri.fsPath), await realpath(join(root, "project")));
  assert.ok(vscode.workspace.isTrusted, "MCP settings require a trusted workspace");
  await checkDiff();

  const forge = vscode.extensions.getExtension("YYMASUD.forge-agent");
  assert.ok(forge);
  await forge.activate();
  assert.ok(forge.isActive);
  const commands = await vscode.commands.getCommands(true);
  for (const name of ["newTask", "openSettings", "openMcpSettings", "setApiKey", "cancelTask"]) {
    assert.ok(commands.includes(`forge.${name}`), `Missing command: forge.${name}`);
  }

  // Webview DOM is not exposed to the extension host. Exercise the real focus command
  // and both navigation entry points without starting a task or opening a secret prompt.
  await vscode.commands.executeCommand("forge.sidebar.focus");
  await vscode.commands.executeCommand("forge.newTask");
  await vscode.commands.executeCommand("forge.openSettings");
  await vscode.commands.executeCommand("forge.openMcpSettings");
  const document = vscode.window.activeTextEditor?.document;
  assert.ok(document, "Expected the MCP settings command to open a document");
  assert.equal(document.uri.scheme, "file");
  assert.equal(vscode.workspace.getWorkspaceFolder(document.uri), undefined);
  const expected = join(
    root,
    "profile/User/globalStorage",
    forge.id.toLowerCase(),
    "mcp_settings.json",
  );
  assert.equal(await realpath(document.uri.fsPath), await realpath(expected));
  assert.deepEqual(JSON.parse(document.getText()), { mcpServers: {} });
  if (process.platform !== "win32") assert.equal((await stat(expected)).mode & 0o077, 0);

  const settings = vscode.workspace.getConfiguration("forge");
  assert.equal(settings.get("model"), "");
  await settings.update("model", "offline-test-model", vscode.ConfigurationTarget.Global);
  assert.equal(vscode.workspace.getConfiguration("forge").get("model"), "offline-test-model");
}
