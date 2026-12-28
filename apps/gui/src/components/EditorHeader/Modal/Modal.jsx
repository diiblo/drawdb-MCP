import {
  Button,
  Image,
  Input,
  Modal as SemiUIModal,
  Spin,
  Toast,
} from "@douyinfe/semi-ui";
import { saveAs } from "file-saver";
import { Parser } from "@drawdb/node-sql-parser";
import { Parser as OracleParser } from "oracle-sql-parser";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DB, MODAL, STATUS } from "../../../data/constants";
import { databases } from "../../../data/databases";
import {
  useAreas,
  useDiagram,
  useEnums,
  useLayout,
  useNavigateWithParams,
  useNotes,
  useSettings,
  useTransform,
  useTypes,
  useUndoRedo,
  useViews,
} from "../../../hooks";
import { submitDocument } from "../../../sync/ops";
import { normalizeDiagramIds } from "../../../utils/normalizeIds";
import { isRtl } from "../../../i18n/utils/rtl";
import { useExtensions } from "../../../context/ExtensionsContext";
import { importSQL } from "../../../utils/importSQL";
import { fromSchemaQuery } from "../../../utils/importFrom/schemaQuery";
import { autoArrange } from "../../../utils/autoArrange";
import { getTableHeight } from "../../../utils/utils";
import {
  allowedTypesFor,
  normalizeAiDiagram,
} from "../../../utils/importAiDiagram";
import {
  getModalTitle,
  getModalWidth,
  getOkText,
} from "../../../utils/modalData";
import CodeEditor from "../../CodeEditor";
import ImportDatabase from "./ImportDatabase";
import ImportDiagram from "./ImportDiagram";
import ImportSource from "./ImportSource";
import ImportWithAiButton from "./ImportWithAiButton";
import Language from "./Language";
import Open from "./Open";
import Rename from "./Rename";
import Share from "./Share";
import { mergeCustomTypes } from "../../../utils/customTypes";

const extensionToLanguage = {
  md: "markdown",
  sql: "sql",
  dbml: "dbml",
  json: "json",
};

/**
 * Modals whose OK button replaces the document (or its dialect). They are the
 * only ones gated on `layout.readOnly`; export/rename/language/share touch
 * nothing the edit gate cares about. Swaps are blocked at the entry point
 * because a half-applied swap (collections swallowed by the gate, identity
 * changed) would corrupt the next autosave.
 */
const SWAP_MODALS = new Set([
  MODAL.OPEN,
  MODAL.IMPORT,
  MODAL.IMPORT_SRC,
  MODAL.IMPORT_DB,
]);

