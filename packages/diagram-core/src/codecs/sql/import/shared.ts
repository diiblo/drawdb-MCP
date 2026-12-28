import nodeSqlParser from "@drawdb/node-sql-parser";
import { nanoid } from "nanoid";
import { Cardinality, Constraint, DB } from "../../../constants.js";
import { dbToTypes } from "../../../data/datatypes.js";

const { Parser } = nodeSqlParser;
const exprParser = new Parser();

export type SqlAstNode = Record<string, any>;

export interface ImportedField {
  id: string;
  name: string;
  type: string;
  size?: number | string;
  values?: string[];
  default: string | number | boolean;
  check: string;
  primary: boolean;
  unique: boolean;
  notNull: boolean;
  increment: boolean;
  unsigned?: boolean;
  isArray?: boolean;
  comment: string;
}

export interface ImportedIndex {
  id?: number;
  name: string;
  unique: boolean;
  fields: string[];
}

export interface ImportedUniqueConstraint {
  id?: number;
  name: string;
  fields: string[];
}

export interface ImportedTable {
  id: string;
  name: string;
  comment: string;
  color: string;
  fields: ImportedField[];
  indices: ImportedIndex[];
  uniqueConstraints?: ImportedUniqueConstraint[];
  x?: number;
  y?: number;
}

export interface ImportedRelationship {
  id: string;
  name: string;
  startTableId: string;
  endTableId: string;
  startFieldId: string;
  endFieldId: string;
  fields?: Array<{ startFieldId: string; endFieldId: string }>;
  cardinality: string;
  updateConstraint: string;
  deleteConstraint: string;
}

export interface ImportedSqlDiagram {
  tables: ImportedTable[];
  relationships: ImportedRelationship[];
  types?: Array<{
    name: string;
    comment: string;
    fields: Array<{ name: string; type: string; size?: number | string }>;
  }>;
  enums?: Array<{ id?: string; name: string; values: string[] }>;
  warnings: string[];
}

export function createAffinityProxy(
  entries: Record<string, string>,
  fallback: string,
): Record<string, string> {
  return new Proxy(entries, {
    get: (target, prop) =>
      typeof prop === "string" && prop in target ? target[prop] : fallback,
  });
}

export function resolveFieldType(
  rawType: string | undefined,
  diagramDb: string,
  affinityMap: Record<string, Record<string, string>>,
): string {
  const type = rawType ?? "";
  const table = dbToTypes[diagramDb];
  if (table && table[type]) return type;
  return affinityMap[diagramDb]?.[type] ?? "BLOB";
}

export function exprToSQL(expr: SqlAstNode, db: string): string {
  if (expr?.type === "column_ref") {
    return expr.column?.expr?.value ?? expr.column ?? "";
  }
  try {
    return exprParser.exprToSQL(expr as never, { database: db });
  } catch {
    return "";
  }
}

export function referencedFieldNames(
  definition: SqlAstNode[] | undefined,
  endTable: ImportedTable,
  columnName: (c: SqlAstNode) => string,
): string[] {
  if (definition?.length) return definition.map(columnName);
  return endTable.fields.filter((f) => f.primary).map((f) => f.name);
}

export function tableName(tableRef: SqlAstNode): string {
  return tableRef?.table ?? tableRef?.expr?.name?.name?.[0]?.value ?? "";
}

export function findReferencedTable(
  tables: ImportedTable[],
  currentTable: ImportedTable | null,
  name: string,
  existingTables: readonly ImportedTable[] = [],
): ImportedTable | undefined {
  if (currentTable && currentTable.name === name) return currentTable;
  return (
    tables.find((table) => table.name === name) ??
    existingTables.find((table) => table.name === name)
  );
}

