import { displayPath, resolveToolTarget, toolFolders } from "./roots";
import type { ToolPreparer } from "./types";
import { readWorkspaceText } from "./workspacePath";

export const prepareReadFile: ToolPreparer = async (params, context) => {
  const path = params.path;
  if (typeof path !== "string" || !path.trim()) {
    throw new Error("read_file requires a path.");
  }

  const { signal } = context;
  const { folder, path: relative } = await resolveToolTarget(context, path);
  return {
    preview: displayPath(toolFolders(context), folder, relative),
    async run() {
      const { text } = await readWorkspaceText(folder.path, relative, { signal });
      return { ok: true, output: text };
    },
  };
};
