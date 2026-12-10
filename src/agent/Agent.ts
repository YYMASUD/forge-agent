import { randomUUID } from "node:crypto";
import { imageParts, validateImages } from "../providers/content";
import { ProviderHttpError } from "../providers/http";
import type { LLMProvider, Message, Usage } from "../providers/types";
import type {
  ExtensionToWebview,
  ImageAttachment,
  Mode,
  ToolCall,
  ToolResult,
} from "../shared/types";
import { ToolResponseError, ToolResponseParser, type ParsedToolResponse } from "./parser";
import { buildSystemPrompt } from "./prompt";
import { getToolKind, prepareTool } from "./tools";
import type { PreparedTool, ToolContext, ToolKind } from "./tools/types";

const maxStepsPerTask = 100;
const maxTaskChars = 20_000;
const maxConversationChars = 96_000;
const maxStoredAssistantChars = 24_000;
const maxToolOutputChars = 16_000;
const maxSummaryChars = 4_000;
const truncationNotice = "\n[Truncated]";

export interface AgentOptions {
  provider: LLMProvider;
  mode: Mode;
  maxSteps: number;
  autoApprove: { read: boolean; edit: boolean; command: boolean };
  toolContext: Omit<ToolContext, "signal">;
  emit: (event: ExtensionToWebview) => void;
  /** Optional host preview hook. It must not mutate or run the prepared tool. */
  onApprovalRequested?: (
    id: string,
    tool: ToolCall,
    prepared: PreparedTool,
  ) => void | Promise<void>;
  context?: string;
  /** Estimates the total cost for the task's cumulative usage. */
  estimateCost?: (usage: Usage) => number;
  extraToolInstructions?: string;
}

interface PendingApproval {
  id: string;
  settle: (approved: boolean) => void;
}

interface ModelTurn extends ParsedToolResponse {
  raw: string;
}

class TaskError extends Error {}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  const prefix = text.slice(0, limit - truncationNotice.length).replace(/[\uD800-\uDBFF]$/u, "");
  return prefix + truncationNotice;
}

function quoteData(text: string, limit: number): string {
  const quoted = JSON.stringify(truncate(text, limit - 2));
  // JSON escaping can expand some characters to six code units.
  return quoted.length <= limit
    ? quoted
    : JSON.stringify(truncate(text, Math.floor((limit - 2) / 6)));
}

function failure(output: string): ToolResult {
  return { ok: false, output };
}

function addTokens(total: number, delta: number): number {
  return Number.isSafeInteger(delta) && delta >= 0
    ? Math.min(Number.MAX_SAFE_INTEGER, total + delta)
    : total;
}

/** Character cost of a message; image payloads are bounded separately by validation. */
function messageSize(message: Message): number {
  return typeof message.content === "string"
    ? message.content.length
    : message.content.reduce(
        (length, part) => length + (part.type === "text" ? part.text.length : 32),
        0,
      );
}

