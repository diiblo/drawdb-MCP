import {
  applyAddField,
  applyUpdateField,
  hasField,
} from "@drawdb-mcp/diagram-core";
import { useDiagram } from "../../hooks";
import { mcpCoreDeps } from "../../utils/diagramCore";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for field commands:
 * addField / updateField / deleteField.
 *
 * addField/updateField delegate straight to diagram-core with `mcpCoreDeps`,
 * which injects `withTypeDefaults` as the core's `applyFieldTypeDefaults`
 * dependency - the dbToTypes-driven `size` backfill MCP-created and
 * MCP-retyped fields need.
 *
 * deleteField goes through DiagramContext: the removal + relationship cascade
 * is the context's job, and the undo entry it builds is GUI-owned.
 */
export default function useFieldHandlers() {
  const diagram = useDiagram();

  useServerHandler("addField", (params) => {
    const op = {
      type: "addField",
      tableId: params.tableId,
      field: params.field,
    };
    // Validate against the render-time snapshot so a missing table surfaces as
    // `Table <id> not found` to the MCP caller instead of throwing inside a
    // state updater. (Result discarded.)
    applyAddField(
      { database: diagram.database, tables: diagram.tables },
      op,
      mcpCoreDeps,
    );
    // Commit through a functional updater: replacing the whole array from the
    // closure snapshot would revert any concurrent edit to another table.
    // Tolerant on both counts (table gone, field id already present) because a
    // throw from inside an updater kills the render instead of reaching the
    // MCP caller.
    diagram.setTables((prev) => {
      const target = prev.find((t) => t.id === params.tableId);
      if (!target || target.fields.some((f) => f.id === params.field.id))
        return prev;
      return applyAddField(
        { database: diagram.database, tables: prev },
        op,
        mcpCoreDeps,
      ).tables;
    });
  });

  useServerHandler("updateField", (params) => {
    const op = {
      type: "updateField",
      tableId: params.tableId,
      fieldId: params.fieldId,
      updates: params.updates,
    };
    // Functional updater and tolerant check for the same reasons as addField.
    diagram.setTables((prev) =>
      hasField({ tables: prev }, params.tableId, params.fieldId)
        ? applyUpdateField(
            { database: diagram.database, tables: prev },
            op,
            mcpCoreDeps,
          ).tables
        : prev,
    );
  });

  useServerHandler("deleteField", (params) => {
    const table = diagram.tables.find((t) => t.id === params.tableId);
    const field = table?.fields.find((f) => f.id === params.fieldId);
    if (!field) throw new Error("Field not found");
    diagram.deleteField(field, params.tableId, params.addToHistory ?? true);
  });
}
