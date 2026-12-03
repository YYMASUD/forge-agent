export type Mode = "plan" | "act";

export interface SavedTask {
  id: string;
  prompt: string;
  mode: Mode;
  modelLabel: string;
  summary: string;
  timestamp: number;
  usage?: { inputTokens: number; outputTokens: number; cost: number };
  checkpoints: string[];
}

/** Public view of preferences; secrets must never be sent to the webview. */
export interface SidebarSettings {
  provider: string;
  model: string;
  baseUrl: string;
  autoApproveRead: boolean;
  autoApproveEdit: boolean;
  autoApproveCommand: boolean;
  defaultMode: Mode;
}

export interface ToolCall {
  name: string;
  params: Record<string, string>;
}

export interface ToolResult {
  ok: boolean;
  output: string;
}

export type WebviewToExtension =
  | { type: "deleteHistory"; id: string }
  | { type: "ready" }
  | { type: "newTask"; text: string; mode: Mode }
  | { type: "approve"; id: string; approved: boolean }
  | { type: "cancel" }
  | { type: "saveSettings"; settings: Record<string, unknown> }
  | { type: "restoreCheckpoint"; id: string };

export type ExtensionToWebview =
  | { type: "history"; tasks: SavedTask[] }
  | { type: "settings"; settings: SidebarSettings }
  | { type: "navigate"; page: "chat" | "settings" | "newTask" }
  | { type: "token"; text: string }
  | { type: "assistantStart" }
  | { type: "assistantEnd" }
  | { type: "toolRequest"; id: string; tool: ToolCall; preview?: string }
  | { type: "toolResult"; tool: string; result: ToolResult }
  | { type: "usage"; inputTokens: number; outputTokens: number; cost: number }
  | { type: "error"; message: string }
  | { type: "done"; summary: string };
