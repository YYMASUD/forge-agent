# Contributing to Forge

Forge is in development. For larger changes, such as a provider adapter or an agent tool, open an [issue](https://github.com/YYMASUD/forge-agent/issues) first to discuss scope.

## Local development

1. Fork or clone the repository and create a branch for your change.
2. With Node.js 22.13+ in the 22.x series, npm, Git, and a compatible VS Code version (`^1.90.0`), run `npm ci` and `npm run compile` from the repository root.
3. Press **F5** in VS Code to launch the Extension Development Host. Select **Forge** in the Activity Bar to check the behavior you changed. Mock provider requests in automated tests.

## Before opening a pull request

- Keep your change focused. Follow the existing style and keep TypeScript in strict mode.
- Validate input at runtime where it crosses a boundary, such as a webview message or a model response. Keep workspace trust and approval checks in the extension host.
- Add focused tests for new behavior where practical. Mock provider calls so tests do not require a key or a live service.
- Run the checks below. Describe results in the pull request, update the relevant docs and changelog, and distinguish implemented behavior from planned features.

## QA commands

From the repository root:

```sh
npm run format:check
npm run lint
npm run compile
npm test
npm run test:integration
```

Compile before either test command: they run built code. `npm test` runs the unit suite; `npm run test:integration` launches a VS Code Extension Development Host. On headless Linux install Xvfb and use `xvfb-run -a npm run test:integration` for the last line.

The integration runner pins VS Code **1.90.0**; the first run may need network access to download it. For offline use with a compatible local install, set `VSCODE_EXECUTABLE_PATH` to the absolute VS Code executable path before running the same command. No model API key is needed for these checks.

When reporting a bug, include your OS, VS Code version, reproduction steps, and expected versus actual behavior. Keep API keys, private code, and other sensitive data out of commits, logs, screenshots, and issue reports. Revoke or rotate any credential that was exposed.

## GitHub releases

Before tagging, make sure the version in `package.json` matches the changelog, the commit is on `main`, and CI is green. Pushing a matching `vX.Y.Z` tag triggers the release workflow. It tests the tagged source, packages the VSIX, and attaches it to a GitHub Release. Check that the release is public and that the attached VSIX downloads before announcing it.

This workflow publishes to GitHub only. A Marketplace or Open VSX publication is a separate release decision; never put `VSCE_PAT` or `OVSX_PAT` in the repository.

Protect release tags against updates and deletion in the repository rules. If a publish step fails after uploading to a draft, use **Re-run failed jobs** while the original build artifact is retained. The publish job verifies existing bytes and will not replace a different asset or move a tag.
