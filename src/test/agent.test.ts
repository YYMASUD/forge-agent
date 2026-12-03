import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Agent } from "../agent/Agent";
import type { LLMProvider } from "../providers/types";
import type { ExtensionToWebview } from "../shared/types";

const write = "<write_to_file><path>new.txt</path><content>hello</content></write_to_file>";
const complete = "<attempt_completion><result>Finished</result></attempt_completion>";

function scriptedProvider(...replies: string[]): LLMProvider {
  let turn = 0;
  return {
    async stream(_system, _messages, onToken, signal) {
      signal?.throwIfAborted();
      const text = replies[turn++];
      if (!text) {
        throw new Error("Test provider received an unexpected request.");
      }
      onToken(text);
      return { text, usage: { inputTokens: 2, outputTokens: 1 } };
    },
  };
}

test("Plan mode blocks writes even when edit auto-approval is enabled", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "forge-plan-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const events: ExtensionToWebview[] = [];
  const agent = new Agent({
    provider: scriptedProvider(write, complete),
    mode: "plan",
    maxSteps: 3,
    autoApprove: { read: true, edit: true, command: true },
    toolContext: { workspaceRoot: root, commandTimeoutSeconds: 1 },
    emit: (event) => events.push(event),
  });
  await agent.run("Plan a change");

  assert.ok(!events.some((event) => event.type === "toolRequest"));
  assert.ok(
    events.some(
      (event) => event.type === "toolResult" && event.tool === "write_to_file" && !event.result.ok,
    ),
  );
  await assert.rejects(access(join(root, "new.txt")));
});

test(
  "Act mode writes only after the correct approval is supplied",
  { timeout: 5_000 },
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "forge-act-"));
    context.after(() => rm(root, { recursive: true, force: true }));
    const target = join(root, "new.txt");
    const events: ExtensionToWebview[] = [];
    let approval: Promise<void> | undefined;
    let previewShown = false;
    const agent = new Agent({
      provider: scriptedProvider(write, complete),
      mode: "act",
      maxSteps: 3,
      autoApprove: { read: true, edit: false, command: false },
      toolContext: { workspaceRoot: root, commandTimeoutSeconds: 1 },
      onApprovalRequested: async (_id, _tool, prepared) => {
        await assert.rejects(access(target));
        assert.equal(prepared.edit?.proposed, "hello");
        previewShown = true;
      },
      emit: (event) => {
        events.push(event);
        if (event.type === "toolRequest" && event.tool.name === "write_to_file") {
          assert.ok(previewShown);
          approval = (async () => {
            try {
              agent.approve("expired-approval", true);
              await assert.rejects(access(target));
              agent.approve(event.id, true);
            } catch (error) {
              agent.cancel();
              throw error;
            }
          })();
        }
      },
    });
    await agent.run("Create a file");

    assert.ok(approval);
    await approval;
    assert.equal(await readFile(target, "utf8"), "hello");
    assert.ok(events.some((event) => event.type === "done"));
  },
);

test(
  "canceling an approval cannot execute its pending edit",
  { timeout: 5_000 },
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "forge-cancel-"));
    context.after(() => rm(root, { recursive: true, force: true }));
    let approvalId: string | undefined;
    const agent = new Agent({
      provider: scriptedProvider(write),
      mode: "act",
      maxSteps: 3,
      autoApprove: { read: true, edit: false, command: false },
      toolContext: { workspaceRoot: root, commandTimeoutSeconds: 1 },
      emit: (event) => {
        if (event.type === "toolRequest") {
          approvalId = event.id;
          queueMicrotask(() => agent.cancel());
        }
      },
    });
    await agent.run("Create a file");

    assert.ok(approvalId);
    agent.approve(approvalId, true);
    await assert.rejects(access(join(root, "new.txt")));
  },
);

test("truncated tool XML never reaches the edit executor", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "forge-partial-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const agent = new Agent({
    provider: scriptedProvider(write.replace("</write_to_file>", "")),
    mode: "act",
    maxSteps: 1,
    autoApprove: { read: true, edit: true, command: false },
    toolContext: { workspaceRoot: root, commandTimeoutSeconds: 1 },
    emit: () => undefined,
  });
  await agent.run("Create a file");
  await assert.rejects(access(join(root, "new.txt")));
});
