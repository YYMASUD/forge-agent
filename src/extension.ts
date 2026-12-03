import * as vscode from "vscode";
import { credentialScope, storeApiKey } from "./services/secrets";
import { ForgeSidebar, sidebarId } from "./webview/ForgeSidebar";
import { readSettings, validKey } from "./webview/settings";

async function setApiKey(context: vscode.ExtensionContext): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage("Forge requires a trusted workspace.");
    return;
  }
  const settings = readSettings();
  if (!settings) {
    void vscode.window.showErrorMessage(
      "Forge: Configure a supported provider and endpoint first.",
    );
    return;
  }
  let scope: ReturnType<typeof credentialScope>;
  try {
    scope = credentialScope(settings);
  } catch {
    void vscode.window.showErrorMessage("Forge: Configure a valid endpoint before saving a key.");
    return;
  }
  try {
    const input = await vscode.window.showInputBox({
      title: `Forge: Set API Key (${settings.provider})`,
      prompt: `Store this key in VS Code SecretStorage for ${scope.endpoint}.`,
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) => (validKey(value) ? undefined : "Invalid API key."),
    });
    if (validKey(input) && input.trim() && vscode.workspace.isTrusted) {
      await storeApiKey(context.secrets, settings, input.trim());
      void vscode.window.showInformationMessage(`Forge: API key saved for ${settings.provider}.`);
    }
  } catch {
    void vscode.window.showErrorMessage(
      "Forge: Unable to save the API key in VS Code SecretStorage.",
    );
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const sidebar = new ForgeSidebar(context);
  context.subscriptions.push(
    sidebar,
    vscode.window.registerWebviewViewProvider(sidebarId, sidebar, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => sidebar.workspaceChanged()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("forge")) sidebar.settingsChanged();
    }),
    vscode.commands.registerCommand("forge.newTask", () => sidebar.open("newTask")),
    vscode.commands.registerCommand("forge.openSettings", () => sidebar.open("settings")),
    vscode.commands.registerCommand("forge.setApiKey", () => setApiKey(context)),
    vscode.commands.registerCommand("forge.cancelTask", () => {
      if (!sidebar.cancel())
        void vscode.window.showInformationMessage("Forge: No task is running.");
    }),
  );
}
