export type Mode = "plan" | "act";

export interface ToolCall {
  name: string;
  params: Record<string, string>;
}

export interface ToolResult {
  ok: boolean;
  output: string;
}

export type WebviewToExtension =
  | { type: "newTask"; text: string; mode: Mode }
  | { type: "approve"; id: string; approved: boolean }
  | { type: "cancel" }
  | { type: "saveSettings"; settings: Record<string, unknown> }
  | { type: "restoreCheckpoint"; id: string };

export type ExtensionToWebview =
  | { type: "token"; text: string }
  | { type: "assistantStart" }
  | { type: "assistantEnd" }
  | { type: "toolRequest"; id: string; tool: ToolCall; preview?: string }
  | { type: "toolResult"; tool: string; result: ToolResult }
  | { type: "usage"; inputTokens: number; outputTokens: number; cost: number }
  | { type: "error"; message: string }
  | { type: "done"; summary: string };
