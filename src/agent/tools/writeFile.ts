import { prepareEdit } from "./edit";
import type { ToolPreparer } from "./types";
import { readWorkspaceText, resolveWorkspacePath } from "./workspacePath";

export const prepareWriteFile: ToolPreparer = async (params, context) => {
  const { path, content } = params;
  if (typeof path !== "string" || path.trim() === "") {
    throw new Error("write_to_file requires a path.");
  }
  if (typeof content !== "string") {
    throw new Error("write_to_file requires content.");
  }

  const { workspaceRoot, signal } = context;
  signal.throwIfAborted();
  const { relative, exists } = await resolveWorkspacePath(workspaceRoot, path, {
    allowMissing: true,
  });
  const original = exists
    ? (await readWorkspaceText(workspaceRoot, relative, { signal })).text
    : null;
  signal.throwIfAborted();

  return prepareEdit({ path: relative, original, proposed: content }, context);
};
