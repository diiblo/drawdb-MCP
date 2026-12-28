# Contrôle distant et mode synchronisé

Ce document décrit la connexion de la GUI au backend MCP : contrat ORPC,
file d'ops, handshake, cycle de vie du document actif et comportement en
l'absence de backend. Voir aussi l'ADR 0002
(`docs/adr/0002-remote-control-sync-gui.md`).

## Activation et configuration

| Variable                      | Rôle                                           | Défaut                                                                                      |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `VITE_REMOTE_CONTROL_ENABLED` | Active le mode synchronisé (`true` uniquement) | désactivé                                                                                   |
| `VITE_REMOTE_CONTROL_WS`      | URL du WebSocket de contrôle distant           | dérivée de `window.location` : `ws://` (ou `wss://` en HTTPS), même hôte, `/remote-control` |
| `VITE_MCP_URL`                | URL du point d'entrée MCP affichée             | dérivée de `VITE_REMOTE_CONTROL_WS` si définie, sinon inconnue                              |

Le `Dockerfile` définit `VITE_REMOTE_CONTROL_ENABLED=true` à l'étape de build ;
nginx proxifie `/remote-control` sur le même origin que la GUI, donc
`VITE_REMOTE_CONTROL_WS` reste vide. En dev direct (Vite sur `:5173`), il faut
définir `VITE_REMOTE_CONTROL_WS=ws://127.0.0.1:3000/remote-control`.
Sans `VITE_REMOTE_CONTROL_ENABLED=true` (build public/standalone), la GUI
n'ouvre aucune connexion, n'affiche aucun indicateur de synchronisation et se
comporte exactement comme avant.

Côté backend, le WebSocket écoute sur `ws://<HOST>:<PORT>/remote-control`,
vérifie l'`Origin` (motifs `ALLOWED_ORIGINS`, `localhost`/`127.0.0.1` par
défaut) et, si `MCP_AUTH_TOKEN` est défini, exige
`Authorization: Bearer <jeton>` à l'upgrade (le navigateur ne l'envoie pas par
défaut).

## Contrat ORPC

Le contrat typé est partagé dans `@drawdb-mcp/remote-control-contract`. Les
deux routeurs sont **plats** (une clé = une commande, sans sous-routeurs).

### Backend → GUI (`clientContract`, routeur hébergé par la GUI)

- tables : `addTable`, `updateTable`, `deleteTable`, `getTable`
- champs : `addField`, `updateField`, `deleteField`
- relations : `addRelationship`, `updateRelationship`, `deleteRelationship`
- zones : `addArea`, `updateArea`, `deleteArea`
- notes : `addNote`, `updateNote`, `deleteNote`
- enums : `addEnum`, `updateEnum`, `deleteEnum`
- types : `addType`, `updateType`, `deleteType`
- vues : `addView`, `updateView`, `deleteView`
- diagramme : `setSqlHeader`, `setDatabase`, `getDiagram`, `importDiagram`
- import/export : `exportSQL`, `exportDBML`, `importDBML`

La GUI enregistre chaque procédure via `useServerHandler`
(`apps/gui/src/remote-control/handlers/`). En cas d'échec, une erreur ORPC est
renvoyée (pas d'enveloppe `{ success, message }`). Chaque handler s'exécute
sous `runAsRemote` : il ne renvoie pas d'op au backend (pas d'écho).

### GUI → backend (`serverContract`, routeur hébergé par le backend)

