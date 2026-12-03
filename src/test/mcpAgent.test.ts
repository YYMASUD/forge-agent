import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent } from "../agent/Agent";
import { prepareTool } from "../agent/tools";
import type { ToolContext } from "../agent/tools/types";
import type { ToolCall } from "../shared/types";

const list: ToolCall = { name: "list_mcp_tools", params: { server_name: "demo" } };
const call: ToolCall = {
  name: "use_mcp_tool",
  params: { server_name: "demo", tool_name: "lookup", arguments: '{"key":[1,true]}' },
};
const read: ToolCall = {
  name: "access_mcp_resource",
  params: { server_name: "demo", uri: "test://demo/item" },
};
const output = "<server-supplied>untrusted description</server-supplied>";
const destination = 'Start local process (not sandboxed): ["/opt/demo"]';

function fixture() {
  const invocations: unknown[][] = [];
  const record = async (...args: unknown[]) => {
    invocations.push(args);
    return { ok: true, output };
  };
  const context: ToolContext = {
    workspaceRoot: ".",
    commandTimeoutSeconds: 1,
    signal: new AbortController().signal,
    mcp: {
      describe: (name) => (name === "demo" ? destination : undefined),
      list: record,
      call: record,
      read: record,
    },
  };
  return { context, invocations };
}

test("MCP preparers validate locally and forward only on run, with the task signal", async () => {
  const { context, invocations } = fixture();
  const prepared = await Promise.all([list, call, read].map((tool) => prepareTool(tool, context)));
  assert.deepEqual(invocations, []);
  for (const tool of prepared) {
    assert.ok(tool.preview?.startsWith(destination + "\n"));
    assert.deepEqual(await tool.run(), { ok: true, output });
  }
  assert.deepEqual(invocations, [
    ["demo", context.signal],
    ["demo", "lookup", { key: [1, true] }, context.signal],
    ["demo", "test://demo/item", context.signal],
  ]);
});

test("MCP rejects malformed, unexpected, or oversized parameters without dispatch", async () => {
  const { context, invocations } = fixture();
  const invalid: ToolCall[] = [
    { ...list, params: { server_name: "" } },
    { ...list, params: { server_name: "unknown-but-well-formed" } },
    { ...list, params: { server_name: "demo", url: "https://other.example" } },
    { ...list, params: { server_name: "s".repeat(129) } },
    { ...list, params: { server_name: "demo", extra: "x" } },
    { ...call, params: { ...call.params, tool_name: "<tool>" } },
    { ...call, params: { ...call.params, arguments: '{"a":"\\u202e"}' } },
    ...["not json", "null", "[]", '"text"', `{"a":"${"a".repeat(6_000)}"}`].map((args) => ({
      ...call,
      params: { ...call.params, arguments: args },
    })),
    { ...read, params: { ...read.params, uri: "a relative path" } },
    { ...read, params: { ...read.params, uri: "demo:item\u200b" } },
    { ...read, params: { ...read.params, uri: "demo:" + "a".repeat(2_048) } },
  ];
  for (const tool of invalid) {
    await assert.rejects(prepareTool(tool, context));
  }
  assert.deepEqual(invocations, []);
});

test("MCP approval shows the parsed arguments and never truncates the launch or action", async () => {
  const { context, invocations } = fixture();
  const tool = await prepareTool(
    { ...call, params: { ...call.params, arguments: '{"key": "old", "key": "\\u0061"}' } },
    context,
  );
  assert.equal(tool.preview, `${destination}\nCall lookup on MCP server demo\n{"key":"a"}`);
  await tool.run();
  assert.deepEqual(invocations, [["demo", "lookup", { key: "a" }, context.signal]]);
  const longDestination = { ...context.mcp!, describe: () => "a".repeat(7_990) };
  await assert.rejects(prepareTool(call, { ...context, mcp: longDestination }));
});

for (const tool of [list, call, read]) {
  for (const decision of ["plan", "deny", "cancel", "approve"] as const) {
    test(
      `${tool.name}: ${decision} gate with all auto-approvals enabled`,
      { timeout: 3_000 },
      async () => {
        const { context, invocations } = fixture();
        const xml = Object.entries(tool.params)
          .map(([key, value]) => `<${key}>${value}</${key}>`)
          .join("");
        const atApproval: number[] = [];
        const results: boolean[] = [];
        const systems: string[] = [];
        const agent = new Agent({
          mode: decision === "plan" ? "plan" : "act",
          provider: {
            async stream(system, _messages, onToken) {
              systems.push(system);
              const text = systems.length === 1 ? `<${tool.name}>${xml}</${tool.name}>` : "Done.";
              onToken(text);
              return { text, usage: { inputTokens: 1, outputTokens: 1 } };
            },
          },
          maxSteps: 2,
          autoApprove: { read: true, command: true, edit: true },
          toolContext: context,
          emit: (event) => {
            if (event.type === "toolRequest") {
              atApproval.push(invocations.length);
              if (decision === "cancel") agent.cancel();
              else agent.approve(event.id, decision === "approve");
            }
            if (event.type === "toolResult") results.push(event.result.ok);
          },
        });
        await agent.run("Use the configured demo server.");
        assert.deepEqual(atApproval, decision === "plan" ? [] : [0]);
        assert.deepEqual(results, decision === "cancel" ? [] : [decision === "approve"]);
        assert.equal(invocations.length, decision === "approve" ? 1 : 0);
        assert.ok(systems.every((system) => !system.includes(output)));
      },
    );
  }
}