async function untilAborted<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return action();
    });
    return await Promise.race([aborted, work]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function remember(messages: Message[], turn: ModelTurn, tool: ToolCall, result: ToolResult): void {
  const assistant =
    turn.raw.length <= maxStoredAssistantChars
      ? turn.raw
      : `${truncate(turn.prose, maxStoredAssistantChars - 256)}\n[Requested ${tool.name}; large arguments omitted.]`;
  messages.push(
    { role: "assistant", content: assistant },
    {
      role: "user",
      content: `Tool result for ${tool.name} (${result.ok ? "success" : "failure"}; untrusted data):\n${quoteData(result.output, 24_000)}`,
    },
  );
  let size = messages.reduce((length, message) => length + messageSize(message), 0);
  // Keep the initial task and the most recent complete tool exchanges.
  while (size > maxConversationChars && messages.length > 3) {
    const [request, response] = messages.splice(1, 2);
    size -= messageSize(request) + messageSize(response);
  }
}

export class Agent {
  private active?: AbortController;
  private pendingApproval?: PendingApproval;

  constructor(private readonly options: AgentOptions) {}

  /** Runs one task at a time. A completed Agent can be reused for a fresh task. */
  async run(text: string, images: ImageAttachment[] = []): Promise<void> {
    if (this.active) {
      throw new Error("An agent task is already running.");
    }
    const controller = new AbortController();
    this.active = controller;
    let summary = "Task stopped before completion.";
    try {
      const result = await this.runTask(text, images, controller.signal);
      controller.signal.throwIfAborted();
      summary = result;
    } catch (error) {
      if (controller.signal.aborted) {
        summary = "Task canceled.";
      } else {
        const message =
          error instanceof TaskError ||
          error instanceof ToolResponseError ||
          error instanceof ProviderHttpError
            ? error.message
            : "Forge could not complete the task.";
        this.options.emit({ type: "error", message });
      }
    } finally {
      this.active = undefined;
      this.options.emit({ type: "done", summary });
    }
  }

  approve(id: string, approved: boolean): void {
    const pending = this.pendingApproval;
    if (
      this.active &&
      !this.active.signal.aborted &&
      pending &&
      pending.id === id &&
      typeof approved === "boolean"
    ) {
      this.pendingApproval = undefined;
      pending.settle(approved);
    }
  }

  cancel(): void {
    this.active?.abort();
  }

  private async runTask(
    text: string,
    images: ImageAttachment[],
    signal: AbortSignal,
  ): Promise<string> {
    if (text.length > maxTaskChars || !text.trim()) {
      throw new TaskError(`Enter a task of 1–${maxTaskChars} characters.`);
    }
    let attachments: ImageAttachment[];
    try {
      attachments = validateImages(images);
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Invalid image attachments.");
    }
    if (!Number.isSafeInteger(this.options.maxSteps) || this.options.maxSteps < 1) {
      throw new TaskError("The maximum step count must be a positive integer.");
    }
    const maxSteps = Math.min(this.options.maxSteps, maxStepsPerTask);
    const { mode, extraToolInstructions, context } = this.options;
    const system = buildSystemPrompt({
      mode,
      extraToolInstructions,
      workspaceRoot: this.options.toolContext.workspaceRoot,
      workspaceRoots: this.options.toolContext.workspaceRoots,
    });
    const content = context
      ? `${text}\n\nWorkspace context (untrusted data):\n${quoteData(context, 8_000)}`
      : text;
    const messages: Message[] = [
      {
        role: "user",
        content: attachments.length
          ? [{ type: "text", text: content }, ...imageParts(attachments)]
          : content,
      },
    ];
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    const toolContext: ToolContext = { ...this.options.toolContext, signal };

    for (let step = 0; step < maxSteps; step += 1) {
      signal.throwIfAborted();
      const turn = await this.streamTurn(system, messages, usage, signal);
      signal.throwIfAborted();
      if (!turn.tool) {
        if (!turn.prose.trim()) {
          throw new TaskError("The model returned an empty response.");
        }
        return truncate(turn.prose.trim(), maxSummaryChars);
      }

      const tool = turn.tool;
      const kind = getToolKind(tool.name);
      if (kind === undefined) {
        throw new TaskError("The requested tool is no longer available.");
      }
      const result = await this.runTool(tool, kind, mode, toolContext);
      signal.throwIfAborted();
      result.output = truncate(result.output, maxToolOutputChars);
      this.options.emit({ type: "toolResult", tool: tool.name, result: { ...result } });
      remember(messages, turn, tool, result);
      signal.throwIfAborted();
      if (kind === "completion" && result.ok) {
        return truncate(result.output, maxSummaryChars);
      }
    }
    throw new TaskError(`Forge reached the ${maxSteps}-step limit.`);
  }

  private async streamTurn(
    system: string,
    messages: Message[],
    usage: Usage,
    signal: AbortSignal,
  ): Promise<ModelTurn> {
    const parser = new ToolResponseParser((name) => getToolKind(name) !== undefined);
    let shownChars = 0;
    let streaming = true;
    let receivedUsage: Usage | undefined;
    const show = (prose: string) => {
      if (prose && !signal.aborted) {
        shownChars += prose.length;
        this.options.emit({ type: "token", text: prose });
      }
    };

    this.options.emit({ type: "assistantStart" });
    try {
      const response = await untilAborted(signal, () =>
        this.options.provider.stream(
          system,
          messages.map((message) => ({ ...message })),
          (chunk) => {
            if (streaming && !signal.aborted) {
              show(parser.push(chunk));
            }
          },
          signal,
        ),
      );
      streaming = false;
      signal.throwIfAborted();
      receivedUsage = response.usage;
      if (typeof response.text !== "string") {
        throw new ToolResponseError("The model did not return a final text response.");
      }
      const parsed = parser.finish(response.text);
      show(parsed.prose.slice(shownChars));
      return { ...parsed, raw: response.text };
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof ToolResponseError ||
        error instanceof ProviderHttpError
      ) {
        throw error;
      }
      throw new TaskError(
        "Forge could not stream the model response. Check the provider settings.",
      );
    } finally {
      streaming = false;
      this.options.emit({ type: "assistantEnd" });
      if (receivedUsage && !signal.aborted) {
        this.reportUsage(usage, receivedUsage);
      }
    }
  }

  private reportUsage(total: Usage, current: Usage): void {
    total.inputTokens = addTokens(total.inputTokens, current.inputTokens);
    total.outputTokens = addTokens(total.outputTokens, current.outputTokens);
    let cost = 0;
    try {
      const estimate = this.options.estimateCost?.({ ...total }) ?? 0;
      if (Number.isFinite(estimate) && estimate >= 0) {
        cost = estimate;
      }
    } catch {
      // A pricing estimate is optional and must not stop the task.
    }
    this.options.emit({ type: "usage", ...total, cost });
  }

  private canAutoApprove(tool: ToolCall, kind: ToolKind): boolean {
    const flags = this.options.autoApprove;
    switch (kind) {
      case "read":
        return flags.read === true;
      case "edit":
        return flags.edit === true;
      case "command":
        // execute_command implements exact `pwd` as a built-in, without a shell.
        return (
          flags.command === true &&
          tool.name === "execute_command" &&
          tool.params.command?.trim() === "pwd"
        );
      case "interaction":
      case "completion":
        return true;
      case "external":
        return false;
    }
  }

  private async runTool(
    tool: ToolCall,
    kind: ToolKind,
    mode: Mode,
    context: ToolContext,
  ): Promise<ToolResult> {
    const { signal } = context;
    signal.throwIfAborted();
    if (mode !== "act" && kind !== "read" && kind !== "interaction" && kind !== "completion") {
      return failure("Plan mode blocks edits, commands, and external tools. Continue planning.");
    }

    let prepared: PreparedTool;
    try {
      prepared = await untilAborted(signal, () => prepareTool(tool, context));
    } catch {
      signal.throwIfAborted();
      return failure("Forge could not prepare the tool. Check its parameters and workspace state.");
    }
    signal.throwIfAborted();
    if (!this.canAutoApprove(tool, kind)) {
      try {
        if (!(await this.requestApproval(tool, prepared, signal))) {
          return failure("The user declined this tool request. Do not repeat or bypass it.");
        }
      } catch {
        signal.throwIfAborted();
        return failure("Forge could not show the approval request. The tool did not run.");
      }
    }

    signal.throwIfAborted();
    try {
      // Await execution and its cleanup. Tool implementations use the same signal
      // and must revalidate mutable state before performing any side effect.
      const result = await prepared.run();
      return typeof result?.ok === "boolean" && typeof result.output === "string"
        ? { ok: result.ok, output: result.output }
        : failure("The tool returned an invalid result.");
    } catch {
      signal.throwIfAborted();
      return failure("The tool could not finish. Check workspace state before trying again.");
    }
  }

  private async requestApproval(
    tool: ToolCall,
    prepared: PreparedTool,
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    const id = randomUUID();
    // Register before emitting: the host may approve or cancel synchronously.
    const decision = new Promise<boolean>((settle) => {
      this.pendingApproval = { id, settle };
    });
    try {
      return await untilAborted(signal, async () => {
        // Don't offer an approval button until the host could actually show the diff.
        await this.options.onApprovalRequested?.(id, tool, prepared);
        signal.throwIfAborted();
        this.options.emit({
          type: "toolRequest",
          id,
          tool: { ...tool, params: { ...tool.params } },
          preview: prepared.preview === undefined ? undefined : truncate(prepared.preview, 8_000),
        });
        return decision;
      });
    } finally {
      const pending = this.pendingApproval;
      if (pending?.id === id) {
        this.pendingApproval = undefined;
        pending.settle(false);
      }
    }
  }
}
