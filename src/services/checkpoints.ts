import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, unlink } from "node:fs/promises";
import { devNull } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { prepareEdit } from "../agent/tools/edit";
import type { EditPreview } from "../agent/tools/types";
import {
  isWithinWorkspace,
  maxWorkspaceTextBytes,
  readWorkspaceText,
  resolveWorkspacePath,
} from "../agent/tools/workspacePath";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const objectId = /^[0-9a-f]{40}$/;
const maxRecordSize = 6 * maxWorkspaceTextBytes + 8192; // JSON can escape each control byte.

// Resolve missing storage paths through their nearest existing ancestor before creating anything.
async function canonicalDestination(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw error;
    return join(await canonicalDestination(dirname(path)), basename(path));
  }
}

// Git only sees a bare repository in extension storage. No worktree, index, inherited Git
// environment, templates, filters, signing program, or hooks are needed for these plumbing calls.
function git(cwd: string, args: string[], signal?: AbortSignal, input?: string): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_AUTHOR_NAME: "Forge",
    GIT_COMMITTER_NAME: "Forge",
    GIT_AUTHOR_EMAIL: "forge@localhost",
    GIT_COMMITTER_EMAIL: "forge@localhost",
  };
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      ["-c", `core.hooksPath=${devNull}`, "--git-dir=.", ...args],
      { cwd, env, signal, windowsHide: true, maxBuffer: maxRecordSize },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

interface RecordData {
  path: string;
  original: string | null;
  proposedHash: string;
}

export class Checkpoints {
  constructor(
    private readonly storagePath: string,
    private readonly root: string,
  ) {}

  private async location() {
    if (!isAbsolute(this.storagePath)) throw new Error("Checkpoint storage must be absolute.");
    const root = await realpath(this.root);
    const path = join(this.storagePath, "checkpoints", digest(root));
    const repo = await canonicalDestination(path);
    if (isWithinWorkspace(root, repo)) {
      throw new Error("Checkpoint storage must be outside the workspace.");
    }
    return { repo, root };
  }

  async snapshot(edit: EditPreview, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const { path, original, proposed } = edit;
    const { repo, root } = await this.location();
    const target = await resolveWorkspacePath(root, path, { allowMissing: true });
    const current = target.exists ? (await readWorkspaceText(root, path, { signal })).text : null;
    if (current !== original) throw new Error("The file changed before checkpoint creation.");
    const data: RecordData = { path: target.relative, original, proposedHash: digest(proposed) };
    await mkdir(repo, { recursive: true, mode: 0o700 });
    await git(repo, ["init", "--bare", "--template=", "--object-format=sha1"], signal);
    const blob = (
      await git(
        repo,
        ["hash-object", "-w", "--no-filters", "--stdin"],
        signal,
        JSON.stringify(data),
      )
    ).trim();
    const tree = (await git(repo, ["mktree"], signal, `100644 blob ${blob}\tedit.json\n`)).trim();
    const id = (
      await git(repo, ["commit-tree", tree, "--no-gpg-sign", "-m", "Approved Forge edit"], signal)
    ).trim();
    if (!objectId.test(id)) throw new Error("Invalid checkpoint ID from Git.");
    await git(repo, ["update-ref", `refs/checkpoints/${id}`, id], signal);
    return id;
  }

  private async load(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!objectId.test(id)) throw new Error("Invalid checkpoint ID.");
    const { repo, root } = await this.location();
    const ref = `refs/checkpoints/${id}`;
    if ((await git(repo, ["rev-parse", "--verify", ref], signal)).trim() !== id) {
      throw new Error("Invalid checkpoint reference.");
    }
    const data: RecordData = JSON.parse(
      await git(repo, ["cat-file", "blob", `${id}:edit.json`], signal),
    );
    if (
      !data ||
      typeof data.path !== "string" ||
      !(data.original === null || typeof data.original === "string") ||
      typeof data.proposedHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(data.proposedHash)
    )
      throw new Error("Invalid checkpoint data.");
    const target = await resolveWorkspacePath(root, data.path, { allowMissing: true });
    return { data, target, root };
  }

  async target(id: string): Promise<string> {
    return (await this.load(id)).target.relative;
  }

  async restore(id: string, signal: AbortSignal): Promise<void> {
    const { data, target, root } = await this.load(id, signal);
    const current = await readWorkspaceText(root, target.relative, { signal });
    if (digest(current.text) !== data.proposedHash) {
      throw new Error("The checkpoint target changed; refusing to overwrite it.");
    }
    if (data.original !== null) {
      await prepareEdit(
        { path: target.relative, original: current.text, proposed: data.original },
        { workspaceRoot: root, commandTimeoutSeconds: 1, signal },
      ).run();
    } else {
      const stat = await lstat(current.absolute);
      const latest = await readWorkspaceText(root, target.relative, { signal });
      const verified = await lstat(latest.absolute);
      if (
        latest.text !== current.text ||
        stat.dev !== verified.dev ||
        stat.ino !== verified.ino ||
        stat.ctimeMs !== verified.ctimeMs
      ) {
        throw new Error("The checkpoint target changed during restore.");
      }
      signal.throwIfAborted();
      await unlink(latest.absolute);
    }
  }
}
