import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike, Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { lstat, realpath } from "node:fs/promises";
import { TransformStream } from "node:stream/web";
import type { ToolResult } from "../shared/types";
import type { McpServerConfig } from "./config";

const maxTimeoutMs = 30_000;
const maxResponseBytes = 1024 * 1024;
const maxOutput = 16_000;

function boundedText(parts: Iterable<string>): string {
  let output = "";
  for (const part of parts) {
    if (output) output += "\n";
    output += part.slice(0, maxOutput - output.length);
    if (output.length >= maxOutput) return output.slice(0, maxOutput - 14) + "\n[Truncated.]";
  }
  return output || "(No text returned.)";
}

// The SDK checks SSE endpoint origins and manually follows permitted redirects.
// Check the *configured* origin on every underlying fetch too (no scheme upgrades).
function scopedFetch(origin: string): FetchLike {
  let remaining = maxResponseBytes;
  return async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== origin || url.username || url.password) throw new Error("Invalid target.");
    const response = await fetch(url, { ...init, credentials: "omit", redirect: "manual" });
    if (!response.body) return response;
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          remaining -= chunk.byteLength;
          if (remaining < 0) throw new Error("MCP response too large.");
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(body, {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    });
  };
}

type Operation = (client: Client, signal: AbortSignal) => Promise<ToolResult>;

async function releaseSession(transport: StreamableHTTPClientTransport, signal: AbortSignal) {
  if (!transport.sessionId || signal.aborted) return;
  let finish!: () => void;
  const interrupted = new Promise<void>((resolve) => (finish = resolve));
  const timer = setTimeout(finish, 1000);
  signal.addEventListener("abort", finish, { once: true });
  try {
    await Promise.race([transport.terminateSession(), interrupted]);
  } catch {
    // Optional protocol cleanup; preserve the completed operation's result.
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", finish);
  }
}

export class McpHub {
  private readonly timeoutMs: number;

  constructor(
    private readonly servers: ReadonlyMap<string, McpServerConfig>,
    private readonly cwd: string,
    timeoutMs = maxTimeoutMs,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("Invalid MCP timeout.");
    this.timeoutMs = Math.min(timeoutMs, maxTimeoutMs);
  }

  list(server: string, signal: AbortSignal): Promise<ToolResult> {
    return this.run(server, signal, async (client, signal) => {
      // A fresh, listing-only client need not compile untrusted output schemas.
      const { tools, nextCursor } = await client.request(
        { method: "tools/list" },
        ListToolsResultSchema,
        {
          signal,
        },
      );
      const lines = tools.slice(0, 64).map(({ name, inputSchema }) => {
        const schema = JSON.stringify(inputSchema);
        return `${name.slice(0, 256)}: ${schema.length <= 2048 ? schema : schema.slice(0, 2048) + " [Truncated.]"}`;
      });
      if (tools.length > 64 || nextCursor !== undefined) lines.push("[Partial tool list.]");
      return { ok: true, output: lines.length ? boundedText(lines) : "(No tools returned.)" };
    });
  }

  call(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    return this.run(server, signal, async (client, signal) => {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal });
      if (result.isError || !Array.isArray(result.content)) {
        return { ok: false, output: "MCP tool failed." };
      }
      const text = result.content.flatMap((item) =>
        item.type === "text" && item.text ? [item.text] : [],
      );
      if (!text.length && result.structuredContent !== undefined) {
        text.push(JSON.stringify(result.structuredContent));
      }
      return { ok: true, output: boundedText(text) };
    });
  }

  read(server: string, uri: string, signal: AbortSignal): Promise<ToolResult> {
    return this.run(server, signal, async (client, signal) => {
      const result = await client.readResource({ uri }, { signal });
      return {
        ok: true,
        output: boundedText(result.contents.flatMap((item) => ("text" in item ? [item.text] : []))),
      };
    });
  }

  private async run(
    server: string,
    caller: AbortSignal,
    operation: Operation,
  ): Promise<ToolResult> {
    const config = this.servers.get(server);
    if (!config) return { ok: false, output: "Unknown MCP server." };
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort();
    const timer = setTimeout(abort, this.timeoutMs);
    caller.addEventListener("abort", abort, { once: true });
    let transport: Transport | undefined;
    try {
      caller.throwIfAborted();
      const interrupted = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("Interrupted.")), { once: true }),
      );
      const perform = async () => {
        if (config.transport === "stdio") {
          // Recheck the pinned directory at launch, not just at task creation.
          if ((await realpath(this.cwd)) !== this.cwd || !(await lstat(this.cwd)).isDirectory()) {
            throw new Error("Invalid MCP working directory.");
          }
          signal.throwIfAborted();
          // SDK uses a small platform allowlist, never process.env wholesale.
          transport = new StdioClientTransport({
            command: config.command,
            args: config.args,
            cwd: this.cwd,
            stderr: "ignore",
            maxBufferSize: maxResponseBytes,
          });
        } else {
          const url = new URL(config.url);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
            throw new Error("Invalid MCP URL.");
          }
          const options = {
            fetch: scopedFetch(url.origin),
            redirectPolicy: "same-origin" as const,
          };
          transport =
            config.transport === "sse"
              ? new SSEClientTransport(url, options)
              : new StreamableHTTPClientTransport(url, {
                  ...options,
                  reconnectionOptions: {
                    maxRetries: 0,
                    initialReconnectionDelay: 0,
                    maxReconnectionDelay: 0,
                    reconnectionDelayGrowFactor: 1,
                  },
                });
        }
        const client = new Client({ name: "forge-agent", version: "0.1.0" });
        await client.connect(transport, { signal });
        signal.throwIfAborted();
        return operation(client, signal);
      };
      // connect's initial transport.start() (e.g. SSE awaiting an endpoint)
      // does not take a request signal. Race the entire operation and close it.
      return await Promise.race([perform(), interrupted]);
    } catch {
      const output = caller.aborted
        ? "MCP operation canceled."
        : signal.aborted
          ? "MCP operation timed out."
          : "MCP operation failed.";
      return { ok: false, output };
    } finally {
      if (transport instanceof StreamableHTTPClientTransport) {
        await releaseSession(transport, signal);
      }
      clearTimeout(timer);
      caller.removeEventListener("abort", abort);
      await transport?.close().catch(() => {});
    }
  }
}
