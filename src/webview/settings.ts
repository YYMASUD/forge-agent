import * as vscode from "vscode";
import { getPreset } from "../providers/presets";
import type { SidebarSettings } from "../shared/types";

const keys = {
  provider: "provider",
  model: "model",
  baseUrl: "baseUrl",
  autoApproveRead: "autoApprove.read",
  autoApproveEdit: "autoApprove.edit",
  autoApproveCommand: "autoApprove.command",
  defaultMode: "defaultMode",
} satisfies Record<keyof SidebarSettings, string>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function line(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && !/[\p{Cc}]/u.test(value);
}

export function validKey(value: unknown): value is string {
  return line(value, 8192);
}

function validUrl(value: unknown): value is string {
  if (!line(value, 2048)) return false;
  if (!value.trim()) return true;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      !url.hash &&
      [...url.searchParams.keys()].every((key) => key === "api-version")
    );
  } catch {
    return false;
  }
}

export function parseSettings(raw: unknown): SidebarSettings | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.provider !== "string" ||
    !getPreset(raw.provider) ||
    !line(raw.model, 512) ||
    !validUrl(raw.baseUrl) ||
    typeof raw.autoApproveRead !== "boolean" ||
    typeof raw.autoApproveEdit !== "boolean" ||
    typeof raw.autoApproveCommand !== "boolean" ||
    (raw.defaultMode !== "act" && raw.defaultMode !== "plan")
  ) {
    return undefined;
  }
  return {
    provider: raw.provider,
    model: raw.model.trim(),
    baseUrl: raw.baseUrl.trim(),
    autoApproveRead: raw.autoApproveRead,
    autoApproveEdit: raw.autoApproveEdit,
    autoApproveCommand: raw.autoApproveCommand,
    defaultMode: raw.defaultMode,
  };
}

export function readSettings(): SidebarSettings | undefined {
  const config = vscode.workspace.getConfiguration("forge");
  return parseSettings(
    Object.fromEntries(Object.entries(keys).map(([key, setting]) => [key, config.get(setting)])),
  );
}

export async function storeSettings(settings: SidebarSettings): Promise<void> {
  const config = vscode.workspace.getConfiguration("forge");
  // Updates are not transactional. Never leave the next provider's key routed
  // to the previous provider's override if a later write fails or VS Code exits.
  if (config.get("provider") !== settings.provider && config.get("baseUrl")) {
    await config.update("baseUrl", "", vscode.ConfigurationTarget.Global);
  }
  for (const key of Object.keys(keys) as (keyof SidebarSettings)[]) {
    if (vscode.workspace.getConfiguration("forge").get(keys[key]) !== settings[key]) {
      await config.update(keys[key], settings[key], vscode.ConfigurationTarget.Global);
    }
  }
}
