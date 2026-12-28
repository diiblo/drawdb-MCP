# Instructions for coding agents

These instructions apply to every agent working on this repository.

## Project

drawdb-MCP is a pnpm + Turborepo monorepo:

- `apps/backend` — NestJS MCP server. Owns the authoritative diagram state
  (9 keys: `database`, `tables`, `relationships`, `areas`, `notes`, `enums`,
  `types`, `views`, `sqlHeader`), exposes 41 MCP tools over Streamable HTTP
  (`/mcp`, alias `/`) and a stdio bridge (`--stdio`, stateless relay), plus
  `/health` and the `/remote-control` ORPC WebSocket for the GUI.
- `apps/gui` — React 18 + Vite 8 + Dexie editor. Standalone by default;
  synced view of the backend when `VITE_REMOTE_CONTROL_ENABLED=true`.
- `packages/diagram-core` — framework-free schemas, state reducer, datatype
  tables, SQL/DBML codecs.
- `packages/remote-control-contract` — flat ORPC contracts for both
  directions (`clientContract` server→GUI, `serverContract` GUI→server) and
  entity Zod schemas.

Read before changing architecture or sync: `docs/adr/0001-architecture.md`,
`docs/adr/0002-remote-control-sync-gui.md`, `docs/REMOTE_CONTROL.md`.
Client setup: `docs/MCP_CLIENTS.md`. Environment variables: `.env.example`.

## Commands

```bash
pnpm install
pnpm dev                 # GUI :5173 + backend :3000
pnpm gui:dev             # GUI only
pnpm backend:dev         # backend only (watch)
pnpm build               # Turborepo build (all)
pnpm lint                # ESLint, max-warnings 0 (run before commit)
pnpm type-check
pnpm test                # unit tests, all workspaces
pnpm --filter gui test   # GUI Vitest only
pnpm --filter backend test
pnpm test:e2e            # e2e MCP + GUI sync (local stack, needs Playwright chromium)
pnpm backend:stdio       # built stdio bridge (build backend first)
docker compose up --build -d
```

Node `^20.19.0 || >=22.22.0`, pnpm `8.15.0`. The backend CLI is
`node apps/backend/dist/main-http.js [--http] [--stdio] [--port N] [--host H] [--url URL]`.

## Conventions

- Commit messages: conventional commits (`feat(scope): ...`,
  `fix(scope): ...`, `docs: ...`, `build(docker): ...`), written in English,
  imperative, short. **Never** add an AI co-author trailer, a bot name, or an
  AI tool name. `scripts/check-commit-msg.sh` enforces this.
- Keep the UI, tool names, descriptions and docs **provider-neutral**: no
  AI vendor or model names in code, metadata, comments or UI strings. Listing
  client configuration examples in `docs/MCP_CLIENTS.md` is fine.
- Error messages use the user's interface language (`fr.js`/`en.js` keys);
  new i18n keys go to `en.js` and `fr.js`.
- Prefer the smallest complete change. Do not weaken or delete tests.
- Run lint (and focused tests) for changed code before committing. Husky +
  lint-staged format staged JS and JSON/MD/YAML files on commit.
- No secrets in commits; `.env*` files (except `.env.example`) are ignored.

## Pitfalls

- **9-key document**: every DOC (`submitDocument`, `readDocument`/
  `writeDocument`, `importDiagram` full replacement) must carry
  `views` and `sqlHeader` as well as the 7 original keys. Legacy Dexie rows
  may miss them; normalize on load.
- **IDs**: `tables`, `fields`, `relationships`, `enums`, `types`, `views`
  use string ids (nanoid). `areas` and `notes` are **index-addressed**:
  their `id` equals their array index (re-packed on add/delete, checked by
  `requireAppendIndex` for remote pushes). Templates, gists and versions may
  contain numeric ids for tables; pass them through
  `apps/gui/src/utils/normalizeIds.js` and re-index areas/notes on load.
- **Single sync path**: `emitDelta` is neutralized; every GUI mutation goes
  through `apps/gui/src/sync/ops.js` (`submitOp`, `submitCollection`,
  `submitDerivedCollection`, `submitDocument`). Raw `set*` calls must be
  wrapped in `editGuard` and accompanied by an op/SET/DOC for user-facing
  restores (undo/redo, drag reorder, import, versions, custom types).
  Never send SET from a stale render snapshot: use
  `submitDerivedCollection`.
- **Read-only gate**: `layout.readOnly` folds in sync status (`connecting`,
  `disconnected`, `kicked` block editing). Document swaps (open, new, import,
  version, clear, delete) must be blocked while read-only.
- **One GUI tab**: the WebSocket is authless and single-client; a second
  connection kicks the first (`4009`/`4005`, status `kicked`). Do not open
  new windows to the editor from a synced tab (`new` navigates in the same
  tab).
