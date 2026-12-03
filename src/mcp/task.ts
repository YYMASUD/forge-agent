import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { loadMcpConfig } from "./config";

/** Pin the administrator's configuration for the task. No discovery or connection here. */
export async function mcpForTask(storage: string) {
  const servers = await loadMcpConfig(storage);
  if (!servers.size) return undefined;
  // Don't start local servers in the checkout, Forge's secrets/history directory,
  // or an existing directory reached through a symlink.
  const cwd = join(await realpath(storage), "mcp-workdir");
  if ([...servers.values()].some((server) => server.transport === "stdio")) {
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    if (!(await lstat(cwd)).isDirectory() || (await realpath(cwd)) !== cwd) {
      throw new Error("Invalid MCP working directory.");
    }
  }
  const { McpHub } = await import("./McpHub.js");
  const client = new McpHub(servers, cwd);
  return {
    hub: {
      list: client.list.bind(client),
      call: client.call.bind(client),
      read: client.read.bind(client),
      describe(name: string): string | undefined {
        const server = servers.get(name);
        if (!server) return undefined;
        const destination =
          server.transport === "stdio"
            ? `Start local process (not sandboxed): ${JSON.stringify([server.command, ...server.args])}`
            : `Connect via ${server.transport}: ${server.url}`;
        // Agent previews are bounded: never approve a truncated launch command.
        return destination.length <= 6500 ? destination : undefined;
      },
    },
    instructions: `Configured MCP server IDs: ${JSON.stringify([...servers.keys()])}. Only contact a server if it is relevant to the user's request.`,
  };
}
