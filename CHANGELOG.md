# Changelog

## 0.2.0

- Added image attachments: paste, drop, or choose up to four PNG/JPEG/WebP images per task. The host revalidates type, size, and count; images stay in memory, are never written to history, and map to OpenAI-compatible, Anthropic, Gemini, and Bedrock payloads.
- Added multi-root workspace support. File tools use explicit `folder/path` addressing, the composer selects the command folder, and diffs, checkpoints, and history span every opened folder.
- Added opt-in inline completions with `forge.inlineCompletions.enabled` and **Forge: Toggle Inline Completions**. Requests are single-turn, bounded, cancellable, and skip tools, history, MCP, and checkpoints.
- Added regression tests for image serialization, folder-qualified path safety, cross-folder checkpoints, completion sanitizing, and the multi-root sidebar handshake.
- Documented attachments, multi-root workspaces, inline completions, troubleshooting, and the roadmap.

## 0.1.0

- Added a VS Code Activity Bar sidebar with streaming chat, Plan and Act modes, task cancellation, and per-action approvals.
- Added native Anthropic, Google Gemini, and AWS Bedrock adapters, plus OpenAI-compatible cloud and local presets. Provider keys are held in VS Code SecretStorage.
- Added workspace file reads, regex search, edits, and approval-gated shell commands for trusted local projects.
- Added workspace context mentions, diff previews, per-edit Git checkpoints, and task history with token usage, cost estimates, and restore controls.
- Added approval-gated MCP discovery, tool calls, and resource reads over stdio, Streamable HTTP, and legacy SSE.
- Fixed parsing of ordinary comparisons such as `x < y and z > w` in assistant responses.
- Added regression tests for streaming tool parsing, exact file replacements, path and cost handling, and a VS Code 1.90.0 Extension Host smoke test.
- Documented source setup, provider defaults, configuration, MCP limits, and extension-host QA.
