import { execFile, spawn, type ChildProcess } from "node:child_process";
import { isAbsolute, join, relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type * as vscode from "vscode";
import type { ToolResult } from "../../shared/types";
import { toolFolders } from "./roots";
import type { ToolPreparer } from "./types";
import { resolveWorkspacePath } from "./workspacePath";

type VSCode = typeof import("vscode");

const maxCommandLength = 4_096;
const maxOutputLength = 16_000;
// Format controls (Cf), including Unicode Bidi_Control, can disguise the approval preview.
const unsafeText = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const terminalName = "Forge Command";
const canceled = "Command canceled.";
const timedOut = "Command timed out.";
const terminalClosed = "The command terminal was closed.";
const workspaceChanged = "The command requires the original, trusted local workspace folder.";

// Supply only ordinary shell/build environment variables, not the extension host's
// credentials (including any PAT). An approved shell is not a sandbox.
const shellVariables = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "COMSPEC",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "PROGRAMDATA",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "HOME",
  "USER",
  "USERNAME",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "JAVA_HOME",
]);

interface CommandRun {
  command: string;
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
  hasWorkspace(): boolean;
}

function failure(output: string): ToolResult {
  return { ok: false, output };
}

function interrupted(message: string, started: boolean): ToolResult {
  return failure(
    started ? `${message} Processes started by the command may still be running.` : message,
  );
}

function abortMessage(signal: AbortSignal): string {
  return signal.reason === timedOut ? timedOut : canceled;
}

function exitResult(code: number | null | undefined, signal?: NodeJS.Signals | null): ToolResult {
  if (signal) {
    return failure(`Command ended with signal ${signal}.`);
  }
  if (typeof code !== "number") {
    return failure("The shell did not report an exit code.");
  }
  return { ok: code === 0, output: `Command exited with code ${code}.` };
}

class CapturedOutput {
  private text = "";
  private truncated = false;

  append(chunk: string): string {
    const accepted = chunk.slice(0, maxOutputLength - this.text.length);
    this.text += accepted;
    this.truncated ||= chunk.length > accepted.length;
    return accepted;
  }

  result(status: ToolResult): ToolResult {
    // Redact the combined capture (a token can span read chunks). This is best
    // effort for recognizable credentials, not a filter for the terminal UI.
    const clean = stripVTControlCharacters(this.text)
      .replace(/\r\n?/g, "\n")
      .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === "\n" || char === "\t" ? char : ""))
      .replace(/\b(?:(?:gh[pousr]_|github_pat_)[\w-]*|sk-[\w-]{12,})/g, "[redacted]")
      .replace(/\b(Bearer[ \t]+)[\w.~+/=-]+/gi, "$1[redacted]")
      .replace(
        /\b([A-Z0-9_]*(?:_TOKEN|_PAT|_API_KEY|_PASSWORD|_SECRET)|PAT|TOKEN|API_KEY|PASSWORD|SECRET)(["']?[ \t]*[:=][ \t]*)(?:"[^"\n]*"?|'[^'\n]*'?|[^ \t\n,}]+)/gi,
        "$1$2[redacted]",
      )
      .trimEnd();
    const heading = status.output + (clean ? "\n\n" : "");
    const truncated = this.truncated || heading.length + clean.length > maxOutputLength;
    const notice = truncated ? "\n[Output truncated.]" : "";
    const excerpt = clean
      .slice(0, maxOutputLength - heading.length - notice.length)
      .replace(/[\uD800-\uDBFF]$/u, "");
    return {
      ok: status.ok,
      output: heading + excerpt + notice,
    };
  }
}

function isLocalAbsolute(path: unknown): path is string {
  return (
    typeof path === "string" &&
    !unsafeText.test(path) &&
    isAbsolute(path) &&
    (process.platform === "win32" ? /^[A-Z]:[\\/]/i.test(path) : !path.startsWith("//"))
  );
}

