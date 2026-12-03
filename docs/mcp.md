# Using MCP with Forge

MCP (Model Context Protocol) lets an Act task ask a configured server for tools or resource text. It is optional: no servers are enabled by default. Forge does not install servers or trust configuration supplied by a project.

1. In a trusted local folder, run **Forge: Open MCP Settings**. It opens `mcp_settings.json` in the extension's storage. Edit this file, not workspace settings.
2. Add an entry for a server you already trust. This example illustrates the two common transports; replace the executable path or URL with a real server and remove entries you don't need.

   ```json
   {
     "mcpServers": {
       "docs": { "transport": "http", "url": "http://127.0.0.1:3000/mcp" },
       "catalog": { "transport": "stdio", "command": "/opt/catalog/bin/catalog-mcp", "args": [] }
     }
   }
   ```

3. Save and start a **new Act task**: “List the tools on `docs`.” Review the destination before approving `list_mcp_tools`. Even discovery starts a process or makes a network connection.
4. Choose a listed tool and ask Forge to use it. Review the tool name, JSON arguments, and destination on the `use_mcp_tool` approval. To read a known absolute resource URI, ask for `access_mcp_resource` instead. Resource enumeration is not implemented.

Each operation needs its own explicit approval and fresh connection, even with automatic reads, edits, or commands enabled. Plan mode cannot use MCP. Remote servers receive the approved request; returned text is untrusted and may be sent to the selected model. Stdio servers run with your OS permissions, **not in a sandbox**. Install trusted executables and their dependencies outside the model-editable checkout. Avoid shell launchers, package installers, and workspace-controlled scripts. Stdio starts in a dedicated working directory rather than the project.

## Limits

- Use plain UTF-8 JSON (no comments), at most 64 KiB and 32 servers. IDs start with an ASCII letter or digit, followed by up to 63 letters, digits, `_` or `-`; prototype names are reserved. Extra fields are rejected.
- `http` means Streamable HTTP; use `sse` for legacy SSE. Both accept only `transport` and `url`. Use HTTPS except on loopback. URLs cannot contain credentials, query strings, or fragments; connections stay on the configured origin. Custom headers and OAuth are unsupported.
- `stdio` requires `transport`, an absolute `command` (drive-qualified `.exe` on Windows), and `args` (an array, even when empty). Up to 64 literal arguments; individual commands, URLs and arguments are limited to 4,096 characters. No custom environment fields. Keep secrets out of URLs, commands, and arguments.
- Requests time out after 30 seconds. HTTP response bodies share a 1 MiB budget per operation; the stdio receive buffer is limited to 1 MiB. Results are text (structured tool output can be serialized as JSON), capped at 16,000 characters. Images and resource blobs aren't forwarded.
- Discovery returns at most 64 tools from the first page; long schemas are shortened. Tool arguments must be a JSON object (at most 6,000 characters, nesting depth at most 32); resource URIs have a 2,048-character limit. Requests that don't fit the approval preview are refused rather than shown partially.

If a server is unknown, check the spelling and start a fresh task after saving. For connection failures, verify the executable or endpoint independently, confirm the transport matches, and check whether the server requires unsupported authentication. To disable MCP, cancel any active task, save `{"mcpServers":{}}`, and start a new task.
