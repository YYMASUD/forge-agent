import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  const root = await mkdtemp(join(await realpath(tmpdir()), "forge-electron-"));
  try {
    const project = join(root, "project");
    const profile = join(root, "profile");
    await mkdir(project);
    await mkdir(join(profile, "User"), { recursive: true });
    await writeFile(
      join(profile, "User", "settings.json"),
      JSON.stringify({
        "telemetry.telemetryLevel": "off",
        "extensions.autoCheckUpdates": false,
        "extensions.autoUpdate": false,
        "workbench.startupEditor": "none",
      }),
    );
    await runTests({
      version: "1.90.0",
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: resolve(__dirname, "../../.."),
      extensionTestsPath: join(__dirname, "suite.js"),
      extensionTestsEnv: { FORGE_TEST_ROOT: root },
      launchArgs: [
        project,
        `--user-data-dir=${profile}`,
        `--extensions-dir=${join(root, "extensions")}`,
        "--disable-extensions",
        "--disable-telemetry",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--password-store=basic",
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
