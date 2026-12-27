import {
  useAreas,
  useDiagram,
  useEnums,
  useNotes,
  useTypes,
  useViews,
} from "../../hooks";
import {
  applyImportDiagram,
  exportSQL,
  fromDBML,
  toDBML,
} from "@drawdb-mcp/diagram-core";
// The i18n SINGLETON, not `useTranslation()`: this hook renders nothing, and
// subscribing it to language changes would re-run every handler registration
// for no benefit.
import i18n from "../../i18n/i18n";
import { coreDeps } from "../../utils/diagramCore";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for export/import commands:
 * exportSQL / exportDBML / importDBML.
 *
 * The codecs live in @drawdb-mcp/diagram-core; this hook is only the wiring
 * between them and the React contexts.
 */
export default function useExportImportHandlers() {
  const diagram = useDiagram();
  const { areas, setAreas } = useAreas();
  const { notes, setNotes } = useNotes();
  const { enums, setEnums } = useEnums();
  const { types, setTypes } = useTypes();
  const { views, setViews } = useViews();

  const currentDiagram = () => ({
    database: diagram.database,
    tables: diagram.tables,
    relationships: diagram.relationships,
    enums,
    types,
    views,
    sqlHeader: diagram.sqlHeader,
  });

  useServerHandler("exportSQL", () => ({
    sql: exportSQL(currentDiagram()),
    database: diagram.database,
  }));

  useServerHandler("exportDBML", () => ({
    dbml: toDBML(currentDiagram(), { translate: (key) => i18n.t(key) }),
  }));

  useServerHandler("importDBML", (params) => {
    try {
      const parsed = fromDBML(params.dbml);

      const prev = {
        database: diagram.database,
        tables: diagram.tables,
        relationships: diagram.relationships,
        areas,
        notes,
        enums,
        types,
        views,
        sqlHeader: diagram.sqlHeader,
      };
      const next = applyImportDiagram(
        prev,
        {
          type: "importDiagram",
          diagram: parsed,
          clearCurrent: params.clearCurrent,
        },
        coreDeps,
      );

      // Reference-compare before setting: in merge mode the untouched
      // collections come back by reference, and an absolute set from the
      // closure would clobber a functional update queued earlier in the batch.
      if (next.database !== prev.database) diagram.setDatabase(next.database);
      if (next.tables !== prev.tables) diagram.setTables(next.tables);
      if (next.relationships !== prev.relationships)
        diagram.setRelationships(next.relationships);
      if (next.areas !== prev.areas) setAreas(next.areas);
      if (next.notes !== prev.notes) setNotes(next.notes);
      if (next.enums !== prev.enums) setEnums(next.enums);
      if (next.types !== prev.types) setTypes(next.types);
      if (next.views !== prev.views) setViews(next.views);
      if (next.sqlHeader !== prev.sqlHeader)
        diagram.setSqlHeader(next.sqlHeader);

      return {
        imported: {
          tableCount: parsed.tables?.length || 0,
          relationshipCount: parsed.relationships?.length || 0,
          enumCount: parsed.enums?.length || 0,
        },
      };
    } catch (error) {
      throw new Error(`DBML import failed: ${error.message}`, {
        cause: error,
      });
    }
  });
}
