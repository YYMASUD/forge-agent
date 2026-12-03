# Forge – AI Coding Agent for Any Model

[![CI](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/YYMASUD/forge-agent/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Forge is a VS Code extension in development. The goal is to let you choose a model, review its plan, and decide which actions it can take in your workspace.

**Current status: Phase 1 scaffold.** This phase sets up the extension, the Forge view, command entry points, and shared TypeScript contracts. It does not connect to any model provider or run coding tasks. Use the source build below to try the scaffold, not a Marketplace release.

## Run the scaffold locally

You’ll need Git, Node.js 22.13 or later in the 22.x series with npm, and VS Code 1.90.0 or later in the 1.x series (`^1.90.0`). From your local checkout, run:

```sh
npm install
npm run compile
```

1. Open the `forge-agent` folder in VS Code.
2. Press **F5** to launch the Extension Development Host.
3. In the new window, select **Forge** in the Activity Bar to inspect the scaffold. No API key is needed.

These commands are registered in the scaffold:

| Command ID           | Current behavior                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `forge.newTask`      | Open the Forge sidebar. Task execution is not available yet.                                      |
| `forge.setApiKey`    | Save a key for the selected provider in VS Code SecretStorage. No key is needed for the scaffold. |
| `forge.openSettings` | Open VS Code Settings filtered to Forge.                                                          |
| `forge.cancelTask`   | Report that no task is running.                                                                   |

## Plan, act, and approve

The intended workflow gives planning and execution different permissions:

- **Plan:** Forge uses permitted workspace context to propose a plan. It does not edit files or run commands in this mode.
- **Act:** After you choose to proceed, Forge previews proposed changes and shows the commands it wants to run. Approving a plan does not approve individual tool actions. You can decline a request without it running.

**Trust boundary:** The extension host, not the model or webview, is intended to enforce VS Code Workspace Trust, validate tool requests, and check user approval before edits, commands, or other actions with side effects. Repository content, model output, and external tool responses are untrusted input; none of them can grant approval.

The scaffold stores provider keys in VS Code `SecretStorage`, not in workspace settings. Once remote providers are added, prompts and any workspace context sent with them will leave your machine. Review what you share and only configure endpoints you trust.

## Provider roadmap

No provider adapters are included in Phase 1. The entries below are planned, not supported today.

| Provider or endpoint  | Status  |
| --------------------- | ------- |
| Anthropic             | Planned |
| OpenAI                | Planned |
| Google Gemini         | Planned |
| OpenRouter            | Planned |
| DeepSeek              | Planned |
| Groq                  | Planned |
| Mistral               | Planned |
| xAI                   | Planned |
| AWS Bedrock           | Planned |
| Together AI           | Planned |
| Azure OpenAI          | Planned |
| Ollama                | Planned |
| LM Studio             | Planned |
| Custom compatible API | Planned |

## Feature roadmap

1. **Core agent:** Connect provider adapters for streaming responses, then add Plan and Act workflows, approval prompts, and cancellation.
2. **Workspace features:** Add diffs, checkpoints, task history, and Model Context Protocol (MCP) integrations with approval for tool calls.
3. **Later:** Add browser automation, image input, multi-root workspace support, and inline completions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidance and [CHANGELOG.md](CHANGELOG.md) for project changes.

## License

Forge is licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 YYMASUD.
