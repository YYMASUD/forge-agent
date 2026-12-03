import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { Agent } from "../agent/Agent";
import { createProvider } from "../providers";
import { getPreset } from "../providers/presets";
import type { ExtensionToWebview, Mode, SavedTask } from "../shared/types";
import { Checkpoints } from "../services/checkpoints";
import { collectContext } from "../services/context";
import { mcpForTask } from "../mcp/task";
import { estimateCost } from "../services/cost";
import { DiffService } from "../services/diff";
import { History } from "../services/history";
import { storeApiKey, readApiKey } from "../services/secrets";
import { assertSeparateStorage } from "../services/storage";
import { loadSidebar } from "./html";
import { isRecord, parseSettings, readSettings, storeSettings, validKey } from "./settings";

export const sidebarId = "forge.sidebar";
type Page = "settings" | "newTask" | "chat";
interface Task {
  agent?: Agent;
  controller: AbortController;
  view: vscode.WebviewView | undefined;
}

function hasUnsavedEdits(root: string, path: string): boolean {
  const target = vscode.Uri.file(resolve(root, path)).toString();
  return vscode.workspace.textDocuments.some((doc) => doc.isDirty && doc.uri.toString() === target);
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
  private readonly diff = new DiffService();
  private restoring?: AbortController;
  private historyGeneration = 0;
  private services?: { root: string; history: History; checkpoints: Checkpoints };
  private view?: vscode.WebviewView;
  private ready = false;
  private page?: Page;
  private task?: Task;
  private saving = false;
  private readonly listeners: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {}

  private servicesFor(root: string) {
    if (this.services?.root !== root) {
      const storage = this.context.globalStorageUri.fsPath;
      this.services = {
        root,
        history: new History(storage, root),
        checkpoints: new Checkpoints(storage, root),
      };
    }
    return this.services;
  }

  private async refreshHistory(): Promise<void> {
    const generation = ++this.historyGeneration;
    const root = localRoot();
    const view = this.view;
    try {
      const canonical =
        root && (await assertSeparateStorage(root, this.context.globalStorageUri.fsPath));
      const tasks = canonical ? await this.servicesFor(canonical).history.list() : [];
      if (generation === this.historyGeneration && view === this.view && root === localRoot()) {
        this.send({ type: "history", tasks });
      }
    } catch {
      if (generation === this.historyGeneration && view === this.view && root === localRoot())
        this.error("Forge could not load workspace history.");
    }
  }

  workspaceChanged(): void {
    this.cancel();
    this.restoring?.abort();
    this.send({ type: "history", tasks: [] });
    void this.refreshHistory();
  }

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
    this.historyGeneration++;
    this.restoring?.abort();
    this.view = undefined;
    this.ready = false;
    this.cancel();
    for (const listener of this.listeners.splice(0)) listener.dispose();
  }

  dispose(): void {
    this.detach();
    this.diff.dispose();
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
    this.task.controller.abort();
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
        void this.refreshHistory();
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
        } else if (this.restoring) {
          this.error("Wait for checkpoint restoration to finish.");
          this.send({ type: "done", summary: "Task not started." });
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
        if (typeof message.id === "string") await this.restore(message.id);
        return;
      case "deleteHistory": {
        const root = localRoot();
        if (root && typeof message.id === "string") {
          const canonical = await assertSeparateStorage(root, this.context.globalStorageUri.fsPath);
          if (root !== localRoot()) return;
          const history = this.servicesFor(canonical).history;
          const view = this.view;
          const answer = await vscode.window.showWarningMessage(
            "Delete this saved task summary and its checkpoint links?",
            { modal: true },
            "Delete",
          );
          if (answer === "Delete" && root === localRoot() && view === this.view) {
            await history.delete(message.id);
            await this.refreshHistory();
          }
        }
      }
    }
  }

  private async restore(id: string): Promise<void> {
    const root = localRoot();
    if (!root || this.task || this.restoring) {
      this.error("Stop the active task and open one trusted folder before restoring.");
      return;
    }
    const controller = new AbortController();
    this.restoring = controller;
    try {
      const canonical = await assertSeparateStorage(root, this.context.globalStorageUri.fsPath);
      const { history, checkpoints } = this.servicesFor(canonical);
      if (!(await history.list()).some((task) => task.checkpoints.includes(id))) {
        throw new Error("Unknown checkpoint");
      }
      const path = await checkpoints.target(id);
      controller.signal.throwIfAborted();
      const answer = await vscode.window.showWarningMessage(
        `Undo the Forge edit to "${path}"? If Forge created the file, restoring removes it.`,
        { modal: true },
        "Restore",
      );
      if (answer !== "Restore" || controller.signal.aborted || localRoot() !== root) return;
      if (hasUnsavedEdits(root, path) || hasUnsavedEdits(canonical, path)) {
        this.error("Save or discard unsaved changes in the editor before restoring.");
        return;
      }
      await checkpoints.restore(id, controller.signal);
      void vscode.window.showInformationMessage(`Forge: Restored ${path}.`);
    } catch {
      if (!controller.signal.aborted)
        this.error(
          "Could not restore this checkpoint. Check that the file still matches the Forge edit and that Git is installed.",
        );
    } finally {
      this.restoring = undefined;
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
      if (key) await storeApiKey(this.context.secrets, settings, key);
      await storeSettings(settings);
    } finally {
      this.saving = false;
      this.settingsChanged();
    }
  }

  private async start(text: string, mode: Mode): Promise<void> {
    const view = this.view;
    const task: Task = { view, controller: new AbortController() };
    this.task = task;
    let record: SavedTask | undefined;
    let history: History | undefined;
    const root = localRoot();
    const emit = (event: ExtensionToWebview) => {
      if (record && event.type === "usage") {
        const { inputTokens, outputTokens, cost } = event;
        record.usage = { inputTokens, outputTokens, cost };
      }
      if (record && event.type === "done") record.summary = event.summary;
      if (this.task === task && this.view === view) this.send(event);
    };
    let failure = "Could not start the task. Check the provider settings and API key.";
    try {
      if (!root) {
        failure = "Open one trusted, local workspace folder to run a task.";
        return;
      }
      const settings = readSettings();
      if (!settings) return;
      failure =
        "Cannot run Forge here: the workspace must be separate from private extension storage.";
      const canonical = await assertSeparateStorage(root, this.context.globalStorageUri.fsPath);
      if (this.task !== task || localRoot() !== root) return;
      failure = "Could not start the task. Check the provider settings and API key.";
      const apiKey = await readApiKey(this.context.secrets, settings);
      if (this.task !== task || localRoot() !== root) return;
      const context = await collectContext(
        canonical,
        text,
        task.controller.signal,
        settings.autoApproveRead,
      );
      let mcp: Awaited<ReturnType<typeof mcpForTask>>;
      if (
        mode === "act" &&
        !task.controller.signal.aborted &&
        this.task === task &&
        localRoot() === root
      ) {
        try {
          mcp = await mcpForTask(this.context.globalStorageUri.fsPath);
        } catch {
          emit({
            type: "error",
            message:
              "MCP is disabled for this task. Check the configuration with Forge: Open MCP Settings.",
          });
        }
      }
      if (this.task !== task || localRoot() !== root || task.controller.signal.aborted) return;
      if (this.saving || JSON.stringify(settings) !== JSON.stringify(readSettings())) {
        failure = "Forge settings changed during startup. Start the task again.";
        return;
      }
      const preset = getPreset(settings.provider)!;
      const model = settings.model || preset.defaultModel;
      const services = this.servicesFor(canonical);
      history = services.history;
      record = {
        id: randomUUID(),
        timestamp: Date.now(),
        prompt: text,
        mode,
        modelLabel: `${preset.label} · ${model}`,
        summary: "",
        checkpoints: [],
      };
      const config = vscode.workspace.getConfiguration("forge");
      const agent = new Agent({
        mode,
        provider: createProvider({ ...settings, apiKey }),
        context,
        extraToolInstructions: mcp?.instructions,
        onApprovalRequested: async (_id, _tool, prepared) => {
          if (prepared.edit) await this.diff.show(prepared.edit);
        },
        maxSteps: integer(config.get("maxSteps"), 100, 30),
        autoApprove: {
          read: settings.autoApproveRead,
          edit: settings.autoApproveEdit,
          command: settings.autoApproveCommand,
        },
        toolContext: {
          mcp: mcp?.hub,
          workspaceRoot: canonical,
          commandTimeoutSeconds: integer(config.get("commandTimeoutSeconds"), 600, 120),
          askFollowup,
          beforeEdit: async (edit, signal) => {
            const editorChanged = () =>
              localRoot() !== root ||
              hasUnsavedEdits(root, edit.path) ||
              hasUnsavedEdits(canonical, edit.path);
            if (editorChanged()) {
              emit({
                type: "error",
                message:
                  "Edit skipped: the workspace changed or the file has unsaved editor changes.",
              });
              throw new Error("Workspace changed or editor has unsaved changes.");
            }
            const id = await services.checkpoints.snapshot(edit, signal).catch((error: unknown) => {
              if (!signal.aborted)
                emit({
                  type: "error",
                  message:
                    "Edit skipped: Forge could not create a checkpoint. Check that Git is installed and the file still matches the preview.",
                });
              throw error;
            });
            signal.throwIfAborted();
            if (editorChanged()) throw new Error("Editor changed.");
            return () => {
              record?.checkpoints.push(id);
            };
          },
        },
        estimateCost: (usage) => estimateCost(settings.provider, model, usage),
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
      if (record && history && task.agent) {
        try {
          await history.save(record);
          if (localRoot() === root && this.ready) await this.refreshHistory();
        } catch {
          if (view === this.view && localRoot() === root)
            this.error("Could not save this task to workspace history.");
        }
      }
    }
  }
}
