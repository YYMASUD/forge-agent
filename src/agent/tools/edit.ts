import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EditPreview, PreparedTool, ToolContext } from "./types";
import {
  maxWorkspaceTextBytes,
  readWorkspaceText,
  resolveWorkspacePath,
  type WorkspacePath,
} from "./workspacePath";

async function verifyOriginal(
  edit: EditPreview,
  root: string,
  context: ToolContext,
): Promise<WorkspacePath> {
  context.signal.throwIfAborted();
  const target = await resolveWorkspacePath(root, edit.path, {
    allowMissing: true,
  });
  const current = target.exists
    ? (await readWorkspaceText(root, target.relative, { signal: context.signal })).text
    : null;
  if (current !== edit.original) {
    throw new Error("The file changed after Forge prepared the edit. Review a new proposal.");
  }
  return target;
}

async function ensureParents(path: string, root: string, context: ToolContext): Promise<string> {
  const segments = path.split("/").slice(0, -1);
  for (const [index] of segments.entries()) {
    const relative = segments.slice(0, index + 1).join("/");
    context.signal.throwIfAborted();
    const dir = await resolveWorkspacePath(root, relative, { allowMissing: true });
    if (!dir.exists) {
      try {
        await mkdir(dir.absolute);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
    const checked = await resolveWorkspacePath(root, relative);
    if (!(await lstat(checked.absolute)).isDirectory()) {
      throw new Error("A parent of the proposed path is not a workspace directory.");
    }
  }
  return segments.join("/") || ".";
}

export function prepareEdit(edit: EditPreview, context: ToolContext): PreparedTool {
  const bytes = Buffer.byteLength(edit.proposed);
  if (
    bytes > maxWorkspaceTextBytes ||
    edit.proposed.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(edit.proposed)
  ) {
    throw new Error(`Proposed edits must be UTF-8 text up to ${maxWorkspaceTextBytes} bytes.`);
  }
  const root = edit.root ?? context.workspaceRoot;
  const proposal = Object.freeze({ ...edit, root });
  const label = proposal.folder ? `${proposal.folder}/${proposal.path}` : proposal.path;
  return {
    preview: `${proposal.original === null ? "Create" : "Edit"} ${label} (${bytes} bytes)`,
    edit: proposal,
    async run() {
      const target = await verifyOriginal(proposal, root, context);
      const didCommit = await context.beforeEdit?.(proposal, context.signal);
      context.signal.throwIfAborted();
      const parentPath = await ensureParents(target.relative, root, context);
      const checked = await verifyOriginal(proposal, root, context);
      const mode = checked.exists ? (await lstat(checked.absolute)).mode & 0o777 : 0o666;
      const directory = dirname(checked.absolute);
      const scratch = join(directory, `.forge-edit-${randomUUID()}.tmp`);
      const file = await open(scratch, "wx", mode);
      try {
        try {
          await file.writeFile(proposal.proposed, "utf8");
        } finally {
          await file.close();
        }
        const latest = await verifyOriginal(proposal, root, context);
        if (latest.absolute !== checked.absolute) {
          throw new Error("The workspace destination changed during the edit.");
        }
        context.signal.throwIfAborted();
        if (latest.exists) {
          await rename(scratch, latest.absolute);
        } else {
          // For a new file, never replace a path created after verification.
          await link(scratch, latest.absolute);
        }
        didCommit?.();
        return { ok: true, output: `Saved ${latest.relative}.` };
      } finally {
        const parent = await resolveWorkspacePath(root, parentPath, {
          allowRoot: true,
        }).catch(() => undefined);
        if (parent?.absolute === directory) {
          await unlink(scratch).catch(() => undefined);
        }
      }
    },
  };
}
