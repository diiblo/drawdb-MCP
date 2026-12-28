# Stratégie de suivi upstream drawDB

Ce document définit la procédure pour suivre les correctifs de **drawDB** upstream tout en préservant l'architecture multi-agents MCP, la synchronisation GUI et le modèle de données du monorepo `drawdb-MCP`.

## 1. Base upstream et historique

- **Dépôt upstream** : `https://github.com/drawdb-io/drawdb` (licence AGPL-3.0).
- **Point de base identifié** : commit `1edeef194d01603dab9ec3366f14a77785043f72` (`1edeef1` — _"Prevent stale autosaves across diagram tabs (#1263)"_).
- **Évolution locale** : `drawdb-MCP` a basculé d'une application Vite monolithique (`src/`) vers un monorepo pnpm + Turborepo piloté par un serveur MCP autoritatif (voir [ADR 0001](adr/0001-architecture.md) et [ADR 0002](adr/0002-remote-control-sync-gui.md)), tout en conservant les ajouts propres à ce fork (vues SQL, `sqlHeader`, `@dbml/core` v12, `import_sql`, migrations, `FileDiagramStateStore`).

## 2. Flux d'intégration : cherry-pick ciblé

Ne pas effectuer de `git merge upstream/main` complet : l'arborescence, la gestion d'état et le transport ont divergé structurellement. Préférer un **portage / cherry-pick ciblé** par commit ou par correctif.

### Préparation du remote (une fois)

```bash
git remote add upstream https://github.com/drawdb-io/drawdb.git
git fetch upstream
```

### Repérer et appliquer un correctif

```bash
# Lister les commits upstream postérieurs à la base
git log --oneline 1edeef1..upstream/main

# Inspecter le diff d'un commit avant portage
git show <sha>
```

Lorsqu'un correctif upstream porte sur la logique ou l'UI :

| Emplacement upstream (`drawdb-io/drawdb`)                                           | Destination dans `drawdb-MCP`                                                             | Remarques                                                                                                       |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `src/utils/exportAs/*` (`sql`, `dbml`, `mermaid`, `documentation`)                  | `packages/diagram-core/src/codecs/`                                                       | Garder les codecs TypeScript, `asCodecDiagram`, les 9 clés (`views`, `sqlHeader`), et `@dbml/core@^12`          |
| `src/utils/importSQL/*`, `src/utils/importFrom/schemaQuery/*`                       | `packages/diagram-core/src/codecs/sql/import/`, `schema-query/`                           | Préserver les imports par défaut ESM (`@drawdb/node-sql-parser`, `oracle-sql-parser`) et la liste `warnings`    |
| `src/utils/diff.js`, `src/utils/migrations/diffToSQL.js`                            | `packages/diagram-core/src/migrations/`                                                   | Garder `MIGRATION_IGNORED_KEYS` et la normalisation FK (`withForeignKeys`)                                      |
| `src/utils/issues.js`, `src/utils/autoArrange.js`, `src/utils/autoRelationships.js` | `packages/diagram-core/src/validate.ts`, `layout.ts`, `auto-relationships.ts`             | `autoArrange` doit rester sans DOM (`document` interdit dans `diagram-core`)                                    |
| `src/data/datatypes.js`, `src/data/constants.js`                                    | `packages/diagram-core/src/data/datatypes.ts`, `src/constants.ts` et `apps/gui/src/data/` | Vérifier la cohérence entre `diagram-core` et `apps/gui`                                                        |
| `src/components/*`, `src/pages/*`, `src/hooks/*`, `src/context/*`, `src/i18n/*`     | `apps/gui/src/`                                                                           | Vérifier toute nouvelle mutation côté `apps/gui/src/sync/` (`editGuard`, `submitOp`, `submitDerivedCollection`) |

### Checklist rapide (< 1 h par correctif)

1. Créer une branche depuis `main` (`fix/upstream-<ref>`).
2. Appliquer le patch manuellement ou via `git format-patch -1 <sha>` + adaptation des chemins.
3. Si une mutation d'état GUI est touchée (`set*`, contextes, import/open/new/restore), vérifier le passage par `apps/gui/src/sync/ops.js` et `editGuard` (aucun appel à `emitDelta`).
4. Si une nouvelle clé i18n est ajoutée côté GUI, l'ajouter dans `apps/gui/src/i18n/locales/en.js` et `fr.js`.
5. Vérifier le dépôt complet :

```bash
pnpm build && pnpm lint && pnpm type-check && pnpm test
```

