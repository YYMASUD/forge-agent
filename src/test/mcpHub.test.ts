import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { McpHub } from "../mcp/McpHub";
import { fixtureServer, resourceUri } from "./fixtures/mcpServer";

const signal = () => new AbortController().signal;

async function listen(context: { after(fn: () => Promise<void>): void }, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}/mcp`;
}

test("stdio lists tools and passes call arguments to the configured executable", async () => {
  const hub = new McpHub(
    new Map([
      [
        "local",
        {
          transport: "stdio",
          command: process.execPath,
          args: [join(__dirname, "fixtures/mcpServer.js")],
        },
      ],
    ]),
    __dirname,
  );
  const list = await hub.list("local", signal());
  assert(list.ok, list.output);
  assert.match(list.output, /echo_fixture/);
  const call = await hub.call("local", "echo_fixture", { text: "local message" }, signal());
  assert(call.ok, call.output);
  assert.match(call.output, /Echo: local message/);
  const failure = await hub.call("local", "unknown", {}, signal());
  assert.equal(failure.ok, false);
});

test("unknown server identifiers cannot select a transport endpoint", async (context) => {
  let hits = 0;
  const url = await listen(context, (_req, res) => {
    hits++;
    res.writeHead(500).end();
  });
  const hub = new McpHub(new Map(), __dirname);
  for (const result of [
    await hub.list(url, signal()),
    await hub.call(url, "echo_fixture", {}, signal()),
    await hub.read(url, resourceUri, signal()),
  ]) {
    assert.equal(result.ok, false);
  }
  assert.equal(hits, 0);
});

for (const transport of ["http", "sse"] as const) {
  test(`${transport} reads a resource from a loopback SDK server`, async (context) => {
    const streams = new Map<string, SSEServerTransport>();
    const url = await listen(context, async (req, res) => {
      if (transport === "http" && req.method === "POST") {
        const endpoint = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        await fixtureServer().connect(endpoint);
        res.once("close", () => void endpoint.close());
        await endpoint.handleRequest(req, res);
      } else if (transport === "sse" && req.url === "/mcp" && req.method === "GET") {
        const endpoint = new SSEServerTransport("/messages", res);
        streams.set(endpoint.sessionId, endpoint);
        res.once("close", () => streams.delete(endpoint.sessionId));
        await fixtureServer().connect(endpoint);
      } else if (transport === "sse" && req.method === "POST") {
        const id = new URL(req.url!, url).searchParams.get("sessionId");
        const endpoint = streams.get(id ?? "");
        if (endpoint) await endpoint.handlePostMessage(req, res);
        else res.writeHead(404).end();
      } else {
        res.writeHead(405).end();
      }
    });
    const hub = new McpHub(new Map([["local", { transport, url }]]), __dirname);
    const read = await hub.read("local", resourceUri, signal());
    assert(read.ok, read.output);
    assert.match(read.output, /Hello from fixture resource/);
    const missing = await hub.read("local", "fixture://local/absent", signal());
    assert.equal(missing.ok, false);
  });
}

for (const outcome of ["structured JSON", "truncated structured JSON", "protocol error"]) {
  test(`stateful HTTP deletes its session after ${outcome}`, async (context) => {
    const events: string[] = [];
    const endpoint = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => "fixture-session",
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        events.push(`initialized ${id}`);
      },
      onsessionclosed: (id) => {
        events.push(`deleted ${id}`);
      },
    });
    const server = fixtureServer();
    await server.connect(endpoint);
    context.after(() => server.close());
    const url = await listen(context, (req, res) => {
      void endpoint.handleRequest(req, res);
    });
    const hub = new McpHub(new Map([["local", { transport: "http", url }]]), __dirname);
    if (outcome === "protocol error") {
      const result = await hub.read("local", "fixture://local/absent", signal());
      assert.equal(result.ok, false);
    } else {
      const large = outcome === "truncated structured JSON";
      const result = await hub.call("local", "structured_fixture", { large }, signal());
      assert(result.ok, result.output);
      if (large) {
        assert.match(result.output, /"message"\s*:\s*"x+/);
        assert(result.output.length <= 16_000);
      } else {
        assert.deepEqual(JSON.parse(result.output), { message: "session" });
      }
    }
    assert.deepEqual(events, ["initialized fixture-session", "deleted fixture-session"]);
  });
}

for (const interruption of ["abort", "timeout"]) {
  test(
    `${interruption} during initialization closes the pending request`,
    { timeout: 5000 },
    async (context) => {
      const controller = new AbortController();
      let notifyClosed!: () => void;
      const closed = new Promise<void>((resolve) => {
        notifyClosed = resolve;
      });
      const url = await listen(context, (_request, response) => {
        response.once("close", notifyClosed);
        if (interruption === "abort") controller.abort();
      });
      const transport = interruption === "abort" ? "http" : "sse";
      const hub = new McpHub(new Map([["local", { transport, url }]]), __dirname, 600);
      const result = await hub.list("local", controller.signal);
      assert.equal(result.ok, false);
      assert.match(result.output, interruption === "abort" ? /cancel/i : /timed out/i);
      await closed;
    },
  );
}
