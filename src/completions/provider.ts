import * as vscode from "vscode";
import { createProvider } from "../providers";
import { getPreset } from "../providers/presets";
import type { LLMProvider } from "../providers/types";
import { readApiKey } from "../services/secrets";
import { readSettings } from "../webview/settings";
import {
  buildCompletionMessages,
  maxCompletionPrefix,
  maxCompletionSuffix,
  sanitizeCompletion,
} from "./prompt";

const requestTimeoutMs = 4_000;
const maxDocumentChars = 400_000;

export const inlineCompletionsEnabled = "inlineCompletions.enabled";

/**
 * Opt-in inline suggestions. They use the same provider and credential as chat, but
 * deliberately no tools, no history, no MCP, and no checkpoints: a completion is a
 * single bounded request that can be canceled by typing.
 */
export class InlineCompletions implements vscode.Disposable {
  private readonly registration: vscode.Disposable;
  private cached?: { key: string; provider: LLMProvider };

  constructor(private readonly context: vscode.ExtensionContext) {
    this.registration = vscode.languages.registerInlineCompletionItemProvider(
      { pattern: "**" },
      {
        provideInlineCompletionItems: (document, position, _context, token) =>
          this.provide(document, position, token),
      },
    );
  }

  private provider(cfg: {
    provider: string;
    model: string;
    baseUrl: string;
    apiKey: string;
  }): LLMProvider {
    const key = JSON.stringify(cfg);
    if (this.cached?.key !== key) {
      this.cached = { key, provider: createProvider(cfg) };
    }
    return this.cached.provider;
  }

  private async provide(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.InlineCompletionItem[] | undefined> {
    const config = vscode.workspace.getConfiguration("forge");
    if (config.get<boolean>(inlineCompletionsEnabled) !== true) return undefined;
    if (!vscode.workspace.isTrusted || vscode.env.remoteName) return undefined;
    if (document.uri.scheme !== "file" || document.lineCount < 2) return undefined;
    const full = document.getText();
    if (full.length > maxDocumentChars) return undefined;

    const settings = readSettings();
    const preset = settings && getPreset(settings.provider);
    if (!settings || !preset) return undefined;
    let apiKey = "";
    try {
      apiKey = await readApiKey(this.context.secrets, settings);
    } catch {
      if (preset.requiresApiKey) return undefined;
    }
    if (preset.requiresApiKey && !apiKey) return undefined;

    const offset = document.offsetAt(position);
    const prefix = full.slice(Math.max(0, offset - maxCompletionPrefix), offset);
    const suffix = full.slice(offset, Math.min(full.length, offset + maxCompletionSuffix));
    if (!prefix.trim() || token.isCancellationRequested) return undefined;

    const controller = new AbortController();
    const cancellation = token.onCancellationRequested(() => controller.abort());
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const provider = this.provider({
        provider: settings.provider,
        model: settings.model || preset.defaultModel,
        baseUrl: settings.baseUrl,
        apiKey,
      });
      const request = buildCompletionMessages(prefix, suffix);
      const response = await provider.stream(
        request.system,
        request.messages,
        () => {},
        controller.signal,
      );
      if (token.isCancellationRequested || controller.signal.aborted) return undefined;
      const text = sanitizeCompletion(response.text, suffix);
      return text
        ? [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))]
        : undefined;
    } catch {
      // Inline suggestions are best-effort: network and provider errors stay silent.
      return undefined;
    } finally {
      clearTimeout(timer);
      cancellation.dispose();
    }
  }

  dispose(): void {
    this.registration.dispose();
  }
}
