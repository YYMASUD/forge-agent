# Contributing to Forge

Forge is in Phase 1. Contributions to the VS Code scaffold, shared types, and developer experience are welcome. For larger changes, such as a provider adapter or an agent tool, open an [issue](https://github.com/YYMASUD/forge-agent/issues) first to discuss scope.

## Local development

1. Fork or clone the repository and create a branch for your change.
2. With Node.js 22.13+, npm, and a compatible VS Code version (`^1.90.0`), run `npm install` and `npm run compile` from the repository root.
3. Press **F5** in VS Code to launch the Extension Development Host. Select **Forge** in the Activity Bar to check the behavior you changed. The Phase 1 scaffold does not require provider credentials.

## Before opening a pull request

- Keep your change focused. Follow the existing style and keep TypeScript in strict mode.
- Validate input at runtime where it crosses a boundary, such as a webview message or a model response. Keep workspace trust and approval checks in the extension host.
- Add focused tests for new behavior where practical. Mock provider calls so tests do not require a key or a live service.
- Run `npm run lint`, `npm run compile`, and `npm test`. Describe your checks in the pull request, update the relevant docs and changelog, and distinguish implemented behavior from planned features.

When reporting a bug, include your OS, VS Code version, reproduction steps, and expected versus actual behavior. Keep API keys, private code, and other sensitive data out of commits, logs, screenshots, and issue reports. Revoke or rotate any credential that was exposed.
