# Forge – AI Coding Agent for Any Model

[![CI](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Forge is a VS Code extension in development. The goal is to let you choose a model, review its plan, and decide which actions it can take in your workspace.

**Current status: Interactive sidebar (Phase 4).** You can start a task, see the model's response as it streams, review tool requests, and cancel a run. This is a source build, not a Marketplace release.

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

| Command ID           | Current behavior                                               |
| -------------------- | -------------------------------------------------------------- |
| `forge.newTask`      | Open the task composer.                                        |
| `forge.setApiKey`    | Save a key for the selected provider in VS Code SecretStorage. |
| `forge.openSettings` | Open settings in the Forge sidebar.                            |
| `forge.cancelTask`   | Cancel the current run, including a pending approval.          |

## Plan, act, and approve

Planning and execution have different permissions:

- **Plan:** Forge uses permitted workspace context to propose a plan. It does not edit files or run commands in this mode.
- **Act:** After you choose to proceed, Forge previews proposed changes and shows the commands it wants to run. Approving a plan does not approve individual tool actions. You can decline a request without it running.

**Trust boundary:** The extension host, not the model or webview, checks workspace trust, tool requests, and approval settings. Repository content, model output, and external tool responses are untrusted input; none of them can grant approval.

File tools use workspace-relative paths and reject traversal, symbolic links, and protected credential files. Shell commands are not sandboxed: they run with your permissions after you approve them. The command auto-approval setting only covers Forge's built-in `pwd` query, which does not start a shell.

Forge stores provider keys in VS Code `SecretStorage`, not in workspace settings. When agent tasks use a remote provider, prompts and any workspace context sent with them leave your machine. Review what you share and only configure endpoints you trust.

## Provider adapters

The provider layer has native adapters for Anthropic, Google Gemini, and AWS Bedrock, and an OpenAI-compatible adapter for OpenAI, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together AI, Azure OpenAI, Ollama, LM Studio, and custom endpoints.

## Feature roadmap

1. **Workspace services (next):** Editor diffs, restorable checkpoints, context mentions, and persistent task history.
2. **Integrations and release:** Model Context Protocol (MCP), extension-host integration tests, and release packaging.
3. **Later:** Add browser automation, image input, multi-root workspace support, and inline completions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidance and [CHANGELOG.md](CHANGELOG.md) for project changes.

## License

Forge is licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 YYMASUD.
