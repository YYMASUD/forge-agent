import assert from "node:assert/strict";
import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureMcpConfig } from "../mcp/config";
import { mcpForTask } from "../mcp/task";

test("MCP is inert by default and approval destinations are pinned to the task", async (t) => {
  const storage = await mkdtemp(join(await realpath(tmpdir()), "forge-mcp-task-"));
  t.after(() => rm(storage, { recursive: true, force: true }));
  assert.equal(await mcpForTask(storage), undefined);
  await assert.rejects(access(join(storage, "mcp_settings.json")), { code: "ENOENT" });

  const config = await ensureMcpConfig(storage);
  const marker = join(storage, "unexpected-launch");
  await writeFile(
    config,
    JSON.stringify({
      mcpServers: {
        docs: {
          transport: "stdio",
          command: process.execPath,
          args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "launched")`],
        },
      },
    }),
  );
  const first = await mcpForTask(storage);
  assert.ok(first);
  const old = first.hub.describe("docs");
  assert.ok(old?.includes(JSON.stringify(process.execPath)));
  assert.equal(first.hub.describe("absent"), undefined);
  assert.ok(
    !first.instructions.includes(marker),
    "system prompt must not contain launch arguments",
  );

  await writeFile(
    config,
    JSON.stringify({
      mcpServers: {
        docs: { transport: "http", url: "http://127.0.0.1:45678/mcp" },
      },
    }),
  );
  const second = await mcpForTask(storage);
  assert.match(second?.hub.describe("docs") ?? "", /127\.0\.0\.1:45678/);
  assert.equal(first.hub.describe("docs"), old);
  await assert.rejects(access(marker), { code: "ENOENT" });
});