- `submitOp` : envoie une op (ciblée, SET ou DOC) et renvoie la **génération**
  courante (pas l'état complet) ; une génération inattendue signale une dérive
  et déclenche un `pullDiagram`.
- `openDiagram` : handshake initial ; offre le document de la GUI et reçoit la
  décision `adopted` ou `pull`.
- `pullDiagram` : resynchronisation complète après le handshake.

## File d'ops (GUI → backend)

`apps/gui/src/sync/` porte la logique :

- `ops.js` : points d'entrée utilisés par les contexts —
  - `submitOp` (op ciblée via `opQueue`, p. ex. `addTable`, `updateView`,
    `setSqlHeader`, `setDatabase`, `importDiagram`) ;
  - `submitCollection` / `submitDerivedCollection` : SET d'une collection
    (reconstruit depuis le dernier tableau envoyé, jamais depuis un état de
    rendu périmé) ;
  - `submitDocument` : DOC complet des 9 clés.
- `opQueue.js` : file ordonnée, fusion des ops coalesçables
  (`updateView`, `updateTable`, …), envoi uniquement quand la session est
  synchronisée, numéros de génération et détection de dérive.
- `committedCollections.js` : miroir des tableaux envoyés (base des SET
  dérivés) ; `submitDocument` le rebase.
- `repairScheduler.js` : replanifie un `pullDiagram` après une dérive ou un
  échec transitoire.
- `remoteOrigin.js` : `runAsRemote` (coupe l'écho) et `onRemoteApplied`
  (callbacks après adoption/poussée).
- `syncStatus.js` / `useSyncStatus.js` : statut dérivé ; `editGuard.js` garde
  les setters des 7 contexts (`Diagram`, `Areas`, `Notes`, `Enums`, `Types`,
  `Views`, `Layout`).

## Handshake au chargement

1. La GUI charge le document (local, template, gist ou version), normalise les
   identifiants (`utils/normalizeIds.js`, `areas`/`notes` réindexés) et
   l'applique sous `runUnguarded`.
2. Quand le chargement est commité, `markDocumentReady()` autorise le
   handshake (`openDiagram`).
3. Le backend répond :
   - `adopted` : le backend accepte le document proposé par la GUI ; la GUI le
     conserve et l'envoie comme document de référence ;
   - `pull` : le backend a déjà un document actif ; la GUI adopte cet état
     (undo/redo vidés, sauvegarde locale marquée, `runAsRemote`).
4. Un état backend vide (premier démarrage ou redémarrage) donne `adopted` ; un
   état déjà alimenté, notamment par un agent MCP, donne `pull`.
5. En cas d'échec, la bannière affiche `diagram_handshake_failed` et l'édition
   reste en pause ; recharger la page relance le handshake.

## Gate d'édition (read-only)

Le statut de synchronisation (`apps/gui/src/sync/syncStatus.js`) est fusionné
dans `layout.readOnly` :

| Statut         | Signification                       | Édition              |
| -------------- | ----------------------------------- | -------------------- |
| `standalone`   | backend non configuré               | autorisée            |
| `synced`       | connecté et documents alignés       | autorisée            |
| `connecting`   | handshake en cours                  | bloquée              |
| `disconnected` | connexion perdue, reconnexion       | bloquée              |
| `kicked`       | reprise par un autre onglet/fenêtre | bloquée (définitive) |

En lecture seule, **tous les échanges de document** sont bloqués :

- menu : `open`, `new`, `open_recent`, `see_all`, `delete_diagram` ;
- `StartModal` (choix de base / template) ;
- `Modal` : `SWAP_MODALS` (`OPEN`, `IMPORT`, `IMPORT_SRC`, `IMPORT_DB`) ;
- `Versions` : clic sur une révision désactivé, boutons restaurer/retour
  désactivés.

L'autosave IndexedDB reste actif hors lecture seule de version et hors modale
de choix de base, pour enregistrer l'adoption distante.

## Indicateurs et messages

- Indicateur neutre dans l'en-tête : « MCP connecté » / « MCP déconnecté »
  (`mcp_connected_indicator`, `mcp_disconnected_indicator`).
- Toasts : `mcp_connected`, `mcp_reconnected`, `mcp_disconnected`,
  `mcp_kicked`.
- Bannière `SyncBanner` : `sync_connecting`, `sync_disconnected`,
  `sync_kicked`, `diagram_sync_failed`, `diagram_handshake_failed`.
- Aucun nom de fournisseur d'IA n'est affiché.

## Cycle de vie du document actif

- **Document unique** : le backend détient un seul état en mémoire (9 clés :
  `database`, `tables`, `relationships`, `areas`, `notes`, `enums`, `types`,
  `views`, `sqlHeader`). Il ne porte pas d'identifiant `diagramId` : l'identité
  du diagramme (Dexie/gist) reste locale à la GUI.
- **Un seul onglet GUI** : un nouveau client remplace le précédent (fermeture
  4009/4005, statut `kicked`). Recharger la page reprend le contrôle. Les
  connexions WebSocket sont « authless » (aucun jeton par défaut).
- **Échange de document** (ouvrir, nouveau, import, version, effacer,
  supprimer) : op DOC `importDiagram{clearCurrent:true}`, possible seulement en
  statut `synced` ; bloqué en lecture seule.
- **Redémarrage du backend** : le store mémoire est vide. La GUI se reconnecte
  et refait le handshake ; `adopted` fait accepter au backend le document local.
  Si le backend contient déjà un état écrit par un agent, `pull` le fait adopter
  par la GUI.
- **GUI fermée** : les outils MCP continuent de modifier le document en
  mémoire ; aucun client n'est abonné, les poussées sont ignorées proprement.
  La GUI récupère l'état au prochain handshake.
- **Sans backend** (`VITE_REMOTE_CONTROL_ENABLED` absent) : aucun WebSocket,
  aucun gate, comportement d'origine.
