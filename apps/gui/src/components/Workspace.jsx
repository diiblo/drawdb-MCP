import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  createContext,
  useContext,
} from "react";
import { v4 as uuidv4 } from "uuid";
import ControlPanel from "./EditorHeader/ControlPanel";
import ExtensionsContext, { Slot } from "../context/ExtensionsContext";
import Canvas from "./EditorCanvas/Canvas";
import { CanvasContextProvider } from "../context/CanvasContext";
import SidePanel from "./EditorSidePanel/SidePanel";
import { DB, State } from "../data/constants";
import { db } from "../data/db";
import {
  useLayout,
  useSettings,
  useTransform,
  useDiagram,
  useUndoRedo,
  useAreas,
  useNotes,
  useTypes,
  useSaveState,
  useEnums,
  useViews,
  useNavigateWithParams,
} from "../hooks";
import RemoteControl from "../remote-control/RemoteControl";
import { isRemoteControlEnabled } from "../remote-control/enabled";
import { markDocumentReady } from "../sync/documentReady";
import { runUnguarded } from "../sync/editGuard";
import { submitDocument } from "../sync/ops";
import { onRemoteAdopted } from "../sync/remoteOrigin";
import { SYNC_SYNCED, isEditable } from "../sync/syncStatus";
import useSyncStatus from "../sync/useSyncStatus";
import { normalizeDiagramIds } from "../utils/normalizeIds";
import FloatingControls from "./FloatingControls";
import SyncBanner from "./SyncBanner";
import StartModal from "./StartModal";
import { Button, Modal, Toast } from "@douyinfe/semi-ui";
import { IconAlertTriangle } from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { databases } from "../data/databases";
import { isRtl } from "../i18n/utils/rtl";
import { useMatch, useParams, useSearchParams } from "react-router-dom";
import { get, SHARE_FILENAME } from "../api/gists";
import { mergeCustomTypes } from "../utils/customTypes";
import {
  readDismissedBanners,
  addDismissedBanner,
} from "../utils/dismissedBanners";

export const IdContext = createContext({
  gistId: "",
  setGistId: () => {},
  version: "",
  setVersion: () => {},
});

const SIDEPANEL_MIN_WIDTH = 374;

/** Areas and notes are index-addressed: their `id` IS their array index. */
const reIndex = (items) =>
  (items ?? []).map((item, index) => ({ ...item, id: index }));

const VALID_DATABASES = new Set(Object.values(DB));

/** Valid dialect id, or GENERIC for a legacy/unknown value. */
const coerceDatabase = (database) =>
  VALID_DATABASES.has(database) ? database : DB.GENERIC;

/**
 * Wrap a `load()` body so the setters inside it bypass the read-only gate
 * (../sync/editGuard.js). The editor's own document load is not a user edit —
 * it is what FILLS the document the handshake then offers — and at boot it
 * runs in the pre-handshake window, which is exactly when the gate is shut.
 * Deliberately NOT `runAsRemote`, which would additionally suppress the
 * `submitDocument` op.
 */
const applyLoaded = (fn) => runUnguarded(fn);

