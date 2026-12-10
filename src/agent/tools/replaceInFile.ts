import { prepareEdit } from "./edit";
import { editFolder, resolveToolTarget } from "./roots";
import type { ToolPreparer } from "./types";
import { readWorkspaceText } from "./workspacePath";

const searchMarker = "<<<<<<< SEARCH";
const separator = "=======";
const replaceMarker = ">>>>>>> REPLACE";

interface Block {
  search: string[];
  replacement: string[];
}

function parseBlocks(diff: string): Block[] {
  const lines = diff.split(/\r?\n/);
  const blocks: Block[] = [];
  let cursor = 0;

  const readSection = (end: string): string[] => {
    const start = cursor;
    while (cursor < lines.length) {
      const line = lines[cursor++];
      if (line === end) {
        return lines.slice(start, cursor - 1);
      }
      if (line === searchMarker || line === separator || line === replaceMarker) {
        break;
      }
    }
    throw new Error(`SEARCH/REPLACE block ${blocks.length + 1} is missing ${end}.`);
  };

  while (cursor < lines.length) {
    const line = lines[cursor++];
    if (line.trim() === "") {
      continue;
    }
    if (line !== searchMarker) {
      throw new Error(`Expected ${searchMarker} at the start of block ${blocks.length + 1}.`);
    }
    const search = readSection(separator);
    if (search.length === 0) {
      throw new Error(`SEARCH block ${blocks.length + 1} must not be empty.`);
    }
    blocks.push({ search, replacement: readSection(replaceMarker) });
  }
  if (blocks.length === 0) {
    throw new Error("replace_in_file requires at least one SEARCH/REPLACE block.");
  }
  return blocks;
}

/** Match exact whole lines in the original text, without normalizing the untouched bytes. */
export function applySearchReplace(text: string, diff: string): string {
  const blocks = parseBlocks(diff);
  const crlfOffsets: number[] = [];
  const normalized = text.replace(/\r\n/g, (_eol, offset: number) => {
    crlfOffsets.push(offset - crlfOffsets.length);
    return "\n";
  });
  // Pad the first and unterminated last lines so the search always checks both boundaries.
  const haystack = `\n${normalized}${normalized && !normalized.endsWith("\n") ? "\n" : ""}`;

  const originalOffset = (offset: number): number => {
    let low = 0;
    let high = crlfOffsets.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (crlfOffsets[mid] < offset) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return offset + low;
  };
  const lineEndingAt = (lf: number): string => (text[lf - 1] === "\r" ? "\r\n" : "\n");

  const edits = blocks.map(({ search, replacement }, index) => {
    const needle = `\n${search.join("\n")}\n`;
    const match = haystack.indexOf(needle);
    if (match === -1) {
      throw new Error(`SEARCH block ${index + 1} was not found in the file.`);
    }
    if (haystack.indexOf(needle, match + 1) !== -1) {
      throw new Error(`SEARCH block ${index + 1} is ambiguous: it matches more than once.`);
    }

    const start = originalOffset(match);
    const end = originalOffset(Math.min(match + needle.length - 1, normalized.length));
    const firstLf = text.indexOf("\n", start);
    const eol = lineEndingAt(firstLf === -1 ? text.lastIndexOf("\n") : firstLf);
    const finalEol = text[end - 1] === "\n" ? lineEndingAt(end - 1) : "";
    // No replacement lines deletes the matched line(s); an explicit blank line is different.
    const proposed = replacement.length ? replacement.join(eol) + finalEol : "";
    return { start, end, proposed, block: index + 1 };
  });
  edits.sort((a, b) => a.start - b.start);

  const result: string[] = [];
  let cursor = 0;
  for (const { start, end, proposed, block } of edits) {
    if (start < cursor) {
      throw new Error(`SEARCH block ${block} overlaps another block.`);
    }
    result.push(text.slice(cursor, start), proposed);
    cursor = end;
  }
  result.push(text.slice(cursor));
  return result.join("");
}

export const prepareReplaceInFile: ToolPreparer = async (params, context) => {
  const { path, diff } = params;
  if (typeof path !== "string" || path.trim() === "") {
    throw new Error("replace_in_file requires a path.");
  }
  if (typeof diff !== "string" || diff.trim() === "") {
    throw new Error("replace_in_file requires a diff.");
  }

  const { signal } = context;
  signal.throwIfAborted();
  const { folder, target } = await resolveToolTarget(context, path);
  const { text } = await readWorkspaceText(folder.path, target.relative, { signal });
  const proposed = applySearchReplace(text, diff);
  signal.throwIfAborted();
  return prepareEdit(
    {
      path: target.relative,
      root: folder.path,
      folder: editFolder(context, folder),
      original: text,
      proposed,
    },
    context,
  );
};