function isFolderUri(uri: vscode.Uri | undefined, path: string): boolean {
  return (
    uri?.scheme === "file" &&
    !uri.authority &&
    isLocalAbsolute(uri.fsPath) &&
    relative(path, uri.fsPath) === ""
  );
}

function windowsSystemProgram(name: string): string | undefined {
  const systemRoot = process.env.SystemRoot;
  return isLocalAbsolute(systemRoot) ? join(systemRoot, "System32", name) : undefined;
}

// VS Code 1.90 has neither shell execution events nor a public output stream.
interface ShellExecution {
  read(): AsyncIterable<string>;
}

interface ShellIntegration {
  readonly cwd?: vscode.Uri;
  executeCommand(commandLine: string): ShellExecution;
}

interface IntegrationWindow {
  onDidChangeTerminalShellIntegration?: vscode.Event<{
    terminal: vscode.Terminal;
    shellIntegration: ShellIntegration;
  }>;
  onDidEndTerminalShellExecution?: vscode.Event<{
    terminal: vscode.Terminal;
    execution: ShellExecution;
    exitCode: number | undefined;
  }>;
}

async function tryIntegratedTerminal(
  api: VSCode,
  run: CommandRun,
  startupMs: number,
): Promise<ToolResult | undefined> {
  const window: VSCode["window"] & IntegrationWindow = api.window;
  const shellPath = api.env.shell;
  if (
    !isLocalAbsolute(shellPath) ||
    typeof window.onDidChangeTerminalShellIntegration !== "function" ||
    typeof window.onDidEndTerminalShellExecution !== "function"
  ) {
    return undefined;
  }
  const onIntegration = window.onDidChangeTerminalShellIntegration;
  const onEnd = window.onDidEndTerminalShellExecution;
  const subscriptions: vscode.Disposable[] = [];
  const output = new CapturedOutput();
  let terminal: (vscode.Terminal & { readonly shellIntegration?: ShellIntegration }) | undefined;
  let reader: AsyncIterator<string> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  let attempted = false;
  const captureFailed = () =>
    output.result(interrupted("Could not capture the integrated shell execution.", attempted));

  try {
    return await new Promise<ToolResult | undefined>((resolve) => {
      let settled = false;
      let streamEnded = false;
      let status: ToolResult | undefined;
      let execution: ShellExecution | undefined;
      const finish = (result: ToolResult | undefined) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };
      const finishIfComplete = () => {
        if (streamEnded && status) {
          finish(output.result(status));
        }
      };

      onAbort = () => finish(output.result(interrupted(abortMessage(run.signal), attempted)));
      run.signal.addEventListener("abort", onAbort, { once: true });
      if (run.signal.aborted) {
        onAbort();
        return;
      }

      const start = (integration: ShellIntegration | undefined) => {
        if (
          settled ||
          attempted ||
          !terminal ||
          typeof integration?.executeCommand !== "function" ||
          !isFolderUri(integration.cwd, run.cwd)
        ) {
          return;
        }
        if (!run.hasWorkspace()) {
          finish(failure(workspaceChanged));
          return;
        }
        // Once dispatch has been attempted, never retry the command in another shell.
        attempted = true;
        clearTimeout(timer);
        try {
          execution = integration.executeCommand(run.command);
          const iterator = execution.read()[Symbol.asyncIterator]();
          reader = iterator;
          terminal.show(true);
          void (async () => {
            while (!settled) {
              const next = await iterator.next();
              if (next.done || settled) {
                break;
              }
              output.append(next.value);
            }
            streamEnded = true;
            finishIfComplete();
          })().catch(() => finish(captureFailed()));
        } catch {
          finish(captureFailed());
        }
      };
      subscriptions.push(
        window.onDidCloseTerminal((closed) => {
          if (closed === terminal) {
            finish(output.result(interrupted(terminalClosed, attempted)));
          }
        }),
      );
      subscriptions.push(
        onIntegration(({ terminal: changed, shellIntegration }) => {
          if (changed === terminal) {
            start(shellIntegration);
          }
        }),
      );
      subscriptions.push(
        onEnd((event) => {
          if (event.terminal === terminal && event.execution === execution) {
            status = exitResult(event.exitCode);
            finishIfComplete();
          }
        }),
      );
      terminal = window.createTerminal({
        name: terminalName,
        cwd: api.Uri.file(run.cwd),
        // Select the executable explicitly so VS Code does not merge profile env.
        shellPath,
        env: run.env,
        strictEnv: true,
        isTransient: true,
        hideFromUser: true,
      });
      timer = setTimeout(() => finish(undefined), startupMs);
      start(terminal.shellIntegration);
    });
  } catch {
    return attempted ? captureFailed() : undefined;
  } finally {
    clearTimeout(timer);
    if (onAbort) {
      run.signal.removeEventListener("abort", onAbort);
    }
    for (const subscription of subscriptions) {
      subscription.dispose();
    }
    terminal?.dispose();
    if (reader?.return) {
      // The VS Code stream can be waiting on terminal data; don't hold up cancellation.
      void Promise.resolve()
        .then(() => reader?.return?.())
        .catch(() => undefined);
    }
  }
}

