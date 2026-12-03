import { posix, relative, sep } from "node:path";
import type * as vscode from "vscode";
import { listWorkspaceEntries } from "../agent/tools/listFiles";
import {
  isWithinWorkspace,
  readWorkspaceText,
  resolveWorkspacePath,
} from "../agent/tools/workspacePath";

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
  root: string,
  task: string,
  signal: AbortSignal,
  autoRead: boolean,
  getEditor: () => EditorContext = editorContext,
): Promise<string> {
  signal.throwIfAborted();
  if (!autoRead) return "";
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
  const listing = async (path: string, label: string) => {
    const { entries, truncated } = await listWorkspaceEntries(root, path, {
      recursive: true,
      limit: 100,
      signal,
    });
    if (entries.length) {
      append(
        `${label}:\n${entries
          .map((e) => JSON.stringify(e.path + (e.kind === "directory" ? "/" : "")))
          .join("\n")
          .slice(0, 4000)}${truncated ? "\n…" : ""}`,
      );
    }
  };
  // readWorkspaceText rejects links and protected names. Listing the parent also
  // applies inherited ignore rules (including negations) to explicit references.
  const visibleFile = async (input: string) => {
    const { relative: path } = await resolveWorkspacePath(root, input);
    const { entries } = await listWorkspaceEntries(root, posix.dirname(path), {
      recursive: false,
      limit: 1000,
      signal,
    });
    return entries.some((e) => e.kind === "file" && e.path === path) ? path : undefined;
  };
  const local = (uri: FileUri) =>
    uri.scheme === "file" && isWithinWorkspace(root, uri.fsPath)
      ? relative(root, uri.fsPath).split(sep).join("/")
      : undefined;
  const prompt = task.slice(0, 32_000);
  const mentions = prompt.matchAll(/(?:^|\s)@(file|folder):(?:"([^"\n]+)"|([^\s"]+))/gu);
  let count = 0;
  for (const [, kind, quoted, plain] of mentions) {
    if (++count > 12) break;
    await safe(async () => {
      const path = quoted ?? plain;
      if (kind === "folder") {
        await listing(path, "Requested folder");
      } else {
        const visible = await visibleFile(path);
        if (!visible) return;
        const { text } = await readWorkspaceText(root, visible, { signal, maxBytes: 64 * 1024 });
        append(`File ${JSON.stringify(visible)}:\n${text.slice(0, 6000)}`);
      }
    });
  }
  const editor = getEditor();
  if (/(?:^|\s)@problems\b/u.test(prompt)) {
    let checked = 0;
    for (const [uri, diagnostics] of editor.problems()) {
      if (++checked > 40 || output.length === maxContext) break;
      await safe(async () => {
        const input = local(uri);
        const path = input && (await visibleFile(input));
        if (!path) return;
        for (const d of diagnostics.slice(0, 5)) {
          // Diagnostics may quote arbitrary external file paths. Suppress such
          // messages rather than trying to parse every compiler's path format.
          const message = /[\\/]/u.test(d.message)
            ? "[message contains a path]"
            : d.message.slice(0, 300);
          append(`Problem ${JSON.stringify(path)}:${d.range.start.line + 1}: ${message}`);
        }
      });
    }
  }
  let checked = 0;
  const open = new Set<string>();
  for (const uri of editor.tabs()) {
    if (++checked > 40 || output.length === maxContext) break;
    await safe(async () => {
      const input = local(uri);
      const path = input && !open.has(input) && (await visibleFile(input));
      if (path) open.add(path);
    });
  }
  if (open.size) append(`Open tabs:\n${Array.from(open, (p) => JSON.stringify(p)).join("\n")}`);
  await safe(() => listing(".", "Workspace tree"));
  signal.throwIfAborted();
  return output;
}
