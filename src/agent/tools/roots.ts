import type { WorkspaceFolder } from "../../shared/types";
import type { ToolContext } from "./types";
import { resolveWorkspacePath, type WorkspacePath } from "./workspacePath";

export const singleFolderName = "workspace";

/** The tool layer always sees at least one folder, even for the original single-root tests. */
export function toolFolders(context: ToolContext): WorkspaceFolder[] {
  return context.workspaceRoots?.length
    ? context.workspaceRoots
    : [{ name: singleFolderName, path: context.workspaceRoot }];
}

export function primaryFolder(context: ToolContext): WorkspaceFolder {
  return toolFolders(context)[0];
}

export function folderLabel(folders: WorkspaceFolder[], name: string): string {
  return folders.length > 1 ? `${name}/` : "";
}

/**
 * Multi-root addressing is explicit: `folder/relative/path`. A bare `.` selects the
 * primary folder so default arguments keep working. Ambiguous bare paths are rejected
 * rather than guessed, because a wrong guess could edit the wrong repository.
 */
export function splitTarget(
  input: string,
  folders: WorkspaceFolder[],
): { folder: WorkspaceFolder; path: string } {
  const value = input.trim();
  if (folders.length === 1) {
    return { folder: folders[0], path: value };
  }
  const primary = folders[0];
  if (value === "" || value === "." || value === "./") {
    return { folder: primary, path: "." };
  }
  for (const folder of folders) {
    if (value === folder.name) {
      return { folder, path: "." };
    }
    if (value.startsWith(`${folder.name}/`)) {
      const path = value.slice(folder.name.length + 1);
      return { folder, path: path || "." };
    }
  }
  throw new Error(
    `Use a folder-qualified path like "folder/path". Open folders: ${folders
      .map((folder) => folder.name)
      .join(", ")}.`,
  );
}

export interface ToolTarget {
  folder: WorkspaceFolder;
  /** Path relative to the selected folder. */
  path: string;
  target: WorkspacePath;
}

export async function resolveToolTarget(
  context: ToolContext,
  input: string,
  options: { allowMissing?: boolean; allowRoot?: boolean } = {},
): Promise<ToolTarget> {
  const folders = toolFolders(context);
  if (typeof input !== "string") {
    throw new Error("Use a workspace-relative path.");
  }
  const { folder, path } = splitTarget(input, folders);
  const target = await resolveWorkspacePath(folder.path, path || ".", options);
  return { folder, path: target.relative, target };
}

/** Display form used in previews, listings, and search results. */
export function displayPath(
  folders: WorkspaceFolder[],
  folder: WorkspaceFolder,
  path: string,
): string {
  return folders.length > 1 ? `${folder.name}/${path}` : path;
}

/** Edit previews only carry a folder label when the workspace is multi-root. */
export function editFolder(context: ToolContext, folder: WorkspaceFolder): string | undefined {
  return (context.workspaceRoots?.length ?? 0) > 1 ? folder.name : undefined;
}
