# ADR 0002 — Synchronisation GUI ↔ backend et contrôle distant

- Statut : Accepté
- Date : 2026-12-27
- Décideurs : équipe drawdb-MCP
- Complète : ADR 0001 (architecture)

## Contexte

Le backend NestJS est autoritatif et détient le document de travail (9 clés :
`database`, `tables`, `relationships`, `areas`, `notes`, `enums`, `types`,
`views`, `sqlHeader`). Les agents MCP modifient ce document via des outils
(`addTable`, `updateView`, `setSqlHeader`, `importDiagram`, …). La GUI doit :

1. refléter le document du backend en temps réel (mode vue synchronisée) ;
2. pousser ses propres éditions vers le backend ;
3. rester totalement inchangée quand aucun backend n'est configuré.

Le fork s'appuie sur un GUI plus ancien que la référence `model-mcp` :
contexts React monolithiques, identifiant `diagramId` local (UUID Dexie),
pas de gestion multi-tâches. Il fallait choisir entre un pont HTTP ad hoc et
le portage de la couche de synchronisation existante.

## Décision

### 1. Option B — porter `src/sync/` et `src/remote-control/`

Nous portons depuis la référence :

- `apps/gui/src/sync/` : file d'ops (`opQueue`), garde d'édition (`editGuard`),
  statut de synchronisation (`syncStatus`), handshake (`handshake`,
  `documentReady`), réparation (`repairScheduler`), origine distante
  (`remoteOrigin`), miroirs de collections (`committedCollections`), pont
  (`SyncBridge`), hook (`useSyncStatus`) ;
- `apps/gui/src/remote-control/` : activation (`enabled`), WebSocket (`ws`),
  composant `<RemoteControl>` et handlers serveur→client (`handlers/`) pour
  les 9 clés, dont les vues (`addView`, `updateView`, `deleteView`) et
  `setSqlHeader`.

Les `emitDelta` des contexts (`Diagram`, `Areas`, `Notes`, `Enums`, `Types`,
`Views`, `Layout`) sont neutralisés : chaque mutation appelle `submitOp`,
`submitCollection`, `submitDerivedCollection` ou `submitDocument`.
`CollabContext` reste un stub sans effet (seul `emitAwareness` est encore
appelé par `Canvas`).

Choix d'identifiants conservés :

- `tables`, `fields`, `relationships`, `enums`, `types`, `views` : ids string
  (nanoid) ;
- `areas` et `notes` : ids numériques = index du tableau (`nextIdRef`,
  re-packing à l'ajout/suppression, `requireAppendIndex` pour les poussées
  distantes).

### 2. Sens des flux

- **GUI → backend** : chaque mutation passe par la file d'ops
  (`submitOp` / `submitCollection` / `submitDerivedCollection` /
  `submitDocument`). Les restaurations (undo/redo, réordonnancement,
  comparaison DBML, types personnalisés) passent par un SET ou un DOC.
- **Backend → GUI** : `<RemoteControl>` ouvre un WebSocket
  (`/remote-control`) et enregistre les handlers du contrat
  `@drawdb-mcp/remote-control-contract`. Chaque handler s'exécute sous
  `runAsRemote` pour éviter tout écho vers le backend.

### 3. Handshake et gate d'édition

Au démarrage de l'éditeur :

1. la GUI charge le document local (ou un template) et l'applique sous
   `runUnguarded` ;
2. une fois le document commité (`documentLoaded`), `markDocumentReady()`
   autorise le handshake ;
3. le backend répond `adopted` (il accepte le document local proposé) ou
   `pull` (la GUI adopte le document déjà détenu par le backend, undo/redo
   vidés, marqué modifié, `runAsRemote`) ; un échec affiche
   `diagram_handshake_failed` ;
4. le statut (`syncStatus`) conditionne `layout.readOnly` : hors
   `standalone`/`synced`, l'édition est bloquée (`editGuard` sur 7 contextes).

En lecture seule :

- aucune mutation locale n'est acceptée ;
- les échanges de document sont bloqués : `open`, `new`, `open_recent`,
  `delete_diagram`, `StartModal`, import/ouverture via `Modal`
  (`SWAP_MODALS`), chargement de version (`Versions`), restauration.

L'autosave IndexedDB reste actif en lecture seule de synchronisation (seul
`version` ou la modale de choix de base le suspendent), afin d'enregistrer
l'adoption distante.

### 4. Configuration

- `VITE_REMOTE_CONTROL_ENABLED=true` dans le `Dockerfile` ; absent ou autre
  valeur → mode sans backend, comportement d'origine strictement inchangé
  (aucun `<RemoteControl>`, aucun indicateur, aucun blocage).
- `VITE_REMOTE_CONTROL_WS` : surcharge l'URL WebSocket ; par défaut dérivée
  de `window.location` (`ws://` ou `wss://`, même hôte, `/remote-control`).
- `VITE_MCP_URL` : surcharge l'URL MCP affichée ; par défaut dérivée de
  `window.location`.

### 5. Identité et stockage

- Le backend ne porte pas d'identifiant `diagramId` : il existe **un seul
  document de travail** en mémoire (`DocumentStore` mémoire accepté pour
  cette phase). L'identité `diagramId` reste celle de la GUI (Dexie / gist)
  et n'est pas transmise au backend.
- Un seul onglet GUI est connecté à la fois (socket authless) ; une nouvelle
  connexion remplace la précédente (`4009`/`4005`, statut `kicked`).
- Après redémarrage du backend, le document mémoire est vide : la GUI se
  reconnecte, refait le handshake (`adopted` si le backend n'a rien,
  `pull` s'il a déjà été alimenté par un agent), et la bannière `SyncBanner` affiche
  l'état (`sync_connecting`, `sync_disconnected`, `sync_kicked`).
- Le backend ne perd pas le document quand la GUI est fermée : les outils MCP
  continuent de le modifier ; la GUI le récupère au prochain handshake.
- Sans GUI connectée, les outils MCP fonctionnent sur le document en mémoire
  et les poussées sont ignorées proprement (aucun client abonné).

### 6. Indicateur neutre

L'indicateur d'en-tête et les toasts utilisent une formulation neutre
(« MCP connecté » / « MCP déconnecté ») et les clés i18n `sync_connecting`,
`sync_disconnected`, `sync_kicked`, `diagram_sync_failed`,
`diagram_handshake_failed`, `mcp_connected`, `mcp_reconnected`,
`mcp_disconnected`, `mcp_kicked`. Aucun nom de fournisseur d'IA n'apparaît
dans l'interface.

## Conséquences

- Positives : une seule voie de synchronisation (contrat ORPC typé), pas de
  réinvention du protocole ; la GUI reste utilisable sans backend ; les tests
  de référence (opQueue, handshake, editGuard, syncStatus, remoteOrigin,
  repairScheduler, committedCollections) couvrent la logique portée.
- Négatives / limites : le store mémoire est perdu au redémarrage du backend ;
  un seul onglet GUI à la fois ; les templates/gists/versions contenant des
  ids numériques passent par `normalizeIds` au chargement et les `areas`/
  `notes` sont réindexés.