export function copiedFields(
  e: SqlAstNode,
  tables: ImportedTable[],
  existingTables: readonly ImportedTable[],
  columnName: (c: SqlAstNode) => string,
): ImportedField[] {
  const findTable = (name: string) =>
    findReferencedTable(tables, null, name, existingTables);

  if (e.like) {
    const source = findTable(e.like.table[0].table);
    return (source?.fields ?? []).map((f) => ({ ...f, id: nanoid() }));
  }

  const query = e.query_expr;
  if (query?.type !== "select" || query.from?.length !== 1) return [];
  const source = findTable(query.from[0].table);
  if (!source) return [];

  const picked = (query.columns as SqlAstNode[]).flatMap((c) => {
    if (c.expr?.type !== "column_ref") return [];
    const name = columnName(c.expr);
    if (name === "*") return source.fields;
    const field = source.fields.find((f) => f.name === name);
    return field ? [{ ...field, name: c.as ?? field.name }] : [];
  });
  return picked.map((f) => ({
    ...f,
    id: nanoid(),
    primary: false,
    unique: false,
    increment: false,
  }));
}

function quoteColumn(str: string, db: string): string {
  switch (db) {
    case DB.MYSQL:
    case DB.MARIADB:
      return `\`${str}\``;
    case DB.SQLITE:
    case DB.POSTGRES:
      return `"${str}"`;
    case DB.MSSQL:
      return `[${str}]`;
    default:
      return `"${str}"`;
  }
}

export function buildSQLFromAST(
  ast: SqlAstNode,
  db: string = DB.MYSQL,
): string {
  if (!ast) return "";
  if (ast.type === "unary_expr") {
    const expression = `${ast.operator} ${buildSQLFromAST(ast.expr, db)}`;
    return ast.parentheses ? `(${expression})` : expression;
  }

  if (ast.type === "binary_expr") {
    const leftSQL = buildSQLFromAST(ast.left, db);
    const rightSQL =
      (ast.operator === "IN" || ast.operator === "NOT IN") &&
      ast.right.type === "expr_list"
        ? `(${(ast.right.value as SqlAstNode[])
            .map((v) => (v.type === "null" ? "NULL" : buildSQLFromAST(v, db)))
            .join(", ")})`
        : buildSQLFromAST(ast.right, db);
    const expression = `${leftSQL} ${ast.operator} ${rightSQL}`;
    return ast.parentheses ? `(${expression})` : expression;
  }

  if (ast.type === "function") {
    let expr = String(ast.name ?? "");
    if (ast.args) {
      expr +=
        "(" +
        (ast.args.value as SqlAstNode[])
          .map((v) => {
            if (v.type === "column_ref") return `\`${v.column}\``;
            if (
              v.type === "single_quote_string" ||
              v.type === "double_quote_string"
            )
              return `'${v.value}'`;
            return String(v.value);
          })
          .join(", ") +
        ")";
    }
    return expr;
  }
  if (ast.type === "column_ref") {
    return quoteColumn(String(ast.column), db);
  }
  if (ast.type === "expr_list") {
    return (ast.value as SqlAstNode[])
      .map((v) => (v.type === "null" ? "NULL" : buildSQLFromAST(v, db)))
      .join(" AND ");
  }
  return typeof ast.value === "string" ? `'${ast.value}'` : String(ast.value);
}

export function parseDefaultFromAst(
  defaultVal: SqlAstNode | undefined,
  db: string,
): string {
  if (!defaultVal?.value) return "";
  const val = defaultVal.value;
  if (val.type === "function") {
    let str = String(val.name?.name?.[0]?.value ?? "");
    if (val.args?.value) {
      str +=
        "(" +
        (val.args.value as SqlAstNode[])
          .map((v) => {
            if (
              v.type === "single_quote_string" ||
              v.type === "double_quote_string"
            ) {
              return `'${v.value}'`;
            }
            return String(v.value);
          })
          .join(", ") +
        ")";
    }
    return str;
  }
  if (val.type === "null") return "NULL";
  if (val.type === "cast") return String(val.expr?.value ?? "");
  if (val.type === "array" && val.expr_list?.value) {
    return `ARRAY[${(val.expr_list.value as SqlAstNode[])
      .map((v) => v.value ?? v.expr?.value)
      .join(", ")}]`;
  }
  if (val.value !== undefined) return String(val.value);
  return exprToSQL(val, db);
}

export function applySizeFromDefinition(
  field: ImportedField,
  definition: SqlAstNode | undefined,
): void {
  if (definition?.length) {
    field.size = definition.scale
      ? `${definition.length},${definition.scale}`
      : definition.length;
  }
}

