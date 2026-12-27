import { selectTable } from "@drawdb-mcp/diagram-core";
import { useDiagram } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for table commands:
 * addTable / updateTable / deleteTable / getTable.
 */
export default function useTableHandlers() {
  const diagram = useDiagram();

  useServerHandler("addTable", (params) => {
    // Two modes, matching the op:
    //   - `data: null` -> two-phase add. The GUI creates a default table and
    //     returns it.
    //   - `data: <table>` -> MATERIALIZED append of that exact entity.
    if (params.data != null) {
      return diagram.addTable(
        { table: params.data, index: diagram.tables.length },
        params.addToHistory ?? true,
      );
    }
    return diagram.addTable(null, params.addToHistory ?? true);
  });

  useServerHandler("updateTable", (params) => {
    diagram.updateTable(params.id, params.updates);
  });

  useServerHandler("deleteTable", (params) => {
    diagram.deleteTable(params.id, params.addToHistory ?? true);
  });

  useServerHandler("getTable", (params) =>
    selectTable(
      { tables: diagram.tables },
      { tableId: params.tableId, tableName: params.tableName },
    ),
  );
}