async function stopChild(child: ChildProcess, env: Record<string, string>): Promise<void> {
  const { pid } = child;
  if (!pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    if (process.platform !== "win32") {
      process.kill(-pid, "SIGKILL"); // This child was started in its own process group.
      return;
    }
    const taskkill = windowsSystemProgram("taskkill.exe");
    if (taskkill) {
      // Best effort for ordinary descendants. Detached processes may survive.
      const stopped = await new Promise<boolean>((resolve) => {
        execFile(
          taskkill,
          ["/PID", String(pid), "/T", "/F"],
          { env, windowsHide: true, timeout: 1_000 },
          (error) => resolve(!error),
        );
      });
      if (stopped) {
        return;
      }
    }
  } catch {
    // Fall through to direct child termination if the tree kill failed.
  }
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGKILL");
    } catch {
      // The process may have already exited.
    }
  }
}

async function runPseudoterminal(api: VSCode, run: CommandRun): Promise<ToolResult> {
  const write = new api.EventEmitter<string>();
  const output = new CapturedOutput();
  let terminal: vscode.Terminal | undefined;
  let onAbort: (() => void) | undefined;
  let termination: Promise<void> | undefined;
  try {
    return await new Promise<ToolResult>((resolve) => {
      let settled = false;
      let child: ReturnType<typeof spawn> | undefined;
      const finish = (status: ToolResult, stop = false) => {
        if (settled) {
          return;
        }
        settled = true;
        if (stop && child) {
          termination = stopChild(child, run.env);
          child.stdout?.destroy();
          child.stderr?.destroy();
          child.unref();
        }
        resolve(output.result(status));
      };
      onAbort = () => finish(interrupted(abortMessage(run.signal), !!child), true);
      run.signal.addEventListener("abort", onAbort, { once: true });
      if (run.signal.aborted) {
        onAbort();
        return;
      }
      const startFailed = () =>
        finish(
          interrupted("Could not start or capture the local shell command.", !!child?.pid),
          true,
        );
      const capture = (chunk: string) => {
        if (!settled) {
          const accepted = output.append(chunk);
          if (accepted) {
            write.fire(accepted.replace(/\r?\n/g, "\r\n"));
          }
        }
      };
      const pty: vscode.Pseudoterminal = {
        onDidWrite: write.event,
        open: () => {
          if (settled || child) {
            return;
          }
          if (!run.hasWorkspace()) {
            finish(failure(workspaceChanged));
            return;
          }
          try {
            const win = process.platform === "win32";
            child = spawn(run.command, {
              shell: win ? (windowsSystemProgram("cmd.exe") ?? "cmd.exe") : "/bin/sh",
              cwd: run.cwd,
              env: run.env,
              detached: !win,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            });
            child.once("error", startFailed);
            child.once("close", (code, signal) => finish(exitResult(code, signal)));
            for (const stream of [child.stdout, child.stderr]) {
              stream?.setEncoding("utf8").on("data", capture).once("error", startFailed);
            }
            write.fire(`$ ${run.command}\r\n`);
          } catch {
            startFailed();
          }
        },
        close: () => finish(interrupted(terminalClosed, !!child), true),
        handleInput: (data) => {
          if (data.includes("\x03")) {
            finish(interrupted(canceled, !!child), true);
          }
        },
      };
      try {
        terminal = api.window.createTerminal({ name: terminalName, pty, isTransient: true });
        terminal.show(true);
      } catch {
        startFailed();
      }
    });
  } finally {
    if (onAbort) {
      run.signal.removeEventListener("abort", onAbort);
    }
    terminal?.dispose();
    write.dispose();
    await termination;
  }
}

