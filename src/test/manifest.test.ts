import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

interface ForgeManifest {
  contributes: {
    commands: { command: string }[];
    views: Record<string, { id: string; type: string }[]>;
    configuration: {
      properties: Record<string, { scope: string; default: unknown }>;
    };
  };
}

const manifest = JSON.parse(
  readFileSync(resolve(__dirname, "../../package.json"), "utf8"),
) as ForgeManifest;

test("contributes the Forge sidebar and commands", () => {
  assert.ok(
    manifest.contributes.views.forge.some(
      ({ id, type }) => id === "forge.sidebar" && type === "webview",
    ),
  );
  const commands = new Set(manifest.contributes.commands.map(({ command }) => command));
  for (const id of ["newTask", "setApiKey", "openSettings", "openMcpSettings", "cancelTask"]) {
    assert.ok(commands.has(`forge.${id}`), `missing Forge command: ${id}`);
  }
});

test("workspace settings cannot override model routing or approvals", () => {
  const settings = manifest.contributes.configuration.properties;
  for (const name of [
    "provider",
    "model",
    "baseUrl",
    "defaultMode",
    "autoApprove.read",
    "autoApprove.edit",
    "autoApprove.command",
  ]) {
    assert.ok(
      ["machine", "application"].includes(settings[`forge.${name}`].scope),
      `forge.${name} must not be settable by a workspace`,
    );
  }
  assert.equal(settings["forge.autoApprove.edit"].default, false);
  assert.equal(settings["forge.autoApprove.command"].default, false);
});
