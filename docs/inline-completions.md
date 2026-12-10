# Inline completions

Inline suggestions are optional and off by default. They reuse the provider, model, and key selected in Forge settings; no extra configuration is required.

## Enable

Run **Forge: Toggle Inline Completions** or set:

```json
"forge.inlineCompletions.enabled": true
```

The setting is machine-scoped, so it is not written into a repository's settings file. Turning it off stops all requests immediately.

## What is sent

Each suggestion is one request containing:

- The file text before the cursor (up to 6,000 characters) and after it (up to 2,000 characters).
- A fixed system instruction to return only the text to insert.

After the reply, Forge strips code fences and short commentary, removes text that duplicates the following lines, and caps the result at five lines and 500 characters. Provider errors, timeouts (four seconds), and canceled requests produce no suggestion and no visible error.

## What is not sent

Inline suggestions never include conversation history, tool results, workspace context, MCP data, or checkpoints, and they never run a tool. They are not available when the workspace is untrusted, when the editor is remote (SSH, WSL, containers), or when the selected provider needs a key that is not stored.

## Cost

Suggestions are billed like any other request by your provider. Forge does not add them to task history or the task cost display. Disable the feature (or use a local model) if per-keystroke requests are a concern.
