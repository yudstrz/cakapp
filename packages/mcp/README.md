# @cakapp/mcp

Zero-config MCP bridge for **Cakapp** (`npx -y @cakapp/mcp`).

Configure in **Claude Desktop** or **Cursor** (`mcpServers`):

```json
{
  "mcpServers": {
    "cakapp": {
      "command": "npx",
      "args": ["-y", "@cakapp/mcp"]
    }
  }
}
```

The bridge automatically finds Cakapp's desktop MCP socket/pipe, launches Cakapp in background (`--hidden`) if needed, and stays intact across Cakapp restarts and app updates.
