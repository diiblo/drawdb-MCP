import { DB } from "../../constants.js";
import { typeMeta } from "../../data/datatypes.js";
import type { CodecDiagram, CodecTable } from "../types.js";
import type { DrawDBView } from "../../schemas.js";

type View = DrawDBView;
const quote = (database: string | undefined, name: string) =>
  database === DB.MYSQL || database === DB.MARIADB
    ? `\`${name}\``
    : database === DB.MSSQL
      ? `[${name}]`
      : `"${name}"`;
function lookup(
  tables: CodecTable[],
  tableId: string | null | undefined,
  fieldId: string | null | undefined,
) {
  const table = tables.find((t) => t.id === tableId);
  const field = table?.fields.find((f) => f.id === fieldId);
  return table && field ? { table, field } : null;
}
export function buildViewSQL(
  view: View,
  tables: CodecTable[] = [],
  database: string = DB.GENERIC,
): string {
  if (!view.baseTableId) return "";
  const base = tables.find((t) => t.id === view.baseTableId);
  if (!base) return "";
  const qualified = (
    tableId: string | null | undefined,
    fieldId: string | null | undefined,
  ) => {
    const found = lookup(tables, tableId, fieldId);
    return found
      ? `${quote(database, found.table.name)}.${quote(database, found.field.name)}`
      : null;
  };
  const selected = view.columns
    .map((column) => {
      const name = qualified(column.tableId, column.fieldId);
      return name
        ? column.alias?.trim()
          ? `${name} AS ${quote(database, column.alias.trim())}`
          : name
        : null;
    })
    .filter((value) => value !== null);
  const lines = [
    selected.length
      ? `SELECT\n${selected.map((value) => `  ${value}`).join(",\n")}`
      : "SELECT *",
    `FROM ${quote(database, base.name)}`,
  ];
  for (const join of view.joins) {
    const target = tables.find((t) => t.id === join.tableId);
    if (!target) continue;
    const left = join.on
      ? qualified(join.on.leftTableId, join.on.leftFieldId)
      : null;
    const right = join.on
      ? qualified(join.tableId, join.on.rightFieldId)
      : null;
    lines.push(
      `${join.type} JOIN ${quote(database, target.name)}${left && right ? ` ON ${left} = ${right}` : ""}`,
    );
  }
  const conditions = (view.conditions ?? [])
    .map((condition, index) => {
      const found = lookup(tables, condition.tableId, condition.fieldId);
      if (!found || !condition.operator) return null;
      const name = `${quote(database, found.table.name)}.${quote(database, found.field.name)}`;
      const raw = String(condition.value ?? "").trim();
      const value = !raw
        ? "''"
        : /^['"`(]/.test(raw) ||
            /\)$/.test(raw) ||
            /^(true|false|null|current_timestamp)$/i.test(raw) ||
            !typeMeta(database, found.field.type)?.hasQuotes
          ? raw
          : `'${raw.replace(/'/g, "''")}'`;
      return `${index ? `${condition.connector ?? "AND"} ` : ""}${name} ${condition.operator}${condition.operator === "IS NULL" || condition.operator === "IS NOT NULL" ? "" : ` ${value}`}`;
    })
    .filter((value) => value !== null);
  if (conditions.length) lines.push(`WHERE ${conditions.join("\n  ")}`);
  return lines.join("\n");
}

export interface ResolvedViewColumn {
  id: string | number | undefined;
  name: string;
  type: string;
  size?: number | string | undefined;
  source: string;
}

/** Resolve the output columns of a view from its selected columns or scope tables. */
export function resolveViewColumns(
  view: View,
  tables: CodecTable[] = [],
): ResolvedViewColumn[] {
  if (!view.baseTableId) return [];

  const scopeIds = [
    view.baseTableId,
    ...(view.joins ?? []).map((j) => j.tableId).filter(Boolean),
  ];
  const byId = new Map(tables.map((t) => [t.id, t]));
  const selected = view.columns ?? [];

  if (selected.length === 0) {
    return scopeIds.flatMap((id) => {
      const table = byId.get(id ?? undefined);
      if (!table) return [];
      return table.fields.map((field) => ({
        id: `${table.id}:${field.id}`,
        name: field.name,
        type: field.type,
        size: field.size,
        source: `${table.name}.${field.name}`,
      }));
    });
  }

  return selected.flatMap((column): ResolvedViewColumn[] => {
    const found = lookup(tables, column.tableId, column.fieldId);
    if (!found) return [];
    return [
      {
        id: column.id,
        name: column.alias?.trim() || found.field.name,
        type: found.field.type,
        size: found.field.size,
        source: `${found.table.name}.${found.field.name}`,
      },
    ];
  });
}
export function viewStatements(
  views: View[] | undefined,
  tables: CodecTable[],
  database: string = DB.GENERIC,
): string {
  return (views ?? [])
    .filter((view) => view.name?.trim())
    .map((view) => {
      const body = buildViewSQL(view, tables, database);
      if (!body) return "";
      const materialized =
        !!view.materialized &&
        (database === DB.POSTGRES || database === DB.ORACLESQL);
      const keyword = materialized ? "MATERIALIZED VIEW" : "VIEW";
      const prefix = materialized
        ? "CREATE"
        : database === DB.MSSQL
          ? "CREATE OR ALTER"
          : database === DB.SQLITE
            ? "CREATE"
            : "CREATE OR REPLACE";
      const name = quote(database, view.name);
      const comment = view.comment?.trim();
      const before =
        comment && database !== DB.POSTGRES ? `/* ${comment} */\n` : "";
      const after =
        comment && database === DB.POSTGRES
          ? `\nCOMMENT ON ${keyword} ${name} IS '${comment.replace(/'/g, "''")}';`
          : "";
      return `${before}${prefix} ${keyword}${database === DB.SQLITE ? " IF NOT EXISTS" : ""} ${name} AS\n${body};${after}${database === DB.MSSQL ? "\nGO" : ""}`;
    })
    .filter(Boolean)
    .join("\n\n");
}
export function appendViews(
  sql: string,
  diagram: CodecDiagram,
  database = diagram.database,
): string {
  const statements = viewStatements(diagram.views, diagram.tables, database);
  return statements
    ? sql.trimEnd()
      ? `${sql.trimEnd()}\n\n${statements}`
      : statements
    : sql;
}
