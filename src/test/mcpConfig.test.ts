import assert from "node:assert/strict";
import {
  chmod,
  chown,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureMcpConfig, loadMcpConfig } from "../mcp/config";

async function fixture(t: { after(cleanup: () => Promise<void>): void }) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "forge-mcp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, storage: join(root, "global") };
}

test("missing settings are inert; ensure creates private settings once", async (t) => {
  const { storage } = await fixture(t);
  assert.equal((await loadMcpConfig(storage)).size, 0);
  await assert.rejects(lstat(storage), { code: "ENOENT" });
  const path = await ensureMcpConfig(storage);
  assert.equal(path, join(storage, "mcp_settings.json"));
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { mcpServers: {} });
  if (process.platform !== "win32") assert.equal((await lstat(path)).mode & 0o777, 0o600);
  await writeFile(path, "{broken");
  assert.equal(await ensureMcpConfig(storage), path);
  assert.equal(await readFile(path, "utf8"), "{broken");
  await assert.rejects(loadMcpConfig(storage));
});

test("valid transports preserve literal arguments", async (t) => {
  const { storage } = await fixture(t);
  const servers = {
    local: { transport: "stdio", command: process.execPath, args: ["a b", "$HOME", "*.js", ""] },
    remote: { transport: "http", url: "https://example.org/mcp" },
    events: { transport: "sse", url: "http://[::1]:8123/events" },
  };
  await writeFile(await ensureMcpConfig(storage), JSON.stringify({ mcpServers: servers }));
  assert.deepEqual(Object.fromEntries(await loadMcpConfig(storage)), servers);
});

test("config rejects unsafe or ambiguous settings", async (t) => {
  const { storage } = await fixture(t);
  const path = await ensureMcpConfig(storage);
  const http = { transport: "http", url: "https://example.org" };
  const stdio = { transport: "stdio", command: process.execPath, args: [] };
  const server = (value: unknown) => ({ mcpServers: { sample: value } });
  const invalid = [
    [],
    {},
    { mcpServers: [] },
    { mcpServers: {}, env: {} },
    { mcpServers: { "../bad": http } },
    { mcpServers: { ["__proto__"]: http } },
    { mcpServers: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`s${i}`, http])) },
    server({ ...stdio, command: "node" }),
    server({ ...stdio, command: `${process.execPath}\u200b.exe` }),
    ...(process.platform === "win32"
      ? ["C:\\tools\\launch.cmd", "C:\\tools\\launch.BAT", "C:\\tools\\launch"].map((command) =>
          server({ ...stdio, command }),
        )
      : []),
    server({ ...stdio, args: "a b" }),
    server({ ...stdio, args: [42] }),
    server({ ...stdio, args: ["a\0b"] }),
    ...["\t", "\n", "\u0085", "\u202e", "\u2028", "\u2066", "\ufe0f"].map((char) =>
      server({ ...stdio, args: [`a${char}b`] }),
    ),
    server({ ...stdio, args: Array(65).fill("a") }),
    server({ ...stdio, env: {} }),
    server({ ...http, transport: "ws" }),
    server({ ...http, headers: {} }),
    ...[
      "http://example.org",
      "http://127.1.example.org",
      "file:///bin/cat",
      "https://u:p@example.org",
      "https://@example.org",
      "https://example.org?",
      "https://example.org/#",
      "https://example.org/a\u202eb",
      "https://example.org/a\u007fb",
    ].map((url) => server({ ...http, url })),
  ];
  for (const v of invalid) {
    await writeFile(path, JSON.stringify(v));
    await assert.rejects(loadMcpConfig(storage), /Invalid mcp_settings/);
  }
  await writeFile(path, " ".repeat(65536) + '{"mcpServers":{}}');
  await assert.rejects(loadMcpConfig(storage));
});

test(
  "Unix settings and storage must not be writable by others",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, storage } = await fixture(t);
    await chmod(root, 0o1777); // e.g. private extension storage underneath /tmp
    const path = await ensureMcpConfig(storage);
    for (const mode of [0o620, 0o602]) {
      await chmod(path, mode);
      await assert.rejects(loadMcpConfig(storage), /Unsafe MCP settings file/);
      await assert.rejects(ensureMcpConfig(storage), /Unsafe MCP settings file/);
    }
    await rm(path);
    for (const mode of [0o720, 0o702]) {
      await chmod(storage, mode);
      await assert.rejects(loadMcpConfig(storage), /Unsafe MCP storage directory/);
      await assert.rejects(ensureMcpConfig(storage), /Unsafe MCP storage directory/);
    }
  },
);

test(
  "Unix settings and storage must belong to the current user",
  { skip: process.getuid?.() !== 0 },
  async (t) => {
    const { storage } = await fixture(t);
    const path = await ensureMcpConfig(storage);
    try {
      await chown(path, 1, -1);
    } catch (e) {
      if (["EPERM", "EINVAL"].includes((e as NodeJS.ErrnoException).code ?? ""))
        return t.skip("Sandbox restricts chown");
      throw e;
    }
    await assert.rejects(loadMcpConfig(storage), /Unsafe MCP settings file/);
    await assert.rejects(ensureMcpConfig(storage), /Unsafe MCP settings file/);
    await chown(storage, 1, -1);
    await assert.rejects(loadMcpConfig(storage), /Unsafe MCP storage directory/);
    await assert.rejects(ensureMcpConfig(storage), /Unsafe MCP storage directory/);
  },
);

test("settings do not follow linked files or directories", async (t) => {
  const { root, storage } = await fixture(t);
  const outside = join(root, "outside");
  await mkdir(outside);
  await symlink(outside, storage, "junction");
  await assert.rejects(loadMcpConfig(storage));
  await assert.rejects(ensureMcpConfig(storage));
  await rm(storage);
  const path = await ensureMcpConfig(storage);
  const other = join(outside, "other.json");
  await link(path, other);
  await assert.rejects(loadMcpConfig(storage));
  await assert.rejects(ensureMcpConfig(storage));
  if (process.platform !== "win32") {
    await rm(path);
    await symlink(other, path);
    await assert.rejects(loadMcpConfig(storage));
    await assert.rejects(ensureMcpConfig(storage));
  }
});
