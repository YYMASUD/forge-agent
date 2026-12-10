import { lstat, opendir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import ignore from "ignore";
import { displayPath, resolveToolTarget, toolFolders } from "./roots";
import type { ToolPreparer } from "./types";
import {
  isProtectedWorkspacePath,
  readWorkspaceText,
  resolveWorkspacePath,
  type WorkspacePath,
} from "./workspacePath";

type WorkspaceEntry = { path: string; kind: "file" | "directory" };

const maxDepth = 32;
const maxScannedEntries = 20_000;
const maxIgnoreBytes = 64 * 1024;
const maxToolEntries = 200;

function childPath(directory: string, name: string): string {
  return directory === "." ? name : `${directory}/${name}`;
}

function isDefaultExclusion(name: string): boolean {
  return [".git", "node_modules"].includes(name.toLowerCase());
}

function createMatcher(): ignore.Ignore {
  return ignore({ ignorecase: process.platform === "win32" });
}

// Rebase nested rules so a single matcher can apply negations in order and
// still prune directories that were never re-included.
function rebaseRules(text: string, directory: string): string[] {
  const base = directory.replace(/[\\*?[\]]/gu, "\\$&");
  return text
    .replace(/^\uFEFF/u, "")
    .replace(/\r$/u, "")
    .split(/\r?\n/u)
    .flatMap((line) => {
      if (line.startsWith("#")) {
        return [];
      }
      const negation = line.startsWith("!") ? "!" : "";
      const pattern = line.slice(negation.length);
      const trimmed = pattern.replace(/ +$/u, "");
      if (!trimmed || trimmed === "/") {
        return [];
      }
      const scoped = pattern.startsWith("/")
        ? pattern.slice(1)
        : trimmed.slice(0, -1).includes("/")
          ? pattern
          : `**/${pattern}`;
      return [`${negation}/${base}/${scoped}`];
    });
}

async function loadIgnoreRules(
  root: string,
  directory: WorkspacePath,
  inherited: ignore.Ignore,
  signal: AbortSignal,
): Promise<ignore.Ignore> {
  signal.throwIfAborted();
  try {
    if (!(await lstat(join(directory.absolute, ".gitignore"))).isFile()) {
      return inherited;
    }
  } catch (error) {
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return inherited;
    }
    throw error;
  }
  const path = childPath(directory.relative, ".gitignore");
  const { text } = await readWorkspaceText(root, path, { signal, maxBytes: maxIgnoreBytes });
  signal.throwIfAborted();
  if (/(?![\t\n\v\f\r])\p{Cc}/u.test(text)) {
    throw new Error("Forge only reads UTF-8 text .gitignore files.");
  }
  return createMatcher()
    .add(inherited)
    .add(directory.relative === "." ? text : rebaseRules(text, directory.relative));
}

