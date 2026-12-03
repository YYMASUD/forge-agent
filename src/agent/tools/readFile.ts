import type { ToolPreparer } from "./types";
import { readWorkspaceText } from "./workspacePath";

export const prepareReadFile: ToolPreparer = (params, context) => {
  const path = params.path;
  if (typeof path !== "string" || !path.trim()) {
    throw new Error("read_file requires a path.");
  }

  const { workspaceRoot, signal } = context;
  return {
    preview: path,
    async run() {
      const { text } = await readWorkspaceText(workspaceRoot, path, { signal });
      return { ok: true, output: text };
    },
  };
};
