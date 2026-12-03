import * as vscode from "vscode";
import { Agent } from "../agent/Agent";
import { createProvider } from "../providers";
import { getPreset } from "../providers/presets";
import type { ExtensionToWebview, Mode } from "../shared/types";
import { loadSidebar } from "./html";
import { credentialScope, readApiKey } from "./credentialScope";
import { isRecord, parseSettings, readSettings, storeSettings, validKey } from "./settings";

export const sidebarId = "forge.sidebar";
type Page = "settings" | "newTask" | "chat";
interface Task {
  agent?: Agent;
  view: vscode.WebviewView | undefined;
}

function localRoot(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  return vscode.workspace.isTrusted && folders?.length === 1 && folders[0].uri.scheme === "file"
    ? folders[0].uri.fsPath
    : undefined;
}

function integer(value: unknown, max: number, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max
    ? value
    : fallback;
}

async function askFollowup(question: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const token = new vscode.CancellationTokenSource();
  const cancel = () => token.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const answer = await vscode.window.showInputBox(
      { title: "Forge: Model follow-up (answer shared with provider)", prompt: question },
      token.token,
    );
    if (answer === undefined) throw new Error("Dismissed");
    return answer;
  } finally {
    signal.removeEventListener("abort", cancel);
    token.dispose();
  }
}

