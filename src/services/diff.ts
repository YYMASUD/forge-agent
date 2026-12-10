import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import * as vscode from "vscode";
import type { EditPreview } from "../agent/tools/types";
import { maxWorkspaceTextBytes } from "../agent/tools/workspacePath";

const scheme = "forge-diff";
const maxDocuments = 32;

export class DiffService implements vscode.Disposable {
  private readonly documents = new Map<string, string>();
  private readonly registration: vscode.Disposable;
  private disposed = false;

  constructor() {
    const provider = vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: (uri) => {
        const text = this.documents.get(uri.toString());
        if (text === undefined) throw new Error("This Forge edit preview is no longer available.");
        return text;
      },
    });
    const closed = vscode.workspace.onDidCloseTextDocument(({ uri }) => {
      if (uri.scheme === scheme) this.documents.delete(uri.toString());
    });
    this.registration = vscode.Disposable.from(provider, closed);
  }

  async show(edit: EditPreview): Promise<void> {
    if (this.disposed) throw new Error("The Forge diff service has been disposed.");
    if (this.documents.size + 2 > maxDocuments) {
      throw new Error("Close an open Forge edit preview before opening another.");
    }
    const original = edit.original ?? "";
    if ([original, edit.proposed].some((text) => Buffer.byteLength(text) > maxWorkspaceTextBytes)) {
      throw new Error("The proposed diff is too large to preview.");
    }
    // Unique per invocation: even two concurrent previews of the same path cannot alias.
    const id = randomUUID();
    const name = posix.basename(edit.path);
    const title = edit.folder ? `Forge: ${edit.folder}/${edit.path}` : `Forge: ${edit.path}`;
    const uri = (side: string) => vscode.Uri.from({ scheme, path: `/${id}/${side}/${name}` });
    const before = uri("before");
    const after = uri("after");
    this.documents.set(before.toString(), original);
    this.documents.set(after.toString(), edit.proposed);
    try {
      await vscode.commands.executeCommand("vscode.diff", before, after, title);
    } catch (error) {
      this.documents.delete(before.toString());
      this.documents.delete(after.toString());
      throw error;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.documents.clear();
    this.registration.dispose();
  }
}