export async function listWorkspaceEntries(
  root: string,
  directory: string,
  options: { recursive: boolean; limit: number; signal: AbortSignal },
): Promise<{ entries: WorkspaceEntry[]; truncated: boolean }> {
  const { recursive, limit, signal } = options;
  signal.throwIfAborted();
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error("Invalid workspace listing limit.");
  }

  const entries: WorkspaceEntry[] = [];
  const workspace = await resolveWorkspacePath(root, ".", { allowRoot: true });
  const requested = await resolveWorkspacePath(root, directory, { allowRoot: true });
  // Use actual names on disk, including when Windows accepts an 8.3 alias.
  const canonical = relative(workspace.absolute, await realpath(requested.absolute));
  const path = canonical.split(sep).join("/") || ".";
  let target = requested;
  if (path !== requested.relative) {
    // Do not accept a redirect through an ancestor that became a symbolic link.
    await resolveWorkspacePath(root, requested.relative, { allowRoot: true });
    target = await resolveWorkspacePath(root, path, { allowRoot: true });
  }
  signal.throwIfAborted();
  const parts = target.relative === "." ? [] : target.relative.split("/");
  if (parts.some(isDefaultExclusion)) {
    return { entries, truncated: false };
  }
  if (parts.length > maxDepth) {
    throw new Error("The requested directory exceeds the workspace listing depth limit.");
  }

  let rules = createMatcher();
  let ancestor = workspace;
  for (const part of parts) {
    rules = await loadIgnoreRules(root, ancestor, rules, signal);
    signal.throwIfAborted();
    const child = childPath(ancestor.relative, part);
    if (isProtectedWorkspacePath(child) || rules.ignores(`${child}/`)) {
      return { entries, truncated: false };
    }
    if (child !== target.relative) {
      ancestor = await resolveWorkspacePath(root, child);
    }
  }

  let scanned = 0;
  let truncated = false;
  const walk = async (
    current: WorkspacePath,
    inherited: ignore.Ignore,
    depth: number,
  ): Promise<boolean> => {
    signal.throwIfAborted();
    const before = await lstat(current.absolute);
    if (!before.isDirectory()) {
      throw new Error("list_files requires a workspace directory.");
    }
    const matcher = await loadIgnoreRules(root, current, inherited, signal);
    signal.throwIfAborted();
    const dir = await opendir(current.absolute);
    try {
      // Check identity and ancestors again before consuming names from the handle.
      const verified = await resolveWorkspacePath(root, current.relative, { allowRoot: true });
      const after = await lstat(verified.absolute);
      if (
        !after.isDirectory() ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        current.absolute !== verified.absolute
      ) {
        throw new Error("The workspace directory changed while opening it.");
      }

      for (;;) {
        signal.throwIfAborted();
        const entry = await dir.read();
        signal.throwIfAborted();
        if (!entry) {
          return true;
        }
        if (++scanned > maxScannedEntries) {
          truncated = true;
          return false;
        }
        const isDirectory = entry.isDirectory();
        if (
          (!isDirectory && !entry.isFile()) ||
          entry.name.includes("\\") ||
          isDefaultExclusion(entry.name)
        ) {
          continue;
        }
        const path = childPath(current.relative, entry.name);
        if (isProtectedWorkspacePath(path) || matcher.ignores(isDirectory ? `${path}/` : path)) {
          continue;
        }
        if (entries.length === limit) {
          truncated = true;
          return false;
        }
        entries.push({ path, kind: isDirectory ? "directory" : "file" });
        if (recursive && isDirectory) {
          if (depth >= maxDepth) {
            truncated = true;
            continue;
          }
          try {
            const child = await resolveWorkspacePath(root, path);
            if (!(await walk(child, matcher, depth + 1))) {
              return false;
            }
          } catch {
            // An inaccessible or concurrently changed subtree is not safe to list.
            signal.throwIfAborted();
            truncated = true;
          }
        }
      }
    } finally {
      await dir.close();
    }
  };

  await walk(target, rules, parts.length);
  signal.throwIfAborted();
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { entries, truncated };
}

export const prepareListFiles: ToolPreparer = async (params, context) => {
  const path = params.path ?? ".";
  const recursive = params.recursive ?? "false";
  if (typeof path !== "string" || !path.trim()) {
    throw new Error("list_files requires a workspace directory path.");
  }
  if (recursive !== "true" && recursive !== "false") {
    throw new Error("list_files recursive must be true or false.");
  }
  const { signal } = context;
  const folders = toolFolders(context);
  const { folder, path: relative } = await resolveToolTarget(context, path, { allowRoot: true });
  return {
    preview: `${displayPath(folders, folder, relative)}${
      recursive === "true" ? " (recursive)" : ""
    }`,
    async run() {
      const { entries, truncated } = await listWorkspaceEntries(folder.path, relative, {
        recursive: recursive === "true",
        limit: maxToolEntries,
        signal,
      });
      const prefix = folders.length > 1 ? `${folder.name}/` : "";
      const lines = entries.map(({ path, kind }) => {
        const label = kind === "directory" ? `${prefix}${path}/` : `${prefix}${path}`;
        return /[\r\n]/u.test(label) ? JSON.stringify(label) : label;
      });
      if (truncated) {
        lines.push("[Listing truncated or incomplete.]");
      }
      return { ok: true, output: lines.join("\n") || "No matching entries." };
    },
  };
};
