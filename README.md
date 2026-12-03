# Forge – AI Coding Agent for Any Model

[![CI](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Forge is a VS Code extension in development. The goal is to let you choose a model, review its plan, and decide which actions it can take in your workspace.

**Current status: MCP integration (Phase 6).** In addition to workspace tools, Forge can use explicitly configured MCP servers in Act mode. This is a source build, not a Marketplace release.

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

| Command ID              | Current behavior                                               |
| ----------------------- | -------------------------------------------------------------- |
| `forge.newTask`         | Open the task composer.                                        |
| `forge.setApiKey`       | Save a key for the selected provider in VS Code SecretStorage. |
| `forge.openSettings`    | Open settings in the Forge sidebar.                            |
| `forge.openMcpSettings` | Edit the user-owned MCP server configuration.                  |
| `forge.cancelTask`      | Cancel the current run, including a pending approval.          |

## Plan, act, and approve

Planning and execution have different permissions:

- **Plan:** Forge uses permitted workspace context to propose a plan. It does not edit files or run commands in this mode.
- **Act:** After you choose to proceed, Forge previews proposed changes and shows the commands it wants to run. Approving a plan does not approve individual tool actions. You can decline a request without it running.

**Trust boundary:** The extension host, not the model or webview, checks workspace trust, tool requests, and approval settings. Repository content, model output, and external tool responses are untrusted input; none of them can grant approval.

File tools use workspace-relative paths and reject traversal, symbolic links, and protected credential files. Shell commands are not sandboxed: they run with your permissions after you approve them. The command auto-approval setting only covers Forge's built-in `pwd` query, which does not start a shell.

Forge stores provider keys in VS Code `SecretStorage`, not in workspace settings. When agent tasks use a remote provider, prompts and any workspace context sent with them leave your machine. Review what you share and only configure endpoints you trust.

## Workspace context, history, and undo

With **Auto-approve read** on, a task can send the workspace tree and open tab names to the selected provider. Add `@file:src/app.ts` to include file text, `@folder:src` for a directory listing, or `@problems` for editor diagnostics. Quote paths with spaces (`@file:"notes/todo list.md"`). Context is size-limited; ignored files and protected paths are excluded. Turn off automatic reads to omit this startup context and review individual read tool requests instead.

For an edit requiring approval, Forge opens a read-only diff first. Even with edit auto-approval enabled, Forge snapshots the file before writing. Git must be installed; a failed snapshot prevents the edit. Checkpoints live in extension storage, not in your project's Git history, and cover only Forge's file edits, **not shell commands**.

Open **History** after a task to see its saved prompt, summary, token counts, estimated cost, and checkpoint links. Records are scoped to the workspace and limited to the latest 50 tasks. Treat prompts and summaries as local sensitive data; deleting a summary removes its history entry and restore links, not the underlying Git objects. To undo an edit, choose its checkpoint and confirm the target file. Forge refuses to restore over divergent file contents. Undo multiple edits to the same file newest first.

## Provider adapters

The provider layer has native adapters for Anthropic, Google Gemini, and AWS Bedrock, and an OpenAI-compatible adapter for OpenAI, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together AI, Azure OpenAI, Ollama, LM Studio, and custom endpoints.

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

## Feature roadmap

1. **Quality (next):** Extension-host integration tests and release documentation.
2. **Release:** Package and publish a tagged build.
3. **Later:** Browser automation, image input, multi-root workspace support, and inline completions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidance and [CHANGELOG.md](CHANGELOG.md) for project changes.

## License

Forge is licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 YYMASUD.
