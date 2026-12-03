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

async function verifyOriginal(edit: EditPreview, context: ToolContext): Promise<WorkspacePath> {
  context.signal.throwIfAborted();
  const target = await resolveWorkspacePath(context.workspaceRoot, edit.path, {
    allowMissing: true,
  });
  const current = target.exists
    ? (await readWorkspaceText(context.workspaceRoot, target.relative, { signal: context.signal }))
        .text
    : null;
  if (current !== edit.original) {
    throw new Error("The file changed after Forge prepared the edit. Review a new proposal.");
  }
  return target;
}

async function ensureParents(path: string, context: ToolContext): Promise<string> {
  const segments = path.split("/").slice(0, -1);
  for (const [index] of segments.entries()) {
    const relative = segments.slice(0, index + 1).join("/");
    context.signal.throwIfAborted();
    const dir = await resolveWorkspacePath(context.workspaceRoot, relative, { allowMissing: true });
    if (!dir.exists) {
      try {
        await mkdir(dir.absolute);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
    const checked = await resolveWorkspacePath(context.workspaceRoot, relative);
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
  const proposal = Object.freeze({ ...edit });
  return {
    preview: `${proposal.original === null ? "Create" : "Edit"} ${proposal.path} (${bytes} bytes)`,
    edit: proposal,
    async run() {
      const target = await verifyOriginal(proposal, context);
      const didCommit = await context.beforeEdit?.(proposal, context.signal);
      context.signal.throwIfAborted();
      const parentPath = await ensureParents(target.relative, context);
      const checked = await verifyOriginal(proposal, context);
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
        const latest = await verifyOriginal(proposal, context);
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
        const parent = await resolveWorkspacePath(context.workspaceRoot, parentPath, {
          allowRoot: true,
        }).catch(() => undefined);
        if (parent?.absolute === directory) {
          await unlink(scratch).catch(() => undefined);
        }
      }
    },
  };
}
