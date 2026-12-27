# Contrôle distant et mode synchronisé

Ce document décrit la connexion de la GUI au backend MCP : variables
d'environnement, handshake, cycle de vie du document et comportement en
l'absence de backend. Voir aussi l'ADR 0002
(`docs/adr/0002-remote-control-sync-gui.md`).

## Activation

| Variable                      | Rôle                                           | Défaut                                                                                      |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `VITE_REMOTE_CONTROL_ENABLED` | Active le mode synchronisé (`true` uniquement) | désactivé                                                                                   |
| `VITE_REMOTE_CONTROL_WS`      | URL du WebSocket de contrôle distant           | dérivée de `window.location` : `ws://` (ou `wss://` en HTTPS), même hôte, `/remote-control` |
| `VITE_MCP_URL`                | URL du point d'entrée MCP affichée             | dérivée de `window.location`                                                                |

Le `Dockerfile` définit `VITE_REMOTE_CONTROL_ENABLED=true` à l'étape de build.
Sans cette variable (build public/standalone), la GUI n'ouvre aucune
connexion, n'affiche aucun indicateur de synchronisation et se comporte
exactement comme avant.

## Principes

- Le **backend est autoritatif**. Il détient un document de travail unique en
  mémoire (9 clés : `database`, `tables`, `relationships`, `areas`, `notes`,
  `enums`, `types`, `views`, `sqlHeader`). Le backend ne porte pas
  d'identifiant `diagramId` : l'identité du diagramme (Dexie/gist) reste
  locale à la GUI.
- **GUI → backend** : chaque édition appelle la file d'ops (`src/sync/ops.js`) :
  `submitOp` pour une op ciblée (`addTable`, `updateView`, `setSqlHeader`, …),
  `submitCollection`/`submitDerivedCollection` pour un SET, `submitDocument`
  pour un DOC complet (chargement, import, version, effacement).
- **Backend → GUI** : `<RemoteControl>` ouvre le WebSocket et enregistre les
  handlers du contrat `@drawdb-mcp/remote-control-contract`. Chaque handler
  s'exécute sous `runAsRemote` : il ne renvoie pas d'op au backend (pas
  d'écho).

## Handshake au chargement

1. La GUI charge le document (local, template, gist ou version), normalise les
   identifiants (`utils/normalizeIds.js`, `areas`/`notes` réindexés) et
   l'applique sous `runUnguarded`.
2. Quand le chargement est commité, `markDocumentReady()` autorise le
   handshake.
3. Le backend répond :
   - `adopted` : son document remplace celui de la GUI (undo/redo vidés,
     document marqué modifié, `runAsRemote`) ;
   - `pull` : le document de la GUI est envoyé au backend.
4. En cas d'échec, la bannière affiche `diagram_handshake_failed` et
   l'édition reste en pause ; recharger la page relance le handshake.

## Gate d'édition (read-only)

Le statut de synchronisation (`src/sync/syncStatus.js`) est fusionné dans
`layout.readOnly` :

| Statut         | Signification                       | Édition              |
| -------------- | ----------------------------------- | -------------------- |
| `standalone`   | backend non configuré               | autorisée            |
| `synced`       | connecté et documents alignés       | autorisée            |
| `connecting`   | handshake en cours                  | bloquée              |
| `disconnected` | connexion perdue, reconnexion       | bloquée              |
| `kicked`       | reprise par un autre onglet/fenêtre | bloquée (définitive) |

`src/sync/editGuard.js` garde les setters des 7 contexts (`Diagram`, `Areas`,
`Notes`, `Enums`, `Types`, `Views`, `Layout`).

En lecture seule, **tous les échanges de document** sont bloqués :

- menu : `open`, `new`, `open_recent`, `see_all`, `delete_diagram` ;
- `StartModal` (choix de base / template) ;
- `Modal` : `SWAP_MODALS` (`OPEN`, `IMPORT`, `IMPORT_SRC`, `IMPORT_DB`) ;
- `Versions` : clic sur une révision désactivé, boutons restaurer/retour
  désactivés.

L'autosave IndexedDB reste actif hors lecture seule de version et hors modale
de choix de base, pour enregistrer l'adoption distante.

## Indicateurs et messages

- Indicateur neutre dans l'en-tête : `MCP connecté` / `MCP déconnecté`
  (`mcp_connected_indicator`, `mcp_disconnected_indicator`).
- Toasts : `mcp_connected`, `mcp_reconnected`, `mcp_disconnected`,
  `mcp_kicked`.
- Bannière `SyncBanner` : `sync_connecting`, `sync_disconnected`,
  `sync_kicked`, `diagram_sync_failed`, `diagram_handshake_failed`.
- Aucun nom de fournisseur d'IA n'est affiché.

## Cycle de vie et cas limites

- **Un seul onglet GUI** : un nouveau client remplace le précédent (fermeture
  4009/4005, statut `kicked`). Recharger la page reprend le contrôle.
- **Redémarrage du backend** : le store mémoire est vide. La GUI se reconnecte
  et refait le handshake ; si un agent a déjà alimenté le backend, `adopted`
  remplace le document local ; sinon `pull` renvoie le document local.
- **GUI fermée** : les outils MCP continuent de modifier le document en
  mémoire ; aucun client n'est abonné, les poussées sont ignorées. La GUI
  récupère l'état au prochain handshake.
- **Sans backend** (`VITE_REMOTE_CONTROL_ENABLED` absent) : aucun WebSocket,
  aucun gate, comportement d'origine.