6. Utiliser un message de commit conventionnel (`fix(gui): ...` ou `fix(core): ...`) en précisant le commit upstream porté, sans mentionner de nom de fournisseur ou d'outil d'IA (`scripts/check-commit-msg.sh`).

## 3. Zones de divergence assumée

Ces zones diffèrent volontairement d'upstream et ne doivent **pas** être écrasées par un portage :

- **Structure monorepo** : découpage en `apps/backend`, `apps/gui`, `packages/diagram-core`, `packages/remote-control-contract`, orchestré par `pnpm` (`8.15.0`) + `turbo`.
- **Propriété de l'état** : `apps/backend` (`DiagramStateService`) est la source de vérité autoritative ; la persistance utilise `InMemoryDiagramStateStore` par défaut ou `FileDiagramStateStore` via `DIAGRAM_STATE_FILE`.
- **Transport MCP & synchronisation** : serveur MCP Streamable HTTP (`/mcp`, `/`), relais `--stdio`, contrat ORPC WebSocket (`/remote-control`), et couche `apps/gui/src/sync/` (`SyncBridge`, `opQueue`, `editGuard`, `handshake`). `emitDelta` est neutralisé.
- **Modèle de données étendu (9 clés)** : `DiagramState` porte `views` et `sqlHeader` en plus des 7 clés historiques (`database`, `tables`, `relationships`, `areas`, `notes`, `enums`, `types`), ainsi que `uniqueConstraints`, `inherits`, `size`, `unsigned`, etc. sur `z.looseObject`.
- **Codec DBML v12** : basé sur `@dbml/core@^12` (remplace l'ancien parseur v8), afin de préserver `uniqueConstraints`, `inherits`, `type`/`enum` et les 9 clés à l'aller-retour.
- **Suite Docker & E2E** : `Dockerfile`, `docker/`, `tests/e2e/` (`DRAWDB_E2E_IMAGE`), CI GitHub Actions (`.github/workflows/ci.yml`, `docker-publish.yml`).

## 4. Suivi périodique des dépendances

À chaque synchronisation upstream (ou a minima une fois par trimestre), comparer les versions clés entre upstream et notre `apps/gui/package.json` / `package.json` racine :

| Dépendance                | Version actuelle (`apps/gui/package.json`) | Point d'attention lors d'un bump upstream                                                        |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `react` / `react-dom`     | `^18.2.0`                                  | Upstream / certaines branches peuvent viser React 19 ; vérifier compatibilité `@orpc-ws/react`   |
| `@douyinfe/semi-ui`       | `^2.77.1`                                  | Changements de classes CSS / modales (`Modal`, `SideSheet`, `Toast`) testés par `tests/e2e/`     |
| `lexical` / `@lexical/*`  | `^0.12.5`                                  | APIs de l'éditeur de notes ; attention aux sauts vers `0.20+` / `0.46+`                          |
| `dexie`                   | `^3.2.4`                                   | Schéma IndexedDB `drawDB` version 67 ; toute migration Dexie 4 doit garder `diagramId` et 9 clés |
| `tailwindcss` / `postcss` | `^4.0.14` / `^8.5.23`                      | Configuration CSS Vite 8 (`@tailwindcss/postcss`)                                                |
| `@dbml/core`              | `^12.0.0`                                  | Conserver `>= 12` pour préserver `uniqueConstraints` et les refs inline/composites               |

Commandes de contrôle :

```bash
pnpm outdated -r
# Comparer le package.json upstream sans l'appliquer
git show upstream/main:package.json
```

En cas de divergence majeure d'UI (React 19, Semi 2.100+, Lexical 0.46+, Dexie 4), adapter le JSX lors du cherry-pick plutôt que de déclencher une migration globale non liée.

## 5. Crédits et licence

- **drawDB (upstream)** : [github.com/drawdb-io/drawdb](https://github.com/drawdb-io/drawdb) — éditeur ERD, composants UI, importeurs/exporteurs SQL/DBML et assets frontend, sous licence **GNU Affero General Public License v3.0 (AGPL-3.0)**.
- **drawdb-mcp (référence MCP)** : [github.com/anatoly-lab/drawdb-mcp](https://github.com/anatoly-lab/drawdb-mcp) — architecture serveur MCP autoritatif, couches domaine/contrat/synchronisation dont ce monorepo dérive (voir [NOTICE](../NOTICE) et [LICENSE](../LICENSE)).
