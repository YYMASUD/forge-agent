import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

export function loadSidebar(webview: vscode.Webview, extensionUri: vscode.Uri): void {
  const assets = vscode.Uri.joinPath(extensionUri, "out", "webview-ui");
  webview.options = { enableScripts: true, localResourceRoots: [assets] };
  const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(assets, name));
  const nonce = randomBytes(24).toString("base64");
  webview.html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource}; img-src data:; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Forge</title>
  <link rel="stylesheet" href="${uri("sidebar.css")}">
</head>
<body><div id="root"></div><script type="module" nonce="${nonce}" src="${uri("sidebar.js")}"></script></body>
</html>`;
}
