# Changelog

## 0.1.0

Changes in the 0.1.0 source tree; this entry is not a publication announcement.

- Added a VS Code Activity Bar sidebar with streaming chat, Plan and Act modes, task cancellation, and per-action approvals.
- Added native Anthropic, Google Gemini, and AWS Bedrock adapters, plus OpenAI-compatible cloud and local presets. Provider keys are held in VS Code SecretStorage.
- Added workspace file reads, regex search, edits, and approval-gated shell commands for trusted local projects.
- Added workspace context mentions, diff previews, per-edit Git checkpoints, and task history with token usage, cost estimates, and restore controls.
- Added approval-gated MCP discovery, tool calls, and resource reads over stdio, Streamable HTTP, and legacy SSE.
- Fixed parsing of ordinary comparisons such as `x < y and z > w` in assistant responses.
- Added regression tests for streaming tool parsing, exact file replacements, path and cost handling, and a VS Code 1.90.0 Extension Host smoke test.
- Documented source setup, provider defaults, configuration, MCP limits, and extension-host QA.
