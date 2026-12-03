import type { ToolCall } from "../../shared/types";
import { prepareAskFollowup } from "./askFollowup";
import { prepareAttemptCompletion } from "./attemptCompletion";
import { prepareListFiles } from "./listFiles";
import { prepareListMcpTools, prepareUseMcpTool, prepareAccessMcpResource } from "./mcp";
import { prepareReadFile } from "./readFile";
import { prepareReplaceInFile } from "./replaceInFile";
import { prepareRunCommand } from "./runCommand";
import { prepareSearchFiles } from "./searchFiles";
import type { PreparedTool, ToolContext, ToolKind, ToolPreparer } from "./types";
import { prepareWriteFile } from "./writeFile";

const tools = new Map<string, { kind: ToolKind; prepare: ToolPreparer }>([
  ["read_file", { kind: "read", prepare: prepareReadFile }],
  ["write_to_file", { kind: "edit", prepare: prepareWriteFile }],
  ["replace_in_file", { kind: "edit", prepare: prepareReplaceInFile }],
  ["list_files", { kind: "read", prepare: prepareListFiles }],
  ["list_mcp_tools", { kind: "external", prepare: prepareListMcpTools }],
  ["use_mcp_tool", { kind: "external", prepare: prepareUseMcpTool }],
  ["access_mcp_resource", { kind: "external", prepare: prepareAccessMcpResource }],
  ["search_files", { kind: "read", prepare: prepareSearchFiles }],
  ["execute_command", { kind: "command", prepare: prepareRunCommand }],
  ["ask_followup_question", { kind: "interaction", prepare: prepareAskFollowup }],
  ["attempt_completion", { kind: "completion", prepare: prepareAttemptCompletion }],
]);

export function getToolKind(name: string): ToolKind | undefined {
  return tools.get(name)?.kind;
}

export async function prepareTool(call: ToolCall, context: ToolContext): Promise<PreparedTool> {
  context.signal.throwIfAborted();
  const item = tools.get(call.name);
  if (!item) {
    throw new Error("Forge does not recognize that tool.");
  }
  return item.prepare(call.params, context);
}
