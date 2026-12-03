import type { ToolCall } from "../shared/types";

const maxResponseChars = 256 * 1024;
const maxParams = 64;
const invalidXmlChar = /[^\t\r\n\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
// Reserve raw '<' adjacent to markup; allow ordinary spaced comparisons and '<='.
const markupStart = /<[^ \t\r\n=]/;
const spacedTag = /<\s+(\/?)([A-Za-z_][A-Za-z0-9_.-]{0,127})(?=[\s/>])([^<>]*)>/g;
const entities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

export class ToolResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolResponseError";
  }
}

export interface ParsedToolResponse {
  prose: string;
  tool?: ToolCall;
}

function decodeText(text: string): string {
  if (text.includes("]]>")) {
    throw new ToolResponseError("Unexpected CDATA terminator in a tool parameter.");
  }
  return text.replace(/&(?:([^&;]*);)?/g, (_match, reference: string | undefined) => {
    const entity = reference === undefined ? undefined : entities.get(reference);
    if (entity !== undefined) {
      return entity;
    }

    const numeric = reference?.match(/^#(?:(\d+)|x([0-9a-fA-F]+))$/);
    if (numeric) {
      const code = numeric[1] === undefined ? Number.parseInt(numeric[2], 16) : Number(numeric[1]);
      if (code <= 0x10ffff) {
        const char = String.fromCodePoint(code);
        if (!invalidXmlChar.test(char)) {
          return char;
        }
      }
    }
    throw new ToolResponseError("A tool parameter contains an invalid XML entity.");
  });
}

function parseTool(xml: string, isKnownTool: (name: string) => boolean): ToolCall {
  if (invalidXmlChar.test(xml)) {
    throw new ToolResponseError("The tool call contains invalid XML characters.");
  }

  const tagPattern = /<(\/?)([A-Za-z_][A-Za-z0-9_.-]{0,127})[ \t\r\n]*(\/?)>/y;
  const whitespace = /[ \t\r\n]*/y;
  const cdataOpen = "<![CDATA[";
  const cdataClose = "]]>";
  let pos = 0;

  function skipWhitespace(): void {
    whitespace.lastIndex = pos;
    whitespace.exec(xml);
    pos = whitespace.lastIndex;
  }

  function readTag(): { name: string; closing: boolean; empty: boolean } {
    tagPattern.lastIndex = pos;
    const tag = tagPattern.exec(xml);
    if (!tag || (tag[1] && tag[3])) {
      throw new ToolResponseError("The tool call contains an incomplete or invalid XML tag.");
    }
    pos = tagPattern.lastIndex;
    return { name: tag[2], closing: tag[1] === "/", empty: tag[3] === "/" };
  }

  function readValue(name: string): string {
    const parts: string[] = [];
    for (;;) {
      const next = xml.indexOf("<", pos);
      if (next === -1) {
        throw new ToolResponseError("A tool parameter is missing its closing tag.");
      }
      parts.push(decodeText(xml.slice(pos, next)));
      pos = next;
      if (!xml.startsWith(cdataOpen, pos)) {
        const end = readTag();
        if (!end.closing || end.name !== name) {
          throw new ToolResponseError("Tool parameters must contain text or CDATA, not XML tags.");
        }
        return parts.join("");
      }

      const start = pos + cdataOpen.length;
      const end = xml.indexOf(cdataClose, start);
      if (end === -1) {
        throw new ToolResponseError("A tool parameter contains an unterminated CDATA section.");
      }
      parts.push(xml.slice(start, end));
      pos = end + cdataClose.length;
    }
  }

  const root = readTag();
  if (root.closing) {
    throw new ToolResponseError("Expected an opening tool tag.");
  }
  if (!isKnownTool(root.name)) {
    throw new ToolResponseError("The model requested an unknown tool.");
  }
  const params = new Map<string, string>();
  if (!root.empty) {
    for (;;) {
      skipWhitespace();
      const param = readTag();
      if (param.closing) {
        if (param.name !== root.name) {
          throw new ToolResponseError("The tool call has a mismatched closing tag.");
        }
        break;
      }
      if (params.has(param.name) || params.size >= maxParams) {
        throw new ToolResponseError("A tool call has duplicate or too many parameters.");
      }
      params.set(param.name, param.empty ? "" : readValue(param.name));
    }
  }
  skipWhitespace();
  if (pos !== xml.length) {
    throw new ToolResponseError("Only one tool call is allowed, with no text or markup after it.");
  }
  return { name: root.name, params: Object.fromEntries(params) };
}

function hasOpenCodeFence(prose: string): boolean {
  let open: string | undefined;
  for (const [, fence, rest] of prose.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    if (open === undefined) {
      open = fence;
    } else if (open[0] === fence[0] && fence.length >= open.length && rest.trim() === "") {
      open = undefined;
    }
  }
  return open !== undefined;
}

/**
 * Streams prose without exposing potential tool markup. The grammar reserves
 * XML-looking markup for a single terminal call; tags are not Markdown examples.
 * Only finish() can yield a tool, after validating the entire response.
 */
export class ToolResponseParser {
  private readonly chunks: string[] = [];
  private length = 0;
  private heldAngle = false;
  private toolStart: number | undefined;
  private overflowed = false;
  private finished = false;

  constructor(private readonly isKnownTool: (name: string) => boolean) {}

  push(chunk: string): string {
    if (this.finished) {
      throw new ToolResponseError("The model response was already finalized.");
    }
    if (this.overflowed || this.length + chunk.length > maxResponseChars) {
      this.overflowed = true;
      throw new ToolResponseError("The model response exceeded the size limit.");
    }
    if (!chunk) {
      return "";
    }

    const start = this.length - Number(this.heldAngle);
    this.chunks.push(chunk);
    this.length += chunk.length;
    if (this.toolStart !== undefined) {
      return "";
    }

    // Keep a terminal '<' off the screen until the next chunk disambiguates it.
    const available = this.heldAngle ? `<${chunk}` : chunk;
    this.heldAngle = false;
    const marker = markupStart.exec(available);
    if (marker) {
      this.toolStart = start + marker.index;
      return available.slice(0, marker.index);
    }
    this.heldAngle = available.endsWith("<");
    return this.heldAngle ? available.slice(0, -1) : available;
  }

  /** An optional final provider response must agree with every streamed character. */
  finish(finalText?: string): ParsedToolResponse {
    if (this.finished) {
      throw new ToolResponseError("The model response was already finalized.");
    }
    const streamed = this.chunks.join("");
    try {
      if (finalText !== undefined && !finalText.startsWith(streamed)) {
        throw new ToolResponseError("The model's final response did not match its stream.");
      }
      this.push(finalText?.slice(this.length) ?? "");
    } finally {
      this.finished = true;
    }

    const text = finalText ?? streamed;
    const start = this.toolStart ?? (this.heldAngle ? text.length - 1 : undefined);
    const prose = start === undefined ? text : text.slice(0, start);
    for (const [, closing, name, rest] of prose.matchAll(spacedTag)) {
      // `x < y and z > w` is prose, not a malformed tool request.
      const tail = rest.trim();
      if (
        closing ||
        tail === "" ||
        tail.endsWith("/") ||
        /^[\w:.-]+\s*=/.test(tail) ||
        this.isKnownTool(name)
      ) {
        throw new ToolResponseError("Unexpected whitespace after '<' in tool markup.");
      }
    }
    if (start === undefined) {
      return { prose };
    }
    if (prose.endsWith("`") || hasOpenCodeFence(prose)) {
      throw new ToolResponseError("A tool call must not be inside a Markdown code span or fence.");
    }
    return { prose, tool: parseTool(text.slice(start), this.isKnownTool) };
  }
}

export function parseToolResponse(
  text: string,
  isKnownTool: (name: string) => boolean,
): ParsedToolResponse {
  return new ToolResponseParser(isKnownTool).finish(text);
}
