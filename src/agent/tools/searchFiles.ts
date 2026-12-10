import { setImmediate as yieldToHost } from "node:timers/promises";
import { parentPort, Worker, workerData, type MessagePort } from "node:worker_threads";
import { listWorkspaceEntries } from "./listFiles";
import { resolveToolTarget, toolFolders } from "./roots";
import type { ToolPreparer } from "./types";
import { readWorkspaceText } from "./workspacePath";

const maxEntries = 4_096;
const maxFiles = 256;
const maxFileBytes = 256 * 1_024;
const maxMatches = 200;
const maxOutputBytes = 24 * 1_024;
const maxSnippetLength = 320;
const maxSearchMs = 8_000;
const workerStartupMs = 2_000;
const workerScanMs = 500;

interface ScanRequest {
  text: string;
  limit: number;
}

interface Match {
  line: number;
  snippet: string;
}

type WorkerReply =
  { kind: "ready" | "invalid" } | { kind: "scan"; matches: Match[]; more: boolean };

// The worker executes this module, not model-supplied code. Regexes and file text
// enter as data; a slow regex can be interrupted without blocking the host.
function serveSearch(port: MessagePort, source: string): void {
  let regex: RegExp;
  try {
    regex = new RegExp(source);
  } catch {
    port.postMessage({ kind: "invalid" } satisfies WorkerReply);
    return;
  }

  port.on("message", ({ text, limit }: ScanRequest) => {
    const lines = text.split(/\r\n?|\n/u);
    if (lines.at(-1) === "") {
      lines.pop();
    }
    const matches: Match[] = [];
    let more = false;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const match = regex.exec(line);
      if (!match) {
        continue;
      }
      if (matches.length === limit) {
        more = true;
        break;
      }
      const start = match.index < maxSnippetLength ? 0 : match.index - 40;
      const end = start + maxSnippetLength;
      const snippet = `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
      matches.push({ line: index + 1, snippet });
    }
    port.postMessage({ kind: "scan", matches, more } satisfies WorkerReply);
  });
  port.postMessage({ kind: "ready" } satisfies WorkerReply);
}

const data = workerData as { forgeSearchRegex?: string } | null | undefined;
if (parentPort && typeof data?.forgeSearchRegex === "string") {
  serveSearch(parentPort, data.forgeSearchRegex);
}

function startSearchWorker(source: string, signal: AbortSignal) {
  const worker = new Worker(__filename, {
    workerData: { forgeSearchRegex: source },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 32 },
  });
  let failure: Error | undefined;
  let rejectPending: ((reason: unknown) => void) | undefined;
  const fail = (error: Error): void => {
    failure ??= error;
    rejectPending?.(failure);
  };
  worker.on("error", fail);
  worker.on("exit", (code) => fail(new Error(`search_files worker exited (${code}).`)));

  const receive = (request?: ScanRequest): Promise<WorkerReply> =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted();
      if (failure) {
        throw failure;
      }

      const cleanup = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        worker.off("message", onMessage);
        rejectPending = undefined;
      };
      const onMessage = (reply: WorkerReply): void => {
        cleanup();
        resolve(reply);
      };
      const onError = (reason: unknown): void => {
        cleanup();
        reject(reason);
      };
      const onAbort = (): void => onError(signal.reason);
      const timer = setTimeout(
        () => onError(new Error("search_files regex worker timed out. Try a simpler regex.")),
        request ? workerScanMs : workerStartupMs,
      );
      rejectPending = onError;
      worker.once("message", onMessage);
      signal.addEventListener("abort", onAbort, { once: true });
      if (request) {
        try {
          worker.postMessage(request);
        } catch (error) {
          onError(error);
        }
      }
    });

  return { receive, terminate: () => worker.terminate() };
}

// Greedy wildcard matching with at most one restart point, rather than
// compiling globs to potentially exponential regular expressions.
function matchWildcard<T>(
  pattern: ArrayLike<T>,
  value: ArrayLike<T>,
  star: T,
  equal: (part: T, item: T) => boolean,
): boolean {
  let part = 0;
  let item = 0;
  let lastStar = -1;
  let consumed = 0;
  while (item < value.length) {
    if (pattern[part] === star) {
      lastStar = part++;
      consumed = item;
    } else if (part < pattern.length && equal(pattern[part], value[item])) {
      part++;
      item++;
    } else if (lastStar >= 0) {
      part = lastStar + 1;
      item = ++consumed;
    } else {
      return false;
    }
  }
  while (pattern[part] === star) {
    part++;
  }
  return part === pattern.length;
}

// * and ? match within a segment; ** matches zero or more path segments.
// A bare pattern matches any basename; a path glob is workspace-relative.
function makeFileFilter(glob: string): (path: string) => boolean {
  const pattern = glob.replaceAll("\\", "/").replace(/^\.\//u, "").split("/");
  const segmentMatches = (part: string, item: string): boolean =>
    matchWildcard(part, item, "*", (character, value) => character === "?" || character === value);
  return (path) => {
    const segments = path.split("/");
    return pattern.length === 1
      ? segmentMatches(pattern[0], segments[segments.length - 1])
      : matchWildcard(pattern, segments, "**", segmentMatches);
  };
}

async function search(
  workspaceRoot: string,
  directory: string,
  regex: string,
  filePattern: string | undefined,
  signal: AbortSignal,
  prefix = "",
) {
  const worker = startSearchWorker(regex, signal);
  try {
    if ((await worker.receive()).kind !== "ready") {
      throw new Error("search_files requires a valid JavaScript regex.");
    }

    const listing = await listWorkspaceEntries(workspaceRoot, directory, {
      recursive: true,
      limit: maxEntries,
      signal,
    });
    const includes = filePattern ? makeFileFilter(filePattern) : () => true;
    const lines: string[] = [];
    let bytes = 0;
    let files = 0;
    let skipped = 0;
    let truncated = listing.truncated;

    entries: for (const [index, entry] of listing.entries.entries()) {
      // A selective glob can skip the whole listing without awaiting any reads.
      if (index % 32 === 31) {
        await yieldToHost();
      }
      signal.throwIfAborted();
      if (entry.kind !== "file" || !includes(entry.path)) {
        continue;
      }
      if (files === maxFiles || lines.length === maxMatches) {
        truncated = true;
        break;
      }
      files++;

      let file: Awaited<ReturnType<typeof readWorkspaceText>>;
      try {
        file = await readWorkspaceText(workspaceRoot, entry.path, {
          signal,
          maxBytes: maxFileBytes,
        });
      } catch {
        signal.throwIfAborted();
        skipped++;
        continue;
      }
      if (/(?![\t\n\v\f\r])\p{Cc}/u.test(file.text)) {
        skipped++;
        continue;
      }

      const reply = await worker.receive({ text: file.text, limit: maxMatches - lines.length });
      if (reply.kind !== "scan") {
        throw new Error("search_files received an unexpected worker response.");
      }
      const path = `${prefix}${JSON.stringify(file.relative).slice(1, -1)}`;
      for (const match of reply.matches) {
        const line = `${path}:${match.line}: ${match.snippet}`;
        const size = Buffer.byteLength(line, "utf8") + 1;
        // Leave room for status lines even when the match budget is exhausted.
        if (bytes + size > maxOutputBytes - 512) {
          truncated = true;
          break entries;
        }
        lines.push(line);
        bytes += size;
      }
      if (reply.more) {
        truncated = true;
        break;
      }
    }

    signal.throwIfAborted();
    if (lines.length === 0) {
      lines.push("No matches found.");
    }
    if (skipped > 0) {
      lines.push(`Skipped ${skipped} unreadable, oversized, or binary file(s).`);
    }
    if (truncated) {
      lines.push("Search truncated. Narrow the path, file_pattern, or regex.");
    }
    return { ok: true, output: lines.join("\n") };
  } finally {
    await worker.terminate();
  }
}

export const prepareSearchFiles: ToolPreparer = (params, context) => {
  const { regex, file_pattern: filePattern } = params;
  const directory = params.path || ".";
  if (typeof regex !== "string" || regex.length === 0 || regex.length > 2_048) {
    throw new Error("search_files requires a regex of 1–2,048 characters.");
  }
  if (directory.length > 4_096 || (filePattern?.length ?? 0) > 256) {
    throw new Error("search_files path or file_pattern is too long.");
  }
  const { signal } = context;

  return {
    preview: `Search ${JSON.stringify(directory)} for ${JSON.stringify(regex)}${
      filePattern ? ` in ${JSON.stringify(filePattern)}` : ""
    }`,
    async run() {
      signal.throwIfAborted();
      const folders = toolFolders(context);
      const { folder, path: relative } = await resolveToolTarget(context, directory, {
        allowRoot: true,
      });
      const controller = new AbortController();
      const onAbort = (): void => controller.abort(signal.reason);
      const timer = setTimeout(
        () =>
          controller.abort(new Error("search_files timed out. Narrow the search path or regex.")),
        maxSearchMs,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const result = await search(
          folder.path,
          relative,
          regex,
          filePattern,
          controller.signal,
          folders.length > 1 ? `${folder.name}/` : "",
        );
        controller.signal.throwIfAborted();
        return result;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
};
