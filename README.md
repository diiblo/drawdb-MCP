<div align="center">
    <img width="64" alt="drawDB logo" src="./apps/gui/src/assets/icon-dark.png">
    <h1>drawdb-MCP</h1>
</div>

<h3 align="center">Free, simple, and intuitive database schema editor and SQL generator with multi-agent MCP support.</h3>

<h3 align="center"><img width="700" style="border-radius:5px;" alt="drawDB screenshot demo" src="drawdb.png"></h3>

drawdb-MCP is a pnpm + Turborepo monorepo extending the drawDB browser ERD editor with a multi-agent MCP architecture. Build diagrams in the browser, export and import SQL and DBML scripts, manage SQL views and migrations, and synchronize diagram state across MCP clients.

The MCP server is provider-agnostic: any agent that speaks Model Context Protocol over Streamable HTTP or stdio can drive the schema.

## Relationship to Upstream drawDB

This project began as a fork of [drawDB](https://github.com/drawdb-io/drawdb) and is licensed under AGPL-3.0. Upstream copyrights and reference-fork attribution are kept in [LICENSE](LICENSE) and [NOTICE](NOTICE). Upstream drawDB remains a separate project; full credit goes to its authors. See [docs/UPSTREAM.md](docs/UPSTREAM.md) for the upstream tracking and cherry-pick workflow.

## Architecture

**The backend owns the diagram.** MCP tools read and write the authoritative state directly, so every tool works whether or not a browser is open. When a GUI is connected it acts as a synced view: the backend pushes each committed change to it, and edits made in the editor are submitted back. A tab that reconnects adopts whatever the backend holds.

- `apps/backend` — NestJS server: authoritative diagram state, 41 MCP tools over Streamable HTTP, stdio bridge, remote-control WebSocket, CLI.
- `apps/gui` — React 18 + Vite 8 + Dexie editor; standalone by default, synced view when remote control is enabled.
- `packages/diagram-core` — framework-free domain layer: schemas, state reducer, datatype tables, SQL/DBML codecs.
- `packages/remote-control-contract` — typed ORPC contract shared by both directions of the WebSocket.

Decisions and rationale are in [ADR 0001](docs/adr/0001-architecture.md) and [ADR 0002](docs/adr/0002-remote-control-sync-gui.md). The protocol and lifecycle are described in [docs/REMOTE_CONTROL.md](docs/REMOTE_CONTROL.md).

## Quick Start

### With Docker

```bash
docker compose up --build -d
```

- GUI: http://localhost:8080
- MCP endpoint (Streamable HTTP): http://localhost:3000/mcp
- Health check: http://localhost:3000/health (also proxied on http://localhost:8080/health)

The GUI connects to the backend through nginx on the same origin (`/remote-control` WebSocket, `/mcp`). Run the prebuilt image:

```bash
docker pull ghcr.io/diiblo/drawdb-mcp:latest
docker run --name drawdb-mcp -p 8080:80 -p 3000:3000 --restart unless-stopped ghcr.io/diiblo/drawdb-mcp:latest
```

Prereleases are published under their exact version only and never move `latest`:

```bash
docker run --name drawdb-mcp -p 8080:80 -p 3000:3000 ghcr.io/diiblo/drawdb-mcp:1.2.0-beta.1
```

When the GUI is opened from a host other than `localhost` / `127.0.0.1`, add its origin to `ALLOWED_ORIGINS` (comma-separated, e.g. `ALLOWED_ORIGINS=http://my-host:8080`). Stop the stack with `docker compose down`.

### Local Development

Prerequisites: Node.js `^20.19.0` or `>=22.22.0`, pnpm `8.15.0`.

```bash
pnpm install
pnpm dev          # GUI (http://localhost:5173) + backend (http://127.0.0.1:3000)
```

Run only one side:

```bash
pnpm gui:dev             # Vite dev server on http://localhost:5173
pnpm backend:dev         # NestJS backend with watch on http://127.0.0.1:3000
```

To connect the GUI to the backend in development, enable remote control at startup (Vite reads `.env` files from `apps/gui/`):

```bash
cd apps/gui
VITE_REMOTE_CONTROL_ENABLED=true \
VITE_REMOTE_CONTROL_WS=ws://127.0.0.1:3000/remote-control \
pnpm dev
```

Without `VITE_REMOTE_CONTROL_ENABLED=true`, the editor stays standalone (IndexedDB only) and behaves unchanged.

Other commands:

```bash
pnpm build          # build GUI, backend and packages (Turborepo)
pnpm lint           # ESLint on all workspaces
pnpm type-check     # TypeScript checks + package builds
pnpm test           # unit tests (workspaces)
pnpm --filter gui test   # GUI tests only (Vitest)
pnpm test:e2e        # MCP + GUI sync e2e on a local stack (Jest + Playwright)
```

### Configuration

Copy [.env.example](.env.example) and set only what you need:

- GUI variables go in `apps/gui/.env` (Vite loads `.env` from `apps/gui/`): `VITE_REMOTE_CONTROL_ENABLED`, `VITE_REMOTE_CONTROL_WS`, `VITE_MCP_URL`, optional sharing URLs.
- Backend variables go in `.env` at the repo root (or `apps/backend/.env`): `HOST`, `PORT`, `ALLOWED_ORIGINS`, optional `MCP_AUTH_TOKEN`, `DIAGRAM_STATE_FILE`, `DRAWDB_MCP_URL`, `MCP_SERVER_NAME`, `MCP_SERVER_VERSION`, `LOG_LEVEL`.

`.env.example` is the single reference for every variable. Remote-control defaults and behavior are detailed in [docs/REMOTE_CONTROL.md](docs/REMOTE_CONTROL.md).

## Connect MCP Clients

Start the backend (`pnpm backend:dev`, `pnpm backend:start`, or Docker), then point any MCP client at one of:

- **Streamable HTTP**: `http://127.0.0.1:3000/mcp` (`/` is kept as an alias)
- **stdio bridge**: `node apps/backend/dist/main-http.js --stdio` (relays to `DRAWDB_MCP_URL`, default `http://127.0.0.1:3000/mcp`; a direct `drawdb-mcp --stdio` command is also installed by the backend package)

The stdio bridge keeps no state: it only relays to the HTTP backend, so one agent over stdio and another over HTTP share the same diagram. Copy-paste configuration blocks for Claude Code, Codex CLI, Antigravity / Gemini CLI, Freebuff, Cursor, VS Code (Copilot) and OpenCode are in [docs/MCP_CLIENTS.md](docs/MCP_CLIENTS.md).

Verification with curl:

```bash
curl -s http://127.0.0.1:3000/health
```

If `MCP_AUTH_TOKEN` is set, send `Authorization: Bearer <token>` on MCP requests (and on the WebSocket upgrade).

## MCP Tools

41 tools, all acting on the backend's active document:

| Group             | Tools                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Tables            | `add_table`, `get_table`, `update_table`, `delete_table`                                                               |
| Fields            | `add_field`, `update_field`, `delete_field`                                                                            |
| Relationships     | `add_relationship`, `update_relationship`, `delete_relationship`, `auto_relationships`                                 |
| Areas             | `add_area`, `update_area`, `delete_area`                                                                               |
| Notes             | `add_note`, `update_note`, `delete_note`                                                                               |
| Enums             | `add_enum`, `update_enum`, `delete_enum`                                                                               |
| Types             | `add_type`, `update_type`, `delete_type`                                                                               |
| Views             | `get_views`, `add_view`, `update_view`, `delete_view`                                                                  |
| Diagram & layout  | `get_diagram`, `import_diagram`, `export_diagram`, `set_database`, `set_sql_header`, `auto_layout`, `validate_diagram` |
| Imports / exports | `export_sql`, `import_sql`, `export_migration`, `export_dbml`, `import_dbml`, `export_mermaid`, `export_documentation` |

Tools carry MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). Results are JSON text; failures return structured MCP errors.

## Remote Control & Document Lifecycle

One active working document lives in the backend memory (all 9 keys: `database`, `tables`, `relationships`, `areas`, `notes`, `enums`, `types`, `views`, `sqlHeader`). There is no backend `diagramId`: the GUI keeps its local identity (Dexie/gist).

- One GUI tab is connected at a time; a new connection replaces the previous one (status `kicked`).
- On load, the backend `adopted` its state or asks the GUI to `pull` its document.
- While connecting or disconnected, the GUI is read-only and blocks document swaps; the floor is described in [docs/REMOTE_CONTROL.md](docs/REMOTE_CONTROL.md).
- The memory store is used by default and loses state when the backend restarts (the next handshake re-adopts the GUI document). Set `DIAGRAM_STATE_FILE` to persist the snapshot atomically to disk as JSON and restore it on startup.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for commit conventions, code style and pull-request guidelines. Shared agent instructions (conventions, commands, pitfalls) are in [AGENTS.md](AGENTS.md).

## License & Attribution

Licensed under the **GNU Affero General Public License v3.0** ([LICENSE](LICENSE)).

See [NOTICE](NOTICE) for upstream **drawDB** and **anatoly-lab/drawdb-mcp** attributions.