export class ForgeSidebar implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private ready = false;
  private page?: Page;
  private task?: Task;
  private saving = false;
  private readonly listeners: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.detach();
    this.view = view;
    this.listeners.push(
      view.onDidDispose(() => this.detach()),
      view.webview.onDidReceiveMessage((message: unknown) => {
        if (this.view === view) {
          void this.receive(message).catch(() => {
            if (this.view === view) this.error("Forge could not complete the sidebar request.");
          });
        }
      }),
    );
    loadSidebar(view.webview, this.context.extensionUri);
  }

  private detach(): void {
    this.view = undefined;
    this.ready = false;
    this.cancel();
    for (const listener of this.listeners.splice(0)) listener.dispose();
  }

  dispose(): void {
    this.detach();
  }

  private send(message: ExtensionToWebview): void {
    if (this.ready && this.view) {
      void this.view.webview.postMessage(message).then(undefined, () => {});
    }
  }

  private error(message: string): void {
    this.send({ type: "error", message });
  }

  settingsChanged(): void {
    if (!this.ready || this.saving) return;
    const settings = readSettings();
    if (settings) this.send({ type: "settings", settings });
    else {
      // Offer an editable recovery form; do not silently run with fallback settings.
      this.send({
        type: "settings",
        settings: {
          provider: "openai",
          model: "",
          baseUrl: "",
          autoApproveRead: false,
          autoApproveEdit: false,
          autoApproveCommand: false,
          defaultMode: "plan",
        },
      });
      this.error(
        "Invalid Forge configuration. Review and save your settings before starting a task.",
      );
    }
  }

  private navigate(): void {
    if (this.ready && this.page) {
      this.send({ type: "navigate", page: this.page });
      this.page = undefined;
    }
  }

  async open(page: Page): Promise<void> {
    this.page = page;
    try {
      await vscode.commands.executeCommand(`${sidebarId}.focus`);
      this.navigate();
    } catch {
      void vscode.window.showErrorMessage("Forge: Unable to open the sidebar.");
    }
  }

  cancel(): boolean {
    if (!this.task) return false;
    if (this.task.agent) this.task.agent.cancel();
    else {
      // Invalidate pending SecretStorage reads before an Agent exists.
      this.task = undefined;
      this.send({ type: "done", summary: "Task canceled." });
    }
    return true;
  }

  private async receive(message: unknown): Promise<void> {
    if (!isRecord(message)) return;
    switch (message.type) {
      case "ready":
        this.ready = true;
        this.settingsChanged();
        this.navigate();
        return;
      case "cancel":
        this.cancel();
        return;
    }
    if (!this.ready) return;
    if (!vscode.workspace.isTrusted) {
      this.cancel();
      this.error("Forge requires a trusted workspace.");
      if (message.type === "newTask") this.send({ type: "done", summary: "Task not started." });
      return;
    }
    switch (message.type) {
      case "approve":
        if (typeof message.id === "string" && typeof message.approved === "boolean") {
          this.task?.agent?.approve(message.id, message.approved);
        }
        return;
      case "newTask":
        if (this.task) {
          this.error("A task is already running.");
          if (this.task.view !== this.view)
            this.send({ type: "done", summary: "Previous task is stopping. Try again." });
        } else if (
          typeof message.text === "string" &&
          message.text.length <= 20_000 &&
          message.text.trim() &&
          (message.mode === "plan" || message.mode === "act") &&
          !this.saving
        ) {
          await this.start(message.text, message.mode);
        } else {
          this.error("Enter a valid task and mode after settings finish saving.");
          this.send({ type: "done", summary: "Task not started." });
        }
        return;
      case "saveSettings":
        await this.save(message.settings);
        return;
      case "restoreCheckpoint":
        this.error("Checkpoints are not available in this version.");
    }
  }

  private async save(raw: unknown): Promise<void> {
    const settings = parseSettings(raw);
    if (!settings || !isRecord(raw) || (raw.apiKey !== undefined && !validKey(raw.apiKey))) {
      this.error("Invalid settings. Check the provider, model, URL, and approval options.");
      return;
    }
    if (this.saving) {
      this.error("Settings are still being saved.");
      return;
    }
    this.saving = true;
    try {
      const key = raw.apiKey?.trim();
      if (key) await this.context.secrets.store(credentialScope(settings).key, key);
      await storeSettings(settings);
    } finally {
      this.saving = false;
      this.settingsChanged();
    }
  }

  private async start(text: string, mode: Mode): Promise<void> {
    const view = this.view;
    const task: Task = { view };
    this.task = task;
    const emit = (event: ExtensionToWebview) => {
      if (this.task === task && this.view === view) this.send(event);
    };
    let failure = "Could not start the task. Check the provider settings and API key.";
    try {
      const root = localRoot();
      if (!root) {
        failure = "Open one trusted, local workspace folder to run a task.";
        return;
      }
      const settings = readSettings();
      if (!settings) return;
      const apiKey = await readApiKey(this.context.secrets, settings);
      if (this.task !== task || localRoot() !== root) return;
      if (this.saving || JSON.stringify(settings) !== JSON.stringify(readSettings())) {
        failure = "Forge settings changed during startup. Start the task again.";
        return;
      }
      const preset = getPreset(settings.provider)!;
      const prices = preset.prices?.[settings.model || preset.defaultModel];
      const config = vscode.workspace.getConfiguration("forge");
      const agent = new Agent({
        mode,
        provider: createProvider({ ...settings, apiKey }),
        maxSteps: integer(config.get("maxSteps"), 100, 30),
        autoApprove: {
          read: settings.autoApproveRead,
          edit: settings.autoApproveEdit,
          command: settings.autoApproveCommand,
        },
        toolContext: {
          workspaceRoot: root,
          commandTimeoutSeconds: integer(config.get("commandTimeoutSeconds"), 600, 120),
          askFollowup,
        },
        estimateCost: prices
          ? ({ inputTokens, outputTokens }) =>
              (inputTokens * prices.input + outputTokens * prices.output) / 1_000_000
          : undefined,
        emit,
      });
      task.agent = agent;
      await agent.run(text);
    } catch {
      // Never forward arbitrary SDK, configuration, or SecretStorage exceptions.
      if (task.agent) {
        emit({ type: "error", message: "Forge could not complete the task." });
        emit({ type: "done", summary: "Task stopped." });
      }
    } finally {
      if (!task.agent) {
        emit({ type: "error", message: failure });
        emit({ type: "done", summary: "Task not started." });
      }
      if (this.task === task) this.task = undefined;
    }
  }
}
