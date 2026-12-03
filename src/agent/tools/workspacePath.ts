import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export const maxWorkspaceTextBytes = 512 * 1024;

export interface WorkspacePath {
  absolute: string;
  relative: string;
  exists: boolean;
}

const reservedName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const invalidCharacter = /[:*?"<>|\p{Cc}\p{Bidi_Control}\uD800-\uDFFF]/u;

export function isProtectedWorkspacePath(path: string): boolean {
  return path.split(/[\\/]+/).some((part) => {
    const name = part.toLowerCase();
    return (
      [
        ".git",
        ".ssh",
        ".aws",
        ".gnupg",
        ".git-credentials",
        ".netrc",
        "credentials.json",
        "prompt.txt",
        "id_rsa",
        "id_ed25519",
      ].includes(name) ||
      name.startsWith(".env") ||
      name.startsWith(".npmrc") ||
      name.startsWith(".forge-edit-") ||
      /\.(?:pem|key|p12|pfx)$/.test(name)
    );
  });
}

function pathParts(path: string, allowRoot: boolean): string[] {
  if (
    !path ||
    path.length > 1_024 ||
    /^[\\/]/.test(path) ||
    isAbsolute(path) ||
    invalidCharacter.test(path)
  ) {
    throw new Error("Use a relative path inside the workspace.");
  }
  const parts = path.split(/[\\/]+/).filter((part) => part && part !== ".");
  if (
    parts.length > 64 ||
    parts.some((part) => part === ".." || /[. ]$/.test(part) || reservedName.test(part)) ||
    (!allowRoot && parts.length === 0)
  ) {
    throw new Error("Use a valid path inside the workspace.");
  }
  if (isProtectedWorkspacePath(parts.join("/"))) {
    throw new Error("Forge does not access protected workspace paths.");
  }
  return parts;
}

export function isWithinWorkspace(root: string, candidate: string): boolean {
  const fromRoot = relative(root, candidate);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

export async function resolveWorkspacePath(
  workspaceRoot: string,
  path: string,
  options: { allowMissing?: boolean; allowRoot?: boolean } = {},
): Promise<WorkspacePath> {
  const parts = pathParts(path, options.allowRoot === true);
  if (!isAbsolute(workspaceRoot)) {
    throw new Error("Open a local workspace folder first.");
  }
  const root = await realpath(workspaceRoot);
  if (!(await lstat(root)).isDirectory()) {
    throw new Error("The workspace folder is unavailable.");
  }
  let absolute = root;
  let exists = true;
  for (const [index, part] of parts.entries()) {
    absolute = join(absolute, part);
    if (!exists) {
      continue;
    }
    let entry;
    try {
      entry = await lstat(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      if (!options.allowMissing) {
        throw new Error("The workspace path does not exist.", { cause: error });
      }
      exists = false;
      continue;
    }
    if (entry.isSymbolicLink()) {
      throw new Error("Forge does not follow workspace symbolic links or junctions.");
    }
    if (
      (!entry.isFile() && !entry.isDirectory()) ||
      (index < parts.length - 1 && !entry.isDirectory())
    ) {
      throw new Error("The workspace path is not a regular file or directory.");
    }
    const resolved = await realpath(absolute);
    if (!isWithinWorkspace(root, resolved)) {
      throw new Error("The resolved path is outside the workspace.");
    }
    if (isProtectedWorkspacePath(relative(root, resolved))) {
      throw new Error("Forge does not access protected workspace paths.");
    }
    absolute = resolved;
  }
  return { absolute, relative: relative(root, absolute).split(sep).join("/") || ".", exists };
}

export async function readWorkspaceText(
  workspaceRoot: string,
  path: string,
  options: { signal?: AbortSignal; maxBytes?: number } = {},
): Promise<{ absolute: string; relative: string; text: string }> {
  const maxBytes = Math.min(maxWorkspaceTextBytes, options.maxBytes ?? maxWorkspaceTextBytes);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error("Invalid workspace read limit.");
  }
  options.signal?.throwIfAborted();
  const target = await resolveWorkspacePath(workspaceRoot, path);
  if (!(await lstat(target.absolute)).isFile()) {
    throw new Error("The workspace path is not a regular file.");
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const file = await open(target.absolute, flags);
  try {
    const stat = await file.stat();
    const verified = await resolveWorkspacePath(workspaceRoot, target.relative);
    const current = await lstat(verified.absolute);
    if (
      !stat.isFile() ||
      !current.isFile() ||
      stat.dev !== current.dev ||
      stat.ino !== current.ino ||
      target.absolute !== verified.absolute
    ) {
      throw new Error("The workspace file changed while opening it.");
    }
    if (stat.size > maxBytes) {
      throw new Error(`The workspace file exceeds the ${maxBytes}-byte read limit.`);
    }
    const bytes = new Uint8Array(maxBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) {
        break;
      }
      offset += bytesRead;
    }
    if (offset > maxBytes) {
      throw new Error(`The workspace file exceeds the ${maxBytes}-byte read limit.`);
    }
    const content = bytes.subarray(0, offset);
    if (content.includes(0)) {
      throw new Error("Forge only reads UTF-8 text files.");
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
    } catch {
      throw new Error("Forge only reads UTF-8 text files.");
    }
    return { absolute: verified.absolute, relative: verified.relative, text };
  } finally {
    await file.close();
  }
}