function normalizeOnAction(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return Constraint.NONE;
  const lower = raw.trim().toLowerCase();
  return lower[0]!.toUpperCase() + lower.substring(1);
}

export function addForeignKeyFromDef(options: {
  table: ImportedTable;
  startFieldNames: string[];
  referenceDefinition: SqlAstNode;
  tables: ImportedTable[];
  existingTables: readonly ImportedTable[];
  relationships: ImportedRelationship[];
  columnName: (c: SqlAstNode) => string;
  warnings: string[];
}): void {
  const {
    table,
    startFieldNames,
    referenceDefinition,
    tables,
    existingTables,
    relationships,
    columnName,
    warnings,
  } = options;
  const endTableName = referenceDefinition?.table?.[0]?.table;
  const startFieldName = startFieldNames[0];
  if (!endTableName || !startFieldName) return;

  const endTable = findReferencedTable(
    tables,
    table,
    endTableName,
    existingTables,
  );
  if (!endTable) {
    warnings.push(
      `Skipped foreign key on ${table.name}.${startFieldName}: referenced table "${endTableName}" was not found.`,
    );
    return;
  }

  const endFieldNames = referencedFieldNames(
    referenceDefinition.definition,
    endTable,
    columnName,
  );

  const fieldPairs: Array<{ startFieldId: string; endFieldId: string }> = [];
  for (let i = 0; i < startFieldNames.length; i++) {
    const sf = table.fields.find((f) => f.name === startFieldNames[i]);
    const ef = endTable.fields.find((f) => f.name === endFieldNames[i]);
    if (!sf || !ef) break;
    fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
  }
  if (fieldPairs.length !== startFieldNames.length || fieldPairs.length === 0) {
    warnings.push(
      `Skipped foreign key on ${table.name} -> ${endTableName}: could not resolve matching columns.`,
    );
    return;
  }

  const startField = table.fields.find((f) => f.name === startFieldName);
  let updateConstraint: string = Constraint.NONE;
  let deleteConstraint: string = Constraint.NONE;
  for (const c of (referenceDefinition.on_action ?? []) as SqlAstNode[]) {
    if (c.type === "on update") {
      updateConstraint = normalizeOnAction(c.value?.value);
    } else if (c.type === "on delete") {
      deleteConstraint = normalizeOnAction(c.value?.value);
    }
  }

  relationships.push({
    id: nanoid(),
    name: `fk_${table.name}_${startFieldName}_${endTableName}`,
    startTableId: table.id,
    endTableId: endTable.id,
    fields: fieldPairs,
    startFieldId: fieldPairs[0]!.startFieldId,
    endFieldId: fieldPairs[0]!.endFieldId,
    updateConstraint,
    deleteConstraint,
    cardinality: startField?.unique
      ? Cardinality.ONE_TO_ONE
      : Cardinality.MANY_TO_ONE,
  });
}

export function applyConstraintDef(options: {
  table: ImportedTable;
  d: SqlAstNode;
  tables: ImportedTable[];
  existingTables: readonly ImportedTable[];
  relationships: ImportedRelationship[];
  columnName: (c: SqlAstNode) => string;
  warnings: string[];
}): void {
  const { table, d, columnName } = options;
  const constraintType = String(d.constraint_type ?? "").toLowerCase();
  if (constraintType === "primary key") {
    for (const c of (d.definition ?? []) as SqlAstNode[]) {
      const col = columnName(c);
      for (const f of table.fields) {
        if (f.name === col && !f.primary) f.primary = true;
      }
    }
  } else if (constraintType === "foreign key") {
    addForeignKeyFromDef({
      ...options,
      startFieldNames: (d.definition ?? []).map(columnName),
      referenceDefinition: d.reference_definition,
    });
  } else if (constraintType.includes("unique")) {
    const constraints = (table.uniqueConstraints ??= []);
    const fields = (d.definition ?? []).map(columnName);
    const name =
      d.constraint || d.index || `${table.name}_unique_${constraints.length}`;
    constraints.push({ name, fields });
    constraints.forEach((u, j) => {
      u.id = j;
    });
  }
}