export default function WorkSpace({ forcedDiagramId } = {}) {
  const [gistId, setGistId] = useState("");
  const [version, setVersion] = useState("");
  const [loadedFromGistId, setLoadedFromGistId] = useState("");
  const [title, setTitle] = useState("Untitled Diagram");
  const [resize, setResize] = useState(false);
  const [toolbarContainer, setToolbarContainer] = useState(null);
  const [width, setWidth] = useState(SIDEPANEL_MIN_WIDTH);
  const [lastSaved, setLastSaved] = useState("");
  const [showSelectDbModal, setShowSelectDbModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [newRequested, setNewRequested] = useState(false);
  const newRequestedRef = useRef(false);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const pendingSaveRef = useRef(null);
  const selectedDbRef = useRef("");
  const [startWith, setStartWith] = useState(null);
  const [documentLoaded, setDocumentLoaded] = useState(false);

  const [diagramSource, setDiagramSource] = useState(null);
  const [dismissedBanners, setDismissedBanners] =
    useState(readDismissedBanners);
  const pendingNewIdRef = useRef(null);
  const loadedIdRef = useRef(null);
  const loadedLastModifiedRef = useRef(null);
  const { layout, setLayout } = useLayout();
  const { settings } = useSettings();
  const { types, setTypes } = useTypes();
  const { areas, setAreas } = useAreas();
  const { notes, setNotes } = useNotes();
  const { saveState, setSaveState } = useSaveState();
  const { transform, setTransform } = useTransform();
  const { enums, setEnums } = useEnums();
  const { views, setViews } = useViews();
  const {
    tables,
    relationships,
    setTables,
    setRelationships,
    database,
    setDatabase,
    sqlHeader,
    setSqlHeader,
  } = useDiagram();
  const { undoStack, redoStack, setUndoStack, setRedoStack } = useUndoRedo();
  const { t, i18n } = useTranslation();
  let [searchParams, setSearchParams] = useSearchParams();
  const { id: routeDiagramId } = useParams();
  const loadedDiagramId = forcedDiagramId ?? routeDiagramId;
  const editorDiagramMatch = useMatch("/editor/diagrams/:id");
  const isDiagram = forcedDiagramId ? true : editorDiagramMatch;
  const isTemplate = useMatch("/editor/templates/:id");

  const navigate = useNavigateWithParams();
  const extensionValues = useContext(ExtensionsContext);
  const extensions = useMemo(() => extensionValues ?? {}, [extensionValues]);
  const cloudOnly = typeof extensions.cloudSave === "function";
  const cloudLoad = extensions.cloudLoad;

  const remoteControlEnabled = isRemoteControlEnabled();
  const syncStatus = useSyncStatus();
  const aiAssistantConnected = syncStatus === SYNC_SYNCED;
  const syncReadOnly = !isEditable(syncStatus);

  const handleResize = (e) => {
    if (!resize) return;
    const w = isRtl(i18n.language) ? window.innerWidth - e.clientX : e.clientX;
    if (w > SIDEPANEL_MIN_WIDTH) setWidth(w);
  };

  // Memoize the payload for cloud save to avoid unnecessary recalculations
  const buildCloudPayload = useMemo(
    () => (targetId) => ({
      diagramId: targetId,
      database,
      name: title,
      gistId: gistId ?? "",
      lastModified: new Date(),
      tables,
      references: relationships,
      notes,
      areas,
      views,
      sqlHeader,
      pan: transform.pan,
      zoom: transform.zoom,
      ...(databases[database].hasEnums && { enums }),
      ...(databases[database].hasTypes && { types }),
    }),
    [
      database,
      title,
      gistId,
      tables,
      relationships,
      notes,
      areas,
      views,
      sqlHeader,
      transform.pan,
      transform.zoom,
      enums,
      types,
    ],
  );

  // Only include necessary dependencies for save
  const save = useCallback(async () => {
    if (searchParams.has("shareId")) {
      searchParams.delete("shareId");
      setSearchParams(searchParams, { replace: true });
    }

    if (cloudOnly && diagramSource !== "local") {
      const isNew =
        !loadedDiagramId || loadedDiagramId === "blank" || isTemplate;
      const targetId = isNew
        ? (pendingNewIdRef.current ??= uuidv4())
        : loadedDiagramId;
      try {
        await extensions.cloudSave(buildCloudPayload(targetId), { isNew });
        if (isNew) {
          pendingNewIdRef.current = null;
          loadedIdRef.current = targetId;
          navigate(`/editor/diagrams/${targetId}`, { replace: true });
        }
        setSaveState(State.SAVED);
        setLastSaved(new Date().toLocaleString());
      } catch (err) {
        console.warn("cloud autosave failed:", err);
        if (err?.response?.status === 402) {
          setSaveState(State.NONE);
          navigate("/checkout?tier=solo_pro");
          return false;
        }
        setSaveState(State.ERROR);
        return false;
      }
      return true;
    }

    if (isTemplate || (!loadedDiagramId && !isTemplate && !isDiagram)) {
      const diagramId = uuidv4();
      const lastModified = new Date();
      await db.diagrams
        .add({
          diagramId,
          database: database,
          name: title,
          gistId: gistId ?? "",
          lastModified: lastModified,
          tables: tables,
          references: relationships,
          notes: notes,
          areas: areas,
          views: views,
          sqlHeader: sqlHeader,
          pan: transform.pan,
          zoom: transform.zoom,
          loadedFromGistId: loadedFromGistId,
          ...(databases[database].hasEnums && { enums: enums }),
          ...(databases[database].hasTypes && { types: types }),
        })
        .then(() => {
          loadedIdRef.current = diagramId;
          navigate(`/editor/diagrams/${diagramId}`, { replace: true });
          loadedLastModifiedRef.current = lastModified;
          setSaveState(State.SAVED);
          setLastSaved(new Date().toLocaleString());
        });
    } else {
      const saved = await db.transaction("rw", db.diagrams, async () => {
        const existingDiagram = await db.diagrams
          .where("diagramId")
          .equals(loadedDiagramId)
          .first();

        if (!existingDiagram) {
          return "missing";
        }

        const loadedTimestamp = loadedLastModifiedRef.current;
        const currentTimestamp = existingDiagram.lastModified;

        if (
          loadedTimestamp == null ||
          currentTimestamp == null ||
          new Date(loadedTimestamp).getTime() !==
            new Date(currentTimestamp).getTime()
        ) {
          return false;
        }

        const lastModified = new Date();

        await db.diagrams
          .where("diagramId")
          .equals(loadedDiagramId)
          .modify({
            database: database,
            name: title,
            lastModified: lastModified,
            tables: tables,
            references: relationships,
            notes: notes,
            areas: areas,
            views: views,
            sqlHeader: sqlHeader,
            gistId: gistId ?? "",
            pan: transform.pan,
            zoom: transform.zoom,
            loadedFromGistId: loadedFromGistId,
            ...(databases[database].hasEnums && { enums: enums }),
            ...(databases[database].hasTypes && { types: types }),
          });

        loadedLastModifiedRef.current = lastModified;
        return true;
      });

      if (saved === "missing") {
        setSaveState(State.ERROR);
        Toast.error({
          content: t("diagram_not_found"),
          id: "diagram-not-found",
        });
        return false;
      }

      if (!saved) {
        setSaveState(State.ERROR);
        Toast.warning({
          content: t("diagram_changed_in_another_tab"),
          id: "diagram-changed-in-another-tab",
        });
        return false;
      }
      setSaveState(State.SAVED);
      setLastSaved(new Date().toLocaleString());
    }
    return true;
  }, [
    cloudOnly,
    diagramSource,
    buildCloudPayload,
    extensions,
    searchParams,
    setSearchParams,
    isTemplate,
    isDiagram,
    loadedDiagramId,
    navigate,
    setSaveState,
    setLastSaved,
    database,
    title,
    gistId,
    tables,
    relationships,
    notes,
    areas,
    views,
    sqlHeader,
    transform.pan,
    transform.zoom,
    enums,
    types,
    loadedFromGistId,
    t,
  ]);

  const moveToCloud = useCallback(async () => {
    if (typeof extensions.cloudSave !== "function" || !loadedDiagramId) return;
    setSaveState(State.SAVING);
    const cloudId = uuidv4();
    try {
      await extensions.cloudSave(buildCloudPayload(cloudId), { isNew: true });
      await db.diagrams.where("diagramId").equals(loadedDiagramId).delete();
      setSaveState(State.SAVED);
      setLastSaved(new Date().toLocaleString());
      navigate(`/editor/diagrams/${cloudId}`, { replace: true });
    } catch (err) {
      console.warn("move to cloud failed:", err);
      setSaveState(State.ERROR);
    }
  }, [
    extensions,
    loadedDiagramId,
    buildCloudPayload,
    setSaveState,
    setLastSaved,
    navigate,
  ]);

  const onMoveToCloud =
    diagramSource === "local" && !version
      ? cloudOnly
        ? moveToCloud
        : extensions.moveToCloudUpgrade
      : undefined;

  const dismissMoveToCloud = () => {
    if (!loadedDiagramId) return;
    setDismissedBanners((prev) =>
      addDismissedBanner(prev, `move:${loadedDiagramId}`),
    );
  };

  const applyDiagramState = useCallback(
    (diagram) => {
      const dbType = coerceDatabase(diagram.database);
      const { tables: nextTables, relationships: nextRelationships } =
        normalizeDiagramIds({
          tables: diagram.tables,
          relationships: diagram.references,
        });
      const nextAreas = reIndex(diagram.areas);
      const nextNotes = reIndex(diagram.notes);
      const nextViews = diagram.views ?? [];
      const nextSqlHeader = diagram.sqlHeader ?? "";
      const nextEnums = diagram.enums ?? [];
      const nextTypes = diagram.types ?? [];
      loadedLastModifiedRef.current = diagram.lastModified;
      applyLoaded(() => {
        setDatabase(dbType);
        setGistId(diagram.gistId);
        setLoadedFromGistId(diagram.loadedFromGistId);
        setTitle(diagram.name);
        setTables(nextTables);
        setRelationships(nextRelationships);
        setAreas(nextAreas);
        setNotes(nextNotes);
        setTransform({ pan: diagram.pan, zoom: diagram.zoom });
        setTypes(nextTypes);
        setEnums(nextEnums);
        setViews(nextViews);
        setSqlHeader(nextSqlHeader);
      });
      submitDocument({
        database: dbType,
        tables: nextTables,
        relationships: nextRelationships,
        areas: nextAreas,
        notes: nextNotes,
        enums: nextEnums,
        types: nextTypes,
        views: nextViews,
        sqlHeader: nextSqlHeader,
      });
    },
    [
      setDatabase,
      setGistId,
      setTitle,
      setTables,
      setRelationships,
      setAreas,
      setNotes,
      setTransform,
      setTypes,
      setEnums,
      setViews,
      setSqlHeader,
    ],
  );

  const createDiagram = async (database, option = {}, template = {}) => {
    if (layout.readOnly || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    try {
      await pendingSaveRef.current;
      if (newRequested && !(await save())) return;
      const { tables: nextTables, relationships: nextRelationships } =
        normalizeDiagramIds({
          tables: template.tables ?? [],
          relationships: template.relationships ?? [],
        });
      const diagram = {
        diagramId: uuidv4(),
        database,
        name: template.title ?? "Untitled diagram",
        lastModified: new Date(),
        gistId: "",
        loadedFromGistId: "",
        tables: nextTables,
        references: nextRelationships,
        areas: reIndex(template.subjectAreas),
        notes: reIndex(template.notes),
        enums: template.enums ?? [],
        types: template.types ?? [],
        views: template.views ?? [],
        sqlHeader: template.sqlHeader ?? "",
        pan: { x: 0, y: 0 },
        zoom: 1,
      };
      if (cloudOnly) {
        await extensions.cloudSave(diagram, { isNew: true });
      } else {
        await db.diagrams.add(diagram);
      }
      applyDiagramState(diagram);
      loadedIdRef.current = diagram.diagramId;
      setDiagramSource(cloudOnly ? "cloud" : "local");
      selectedDbRef.current = database;
      setUndoStack([]);
      setRedoStack([]);
      setVersion("");
      setSaveState(State.SAVED);
      setLastSaved(new Date().toLocaleString());
      setShowSelectDbModal(false);
      newRequestedRef.current = false;
      setNewRequested(false);
      if (template.customTypes) mergeCustomTypes(template.customTypes);
      navigate(`/editor/diagrams/${diagram.diagramId}`, { replace: true });
      if (option.modal) setStartWith(option);
    } catch (error) {
      console.error(error);
      Toast.error(t("oops_smth_went_wrong"));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const load = useCallback(
    async (force = false) => {
      const previousLoadedId = loadedIdRef.current;
      // `loadLatestDiagram` / `loadTemplate` navigate to the diagram route after
      // applying the document; that route change re-runs this effect with the id
      // we just loaded. Returning early keeps the second pass from re-reading the
      // stale IndexedDB row and re-submitting it (which raced MCP pushes / the
      // handshake adoption). Explicit callers that must re-read pass `force`.
      if (
        !force &&
        loadedDiagramId &&
        loadedDiagramId === loadedIdRef.current
      ) {
        return;
      }
      loadedIdRef.current = loadedDiagramId ?? null;

      const fetchDiagram = async (id) => {
        const localDiagram = await db.diagrams
          .where("diagramId")
          .equals(id)
          .first();
        if (localDiagram) return { diagram: localDiagram, source: "local" };

        if (typeof cloudLoad === "function") {
          const cloudDiagram = await cloudLoad(id);
          if (cloudDiagram) return { diagram: cloudDiagram, source: "cloud" };
        }
        return { diagram: null, source: null };
      };

      const resetEditorState = () => {
        loadedLastModifiedRef.current = null;
        applyLoaded(() => {
          setDatabase(DB.GENERIC);
          setTables([]);
          setRelationships([]);
          setAreas([]);
          setNotes([]);
          setTypes([]);
          setEnums([]);
          setViews([]);
          setSqlHeader("");
          setUndoStack([]);
          setRedoStack([]);
          setTransform({ zoom: 1, pan: { x: 0, y: 0 } });
          setTitle("Untitled diagram");
          setGistId("");
          setLoadedFromGistId("");
          setLayout((prev) => ({ ...prev, readOnly: false }));
          setDiagramSource(null);
        });
        submitDocument({ database: DB.GENERIC });
      };

      const loadLatestDiagram = async () => {
        let diagram;
        try {
          diagram = await db.diagrams.orderBy("lastModified").last();
        } catch (error) {
          console.log(error);
          return;
        }
        if (!diagram) {
          if (selectedDbRef.current === "") setShowSelectDbModal(true);
          return;
        }
        setDiagramSource("local");
        loadedIdRef.current = diagram.diagramId;
        applyDiagramState(diagram);
        navigate(`/editor/diagrams/${diagram.diagramId}`, { replace: true });
      };

      const loadDiagram = async (id) => {
        const { diagram, source } = await fetchDiagram(id);
        if (!diagram) return;

        setDiagramSource(source);
        if (source === "local") {
          setLayout((prev) => ({ ...prev, readOnly: false }));
        } else if (typeof diagram.canWrite === "boolean") {
          setLayout((prev) => ({ ...prev, readOnly: !diagram.canWrite }));
        }
        applyDiagramState(diagram);
        setUndoStack([]);
        setRedoStack([]);
      };

      const loadTemplate = async (id) => {
        const template = await db.templates
          .where("templateId")
          .equals(id)
          .first();
        if (!template) {
          if (previousLoadedId !== loadedIdRef.current) resetEditorState();
          if (selectedDbRef.current === "" || id === "blank") {
            selectedDbRef.current = "";
            setShowSelectDbModal(true);
          }
          return;
        }
        const dbType = coerceDatabase(template.database);
        const { tables: nextTables, relationships: nextRelationships } =
          normalizeDiagramIds({
            tables: template.tables,
            relationships: template.relationships,
          });
        const nextAreas = reIndex(template.subjectAreas);
        const nextNotes = reIndex(template.notes);
        const nextViews = template.views ?? [];
        const nextSqlHeader = template.sqlHeader ?? "";
        const nextEnums = template.enums ?? [];
        const nextTypes = template.types ?? [];
        setDiagramSource(null);
        applyLoaded(() => {
          setDatabase(dbType);
          setTitle(template.title);
          setTables(nextTables);
          setRelationships(nextRelationships);
          setAreas(nextAreas);
          setNotes(nextNotes);
          setTransform({ zoom: 1, pan: { x: 0, y: 0 } });
          setUndoStack([]);
          setRedoStack([]);
          setTypes(nextTypes);
          setEnums(nextEnums);
          setViews(nextViews);
          setSqlHeader(nextSqlHeader);
        });
        submitDocument({
          database: dbType,
          tables: nextTables,
          relationships: nextRelationships,
          areas: nextAreas,
          notes: nextNotes,
          enums: nextEnums,
          types: nextTypes,
          views: nextViews,
          sqlHeader: nextSqlHeader,
        });
      };

      const loadFromGist = async (shareId, diagramId = null) => {
        try {
          const { data } = await get(shareId);
          const parsed = JSON.parse(data.files[SHARE_FILENAME].content);
          const dbType = coerceDatabase(parsed.database);
          const { tables: nextTables, relationships: nextRelationships } =
            normalizeDiagramIds({
              tables: parsed.tables,
              relationships: parsed.relationships,
            });
          const nextAreas = reIndex(parsed.subjectAreas);
          const nextNotes = reIndex(parsed.notes);
          const nextViews = parsed.views ?? [];
          const nextSqlHeader = parsed.sqlHeader ?? "";
          const nextEnums = parsed.enums ?? [];
          const nextTypes = parsed.types ?? [];
          applyLoaded(() => {
            setDiagramSource(null);
            setUndoStack([]);
            setRedoStack([]);
            setGistId(shareId);
            setLoadedFromGistId(shareId);
            setDatabase(dbType);
            setTitle(parsed.title);
            setTables(nextTables);
            setRelationships(nextRelationships);
            setNotes(nextNotes);
            setAreas(nextAreas);
            setTransform(parsed.transform);
            setTypes(nextTypes);
            setEnums(nextEnums);
            setViews(nextViews);
            setSqlHeader(nextSqlHeader);
          });
          submitDocument({
            database: dbType,
            tables: nextTables,
            relationships: nextRelationships,
            areas: nextAreas,
            notes: nextNotes,
            enums: nextEnums,
            types: nextTypes,
            views: nextViews,
            sqlHeader: nextSqlHeader,
          });
          if (parsed.customTypes) mergeCustomTypes(parsed.customTypes);
          if (diagramId) {
            navigate(`/editor/diagrams/${diagramId}`, { replace: true });
          }
        } catch (e) {
          console.log(e);
          setSaveState(State.FAILED_TO_LOAD);
        }
      };

      const shareId = searchParams.get("shareId");
      if (shareId) {
        const existingDiagram = await db.diagrams.get({
          loadedFromGistId: shareId,
        });
        loadedLastModifiedRef.current = existingDiagram?.lastModified ?? null;
        await loadFromGist(shareId, existingDiagram?.diagramId || null);
        return;
      }

      if (!loadedDiagramId) {
        if (cloudOnly) {
          if (previousLoadedId != null) resetEditorState();
          if (selectedDbRef.current === "") setShowSelectDbModal(true);
          return;
        }
        await loadLatestDiagram();
        return;
      }

      if (isDiagram && loadedDiagramId) {
        await loadDiagram(loadedDiagramId);
        return;
      }

      if (isTemplate && loadedDiagramId) {
        await loadTemplate(loadedDiagramId);
        return;
      }
    },
    [
      cloudLoad,
      applyDiagramState,
      setTransform,
      setRedoStack,
      setUndoStack,
      setRelationships,
      setTables,
      setAreas,
      setNotes,
      setTypes,
      setDatabase,
      setEnums,
      setViews,
      setSqlHeader,
      setSaveState,
      setLayout,
      searchParams,
      navigate,
      isDiagram,
      isTemplate,
      loadedDiagramId,
      cloudOnly,
    ],
  );

  const returnToCurrentDiagram = async () => {
    await load(true);
    setLayout((prev) => ({ ...prev, readOnly: false }));
    setVersion(null);
  };

  useEffect(() => {
    if (
      tables?.length === 0 &&
      areas?.length === 0 &&
      notes?.length === 0 &&
      views?.length === 0 &&
      types?.length === 0 &&
      enums?.length === 0 &&
      undoStack.length === 0 &&
      redoStack.length === 0
    )
      return;

    if (settings.autosave) {
      setSaveState(State.SAVING);
    }
  }, [
    undoStack,
    redoStack,
    settings.autosave,
    tables?.length,
    areas?.length,
    notes?.length,
    views?.length,
    types?.length,
    enums?.length,
    relationships?.length,
    title,
    gistId,
    sqlHeader,
    setSaveState,
  ]);

  useEffect(() => {
    if (!settings.autosave || tables.length === 0) return;

    const timer = setTimeout(() => setSaveState(State.SAVING), 500);
    return () => clearTimeout(timer);
  }, [transform.zoom, settings.autosave, tables.length, setSaveState]);

  /**
   * The database picker is obsolete once the backend supplies the document
   * (adoption) or answers with a push: confirming it would overwrite an
   * adopted dialect. Withdraw the question in the adoption's own commit.
   */
  useEffect(
    () =>
      onRemoteAdopted((adoptedState) => {
        if (
          newRequestedRef.current ||
          (isTemplate && loadedDiagramId === "blank")
        )
          return;
        const hasRemoteContent =
          adoptedState &&
          ((adoptedState.database && adoptedState.database !== DB.GENERIC) ||
            adoptedState.tables?.length > 0 ||
            adoptedState.relationships?.length > 0 ||
            adoptedState.areas?.length > 0 ||
            adoptedState.notes?.length > 0 ||
            adoptedState.enums?.length > 0 ||
            adoptedState.types?.length > 0 ||
            adoptedState.views?.length > 0 ||
            Boolean(adoptedState.sqlHeader?.trim()));
        if (hasRemoteContent) setShowSelectDbModal(false);
      }),
    [isTemplate, loadedDiagramId],
  );

  /**
   * Autosave. Suspended while VIEWING A HISTORICAL VERSION (a past revision
   * shown under the current diagram's id), and while the database picker is
   * up. Keyed on `version`, not on `layout.readOnly`, because
   * `layout.readOnly` now also folds in the sync gate — and sync read-only
   * must STILL save to IndexedDB (the adoption sets SAVING on purpose).
   */
  useEffect(() => {
    if (version) return;
    if (showSelectDbModal) return;

    if (saveState !== State.SAVING) return;

    const pending = save();
    pendingSaveRef.current = pending;
    pending.catch((error) => {
      console.error(error);
      setSaveState(State.ERROR);
    });
  }, [saveState, version, showSelectDbModal, save, setSaveState]);

  useEffect(() => {
    document.title = "Editor | drawDB";

    load().finally(() => setDocumentLoaded(true));
  }, [load]);

  // Release the remote-control handshake only once the loaded document has
  // COMMITTED (running in an effect, not in the promise callback).
  useEffect(() => {
    if (documentLoaded) markDocumentReady();
  }, [documentLoaded]);

  return (
    <div className="h-full flex flex-col overflow-hidden theme">
      {remoteControlEnabled && <RemoteControl />}
      <IdContext.Provider value={{ gistId, setGistId, version, setVersion }}>
        <ControlPanel
          title={title}
          setTitle={setTitle}
          lastSaved={lastSaved}
          setLastSaved={setLastSaved}
          toolbarContainer={toolbarContainer}
          startWith={startWith}
          setStartWith={setStartWith}
          remoteControlEnabled={remoteControlEnabled}
          onNewDiagram={() => {
            if (layout.readOnly) return;
            newRequestedRef.current = true;
            setNewRequested(true);
            setShowSelectDbModal(true);
          }}
          onBackToStart={() => setShowSelectDbModal(true)}
          onMoveToCloud={onMoveToCloud}
          aiAssistantConnected={
            remoteControlEnabled ? aiAssistantConnected : null
          }
        />
      </IdContext.Provider>
      {/* Renders nothing unless the tab is remote-controlled AND out of sync. */}
      <SyncBanner />
      <div
        className="flex h-full overflow-y-auto"
        onPointerUp={(e) => e.isPrimary && setResize(false)}
        onPointerLeave={(e) => e.isPrimary && setResize(false)}
        onPointerMove={(e) => e.isPrimary && handleResize(e)}
        onPointerDown={(e) => {
          // Required for onPointerLeave to trigger when a touch pointer leaves
          // https://stackoverflow.com/a/70976017/1137077
          e.target.releasePointerCapture(e.pointerId);
        }}
        style={isRtl(i18n.language) ? { direction: "rtl" } : {}}
      >
        {layout.sidebar && (
          <SidePanel resize={resize} setResize={setResize} width={width} />
        )}
        <div className="relative flex-1 min-w-0 h-full overflow-hidden">
          <CanvasContextProvider className="h-full w-full">
            <Canvas saveState={saveState} setSaveState={setSaveState} />
          </CanvasContextProvider>
          <Slot name="canvas-overlay" />
          {layout.toolbar && (
            <div
              ref={setToolbarContainer}
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20"
            />
          )}
          {version && (
            /* Both buttons END version viewing, and both are document swaps:
               "return to current" reloads the real diagram, "restore" keeps
               the historical content. `syncReadOnly`, not `layout.readOnly`,
               because viewing a version sets the latter. */
            <div className="absolute right-8 top-2 space-x-2">
              <Button
                icon={<i className="fa-solid fa-rotate-right mt-0.5"></i>}
                disabled={syncReadOnly}
                onClick={() => setShowRestoreModal(true)}
              >
                {t("restore_version")}
              </Button>
              <Button
                type="tertiary"
                disabled={syncReadOnly}
                onClick={returnToCurrentDiagram}
                icon={<i className="bi bi-arrow-return-right mt-1"></i>}
              >
                {t("return_to_current")}
              </Button>
            </div>
          )}
          {typeof onMoveToCloud === "function" &&
            !dismissedBanners.has(`move:${loadedDiagramId}`) && (
              <div className="pointer-events-none absolute inset-x-0 top-3 z-50 flex justify-center">
                <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-blue-300 bg-blue-50 px-5 py-1.5 shadow-md dark:border-sky-900/50 dark:bg-sky-900/30">
                  <i className="bi bi-hdd" />
                  <span className="text-sm">{t("move_to_cloud_prompt")}</span>
                  <Button size="small" theme="solid" onClick={onMoveToCloud}>
                    {t("move")}
                  </Button>
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    aria-label={t("dismiss")}
                    icon={<i className="bi bi-x-lg" />}
                    onClick={dismissMoveToCloud}
                  />
                </div>
              </div>
            )}
          {!(layout.sidebar || layout.toolbar || layout.header) && (
            <div className="fixed right-5 bottom-4">
              <FloatingControls />
            </div>
          )}
        </div>
        <Slot name="right-panel" />
      </div>
      <StartModal
        key={`${newRequested ? "new" : "initial"}:${isTemplate ? loadedDiagramId ?? "" : ""}`}
        visible={showSelectDbModal}
        busy={creating}
        onCancel={
          newRequested || (isDiagram && loadedDiagramId)
            ? () => {
                if (creatingRef.current) return;
                setShowSelectDbModal(false);
                newRequestedRef.current = false;
                setNewRequested(false);
              }
            : undefined
        }
        onStart={(database, option) => {
          if (!newRequested && loadedDiagramId && loadedDiagramId !== "blank") {
            if (layout.readOnly) return;
            selectedDbRef.current = database;
            setDatabase(database);
            setShowSelectDbModal(false);
            if (option.modal) setStartWith(option);
            return;
          }
          void createDiagram(database, option);
        }}
        onTemplate={async (templateId) => {
          try {
            const template = await db.templates
              .where("templateId")
              .equals(templateId)
              .first();
            if (!template) throw new Error("Template not found");
            await createDiagram(
              coerceDatabase(template.database),
              {},
              template,
            );
          } catch (error) {
            console.error(error);
            Toast.error(t("oops_smth_went_wrong"));
          }
        }}
      />
      <Modal
        visible={showRestoreModal}
        centered
        closable
        onCancel={() => setShowRestoreModal(false)}
        title={
          <span className="flex items-center gap-2">
            <IconAlertTriangle className="text-amber-400" size="extra-large" />{" "}
            {t("restore_version")}
          </span>
        }
        okText={t("continue")}
        cancelText={t("cancel")}
        onOk={() => {
          if (layout.readOnly) return;
          setLayout((prev) => ({ ...prev, readOnly: false }));
          setShowRestoreModal(false);
          setVersion(null);
        }}
      >
        {t("restore_warning")}
      </Modal>
    </div>
  );
}
