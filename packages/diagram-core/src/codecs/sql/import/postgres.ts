import { nanoid } from "nanoid";
import { capabilitiesOf, DB, defaultBlue } from "../../../constants.js";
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
  type ImportedIndex,
  type ImportedRelationship,
  type ImportedSqlDiagram,
  type ImportedTable,
  type SqlAstNode,
} from "./shared.js";

const affinity: Record<string, Record<string, string>> = {
  [DB.POSTGRES]: createAffinityProxy({ INT: "INTEGER" }, "BLOB"),
  [DB.GENERIC]: createAffinityProxy(
    {
      INTEGER: "INT",
      MEDIUMINT: "INTEGER",
      BIT: "BOOLEAN",
      "CHARACTER VARYING": "VARCHAR",
    },
    "BLOB",
  ),
};

export function fromPostgresAst(
  ast: SqlAstNode | SqlAstNode[],
  diagramDb: string = DB.GENERIC,
  existingTables: readonly ImportedTable[] = [],
): ImportedSqlDiagram {
  const tables: ImportedTable[] = [];
  const relationships: ImportedRelationship[] = [];
  const types: NonNullable<ImportedSqlDiagram["types"]> = [];
  const enums: NonNullable<ImportedSqlDiagram["enums"]> = [];
  const warnings: string[] = [];
  const hasArrays = capabilitiesOf(diagramDb).hasArrays;

  const columnName = (c: SqlAstNode): string =>
    c?.column?.expr?.value ?? c?.column ?? "";

  const parseColumn = (d: SqlAstNode): ImportedField => {
    const rawType: string = d.definition?.dataType ?? "";
    let dataType = rawType.replace(/(\[\])+$/, "");
    const isArray = dataType !== rawType || Boolean(d.definition?.array);
    if (d.definition?.suffix?.join(" ").toUpperCase() === "WITH TIME ZONE") {
      if (dataType.toUpperCase() === "TIMESTAMP") dataType = "TIMESTAMPTZ";
      if (dataType.toUpperCase() === "TIME") dataType = "TIMETZ";
    }

    let type = types.find((t) =>
      new RegExp(`^(${t.name}|"${t.name}")$`).test(dataType),
    )?.name;
    type ??= enums.find((t) =>
      new RegExp(`^(${t.name}|"${t.name}")$`).test(dataType),
    )?.name;
    type ??= resolveFieldType(dataType.toUpperCase(), diagramDb, affinity);

    const field: ImportedField = {
      id: nanoid(),
      name: d.column.column.expr.value,
      type,
      ...(isArray && hasArrays ? { isArray: true } : {}),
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
      default: parseDefaultFromAst(d.default_val, DB.POSTGRES),
      check: d.check ? buildSQLFromAST(d.check.definition[0], DB.POSTGRES) : "",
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
        if (e.partition_of) return;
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
        const index: ImportedIndex = {
          name: e.index,
          unique: e.index_type === "unique",
          fields: (e.index_columns as SqlAstNode[]).map((f) =>
            f.type === "column_ref" ? columnName(f) : "",
          ),
        };
        const table = tables.find((t) => t.name === e.table?.table);
        if (table && index.fields.every(Boolean)) {
          table.indices.push(index);
          table.indices.forEach((i, j) => {
            i.id = j;
          });
        }
      } else if (e.keyword === "type") {
        if (e.resource === "enum") {
          enums.push({
            id: nanoid(),
            name: e.name.name,
            values: (e.create_definitions.value as SqlAstNode[]).map(
              (x) => x.value,
            ),
          });
        } else if (Array.isArray(e.create_definitions)) {
          const typeObj: NonNullable<ImportedSqlDiagram["types"]>[number] = {
            name: e.name.name,
            fields: [],
            comment: "",
          };
          for (const d of e.create_definitions as SqlAstNode[]) {
            if (d.resource !== "column") continue;
            const fieldType = resolveFieldType(
              d.definition?.dataType,
              diagramDb,
              affinity,
            );
            const tf: { name: string; type: string; size?: number | string } = {
              name: d.column.column.expr.value,
              type: fieldType,
            };
            if (d.definition?.length) {
              tf.size = d.definition.scale
                ? `${d.definition.length},${d.definition.scale}`
                : d.definition.length;
            }
            typeObj.fields.push(tf);
          }
          types.push(typeObj);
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
        if (expr.action !== "add") continue;
        if (expr.resource === "column") {
          if (!table.fields.some((f) => f.name === columnName(expr.column))) {
            addColumn(table, expr);
          }
        } else if (expr.create_definitions?.resource === "constraint") {
          applyConstraintDef({
            table,
            d: expr.create_definitions,
            tables,
            existingTables,
            relationships,
            columnName,
            warnings,
          });
        }
      }
    } else if (e.type === "comment") {
      if (e.target?.type === "table") {
        const table = tables.find((t) => t.name === e.target?.name?.table);
        if (table) table.comment = e.expr?.expr?.value ?? "";
      } else if (e.target?.type === "column") {
        const table = tables.find((t) => t.name === e.target?.name?.table);
        const field = table?.fields.find(
          (f) => f.name === e.target?.name?.column?.expr?.value,
        );
        if (field) field.comment = e.expr?.expr?.value ?? "";
      }
    }
  };

  if (Array.isArray(ast)) ast.forEach(parseSingleStatement);
  else if (ast) parseSingleStatement(ast);

  return { tables, relationships, types, enums, warnings };
}