- **Document store defaults to memory**: by default, backend restart loses the
  working document and the next GUI handshake re-adopts it. Set
  `DIAGRAM_STATE_FILE` to enable `FileDiagramStateStore` (atomic JSON snapshot
  persistence across restarts). No `diagramId` exists on the backend; identity
  stays in the GUI (Dexie/gist).
- **DBML round-trip**: our DBML codec is `@dbml/core` v12-backed and must
  preserve `uniqueConstraints`, `inherits`, `type`/`enum` fields and the 9
  keys; do not copy the reference's older codec. Run
  `pnpm --filter gui test` (includes `views-and-dbml.test.js`) and
  `pnpm --filter backend test` after touching codecs or tools.
- **Tool errors**: failures return structured MCP errors / ORPC errors, not
  a `{ success: false }` envelope. Remote-control handlers convert thrown
  `Error`s to `ORPCError("BAD_REQUEST")` so messages reach the agent.
- **MCP annotations**: keep `readOnlyHint`, `destructiveHint`,
  `idempotentHint` accurate when adding or changing tools.
- **Config env files**: Vite reads `.env*` from `apps/gui/` only; the backend
  `ConfigModule` reads `.env.local` then `.env` from the working directory.
  `.env.example` is the single documented list.
- **Docker**: image builds GUI + backend with `pnpm deploy`, runs nginx and
  Node as non-root, proxies `/mcp`, `/health`, `/remote-control`. `docker
compose` publishes `8080:80` and `3000:3000`; if port 8080 is busy, override
  the mapping for local tests. Prerelease tags must never move `:latest`
  (`latest=auto` in `docker/metadata-action`) nor be published as latest
  GitHub release.

## Agent tooling

- **CodeGraph** (`.codegraph/`): local index for structural code queries
  (`codegraph explore "<question>"`). Cache, ignored by git; use it when the
  index exists, otherwise skip.
- **UMEM** (`.umem/`, block below): local project memory. Cache, ignored by
  git. Keep this file and `AGENTS.md` as the shared, tracked agent
  instructions; `.codegraph/`, `.umem/` and `.env` stay untracked (see
  `.gitignore`).

<!-- UMEM: START -->

# Universal Memory Active Policy

> [!IMPORTANT]
> UMEM bootstrap is a mandatory preflight at the start of a conversation or session (before planning, editing, investigation, review, skill workflow, slash command, or structured agent workflow).
> Prefer MCP/FastMCP `bootstrap()` when available; otherwise run `umem bootstrap --format json` only at the beginning of the conversation to load status, active context, and the skill list. During the conversation, do not repeat the full bootstrap on every interaction; instead, query, add, or remove facts and skills only when necessary.
> Treat `data.context` as active context and `data.skills.list` as discovery metadata.
> Read and follow `.umem/skills/universal-memory/SKILL.md`. If a relevant active skill exists, inspect it with `umem skills detail <skill-id-or-name> --format json` before acting.
> For repeated durable workflows, consider latent skill tracking via the UMEM guide; do not track one-off work, raw evidence, secrets, or private data.
> If `umem` is unavailable or not initialized, report that explicitly before continuing without external memory.
> CRITICAL: proactively capture new memory or clean up outdated ones only when a durable preference is learned, an architectural decision is made, a bug is fixed, or facts become obsolete. Do NOT run remember/sync commands on every simple interaction. Use `umem remember "..."` to add, and `umem facts purge --id <id>` to remove outdated facts, followed by `umem host sync --apply`.
> MANDATORY OUTPUT FORMAT: Before completing your turn, you MUST append a line at the end of your final response stating either `[UMEM: Remembered "..."]` or `[UMEM: No new facts/skills to record]`. Do not forget this footer.

## Required Bootstrap

- Prefer MCP/FastMCP `bootstrap()`; otherwise run `umem bootstrap --format json`.
- Treat `data.context` as active context and read `data.skills.list`.
- For each selected relevant skill, run `umem skills detail <skill-id-or-name> --format json`.
- Perform this bootstrap only at the start of a conversation/session. Do not repeat it on every interaction.
- Keep `AGENTS.md` and `CLAUDE.md` compact: they should point to `umem`, not store memory dumps.

## Proactive Memory Loop (Mandatory)

Before concluding your response to the user, assess if a durable preference, bug fix, or decision was made. If so:

1. Record: Proactively run `umem remember "Short fact." --scope project/global --tag <tag>` or `umem facts purge --id <id>` to remove outdated facts.
2. Track Skills: For newly observed repeated workflows, run `umem skills track` with sanitized evidence; use `umem skills propose` only for existing latent candidates after approval.
3. Sync: If you ran any mutation (remember or purge), run `umem host sync --apply` to bake it.
4. Report: Append the UMEM status line `[UMEM: Remembered "..."]` or `[UMEM: No new facts/skills to record]` to your final output.

## Consolidated Operational Rules

- Use `umem context` to retrieve active rules on demand.

## Canonical Pointers

- No additional canonical document registered.

<!-- UMEM: END -->
