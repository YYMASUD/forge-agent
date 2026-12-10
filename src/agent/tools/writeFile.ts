import { prepareEdit } from "./edit";
import { editFolder, resolveToolTarget } from "./roots";
import type { ToolPreparer } from "./types";
import { readWorkspaceText } from "./workspacePath";

export const prepareWriteFile: ToolPreparer = async (params, context) => {
  const { path, content } = params;
  if (typeof path !== "string" || path.trim() === "") {
    throw new Error("write_to_file requires a path.");
  }
  if (typeof content !== "string") {
    throw new Error("write_to_file requires content.");
  }

  const { signal } = context;
  signal.throwIfAborted();
  const { folder, target } = await resolveToolTarget(context, path, {
    allowMissing: true,
  });
  const original = target.exists
    ? (await readWorkspaceText(folder.path, target.relative, { signal })).text
    : null;
  signal.throwIfAborted();

  return prepareEdit(
    {
      path: target.relative,
      root: folder.path,
      folder: editFolder(context, folder),
      original,
      proposed: content,
    },
    context,
  );
};
