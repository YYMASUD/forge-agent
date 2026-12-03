import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

export const resourceUri = "fixture://local/message";

export function fixtureServer() {
  const server = new Server(
    { name: "local-fixture", version: "1" },
    { capabilities: { tools: {}, resources: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "echo_fixture",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
      {
        name: "structured_fixture",
        inputSchema: { type: "object", properties: { large: { type: "boolean" } } },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name === "structured_fixture") {
      return {
        content: [],
        structuredContent: { message: params.arguments?.large ? "x".repeat(32_000) : "session" },
      };
    }
    if (params.name !== "echo_fixture") {
      return { isError: true, content: [{ type: "text", text: "Unsupported fixture tool" }] };
    }
    return { content: [{ type: "text", text: `Echo: ${params.arguments?.text}` }] };
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{ name: "fixture-message", uri: resourceUri }],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== resourceUri) throw new Error("No such fixture resource");
    return { contents: [{ uri: resourceUri, text: "Hello from fixture resource" }] };
  });
  return server;
}

if (require.main === module) {
  void fixtureServer().connect(new StdioServerTransport());
}
