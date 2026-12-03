import type { ToolResult } from "../../shared/types";
import type { ToolContext, ToolPreparer } from "./types";

function identifier(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/u.test(value)) {
    throw new Error("Invalid MCP server or tool name.");
  }
  return value;
}

function serverFor(params: Record<string, string>, ...fields: string[]): string {
  if (Object.keys(params).some((key) => key !== "server_name" && !fields.includes(key))) {
    throw new Error("Unexpected MCP parameter.");
  }
  return identifier(params.server_name);
}

function objectArguments(text: string): Record<string, unknown> {
  if (typeof text !== "string" || text.length > 6_000) {
    throw new Error("Expected bounded JSON arguments.");
  }
  const args: unknown = JSON.parse(text);
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("MCP arguments must be a JSON object.");
  }
  function validate(value: unknown, depth: number): void {
    if (depth > 32 || (typeof value === "number" && !Number.isFinite(value))) {
      throw new Error("Unsupported MCP argument value.");
    }
    if (value && typeof value === "object") {
      for (const child of Object.values(value)) validate(child, depth + 1);
    }
  }
  validate(args, 0);
  return args as Record<string, unknown>;
}

function operation(
  context: ToolContext,
  server: string,
  action: string,
  invoke: (client: NonNullable<ToolContext["mcp"]>) => Promise<ToolResult>,
) {
  const { mcp, signal } = context;
  if (!mcp) throw new Error("MCP is not configured.");
  const destination = mcp.describe
    ? mcp.describe(server)
    : `Contact configured MCP server ${server}`;
  if (!destination?.trim()) throw new Error("Unknown MCP server.");
  const preview = `${destination}\n${action}`;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(preview.replaceAll("\n", ""))) {
    throw new Error("MCP approval preview contains invisible formatting controls.");
  }
  // Agent approval previews are limited to 8,000 characters. Never silently omit
  // part of the destination, command, resource, or arguments from the decision.
  if (preview.length > 8_000) throw new Error("MCP approval preview is too long.");
  return {
    preview,
    async run() {
      signal.throwIfAborted();
      return invoke(mcp);
    },
  };
}

export const prepareListMcpTools: ToolPreparer = (params, context) => {
  const server = serverFor(params);
  return operation(context, server, `List tools on MCP server ${server}`, (mcp) =>
    mcp.list(server, context.signal),
  );
};

export const prepareUseMcpTool: ToolPreparer = (params, context) => {
  const server = serverFor(params, "tool_name", "arguments");
  const tool = identifier(params.tool_name);
  const args = objectArguments(params.arguments);
  return operation(
    context,
    server,
    `Call ${tool} on MCP server ${server}\n${JSON.stringify(args)}`,
    (mcp) => mcp.call(server, tool, args, context.signal),
  );
};

export const prepareAccessMcpResource: ToolPreparer = (params, context) => {
  const server = serverFor(params, "uri");
  const uri = params.uri;
  if (
    typeof uri !== "string" ||
    uri.length > 2_048 ||
    !/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(uri) ||
    /[\s\p{Cc}]/u.test(uri)
  ) {
    throw new Error("Expected an absolute MCP resource URI.");
  }
  return operation(context, server, `Read resource from MCP server ${server}\n${uri}`, (mcp) =>
    mcp.read(server, uri, context.signal),
  );
};
