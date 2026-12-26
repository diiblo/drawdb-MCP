# ADR 0001 — Architecture cible du serveur MCP multi-agents

- Statut : Accepté
- Date : 2026-12-26
- Contexte : évolution de `diiblo/drawdb-MCP` à partir de la référence `anatoly-lab/drawdb-mcp`.
- Documents liés : `docs/ANALYSIS.md` (audit d'écart).

## Contexte

La référence repose sur un principe solide : **le backend possède le diagramme**. Les outils MCP écrivent dans l'état autoritatif du backend ; la GUI n'est qu'une vue synchronisée. Les outils marchent donc sans navigateur ouvert.

Notre fork est aujourd'hui une application React 18 + Vite 8 seule, avec IndexedDB (Dexie 3, version 67), des vues SQL, `sqlHeader`, un moteur DBML `@dbml/core@^12` et aucune couche MCP. La cible est un serveur MCP ouvert à tous les agents et fournisseurs (Codex, Antigravity, Freebuff, etc.), pas seulement Claude.

Cette ADR tranche les 9 points de la carte « Phase 0 — Choisir l'architecture cible ».

## Décisions

### 1. Monorepo pnpm + Turborepo : OUI

Structure retenue :

- `apps/gui` : notre application React 18 (code actuel déplacé, versions conservées).
- `apps/backend` : serveur NestJS (état, outils MCP, routeur ORPC WebSocket, CLI).
- `packages/diagram-core` : modèle et opérations du diagramme, codecs, schémas Zod.
- `packages/remote-control-contract` : contrats partagés client/serveur (ORPC + schémas).

Turborepo orchestre `build`, `lint`, `type-check` (workspaces TS seulement) et `test`. La GUI reste en JavaScript.

### 2. État du diagramme : backend autoritatif, mémoire en v1, seam fichier

- `DiagramStateService` valide chaque commit et détient l'état.
- `InMemoryDiagramStateStore` est l'implémentation par défaut de `DiagramStateStore`.
- `FileDiagramStateStore` (JSON sur disque, chemin configurable) est **reporté au Backlog** ; le seam permet de l'ajouter sans changer les appelants.
- **Document actif unique** en v1. Le serveur ne gère pas plusieurs diagrammes ; l'identité `diagramId` (UUID Dexie, déjà présent) sert au journal et aux logs.
- **Redémarrage** : avec le store en mémoire, l'état est perdu. Au handshake suivant, la GUI propose son IndexedDB et redevient autoritative (`adopted`). Sans GUI ouverte, le diagramme est perdu. Cette limite est acceptée et documentée.

### 3. Transports MCP : Streamable HTTP + pont stdio vers HTTP

- **Streamable HTTP** : endpoint canonique `/mcp` ; `/` conservé en alias pour compatibilité avec la référence (`mcpEndpoint: "/"`).
- **stdio** : le processus stdio est un **pont** vers le backend HTTP. Il ne tient aucun état. Le pont relaie les appels d'outils au backend et récupère les réponses.
- Un endpoint `/health` est exposé.

### 4. Authentification : aucune par défaut, jeton optionnel

- Écoute sur `127.0.0.1` par défaut.
- Aucune authentification par défaut (usage local).
- `MCP_AUTH_TOKEN` optionnel : si défini, l'en-tête `Authorization: Bearer <jeton>` est exigé sur `/mcp` et le WebSocket.
- CORS et vérification `Origin` configurables. Le guard `origin-validation.guard.ts` de la référence n'est pas copié tel quel (non enregistré, journalisation par requête) ; une vérification propre est écrite ou le guard est retiré.

### 5. Compatibilité des clients : contrats neutres et annotations MCP

- Aucune référence à un fournisseur ou à un modèle dans les outils, les descriptions, les docs ou les métadonnées (`package.json` sans `claude`, `ai`, `websocket`).
- Les 29 outils de la référence sont repris (7 `add_*`, 7 `delete_*`, 7 `update_*`, `get_diagram`, `get_table`, `set_database`, `export_sql`, `export_dbml`, `export_diagram`, `import_dbml`, `import_diagram`) et reçoivent des annotations MCP :
  - `readOnlyHint: true` pour `get_*`, `export_*` ;
  - `destructiveHint: true` pour `delete_*` et `import_*` (remplacement complet) ;
  - `idempotentHint: true` pour `update_*`, `set_database`, `delete_*`.

### 6. Licence : AGPL-3.0 conservée, attribution

- La licence AGPL-3.0 est conservée.
- Les mentions de copyright drawDB upstream sont conservées.
- Les auteurs de la référence sont crédités dans un fichier `NOTICE` (et dans le README).

### 7. Architecture de synchro GUI : architecture de la référence, `emitDelta` neutralisé

- On porte `apps/gui/src/sync/` (`SyncBridge`, `opQueue`, `editGuard`, `handshake`, `useDiagramDocument`, `repairScheduler`) et `apps/gui/src/remote-control/handlers/` (9 handlers), adaptés à React 18, Dexie 3 et à nos 9 clés.
- Le stub `CollabContext.emitDelta` (32 occurrences dans 7 fichiers) est **neutralisé** (retiré des contextes ou vidé) : une seule voie de synchro.
- La gate read-only (`editGuard`) doit couvrir toutes nos mutations, y compris `ViewsContext` et `setSqlHeader`.
- `useDiagramDocument` lit et écrit **9 clés** : `database`, `tables`, `relationships`, `areas`, `notes`, `enums`, `types`, `views`, `sqlHeader`.

### 8. Modèle de données partagé : étendre `DiagramState`

- `DiagramState` (et les schémas Zod de `diagram-core`) est étendu avec `views` et `sqlHeader`, et avec les champs de nos entités absents de la référence (`uniqueConstraints`, `inherits`, `width`, `hidden`, `collapsed`, `areaId`, `size`, `values`, `unsigned`, `check`, `color`, `locked`, `comment`, `values`, etc. — voir `docs/ANALYSIS.md` § 2).
- Les schémas restent `z.looseObject` pour ne rien perdre des champs inconnus.
- Les outils JSON acceptent `areas` ou `subjectAreas`, `relationships` ou `references` ; ils préservent `views`, `sqlHeader`, `title` et tous nos champs.
- Le `exportSQL` du core normalise `relationships` → `references` (nos générateurs lisent `references`).
- Les outils MCP dédiés aux vues ne sont pas ajoutés en v1 (carte « outils MCP optionnels » au Backlog) ; les vues sont préservées et synchronisées.

### 9. Cycle de vie des diagrammes

- **Document actif** : le backend détient un état. L'onglet GUI actif pousse son document via `openDiagram` au handshake et via un op DOC (`importDiagram{clearCurrent:true}`) lors d'un échange (ouvrir, nouveau, import, restauration de version, effacer).
- **Échanges bloqués en read-only** : aucun changement de document ne démarre tant que la gate de synchro n'est pas fermée. Chaque point d'entrée est vérifié (menu, modale, raccourci clavier, liste, versions).
- **Gist, cloud save et restauration de version** : bloqués en lecture seule ; hors lecture seule, ils remplacent le document actif (op DOC `importDiagram{clearCurrent:true}`), comme « ouvrir » ou « nouveau ». La synchro ne couvre pas l'historique de versions.
- **IndexedDB reste le cache local** : l'autosave continue, l'adoption remplace le document (undo/redo vidés), et un onglet `standalone` ne change rien.
- **Échecs** : `openDiagram` qui échoue laisse l'onglet read-only avec un toast unique par épisode (comportement de la référence) ; un push qui échoue est journalisé sans faire échouer l'outil.
- **Traductions** : `fallbackLng: "en"` → les clés nouvelles vont seulement dans `en.js` (et `fr.js` si souhaité), pas dans les 52 locales.
- **Identité** : `diagramId` existe déjà dans Dexie (diagrammes et templates) ; il sert au journal et aux logs.
- **Outillage agents** : `.codegraph/` et `.umem/` sont des caches locaux, ajoutés à `.gitignore` ; `AGENTS.md` est suivi (instructions d'agents partagées).

## Options écartées et raisons

| Option                                                        | Raison de l'écart                                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Backend sans état, GUI source de vérité                       | Les outils ne marchent pas sans navigateur ouvert ; incompatible avec la synchro de la référence.             |
| Processus stdio avec son propre état                          | Un agent stdio et un agent HTTP voient deux diagrammes différents ; la GUI n'est pas synchronisée.            |
| Écrire `emitDelta` dans la file d'ops (garder les deux voies) | Double émission et couverture incomplète des mutations ; une seule voie est plus simple et testée.            |
| Stocker `views`/`sqlHeader` hors de `DiagramState`            | Ils seraient écrasés à chaque `import_diagram` ou adoption.                                                   |
| `FileDiagramStateStore` en v1                                 | Pas nécessaire pour le premier lot ; reporté au Backlog derrière le seam.                                     |
| Migrer React 19, Semi 2.100, Lexical 0.46, Dexie 4            | Risque élevé, sans lien avec l'objectif MCP ; les versions actuelles suffisent.                               |
| Copier le codec DBML de la référence                          | Perte de `uniqueConstraints` ; parseur `@dbml/core` v8 opposé à notre v12.                                    |
| Copier docs et fichiers parasites de la référence             | Docs obsolètes, orientées Claude ; fichiers cassés (`sync-version.js`, `anki-config`, `WWWSQLDESIGNER_*.md`). |
| Authentification obligatoire par défaut                       | Le serveur est local ; un jeton optionnel suffit, sans bloquer l'usage mono-machine.                          |

## Conséquences

- Le dépôt passe en monorepo pnpm ; la GUI actuelle est déplacée dans `apps/gui` sans montée de version.
- Les cartes suivantes du board appliquent ces décisions : conventions et licence, monorepo, CI, packages domaine + contrat, backend, outils MCP, pont stdio, synchro GUI, docs, e2e court, Docker, recette.
- `docs/REMOTE_CONTROL.md` doit documenter le document actif unique, l'identité `diagramId` dans les logs/réponses, la ré-adoption au redémarrage et le read-only.
