export type Mode = "plan" | "act";

export const imageMediaTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageMediaType = (typeof imageMediaTypes)[number];
export const maxImagesPerTask = 4;
export const maxImageBytes = 5 * 1024 * 1024;
export const maxTotalImageBytes = 10 * 1024 * 1024;

/** A pasted or dropped image. It lives in memory for one task and is never written to disk. */
export interface ImageAttachment {
  mediaType: ImageMediaType;
  dataBase64: string;
  name?: string;
}

export type ContentPart =
  { type: "text"; text: string } | { type: "image"; mediaType: ImageMediaType; dataBase64: string };

export type MessageContent = string | ContentPart[];

export interface WorkspaceFolder {
  name: string;
  /** Absolute path. Only sent to the webview as a display label. */
  path: string;
}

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
  | {
      type: "newTask";
      text: string;
      mode: Mode;
      images?: ImageAttachment[];
      folder?: string;
    }
  | { type: "approve"; id: string; approved: boolean }
  | { type: "cancel" }
  | { type: "saveSettings"; settings: Record<string, unknown> }
  | { type: "restoreCheckpoint"; id: string };

export type ExtensionToWebview =
  | { type: "history"; tasks: SavedTask[] }
  | { type: "settings"; settings: SidebarSettings }
  | { type: "workspace"; folders: WorkspaceFolder[]; active: string }
  | { type: "navigate"; page: "chat" | "settings" | "newTask" }
  | { type: "token"; text: string }
  | { type: "assistantStart" }
  | { type: "assistantEnd" }
  | { type: "toolRequest"; id: string; tool: ToolCall; preview?: string }
  | { type: "toolResult"; tool: string; result: ToolResult }
  | { type: "usage"; inputTokens: number; outputTokens: number; cost: number }
  | { type: "error"; message: string }
  | { type: "done"; summary: string };
