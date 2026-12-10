import type { ToolCall, ToolResult, WorkspaceFolder } from "../../shared/types";

export type ToolKind = "read" | "edit" | "command" | "interaction" | "completion" | "external";

export interface EditPreview {
  /** Path relative to `root`. */
  path: string;
  /** Absolute workspace folder that owns the file. */
  root?: string;
  /** Display name of the workspace folder. */
  folder?: string;
  /** Null if the file does not exist. */
  original: string | null;
  proposed: string;
}

export interface ToolContext {
  /** Primary folder, or the only folder. Kept for single-root compatibility. */
  workspaceRoot: string;
  /** Every open local folder when the workspace is multi-root. */
  workspaceRoots?: WorkspaceFolder[];
  signal: AbortSignal;
  commandTimeoutSeconds: number;
  mcp?: {
    /** Pure lookup in the host's task configuration; must never contact a server. */
    describe?(server: string): string | undefined;
    list(server: string, signal: AbortSignal): Promise<ToolResult>;
    call(
      server: string,
      tool: string,
      args: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<ToolResult>;
    read(server: string, uri: string, signal: AbortSignal): Promise<ToolResult>;
  };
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
