# Forge – AI Coding Agent for Any Model

[![CI](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Forge is a VS Code extension in development. The goal is to let you choose a model, review its plan, and decide which actions it can take in your workspace. You can attach screenshots to a task, work across multi-root workspaces, and opt in to inline code suggestions.

You can use Forge with a hosted provider or a local model server. Install the VSIX from GitHub Releases or build from source; no Marketplace account is required.

## Install the VSIX

For the tagged build, download `forge-agent-0.2.0.vsix` from the [v0.2.0 GitHub Release](https://github.com/YYMASUD/forge-agent/releases/tag/v0.2.0). If the asset is not yet available, [build from source](#run-forge-locally) instead. In VS Code 1.90 or later, run **Extensions: Install from VSIX…** and choose the downloaded file, or install it from a terminal:

```sh
code --install-extension ./forge-agent-0.2.0.vsix
```

Open a trusted local folder, select **Forge** in the Activity Bar, and open Forge settings to choose your provider and model. Git must be installed for file edits and checkpoints.

## Run Forge locally

You’ll need Git, Node.js 22.13 or later in the 22.x series with npm, and VS Code 1.90.0 or later in the 1.x series (`^1.90.0`). From your local checkout, run:

```sh
npm ci
npm run compile
```

1. Open the `forge-agent` folder in VS Code.
2. Press **F5** to launch the Extension Development Host.
3. Open a trusted local workspace in the new window and select **Forge** in the Activity Bar.
4. Open Forge settings and choose a provider and model. Save an API key if the provider requires one. For local models, start your model server first and check its base URL.
5. Select **Plan** and try “List the top-level files and explain the project structure.” Switch to **Act** for a new task that needs edits or commands.

Available commands:

| Command ID                      | Current behavior                                               |
| ------------------------------- | -------------------------------------------------------------- |
| `forge.newTask`                 | Open the task composer.                                        |
| `forge.setApiKey`               | Save a key for the selected provider in VS Code SecretStorage. |
| `forge.openSettings`            | Open settings in the Forge sidebar.                            |
| `forge.openMcpSettings`         | Edit the user-owned MCP server configuration.                  |
| `forge.cancelTask`              | Cancel the current run, including a pending approval.          |
| `forge.toggleInlineCompletions` | Turn opt-in inline suggestions on or off.                      |

## Plan, act, and approve

Planning and execution have different permissions:

- **Plan:** Forge uses permitted workspace context to propose a plan. It does not edit files or run commands in this mode.
- **Act:** After you choose to proceed, Forge previews proposed changes and shows the commands it wants to run. Approving a plan does not approve individual tool actions. You can decline a request without it running.

**Trust boundary:** The extension host, not the model or webview, checks workspace trust, tool requests, and approval settings. Repository content, model output, and external tool responses are untrusted input; none of them can grant approval.

File tools use workspace-relative paths and reject traversal, symbolic links, and protected credential files. Shell commands are not sandboxed: they run with your permissions after you approve them. The command auto-approval setting only covers Forge's built-in `pwd` query, which does not start a shell.

### Attach screenshots

Paste, drop, or choose up to four PNG, JPEG, or WebP images from the task composer, then describe what the model should look at. Images are held in memory for that task only: Forge does not write them to disk, settings, or history. The extension host rechecks the real image signature, size (5 MB each, 10 MB total), and count before anything is sent, and providers receive them as base64 image parts. Image token accounting is provider-specific, so the displayed cost can undercount image input. Models that do not accept images will return a provider error; switch models or remove the attachments. See [docs/attachments.md](docs/attachments.md).

### Multi-root workspaces

Open more than one local folder and Forge exposes all of them. The composer shows a folder selector; commands run in the selected folder. File tools use a folder-qualified path such as `web/src/index.ts`, and bare paths are rejected while several folders are open so an edit can never land in the wrong repository. Checkpoints, diffs, and history are shared across the opened folders, and the sidebar records which folder a checkpoint belongs to. Mixed local/remote workspaces are refused, as are folders that overlap Forge's private storage. See [docs/multi-root.md](docs/multi-root.md).

### Inline completions

Inline suggestions are off by default. Turn them on with **Forge: Toggle Inline Completions** or `forge.inlineCompletions.enabled`. Each suggestion is a single bounded request (about 6,000 characters of prefix, 2,000 of suffix, four-second timeout) using the selected provider and credential, with no tools, conversation history, MCP servers, or checkpoints. Nothing is sent while the setting is off, the workspace is untrusted, or the editor is remote, and typing cancels the request. Suggestions are best-effort: provider errors stay silent so typing is never interrupted. See [docs/inline-completions.md](docs/inline-completions.md).

Forge stores provider keys in VS Code `SecretStorage`, not in workspace settings. When agent tasks use a remote provider, prompts and any workspace context sent with them leave your machine. Review what you share and only configure endpoints you trust.

## Workspace context, history, and undo

With **Auto-approve read** on, a task can send the workspace tree and open tab names to the selected provider. Add `@file:src/app.ts` to include file text, `@folder:src` for a directory listing, or `@problems` for editor diagnostics. Quote paths with spaces (`@file:"notes/todo list.md"`). Context is size-limited; ignored files and protected paths are excluded. Turn off automatic reads to omit this startup context and review individual read tool requests instead.

For an edit requiring approval, Forge opens a read-only diff first. Even with edit auto-approval enabled, Forge snapshots the file before writing. Git must be installed; a failed snapshot prevents the edit. Checkpoints live in extension storage, not in your project's Git history, and cover only Forge's file edits, **not shell commands**.

Open **History** after a task to see its saved prompt, summary, token counts, estimated cost, and checkpoint links. Records are scoped to the workspace and limited to the latest 50 tasks. Treat prompts and summaries as local sensitive data; deleting a summary removes its history entry and restore links, not the underlying Git objects. To undo an edit, choose its checkpoint and confirm the target file. Forge refuses to restore over divergent file contents. Undo multiple edits to the same file newest first.

## Provider adapters

These are Forge's preset defaults, not a guarantee of model availability in your account. Enter another model ID if needed. “Compatible” means the adapter uses the OpenAI Chat Completions streaming format.

| `forge.provider` | Adapter          | Default base URL                                   | Default model                      | Credentials                                |
| ---------------- | ---------------- | -------------------------------------------------- | ---------------------------------- | ------------------------------------------ |
| `anthropic`      | Anthropic        | `https://api.anthropic.com`                        | `claude-sonnet-5-5`                | API key                                    |
| `openai`         | Compatible       | `https://api.openai.com/v1`                        | `gpt-5.4-mini`                     | API key                                    |
| `gemini`         | Google Gemini    | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.5-flash-lite`            | API key                                    |
| `openrouter`     | Compatible       | `https://openrouter.ai/api/v1`                     | `anthropic/claude-sonnet-5.5`      | API key                                    |
| `deepseek`       | Compatible       | `https://api.deepseek.com/v1`                      | `deepseek-flash`                   | API key                                    |
| `groq`           | Compatible       | `https://api.groq.com/openai/v1`                   | `openai/gpt-oss-120b`              | API key                                    |
| `mistral`        | Compatible       | `https://api.mistral.ai/v1`                        | `mistral-large-4-0`                | API key                                    |
| `xai`            | Compatible       | `https://api.x.ai/v1`                              | `grok-4.7`                         | API key                                    |
| `bedrock`        | AWS Bedrock      | AWS regional endpoint                              | `global.anthropic.claude-sonnet-5` | AWS credential chain or Bedrock bearer key |
| `ollama`         | Compatible       | `http://localhost:11434/v1`                        | `qwen2.5-coder:7b`                 | Optional                                   |
| `lmstudio`       | Compatible       | `http://localhost:1234/v1`                         | `qwen/qwen2.5-coder-7b`            | Optional                                   |
| `together`       | Compatible       | `https://api.together.ai/v1`                       | `deepseek-ai/DeepSeek-V4.1-Flash`  | API key                                    |
| `azure`          | Azure-compatible | Supply your Azure OpenAI resource URL              | Supply deployment name             | API key                                    |
| `custom`         | Compatible       | Supply API base URL                                | Supply model ID                    | Optional                                   |

For Bedrock, the extension host uses `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-east-1`. For Azure, use your resource URL (for example, `https://YOUR-RESOURCE.openai.azure.com`) with the deployment name as the model, or use its `/openai/v1` base URL.

## Configuration reference

Open **Forge: Open Settings** for provider, approval, and mode settings. To change step and time limits, search for the full setting ID in VS Code Settings. Machine settings belong in user settings, not a repository's `.vscode/settings.json`.

| Setting                           | Type / values                | Default  | Scope   | Effect                                                                      |
| --------------------------------- | ---------------------------- | -------- | ------- | --------------------------------------------------------------------------- |
| `forge.provider`                  | String; one of the IDs above | `openai` | Machine | Select provider and credential scope.                                       |
| `forge.model`                     | String                       | `""`     | Machine | Model or deployment ID; blank uses the preset when available.               |
| `forge.baseUrl`                   | String                       | `""`     | Machine | Override the preset endpoint. Only send credentials to a trusted URL.       |
| `forge.autoApprove.read`          | Boolean                      | `true`   | Machine | Include permitted startup context and allow workspace reads without asking. |
| `forge.autoApprove.edit`          | Boolean                      | `false`  | Machine | Allow file edits without an approval prompt; checkpoints still apply.       |
| `forge.autoApprove.command`       | Boolean                      | `false`  | Machine | Skip approval only for the built-in `pwd` query, never for shell execution. |
| `forge.maxSteps`                  | Integer, 1–100               | `30`     | Window  | Maximum steps per task.                                                     |
| `forge.commandTimeoutSeconds`     | Integer, 1–600               | `120`    | Window  | Timeout for a local command, in seconds.                                    |
| `forge.defaultMode`               | `plan` or `act`              | `act`    | Machine | Initial mode for new tasks.                                                 |
| `forge.inlineCompletions.enabled` | Boolean                      | `false`  | Machine | Opt-in inline suggestions from the selected provider.                       |

## Connect an MCP server

In a trusted workspace, run **Forge: Open MCP Settings** from the Command Palette. This opens `mcp_settings.json` in extension storage, not in the repository. Save the file and start a **new Act task**. For example, if you already run an unauthenticated documentation server locally:

```json
{
  "mcpServers": {
    "docs": { "transport": "http", "url": "http://127.0.0.1:3000/mcp" }
  }
}
```

Ask “List the tools on the `docs` MCP server.” Inspect the approval card before connecting. `list_mcp_tools` discovers tools, `use_mcp_tool` calls one with JSON arguments, and `access_mcp_resource` reads a known resource URI. Forge opens a fresh connection for each approved operation. Discovery can itself launch a process or contact a remote endpoint; it is never automatic. Plan mode blocks all three operations, and read/command auto-approval does not apply.

Use `"transport": "sse"` for a legacy SSE endpoint. For stdio, use `"transport": "stdio"` with `"command"` set to the absolute path of a trusted executable and `"args"` set to an array of literal arguments. Install and inspect the server yourself, outside any model-editable workspace. Local servers run with your OS account's permissions; they are **not sandboxed**. Remote servers receive the arguments you approve, and returned text may be sent to your model. Use HTTPS except on loopback. Authentication headers, OAuth, and custom environment variables are not supported; do not put secrets in this file or the arguments. To disable all servers, save `{"mcpServers":{}}` and start a new task.

See the [MCP guide](docs/mcp.md) for a stdio example, configuration rules, and operation limits.

## Troubleshooting

- **Forge won't start a task:** Open at least one trusted local folder in the Extension Development Host, not just a file. If the sidebar didn't build, rerun `npm ci` and `npm run compile` from the checkout before pressing F5.
- **Missing key or unauthorized:** Verify the selected provider and endpoint, then run **Forge: Set API Key**. Keys are scoped to provider and endpoint; a key saved for a different URL is not reused. For Bedrock, check credentials, region, and model access.
- **Local model not reachable or not found:** Start Ollama or LM Studio's server, load the model, and match its served model ID, port, and `/v1` base URL in Forge settings.
- **An edit won't apply:** Confirm Git is on the extension host's `PATH` and that the target is an allowed workspace-relative path. For a refused restore, inspect current contents rather than overwriting newer changes.
- **An image is rejected:** Use PNG, JPEG, or WebP under 5 MB (10 MB total, four images). SVG and GIF are not accepted, and the file contents must match the declared format.
- **A path is rejected in a multi-root workspace:** Prefix it with the folder name shown in the composer, for example `api/src/server.ts`.
- **No inline suggestions:** Enable them with **Forge: Toggle Inline Completions**, confirm the workspace is trusted and local, and make sure the selected provider has a key. Inline suggestions are not available over Remote SSH, WSL, or dev containers.
- **No MCP tools:** Save valid JSON using **Forge: Open MCP Settings**, start a new Act task, and request discovery by configured server ID. See [MCP limits](docs/mcp.md#limits) for common reasons an operation is refused.

## Roadmap

Shipped in 0.2.0: image attachments, multi-root workspaces, and opt-in inline completions, with matching tests and documentation.

Planned next:

- Browser automation tools (Puppeteer) with an explicit URL policy and approval gate.
- Image-aware workspace context (for example referencing a screenshot in the repo) and provider-side image token estimates.
- Multi-root presets per task, so one task can pin a primary folder and read-only companions.
- Richer inline completion controls (per-language toggles and a dedicated faster model).
- Marketplace and Open VSX publication once signing and release credentials are settled.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidance and [CHANGELOG.md](CHANGELOG.md) for project changes.

## License

Forge is licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 YYMASUD.
