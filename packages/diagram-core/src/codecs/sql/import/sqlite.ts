import { nanoid } from "nanoid";
import { DB, defaultBlue } from "../../../constants.js";
import {
  addForeignKeyFromDef,
  applyConstraintDef,
  applySizeFromDefinition,
  buildSQLFromAST,
  copiedFields,
  createAffinityProxy,
  parseDefaultFromAst,
  resolveFieldType,
  tableName,
  type ImportedField,
  type ImportedRelationship,
  type ImportedSqlDiagram,
  type ImportedTable,
  type SqlAstNode,
} from "./shared.js";

const affinity: Record<string, Record<string, string>> = {
  [DB.SQLITE]: createAffinityProxy(
    {
      INT: "INTEGER",
      TINYINT: "INTEGER",
      SMALLINT: "INTEGER",
      MEDIUMINT: "INTEGER",
      BIGINT: "INTEGER",
      "UNSIGNED BIG INT": "INTEGER",
      INT2: "INTEGER",
      INT8: "INTEGER",
      CHARACTER: "TEXT",
      NCHARACTER: "TEXT",
      NVARCHAR: "VARCHAR",
      DOUBLE: "REAL",
      FLOAT: "REAL",
    },
    "BLOB",
  ),
  [DB.GENERIC]: createAffinityProxy(
    {
      INTEGER: "INT",
      TINYINT: "SMALLINT",
      MEDIUMINT: "INTEGER",
      INT2: "INTEGER",
      INT8: "INTEGER",
      CHARACTER: "TEXT",
      NCHARACTER: "TEXT",
      NVARCHAR: "VARCHAR",
    },
    "BLOB",
  ),
};

export function fromSQLiteAst(
  ast: SqlAstNode | SqlAstNode[],
  diagramDb: string = DB.GENERIC,
  existingTables: readonly ImportedTable[] = [],
): ImportedSqlDiagram {
  const tables: ImportedTable[] = [];
  const relationships: ImportedRelationship[] = [];
  const warnings: string[] = [];

  const columnName = (c: SqlAstNode): string => String(c?.column ?? "");

  const parseColumn = (d: SqlAstNode): ImportedField => {
    const field: ImportedField = {
      id: nanoid(),
      name: d.column.column,
      type: resolveFieldType(d.definition?.dataType, diagramDb, affinity),
      ...(d.definition?.expr?.type === "expr_list"
        ? {
            values: (d.definition.expr.value as SqlAstNode[]).map(
              (v) => v.value,
            ),
          }
        : {}),
      comment: d.comment ? d.comment.value.value : "",
      unique: Boolean(d.unique),
      increment: Boolean(d.auto_increment),
      notNull: d.nullable?.type === "not null",
      primary: Boolean(d.primary_key),
      default: parseDefaultFromAst(d.default_val, DB.SQLITE),
      check: d.check ? buildSQLFromAST(d.check.definition[0], DB.SQLITE) : "",
    };
    applySizeFromDefinition(field, d.definition);
    return field;
  };

  const addColumn = (table: ImportedTable, d: SqlAstNode) => {
    const field = parseColumn(d);
    table.fields.push(field);
    if (d.reference_definition) {
      addForeignKeyFromDef({
        table,
        startFieldNames: [field.name],
        referenceDefinition: d.reference_definition,
        tables,
        existingTables,
        relationships,
        columnName,
        warnings,
      });
    }
  };

  const parseSingleStatement = (e: SqlAstNode) => {
    if (e.type === "create") {
      if (e.keyword === "table") {
        const table: ImportedTable = {
          id: nanoid(),
          name: tableName(e.table[0]),
          comment: "",
          color: defaultBlue,
          fields: Array.isArray(e.create_definitions)
            ? []
            : copiedFields(e, tables, existingTables, columnName),
          indices: [],
          uniqueConstraints: [],
        };
        for (const d of (e.create_definitions ?? []) as SqlAstNode[]) {
          if (d.resource === "column") addColumn(table, d);
          else if (d.resource === "constraint") {
            applyConstraintDef({
              table,
              d,
              tables,
              existingTables,
              relationships,
              columnName,
              warnings,
            });
          }
        }
        tables.push(table);
      } else if (e.keyword === "index") {
        const fields = (e.index_columns as SqlAstNode[]).map((f) =>
          f.type === "double_quote_string" ? f.value : f.column,
        );
        const table = tables.find((t) => t.name === e.table?.table);
        if (table && fields.every(Boolean)) {
          table.indices.push({
            name: e.index.name,
            unique: e.index_type === "unique",
            fields,
          });
          table.indices.forEach((i, j) => {
            i.id = j;
          });
        }
      }
    } else if (e.type === "alter" && Array.isArray(e.expr)) {
      const tName = e.table?.[0]?.table;
      const table = tables.find((t) => t.name === tName);
      if (!table) {
        warnings.push(`Skipped ALTER TABLE "${tName}": table was not found.`);
        return;
      }
      for (const expr of e.expr as SqlAstNode[]) {
        if (
          expr.resource === "column" &&
          expr.action === "add" &&
          !table.fields.some((f) => f.name === expr.column.column)
        ) {
          addColumn(table, expr);
        }
      }
    }
  };

  if (Array.isArray(ast)) ast.forEach(parseSingleStatement);
  else if (ast) parseSingleStatement(ast);

  return { tables, relationships, warnings };
}
