import { nanoid } from "nanoid";
import { DB, defaultBlue } from "../../../constants.js";
import {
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

const DIALECT_CONFIG = {
  [DB.MYSQL]: {
    parserDb: DB.MYSQL,
    uppercaseType: false,
    readTableComment: true,
    affinity: {
      [DB.MYSQL]: createAffinityProxy({ INT: "INTEGER" }, "BLOB"),
      [DB.GENERIC]: createAffinityProxy(
        {
          INTEGER: "INT",
          TINYINT: "SMALLINT",
          MEDIUMINT: "INTEGER",
          BIT: "BOOLEAN",
          YEAR: "INTEGER",
        },
        "BLOB",
      ),
    },
  },
  [DB.MARIADB]: {
    parserDb: DB.MARIADB,
    uppercaseType: false,
    readTableComment: true,
    affinity: {
      [DB.MARIADB]: createAffinityProxy({ INT: "INTEGER" }, "BLOB"),
      [DB.GENERIC]: createAffinityProxy(
        {
          INT: "INTEGER",
          TINYINT: "SMALLINT",
          MEDIUMINT: "INTEGER",
          BIT: "BOOLEAN",
          YEAR: "INTEGER",
        },
        "BLOB",
      ),
    },
  },
  [DB.MSSQL]: {
    parserDb: DB.MSSQL,
    uppercaseType: true,
    readTableComment: false,
    affinity: {
      [DB.MSSQL]: createAffinityProxy({ INT: "INTEGER" }, "TEXT"),
      [DB.GENERIC]: createAffinityProxy(
        {
          INTEGER: "INT",
          TINYINT: "SMALLINT",
          MEDIUMINT: "INTEGER",
          BIT: "BOOLEAN",
          DATETIME2: "DATETIME",
          MONEY: "NUMERIC",
          SMALLMONEY: "NUMERIC",
          NCHAR: "CHAR",
          NVARCHAR: "VARCHAR",
          NTEXT: "TEXT",
          IMAGE: "BLOB",
          XML: "BLOB",
          DATETIMEOFFSET: "TEXT",
          SQL_VARIANT: "TEXT",
          UNIQUEIDENTIFIER: "UUID",
          SMALLDATETIME: "DATETIME",
          CURSOR: "BLOB",
        },
        "TEXT",
      ),
    },
  },
} as const;

export type MysqlLikeDialect = keyof typeof DIALECT_CONFIG;

export function fromMysqlLikeAst(
  dialect: MysqlLikeDialect,
  ast: SqlAstNode | SqlAstNode[],
  diagramDb: string = DB.GENERIC,
  existingTables: readonly ImportedTable[] = [],
): ImportedSqlDiagram {
  const cfg = DIALECT_CONFIG[dialect];
  const tables: ImportedTable[] = [];
  const relationships: ImportedRelationship[] = [];
  const warnings: string[] = [];

  const columnName = (c: SqlAstNode): string => String(c?.column ?? "");

  const parseColumn = (d: SqlAstNode): ImportedField => {
    const rawType: string | undefined = cfg.uppercaseType
      ? d.definition?.dataType?.toUpperCase()
      : d.definition?.dataType;
    const field: ImportedField = {
      id: nanoid(),
      name: d.column.column,
      type: resolveFieldType(rawType, diagramDb, cfg.affinity),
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
      unsigned: Boolean(d.definition?.suffix?.includes("UNSIGNED")),
      notNull: d.nullable?.type === "not null",
      primary: Boolean(d.primary_key),
      default: parseDefaultFromAst(d.default_val, cfg.parserDb),
      check: d.check
        ? buildSQLFromAST(d.check.definition[0], cfg.parserDb)
        : "",
    };
    applySizeFromDefinition(field, d.definition);
    return field;
  };

  const addIndex = (table: ImportedTable, d: SqlAstNode) => {
    if (d.keyword !== "key" && d.keyword !== "index") return;
    table.indices.push({
      id: table.indices.length,
      name: d.index || `${table.name}_index_${table.indices.length}`,
      unique: false,
      fields: (d.definition as SqlAstNode[]).map(columnName),
    });
  };

  const alterTable = (table: ImportedTable, expr: SqlAstNode) => {
    if (expr.resource === "column" && expr.action === "add") {
      if (!table.fields.some((f) => f.name === expr.column.column)) {
        table.fields.push(parseColumn(expr));
      }
    } else if (
      expr.resource === "column" &&
      (expr.action === "modify" || expr.action === "change") &&
      expr.definition
    ) {
      const oldName = (expr.old_column ?? expr.column).column;
      const i = table.fields.findIndex((f) => f.name === oldName);
      if (i === -1) return;
      const previous = table.fields[i]!;
      const field = parseColumn(expr);
      table.fields[i] = {
        ...field,
        id: previous.id,
        primary: previous.primary || field.primary,
        unique: previous.unique || field.unique,
      };
    } else if (expr.resource === "index" && expr.action === "add") {
      addIndex(table, expr);
    } else if (
      expr.action === "add" &&
      expr.create_definitions?.resource === "constraint"
    ) {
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
  };

  const parseSingleStatement = (e: SqlAstNode) => {
    if (!e || typeof e !== "object") return;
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
          if (d.resource === "column") table.fields.push(parseColumn(d));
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
          } else if (d.resource === "index") {
            addIndex(table, d);
          }
        }
        if (cfg.readTableComment) {
          for (const opt of (e.table_options ?? []) as SqlAstNode[]) {
            if (opt.keyword === "comment") {
              table.comment = String(opt.value ?? "").replace(
                /^["']|["']$/g,
                "",
              );
            }
          }
        }
        tables.push(table);
      } else if (e.keyword === "index") {
        const fields = (e.index_columns as SqlAstNode[]).map(columnName);
        const table = tables.find((t) => t.name === e.table?.table);
        if (table && fields.every(Boolean)) {
          table.indices.push({
            name: e.index,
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
      for (const expr of e.expr as SqlAstNode[]) alterTable(table, expr);
    }
  };

  if (!Array.isArray(ast) && ast?.go_next) {
    let x: SqlAstNode = { ...ast };
    let done = false;
    while (!done) {
      parseSingleStatement(x.ast);
      done = Array.isArray(x.go_next) && x.go_next.length === 0;
      x = { ...x.go_next };
    }
  } else if (Array.isArray(ast)) {
    ast.forEach(parseSingleStatement);
  } else if (ast && typeof ast === "object") {
    parseSingleStatement(ast);
  }

  return { tables, relationships, warnings };
}
