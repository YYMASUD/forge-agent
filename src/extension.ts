import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

const sidebarId = "forge.sidebar";

class ForgeSidebar implements vscode.WebviewViewProvider {
  resolveWebviewView(view: vscode.WebviewView): void {
    const nonce = randomBytes(18).toString("base64");
    view.webview.options = { enableScripts: false, localResourceRoots: [] };
    view.webview.html = /* html */ `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
    <title>Forge</title>
    <style nonce="${nonce}">
      body { padding: 0 12px; font-family: var(--vscode-font-family); }
      h1 { font-size: 1.25rem; margin-bottom: .5em; }
      p { color: var(--vscode-descriptionForeground); line-height: 1.5; }
    </style>
  </head>
  <body>
    <h1>Forge</h1>
    <p>The extension is active. Model connections and coding tasks are not available in this build.</p>
  </body>
</html>`;
  }
}

async function setApiKey(context: vscode.ExtensionContext): Promise<void> {
  const provider = vscode.workspace.getConfiguration("forge").get("provider", "openai");
  try {
    const input = await vscode.window.showInputBox({
      title: `Forge: Set API Key (${provider})`,
      prompt: "The key will be stored in VS Code SecretStorage.",
      password: true,
      ignoreFocusOut: true,
    });
    const key = input?.trim();
    if (key) {
      await context.secrets.store(`forge.apiKey.${provider}`, key);
      void vscode.window.showInformationMessage(`Forge: API key saved for ${provider}.`);
    }
  } catch {
    void vscode.window.showErrorMessage(
      "Forge: Unable to save the API key in VS Code SecretStorage.",
    );
  }
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(sidebarId, new ForgeSidebar()),
    vscode.commands.registerCommand("forge.newTask", async () => {
      try {
        await vscode.commands.executeCommand(`${sidebarId}.focus`);
      } catch {
        void vscode.window.showErrorMessage("Forge: Unable to open the sidebar.");
      }
    }),
    vscode.commands.registerCommand("forge.setApiKey", () => setApiKey(context)),
    vscode.commands.registerCommand("forge.openSettings", async () => {
      try {
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          "@ext:YYMASUD.forge-agent",
        );
      } catch {
        void vscode.window.showErrorMessage("Forge: Unable to open extension settings.");
      }
    }),
    vscode.commands.registerCommand("forge.cancelTask", () =>
      vscode.window.showInformationMessage("Forge: No task is running."),
    ),
  );
}
