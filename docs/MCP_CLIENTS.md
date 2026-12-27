# Connecting MCP clients

drawdb-MCP exposes the same backend to every MCP client, without a preferred
provider. Two transports are available:

| Transport       | Endpoint / command                                                | Notes                                                          |
| --------------- | ----------------------------------------------------------------- | -------------------------------------------------------------- |
| Streamable HTTP | `http://127.0.0.1:3000/mcp` (Docker: `http://localhost:3000/mcp`) | Recommended when the client supports HTTP.                     |
| stdio (bridge)  | `node /abs/path/apps/backend/dist/main-http.js --stdio`           | Relays every call to the HTTP backend. Run `pnpm build` first. |

The stdio bridge holds no state: an HTTP client and a stdio client see the
same diagram, and the backend works without any GUI open.

**Before connecting**

1. Start the backend: `pnpm backend:dev`, `pnpm backend:start`, or
   `docker compose up -d`.
2. Check it is up: `curl -s http://127.0.0.1:3000/health`.
3. Optional: secure it with `MCP_AUTH_TOKEN` (sent as
   `Authorization: Bearer <token>` on `/mcp` and the WebSocket upgrade). Note
   that the browser GUI does not send this header by default, so set a token
   only when the GUI is not used, or inject the header in a reverse proxy.

Replace `/abs/path/drawdb-MCP` below with the absolute path of your checkout.
The `--url` option overrides `DRAWDB_MCP_URL` for the stdio bridge, e.g.
`node /abs/path/drawdb-MCP/apps/backend/dist/main-http.js --stdio --url http://127.0.0.1:3000/mcp`.

---

## Claude Code

HTTP (recommended):

```bash
claude mcp add --transport http drawdb-mcp http://127.0.0.1:3000/mcp
```

With a bearer token:

```bash
claude mcp add --transport http drawdb-mcp http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $MCP_AUTH_TOKEN"
```

stdio:

```bash
claude mcp add --transport stdio drawdb-mcp -- \
  node /abs/path/drawdb-MCP/apps/backend/dist/main-http.js --stdio
```

Equivalent `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "drawdb": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

---

## Codex CLI

`~/.codex/config.toml` — HTTP:

```toml
[mcp_servers.drawdb]
url = "http://127.0.0.1:3000/mcp"
```

stdio:

```toml
[mcp_servers.drawdb]
command = "node"
args = ["/abs/path/drawdb-MCP/apps/backend/dist/main-http.js", "--stdio"]
env = { DRAWDB_MCP_URL = "http://127.0.0.1:3000/mcp" }
```

With a bearer token, add:

```toml
[mcp_servers.drawdb.http_headers]
Authorization = "Bearer <token>"
```

---

## Antigravity / Gemini CLI

Gemini CLI (`~/.gemini/settings.json` or project `.gemini/settings.json`) —
HTTP:

```json
{
  "mcpServers": {
    "drawdb": {
      "httpUrl": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

stdio (works for both Gemini CLI and Antigravity):

```json
{
  "mcpServers": {
    "drawdb": {
      "command": "node",
      "args": [
        "/abs/path/drawdb-MCP/apps/backend/dist/main-http.js",
        "--stdio"
      ],
      "env": {
        "DRAWDB_MCP_URL": "http://127.0.0.1:3000/mcp"
      }
    }
  }
}
```

Antigravity (`~/.gemini/antigravity/mcp_config.json`) — HTTP:

```json
{
  "mcpServers": {
    "drawdb": {
      "serverUrl": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

If your version of either client does not support HTTP MCP servers, use the
stdio block above.

---

## Freebuff

Add an MCP server in Freebuff's configuration with the Streamable HTTP
endpoint (name `drawdb`):

```json
{
  "mcpServers": {
    "drawdb": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

Or use the stdio bridge if your edition only supports command-based servers:

```json
{
  "mcpServers": {
    "drawdb": {
      "command": "node",
      "args": ["/abs/path/drawdb-MCP/apps/backend/dist/main-http.js", "--stdio"]
    }
  }
}
```

---

## Cursor

Project `.cursor/mcp.json` or global `~/.cursor/mcp.json` — HTTP:

```json
{
  "mcpServers": {
    "drawdb": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

stdio:

```json
{
  "mcpServers": {
    "drawdb": {
      "command": "node",
      "args": [
        "/abs/path/drawdb-MCP/apps/backend/dist/main-http.js",
        "--stdio"
      ],
      "env": {
        "DRAWDB_MCP_URL": "http://127.0.0.1:3000/mcp"
      }
    }
  }
}
```

---

## VS Code (Copilot)

`.vscode/mcp.json` in the workspace — HTTP:

```json
{
  "servers": {
    "drawdb": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

stdio:

```json
{
  "servers": {
    "drawdb": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/abs/path/drawdb-MCP/apps/backend/dist/main-http.js",
        "--stdio"
      ],
      "env": {
        "DRAWDB_MCP_URL": "http://127.0.0.1:3000/mcp"
      }
    }
  }
}
```

For a token, add `"headers": { "Authorization": "Bearer <token>" }` to the
HTTP server entry and start the server with `MCP_AUTH_TOKEN` set.

---

## OpenCode

`opencode.json` (project) or `~/.config/opencode/opencode.json` (global) —
HTTP:

```json
{
  "mcp": {
    "drawdb": {
      "type": "remote",
      "url": "http://127.0.0.1:3000/mcp",
      "enabled": true
    }
  }
}
```

With a bearer token, add `"headers": { "Authorization": "Bearer <token>" }`
to the entry.

stdio:

```json
{
  "mcp": {
    "drawdb": {
      "type": "local",
      "command": [
        "node",
        "/abs/path/drawdb-MCP/apps/backend/dist/main-http.js",
        "--stdio"
      ],
      "environment": {
        "DRAWDB_MCP_URL": "http://127.0.0.1:3000/mcp"
      },
      "enabled": true
    }
  }
}
```

---

## Verifying the connection

Once a client is connected, ask it to call `get_diagram` (returns a summary
with `tableCount`, `relationshipCount`, `viewCount`, …) or to call `add_table`.
The result is JSON; the change appears immediately in a connected GUI tab and
`/health` reports `"guiConnected": true` while a GUI is attached.
