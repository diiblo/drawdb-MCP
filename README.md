<div align="center">
    <img width="64" alt="drawDB logo" src="./apps/gui/src/assets/icon-dark.png">
    <h1>drawDB-MCP</h1>
</div>

<h3 align="center">Free, simple, and intuitive database schema editor and SQL generator with multi-agent MCP support.</h3>

<h3 align="center"><img width="700" style="border-radius:5px;" alt="drawDB screenshot demo" src="drawdb.png"></h3>

DrawDB-MCP is a pnpm + Turborepo monorepo extending the drawDB browser ERD editor with a multi-agent MCP architecture. Build diagrams in the browser, export and import SQL and DBML scripts, manage SQL views and migrations, and synchronize diagram state across MCP clients.

## Workspace Layout

- `apps/gui` — Browser-based ERD editor (React 18 + Vite 8 + Dexie)
- `packages/*` — Shared domain state, codecs, and remote-control contracts
- `docs/` — Architecture Decision Records (`docs/adr/`) and analysis documents

## Getting Started

### Prerequisites

- Node.js `^20.19.0` or `>=22.22.0`
- pnpm `8.15.0`

### Local Development

```bash
pnpm install
pnpm dev
```

To run only the GUI:

```bash
pnpm gui:dev
```

### Build & Lint

```bash
pnpm build
pnpm lint
```

### Configuration

Copy `.env.example` to `apps/gui/.env` for GUI variables (Vite loads `.env` from `apps/gui/`) and adjust the variables you need.

### Docker

Build the image and start the all-in-one container (GUI + MCP backend):

```bash
docker compose up --build -d
```

- GUI: http://localhost:8080
- MCP endpoint (Streamable HTTP): http://localhost:3000/mcp
- Health check: http://localhost:3000/health (also proxied on http://localhost:8080/health)

The GUI connects to the backend through nginx on the same origin (`/remote-control` WebSocket, `/mcp`). To use the prebuilt image:

```bash
docker pull ghcr.io/diiblo/drawdb-mcp:latest
docker run --name drawdb-mcp -p 8080:80 -p 3000:3000 --restart unless-stopped ghcr.io/diiblo/drawdb-mcp:latest
```

When the GUI is opened from a host other than `localhost` / `127.0.0.1`, add its origin to `ALLOWED_ORIGINS` (comma-separated, e.g. `ALLOWED_ORIGINS=http://my-host:8080`). Stop the stack with `docker compose down`.

## Contributing

Please see [CONTRIBUTING.md](CONTRIBUTING.md) for commit conventions, code style, and pull request guidelines.

## License & Attribution

Licensed under the **GNU Affero General Public License v3.0** ([LICENSE](LICENSE)).

See [NOTICE](NOTICE) for upstream **drawDB** and **anatoly-lab/drawdb-mcp** attributions.
