import nodeSqlParser from "@drawdb/node-sql-parser";
import oracleSqlParser from "oracle-sql-parser";
import { DB } from "../../../constants.js";
import { DiagramCoreError } from "../../../errors.js";
import { arrangeTables } from "../../../layout.js";
import { fromMysqlLikeAst } from "./mysql-like.js";
import { fromOracleSQLAst } from "./oraclesql.js";
import { fromPostgresAst } from "./postgres.js";
import type {
  ImportedSqlDiagram,
  ImportedTable,
  SqlAstNode,
} from "./shared.js";
import { fromSQLiteAst } from "./sqlite.js";

const { Parser } = nodeSqlParser;
const { Parser: OracleParser } = oracleSqlParser;

export type {
  ImportedField,
  ImportedIndex,
  ImportedRelationship,
  ImportedSqlDiagram,
  ImportedTable,
  ImportedUniqueConstraint,
} from "./shared.js";

export function importSQLFromAST(
  ast: SqlAstNode | SqlAstNode[],
  toDb: string = DB.MYSQL,
  diagramDb: string = DB.GENERIC,
  existingTables: readonly ImportedTable[] = [],
): ImportedSqlDiagram {
  let diagram: ImportedSqlDiagram;
  switch (toDb) {
    case DB.SQLITE:
      diagram = fromSQLiteAst(ast, diagramDb, existingTables);
      break;
    case DB.MYSQL:
    case DB.MARIADB:
    case DB.MSSQL:
      diagram = fromMysqlLikeAst(toDb, ast, diagramDb, existingTables);
      break;
    case DB.POSTGRES:
      diagram = fromPostgresAst(ast, diagramDb, existingTables);
      break;
    case DB.ORACLESQL:
      diagram = fromOracleSQLAst(
        Array.isArray(ast) ? ast : [ast],
        diagramDb,
        existingTables,
      );
      break;
    default:
      throw new DiagramCoreError(
        "UNSUPPORTED",
        `SQL import requires a concrete SQL dialect (postgresql, mysql, mariadb, sqlite, transactsql, oraclesql); got "${toDb}".`,
      );
  }

  arrangeTables(diagram);
  return diagram;
}

export interface ImportSqlOptions {
  targetDatabase: string;
  diagramDatabase?: string;
  existingTables?: readonly ImportedTable[];
}

/**
 * Parse raw SQL DDL statements for `targetDatabase` and convert them into
 * DrawDB tables, relationships, types, enums, and warnings.
 */
export function importSQL(
  sql: string,
  options: ImportSqlOptions,
): ImportedSqlDiagram {
  const {
    targetDatabase,
    diagramDatabase = targetDatabase,
    existingTables = [],
  } = options;
  if (!sql || !sql.trim()) {
    throw new DiagramCoreError(
      "VALIDATION",
      "SQL content is required and must be a non-empty string.",
    );
  }
  if (targetDatabase === DB.GENERIC) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      "Cannot parse SQL for 'generic' database; pass sourceDatabase (postgresql, mysql, mariadb, sqlite, transactsql, oraclesql).",
    );
  }

  let ast: SqlAstNode | SqlAstNode[];
  try {
    if (targetDatabase === DB.ORACLESQL) {
      const oracleParser = new OracleParser();
      ast = oracleParser.parse(sql) as SqlAstNode[];
    } else {
      const parser = new Parser();
      ast = parser.astify(sql, { database: targetDatabase }) as unknown as
        SqlAstNode | SqlAstNode[];
    }
  } catch (error) {
    const err = error as Error & {
      location?: { start?: { line?: number; column?: number } };
    };
    const loc = err.location?.start;
    const msg =
      loc?.line !== undefined
        ? `SQL parse error at line ${loc.line}, column ${loc.column ?? 0}: ${err.message}`
        : `SQL parse error: ${err?.message ?? String(error)}`;
    throw new DiagramCoreError("VALIDATION", msg);
  }

  return importSQLFromAST(ast, targetDatabase, diagramDatabase, existingTables);
}
