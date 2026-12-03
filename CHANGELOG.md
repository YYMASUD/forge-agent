# Changelog

## Unreleased

### Added

- Phase 1 VS Code extension scaffold, including the Forge Activity Bar entry and initial command entry points.
- Shared TypeScript contracts for provider streaming and extension–webview messages.
- Streaming adapters and presets for cloud and local models, with usage reporting, cancellation, and retry on transient HTTP failures.
- A Plan/Act agent loop, scoped text-file tools, regex search, and approval-gated shell commands.
- Documentation for running the scaffold locally and for the planned provider, approval, and workspace trust behavior.

- Interactive React sidebar with streaming chat, approval controls, settings, and task cancellation.
- Workspace context mentions, read-only editor diffs, per-edit Git checkpoints, and persistent task summaries with usage and restore controls.
- Approval-gated MCP discovery, tool calls, and resource reads over stdio, Streamable HTTP, and SSE. Configure servers with `Forge: Open MCP Settings`.
