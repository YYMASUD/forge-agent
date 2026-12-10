import { posix, relative, sep } from "node:path";
import type * as vscode from "vscode";
import { listWorkspaceEntries } from "../agent/tools/listFiles";
import {
  isWithinWorkspace,
  readWorkspaceText,
  resolveWorkspacePath,
} from "../agent/tools/workspacePath";
import type { WorkspaceFolder } from "../shared/types";

type FileUri = Pick<vscode.Uri, "scheme" | "fsPath">;
interface EditorContext {
  tabs(): Iterable<FileUri>;
  problems(): Iterable<[FileUri, readonly vscode.Diagnostic[]]>;
}

function editorContext(): EditorContext {
  // The extension host supplies vscode through the CommonJS loader.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const api = require("vscode") as typeof vscode;
  return {
    *tabs() {
      for (const group of api.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (tab.input instanceof api.TabInputText) yield tab.input.uri;
        }
      }
    },
    problems: () => api.languages.getDiagnostics(),
  };
}

const maxContext = 24_000;

/** Only local, eligible entries are attached; an unapproved read attaches nothing. */
export async function collectContext(
  roots: string | WorkspaceFolder[],
  task: string,
  signal: AbortSignal,
  autoRead: boolean,
  getEditor: () => EditorContext = editorContext,
): Promise<string> {
  signal.throwIfAborted();
  if (!autoRead) return "";
  const folders: WorkspaceFolder[] =
    typeof roots === "string" ? [{ name: "", path: roots }] : roots.slice(0, 32);
  if (folders.length === 0) return "";
  const multi = folders.length > 1;
  const shown = (folder: WorkspaceFolder, path: string) =>
    multi ? `${folder.name}/${path}` : path;
  let output = "";
  const append = (text: string) => {
    output += `${output ? "\n\n" : ""}${text}`.slice(0, maxContext - output.length);
  };
  const safe = async (fn: () => Promise<void>) => {
    signal.throwIfAborted();
    if (output.length >= maxContext) return;
    try {
      await fn();
    } catch {
      // Missing, ignored, inaccessible or changing paths supply no context.
      signal.throwIfAborted();
    }
  };
  const listing = async (folder: WorkspaceFolder, path: string, label: string) => {
    const { entries, truncated } = await listWorkspaceEntries(folder.path, path, {
      recursive: true,
      limit: 100,
      signal,
    });
    if (entries.length) {
      append(
        `${multi ? `${label} (${folder.name})` : label}:\n${entries
          .map((e) => JSON.stringify(e.path + (e.kind === "directory" ? "/" : "")))
          .join("\n")
          .slice(0, 4000)}${truncated ? "\n…" : ""}`,
      );
    }
  };
  // Resolve a mention to a folder. Qualified names win; a bare path selects the primary
  // folder so existing single-folder prompts keep working.
  const target = (input: string): { folder: WorkspaceFolder; path: string } | undefined => {
    if (!multi) return { folder: folders[0], path: input };
    for (const folder of folders) {
      if (input === folder.name) return { folder, path: "." };
      if (input.startsWith(`${folder.name}/`)) {
        return { folder, path: input.slice(folder.name.length + 1) || "." };
      }
    }
    return { folder: folders[0], path: input };
  };
  // readWorkspaceText rejects links and protected names. Listing the parent also
  // applies inherited ignore rules (including negations) to explicit references.
  const visibleFile = async (folder: WorkspaceFolder, input: string) => {
    const { relative: path } = await resolveWorkspacePath(folder.path, input);
    const { entries } = await listWorkspaceEntries(folder.path, posix.dirname(path), {
      recursive: false,
      limit: 1000,
      signal,
    });
    return entries.some((e) => e.kind === "file" && e.path === path) ? path : undefined;
  };
  const local = (uri: FileUri) => {
    if (uri.scheme !== "file") return undefined;
    for (const folder of folders) {
      if (isWithinWorkspace(folder.path, uri.fsPath)) {
        return { folder, path: relative(folder.path, uri.fsPath).split(sep).join("/") };
      }
    }
    return undefined;
  };
  const prompt = task.slice(0, 32_000);
  const mentions = prompt.matchAll(/(?:^|\s)@(file|folder):(?:"([^"\n]+)"|([^\s"]+))/gu);
  let count = 0;
  for (const [, kind, quoted, plain] of mentions) {
    if (++count > 12) break;
    await safe(async () => {
      const selected = target(quoted ?? plain);
      if (!selected) return;
      if (kind === "folder") {
        await listing(selected.folder, selected.path, "Requested folder");
      } else {
        const visible = await visibleFile(selected.folder, selected.path);
        if (!visible) return;
        const { text } = await readWorkspaceText(selected.folder.path, visible, {
          signal,
          maxBytes: 64 * 1024,
        });
        append(`File ${JSON.stringify(shown(selected.folder, visible))}:\n${text.slice(0, 6000)}`);
      }
    });
  }
  const editor = getEditor();
  if (/(?:^|\s)@problems\b/u.test(prompt)) {
    let checked = 0;
    for (const [uri, diagnostics] of editor.problems()) {
      if (++checked > 40 || output.length === maxContext) break;
      await safe(async () => {
        const found = local(uri);
        const path = found && (await visibleFile(found.folder, found.path));
        if (!found || !path) return;
        for (const d of diagnostics.slice(0, 5)) {
          // Diagnostics may quote arbitrary external file paths. Suppress such
          // messages rather than trying to parse every compiler's path format.
          const message = /[\\/]/u.test(d.message)
            ? "[message contains a path]"
            : d.message.slice(0, 300);
          append(
            `Problem ${JSON.stringify(shown(found.folder, path))}:${d.range.start.line + 1}: ${message}`,
          );
        }
      });
    }
  }
  let checked = 0;
  const open = new Set<string>();
  for (const uri of editor.tabs()) {
    if (++checked > 40 || output.length === maxContext) break;
    await safe(async () => {
      const found = local(uri);
      if (!found) return;
      const key = shown(found.folder, found.path);
      const path = !open.has(key) && (await visibleFile(found.folder, found.path));
      if (path) open.add(key);
    });
  }
  if (open.size) append(`Open tabs:\n${Array.from(open, (p) => JSON.stringify(p)).join("\n")}`);
  for (const folder of folders) {
    await safe(() => listing(folder, ".", "Workspace tree"));
  }
  signal.throwIfAborted();
  return output;
}