export default function Modal({
  modal,
  setModal,
  title,
  setTitle,
  exportData,
  setExportData,
  importDb,
  importFrom,
  saveAsCopy,
  fitToView,
  onBack,
}) {
  const { t, i18n } = useTranslation();
  const {
    tables,
    relationships,
    setTables,
    setRelationships,
    database,
    sqlHeader,
    setSqlHeader,
  } = useDiagram();
  const { notes, setNotes } = useNotes();
  const { areas, setAreas } = useAreas();
  const { types, setTypes } = useTypes();
  const { enums, setEnums } = useEnums();
  const { views, setViews } = useViews();
  const { layout } = useLayout();
  const { setTransform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { settings } = useSettings();
  const [uncontrolledTitle, setUncontrolledTitle] = useState(title);
  const [uncontrolledLanguage, setUncontrolledLanguage] = useState(
    i18n.language,
  );
  const [importSource, setImportSource] = useState({
    src: "",
    schema: "",
    overwrite: false,
  });
  const [importData, setImportData] = useState(null);
  const [error, setError] = useState({
    type: STATUS.NONE,
    message: "",
  });
  const [selectedDiagramId, setSelectedDiagramId] = useState(0);
  const [saveAsTitle, setSaveAsTitle] = useState(title);
  const [aiImporting, setAiImporting] = useState(false);
  const navigate = useNavigateWithParams();
  const { importSqlWithAi } = useExtensions();

  useEffect(() => {
    if (modal === MODAL.SAVEAS) setSaveAsTitle(title);
  }, [modal, title]);

  const overwriteDiagram = () => {
    const { tables: nextTables, relationships: nextRelationships } =
      normalizeDiagramIds({
        tables: importData.tables,
        relationships: importData.relationships,
      });
    const nextAreas = (importData.subjectAreas ?? []).map((a, index) => ({
      ...a,
      id: index,
    }));
    const nextNotes = (importData.notes ?? []).map((n, index) => ({
      ...n,
      id: index,
    }));
    const nextViews = importData.views ?? [];
    const nextSqlHeader = importData.sqlHeader ?? "";
    const nextEnums = databases[database].hasEnums
      ? importData.enums ?? []
      : [];
    const nextTypes = databases[database].hasTypes
      ? importData.types ?? []
      : [];
    setTables(nextTables);
    setRelationships(nextRelationships);
    setAreas(nextAreas);
    setNotes(nextNotes);
    setViews(nextViews);
    if (importData.title) {
      setTitle(importData.title);
    }
    setEnums(nextEnums);
    setTypes(nextTypes);
    if (importData.customTypes) {
      mergeCustomTypes(importData.customTypes);
    }
    setSqlHeader(nextSqlHeader);
    submitDocument({
      database,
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

  const parseSQLAndLoadDiagram = () => {
    const targetDatabase = database === DB.GENERIC ? importDb : database;

    let ast = null;
    try {
      if (targetDatabase === DB.ORACLESQL) {
        const oracleParser = new OracleParser();

        ast = oracleParser.parse(importSource.src);
      } else {
        const parser = new Parser();

        ast = parser.astify(importSource.src, {
          database: targetDatabase,
        });
      }
    } catch (error) {
      const message = error.location
        ? t("parse_error_at", {
            name: error.name,
            line: error.location.start.line,
            column: error.location.start.column,
            message: error.message,
          })
        : error.message;

      setError({ type: STATUS.ERROR, message });
      return;
    }

    try {
      const diagramData = importSQL(
        ast,
        database === DB.GENERIC ? importDb : database,
        database,
        importSource.overwrite ? [] : tables,
      );

      applyImportedDiagram(diagramData);
    } catch (e) {
      setError({
        type: STATUS.ERROR,
        message: t("check_syntax_errors"),
      });
    }
  };

  // arrangeImported lays out the imported tables with auto arrange. When the
  // person adds the import to an existing diagram, we place the new tables
  // below the tables already there.
  const arrangeImported = (diagramData) => {
    const importedTop =
      !importSource.overwrite && tables.length > 0
        ? Math.max(
            ...tables.map(
              (table) => table.y + getTableHeight(table, settings.showComments),
            ),
          ) + 110
        : 0;
    const importedLeft =
      !importSource.overwrite && tables.length > 0
        ? Math.min(...tables.map((table) => table.x))
        : 0;
    const arrangedPositions = new Map(
      autoArrange(diagramData.tables, diagramData.relationships, settings).map(
        (p) => [p.id, p],
      ),
    );
    return {
      ...diagramData,
      tables: diagramData.tables.map((table) => {
        const position = arrangedPositions.get(table.id);
        return position
          ? {
              ...table,
              x: importedLeft + position.x,
              y: importedTop + position.y,
            }
          : table;
      }),
    };
  };

  const applyImportedDiagram = (importedData) => {
    const diagramData = arrangeImported(importedData);
    const overwrite = importSource.overwrite;
    const nextTables = overwrite
      ? diagramData.tables
      : [...tables, ...diagramData.tables];
    const nextRelationships = overwrite
      ? diagramData.relationships
      : [...relationships, ...diagramData.relationships];
    const nextTypes = databases[database].hasTypes
      ? overwrite
        ? diagramData.types ?? []
        : [...types, ...(diagramData.types ?? [])]
      : overwrite
        ? []
        : types;
    const nextEnums = databases[database].hasEnums
      ? overwrite
        ? diagramData.enums ?? []
        : [...enums, ...(diagramData.enums ?? [])]
      : overwrite
        ? []
        : enums;
    const nextAreas = overwrite ? [] : areas;
    const nextNotes = overwrite ? [] : notes;
    const nextViews = overwrite ? [] : views;
    if (overwrite) {
      setTransform((prev) => ({ ...prev, pan: { x: 0, y: 0 } }));
    }
    setTables(nextTables);
    setRelationships(nextRelationships);
    setTypes(nextTypes);
    setEnums(nextEnums);
    if (overwrite) {
      setNotes([]);
      setAreas([]);
      setViews([]);
    }
    submitDocument({
      database,
      tables: nextTables,
      relationships: nextRelationships,
      areas: nextAreas,
      notes: nextNotes,
      enums: nextEnums,
      types: nextTypes,
      views: nextViews,
      sqlHeader,
    });

    setUndoStack([]);
    setRedoStack([]);
    if (diagramData.tables.length) {
      fitToView(
        importSource.overwrite
          ? diagramData.tables
          : [...tables, ...diagramData.tables],
      );
    }

    setModal(MODAL.NONE);
  };

  const importSourceWithAi = async () => {
    setAiImporting(true);
    try {
      const result = await importSqlWithAi({
        sql: importSource.src,
        database: database === DB.GENERIC ? importDb : database,
        allowedTypes: allowedTypesFor(database),
      });

      if (!result) return;

      const { diagram, warnings } = normalizeAiDiagram(
        result.diagram,
        database,
      );
      const allWarnings = [...(result.warnings ?? []), ...warnings];

      applyImportedDiagram(diagram);

      if (allWarnings.length) {
        Toast.warning({
          content: allWarnings.slice(0, 3).join(" "),
          duration: 8,
        });
      }
    } catch (e) {
      setError({
        type: STATUS.ERROR,
        message: e?.message || t("ai_import_failed"),
      });
    } finally {
      setAiImporting(false);
    }
  };

  const getModalOnOk = async () => {
    // A document swap that the gate shut while the modal was open must not run.
    if (SWAP_MODALS.has(modal) && layout.readOnly) return;
    switch (modal) {
      case MODAL.IMG:
        saveAs(
          exportData.data,
          `${exportData.filename}.${exportData.extension}`,
        );
        return;
      case MODAL.CODE: {
        const blob = new Blob([exportData.data], {
          type: "application/json",
        });
        saveAs(blob, `${exportData.filename}.${exportData.extension}`);
        return;
      }
      case MODAL.IMPORT:
        if (error.type !== STATUS.ERROR) {
          setTransform((prev) => ({ ...prev, pan: { x: 0, y: 0 } }));
          overwriteDiagram();
          setImportData(null);
          setModal(MODAL.NONE);
          setUndoStack([]);
          setRedoStack([]);
        }
        return;
      case MODAL.IMPORT_SRC:
        parseSQLAndLoadDiagram();
        return;
      case MODAL.IMPORT_DB: {
        let imported;
        try {
          imported = fromSchemaQuery(importSource.schema, database);
        } catch (e) {
          setError({
            type: STATUS.ERROR,
            message: t(
              e.message === "truncated"
                ? "truncated_query_result"
                : "invalid_query_result",
            ),
          });
          return;
        }

        applyImportedDiagram(imported);

        const skipped = ["views", "indexes", "checks"]
          .filter((key) => imported.skipped[key] > 0)
          .map((key) =>
            t(`import_db_${key}`, { count: imported.skipped[key] }),
          );
        Toast.success({
          content: [
            t("import_db_summary", {
              tables: t("import_db_tables", { count: tables.length }),
              relationships: t("import_db_relationships", {
                count: imported.relationships.length,
              }),
            }),
            skipped.length
              ? t("import_db_skipped", { items: skipped.join(", ") })
              : "",
          ].join(" "),
          duration: 6,
        });
        return;
      }
      case MODAL.OPEN:
        if (!selectedDiagramId) return;
        navigate(`/editor/diagrams/${selectedDiagramId}`);
        setModal(MODAL.NONE);
        return;
      case MODAL.RENAME:
        setTitle(uncontrolledTitle);
        setModal(MODAL.NONE);
        return;
      case MODAL.SAVEAS:
        await saveAsCopy(saveAsTitle);
        setModal(MODAL.NONE);
        return;
      case MODAL.LANGUAGE:
        i18n.changeLanguage(uncontrolledLanguage);
        setModal(MODAL.NONE);
        return;
      default:
        setModal(MODAL.NONE);
        return;
    }
  };

  const getModalBody = () => {
    switch (modal) {
      case MODAL.IMPORT:
        return (
          <ImportDiagram
            setImportData={setImportData}
            error={error}
            setError={setError}
            importFrom={importFrom}
          />
        );
      case MODAL.IMPORT_SRC:
        return (
          <ImportSource
            importData={importSource}
            setImportData={setImportSource}
            error={error}
            setError={setError}
          />
        );
      case MODAL.IMPORT_DB:
        return (
          <ImportDatabase
            importData={importSource}
            setImportData={setImportSource}
            error={error}
            setError={setError}
            sourceDb={database === DB.GENERIC ? importDb : database}
          />
        );
      case MODAL.RENAME:
        return (
          <Rename key={title} title={title} setTitle={setUncontrolledTitle} />
        );
      case MODAL.OPEN:
        return (
          <Open
            selectedDiagramId={selectedDiagramId}
            setSelectedDiagramId={setSelectedDiagramId}
          />
        );
      case MODAL.SAVEAS:
        return (
          <Input
            placeholder={t("name")}
            value={saveAsTitle}
            onChange={(v) => setSaveAsTitle(v)}
          />
        );
      case MODAL.CODE:
      case MODAL.IMG:
        if (exportData.data !== "" || exportData.data) {
          return (
            <>
              {modal === MODAL.IMG ? (
                <Image
                  src={exportData.data}
                  alt={t("coordinate_space_diagram")}
                  height={280}
                />
              ) : (
                <CodeEditor
                  height={360}
                  value={exportData.data}
                  language={extensionToLanguage[exportData.extension]}
                  options={{ readOnly: true }}
                  showCopyButton={true}
                />
              )}
              <div className="text-sm font-semibold mt-2">{t("filename")}:</div>
              <Input
                value={exportData.filename}
                placeholder={t("filename")}
                suffix={<div className="p-2">{`.${exportData.extension}`}</div>}
                onChange={(value) =>
                  setExportData((prev) => ({ ...prev, filename: value }))
                }
                field="filename"
              />
            </>
          );
        } else {
          return (
            <div className="text-center my-3 text-sky-600">
              <Spin tip={t("loading")} size="large" />
            </div>
          );
        }
      case MODAL.LANGUAGE:
        return (
          <Language
            language={uncontrolledLanguage}
            setLanguage={setUncontrolledLanguage}
          />
        );
      case MODAL.SHARE:
        return <Share title={title} setModal={setModal} />;
      default:
        return <></>;
    }
  };

  const handleCancel = () => {
    if (modal === MODAL.RENAME) setUncontrolledTitle(title);
    if (modal === MODAL.LANGUAGE) setUncontrolledLanguage(i18n.language);
    setModal(MODAL.NONE);
  };

  const okDisabled =
    (SWAP_MODALS.has(modal) && layout.readOnly) ||
    (error && error?.type === STATUS.ERROR) ||
    (modal === MODAL.IMPORT && (error.type === STATUS.ERROR || !importData)) ||
    (modal === MODAL.RENAME && title === "") ||
    ((modal === MODAL.IMG || modal === MODAL.CODE) && !exportData.data) ||
    (modal === MODAL.SAVEAS && saveAsTitle === "") ||
    (modal === MODAL.IMPORT_SRC && importSource.src === "") ||
    (modal === MODAL.IMPORT_DB && !importSource.schema.trim());

  const showAiFooter =
    modal === MODAL.IMPORT_SRC && typeof importSqlWithAi === "function";

  const footer = (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2">
        {onBack && (
          <Button type="tertiary" onClick={onBack}>
            {t("back")}
          </Button>
        )}
        {showAiFooter && error.type === STATUS.ERROR && (
          <ImportWithAiButton
            loading={aiImporting}
            disabled={!importSource.src}
            onClick={importSourceWithAi}
          />
        )}
      </div>
      <div>
        <Button type="tertiary" autoFocus onClick={handleCancel}>
          {t("cancel")}
        </Button>
        <Button theme="solid" disabled={okDisabled} onClick={getModalOnOk}>
          {getOkText(modal)}
        </Button>
      </div>
    </div>
  );

  return (
    <SemiUIModal
      style={isRtl(i18n.language) ? { direction: "rtl" } : {}}
      title={getModalTitle(modal)}
      visible={modal !== MODAL.NONE && modal !== MODAL.CONFIG_CUSTOM_TYPES}
      onOk={getModalOnOk}
      {...(showAiFooter || onBack ? { footer } : {})}
      afterClose={() => {
        setExportData(() => ({
          data: "",
          extension: "",
          filename: `${title}_${new Date().toISOString()}`,
        }));
        setError({
          type: STATUS.NONE,
          message: "",
        });
        setImportData(null);
        setImportSource({
          src: "",
          schema: "",
          overwrite: false,
        });
      }}
      onCancel={handleCancel}
      centered
      closeOnEsc={true}
      okText={getOkText(modal)}
      okButtonProps={{
        disabled: okDisabled,
        hidden: modal === MODAL.SHARE,
      }}
      hasCancel={modal !== MODAL.SHARE}
      cancelText={t("cancel")}
      width={getModalWidth(modal)}
      bodyStyle={{
        maxHeight: window.innerHeight - 280,
        overflow:
          modal === MODAL.CODE || modal === MODAL.IMG ? "hidden" : "auto",
        direction: "ltr",
      }}
    >
      {getModalBody()}
    </SemiUIModal>
  );
}