export const prepareRunCommand: ToolPreparer = (params, context) => {
  const raw = params.command;
  if (typeof raw !== "string") {
    throw new Error("execute_command requires a command.");
  }
  if (raw.length > maxCommandLength || unsafeText.test(raw)) {
    throw new Error(
      `Use a single command of up to ${maxCommandLength} characters without controls.`,
    );
  }
  const command = raw.trim();
  if (!command) {
    throw new Error("execute_command requires a command.");
  }
  const { signal, commandTimeoutSeconds } = context;
  const folders = toolFolders(context);
  const requested = params.folder?.trim();
  const selected = requested ? folders.find((folder) => folder.name === requested) : folders[0];
  if (!selected) {
    throw new Error(
      `execute_command folder must be one of: ${folders.map((folder) => folder.name).join(", ")}.`,
    );
  }
  const workspaceRoot = selected.path;
  if (!isLocalAbsolute(workspaceRoot)) {
    throw new Error("Open a local workspace folder before running a command.");
  }

  return {
    preview: folders.length > 1 ? `[${selected.name}] ${command}` : command,
    async run() {
      if (signal.aborted) {
        return failure(canceled);
      }
      let cwd: string;
      try {
        const root = await resolveWorkspacePath(workspaceRoot, ".", { allowRoot: true });
        if (!root.exists || !isLocalAbsolute(root.absolute)) {
          return failure(workspaceChanged);
        }
        cwd = root.absolute;
      } catch {
        return failure(signal.aborted ? canceled : workspaceChanged);
      }
      if (signal.aborted) {
        return failure(canceled);
      }
      // Agent can auto-approve only this exact command. Never launch a shell for it.
      if (command === "pwd") {
        return { ok: true, output: cwd };
      }

      if (!Number.isFinite(commandTimeoutSeconds) || commandTimeoutSeconds <= 0) {
        return failure("Invalid command timeout.");
      }
      let api: VSCode;
      try {
        // VS Code 1.90 provides the API through its CommonJS module loader.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        api = require("vscode") as VSCode;
      } catch {
        return failure("Shell commands must be run inside VS Code.");
      }
      const hasWorkspace = () =>
        !api.env.remoteName &&
        api.workspace.isTrusted &&
        api.workspace.workspaceFolders?.some((folder) =>
          folders.some((item) => isFolderUri(folder.uri, item.path)),
        ) === true;
      if (!hasWorkspace()) {
        return failure(workspaceChanged);
      }
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(process.env)) {
        const key = process.platform === "win32" ? name.toUpperCase() : name;
        if (value !== undefined && shellVariables.has(key)) {
          env[name] = value;
        }
      }
      const timeoutMs = Math.min(commandTimeoutSeconds, 600) * 1000;
      const controller = new AbortController();
      const onCancel = () => controller.abort(canceled);
      signal.addEventListener("abort", onCancel, { once: true });
      if (signal.aborted) {
        onCancel();
      }
      const timer = setTimeout(() => controller.abort(timedOut), timeoutMs);
      const run = { command, cwd, env, signal: controller.signal, hasWorkspace };
      try {
        const integrated = await tryIntegratedTerminal(api, run, Math.min(1_500, timeoutMs / 3));
        return integrated ?? (await runPseudoterminal(api, run));
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onCancel);
      }
    },
  };
};
