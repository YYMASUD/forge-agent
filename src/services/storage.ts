import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isWithinWorkspace } from "../agent/tools/workspacePath";

// globalStorage may not have been created yet. Resolve existing ancestors,
// failing closed on dangling symlinks rather than treating them as absent.
async function destination(path: string): Promise<string> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || path === dirname(path)) throw error;
    return join(await destination(dirname(path)), basename(path));
  }
  return realpath(path);
}

/** Never run tools in Forge's private data, or persist data under a checkout. */
export async function assertSeparateStorage(root: string, storage: string): Promise<string> {
  if (!isAbsolute(storage) || !isAbsolute(root)) throw new Error("Expected local storage paths.");
  const [folder, privateData] = await Promise.all([realpath(root), destination(storage)]);
  if (isWithinWorkspace(folder, privateData) || isWithinWorkspace(privateData, folder)) {
    throw new Error("The workspace overlaps Forge's private extension storage.");
  }
  return folder;
}
