import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname, isAbsolute, join, resolve } from "node:path";

export type McpServerConfig =
  | { transport: "stdio"; command: string; args: string[] }
  | { transport: "http" | "sse"; url: string };

const MAX_BYTES = 64 * 1024;
const invalid = () => new Error("Invalid mcp_settings.json.");
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, ...expected: string[]) =>
  Object.keys(v).length === expected.length && expected.every((k) => Object.hasOwn(v, k));
const literal = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length <= 4096 &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(v);

function parseServer(v: unknown): McpServerConfig {
  if (!object(v)) throw invalid();
  if (
    v.transport === "stdio" &&
    keys(v, "transport", "command", "args") &&
    literal(v.command) &&
    isAbsolute(v.command) &&
    (process.platform !== "win32" ||
      (/^[a-z]:[/\\]/i.test(v.command) && /\.exe$/i.test(v.command))) &&
    Array.isArray(v.args) &&
    v.args.length <= 64 &&
    v.args.every(literal)
  ) {
    return { transport: "stdio", command: v.command, args: v.args };
  }
  if (
    (v.transport !== "sse" && v.transport !== "http") ||
    !keys(v, "transport", "url") ||
    !literal(v.url) ||
    !/^https?:\/\/[^/?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(v.url) ||
    v.url.split("/")[2].includes("@")
  ) {
    throw invalid();
  }
  let url: URL;
  try {
    url = new URL(v.url);
  } catch {
    throw invalid();
  }
  const loopback =
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    (isIP(url.hostname) === 4 && url.hostname.startsWith("127."));
  if (url.protocol !== "https:" && !loopback) throw invalid();
  return { transport: v.transport, url: v.url };
}

function parse(text: string): ReadonlyMap<string, McpServerConfig> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!object(v) || !keys(v, "mcpServers") || !object(v.mcpServers)) throw invalid();
  const entries = Object.entries(v.mcpServers);
  if (entries.length > 32) throw invalid();
  const servers = new Map<string, McpServerConfig>();
  for (const [id, server] of entries) {
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) ||
      id in Object.prototype ||
      id === "prototype"
    )
      throw invalid();
    servers.set(id, parseServer(server));
  }
  return servers;
}

// Inspect each component before creating a missing directory. Don't follow a
// link (including a dangling link) into another storage location.
async function directory(path: string, create: boolean): Promise<Stats> {
  const parent = dirname(path);
  if (parent !== path) await directory(parent, create);
  let stat;
  try {
    stat = await lstat(path);
  } catch (e) {
    if (!create || code(e) !== "ENOENT") throw e;
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (e) {
      if (code(e) !== "EEXIST") throw e;
    }
    stat = await lstat(path);
  }
  if (!stat.isDirectory()) throw new Error("Unsafe MCP storage directory.");
  return stat;
}

// Windows uses ACLs rather than Unix uid and mode bits.
function safePermissions(stat: Stats): boolean {
  return (
    process.platform === "win32" ||
    (typeof process.getuid === "function" &&
      stat.uid === process.getuid() &&
      (stat.mode & 0o022) === 0)
  );
}

async function filePath(storage: string, create: boolean) {
  if (!isAbsolute(storage)) throw new Error("Expected absolute MCP storage path.");
  const path = resolve(storage);
  if (!safePermissions(await directory(path, create)))
    throw new Error("Unsafe MCP storage directory.");
  return join(path, "mcp_settings.json");
}

async function existing(path: string) {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || !safePermissions(before))
    throw new Error("Unsafe MCP settings file.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const after = await file.stat();
    if (
      !after.isFile() ||
      !safePermissions(after) ||
      after.nlink !== 1 ||
      after.dev !== before.dev ||
      after.ino !== before.ino
    )
      throw new Error("Unsafe MCP settings file.");
    return file;
  } catch (e) {
    await file.close();
    throw e;
  }
}

export async function loadMcpConfig(
  storage: string,
): Promise<ReadonlyMap<string, McpServerConfig>> {
  let file;
  try {
    file = await existing(await filePath(storage, false));
  } catch (e) {
    if (code(e) === "ENOENT") return new Map();
    throw e;
  }
  try {
    const bytes = new Uint8Array(MAX_BYTES + 1);
    let used = 0;
    while (used <= MAX_BYTES) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, null);
      if (!bytesRead)
        return parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used)));
      used += bytesRead;
    }
    throw invalid();
  } finally {
    await file.close();
  }
}

export async function ensureMcpConfig(storage: string): Promise<string> {
  const path = await filePath(storage, true);
  let file;
  try {
    file = await open(path, "wx", 0o600);
  } catch (e) {
    if (code(e) !== "EEXIST") throw e;
    // Users must be able to open and repair invalid JSON.
    await (await existing(path)).close();
    return path;
  }
  try {
    await file.writeFile('{\n  "mcpServers": {}\n}\n');
  } finally {
    await file.close();
  }
  return path;
}
