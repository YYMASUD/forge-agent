import type { ToolCall, ToolResult } from "../../shared/types";

export type ToolKind = "read" | "edit" | "command" | "interaction" | "completion" | "external";

export interface EditPreview {
  /** Workspace-relative path. */
  path: string;
  /** Null if the file does not exist. */
  original: string | null;
  proposed: string;
}

export interface ToolContext {
  workspaceRoot: string;
  signal: AbortSignal;
  commandTimeoutSeconds: number;
  askFollowup?: (question: string, signal: AbortSignal) => Promise<string>;
  /** Snapshot first. The optional callback publishes that snapshot only after the write commits. */
  beforeEdit?: (edit: EditPreview, signal: AbortSignal) => Promise<void | (() => void)>;
}

export interface PreparedTool {
  preview?: string;
  edit?: EditPreview;
  run(): Promise<ToolResult>;
}

export type ToolPreparer = (
  params: ToolCall["params"],
  context: ToolContext,
) => PreparedTool | Promise<PreparedTool>;
