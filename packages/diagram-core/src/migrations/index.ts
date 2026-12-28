import { DB } from "../constants.js";
import { DiagramCoreError } from "../errors.js";
import { withForeignKeys } from "../codecs/sql/shared.js";
import type { CodecDiagram } from "../codecs/types.js";
import { deepDiff, type DiagramDiff } from "./diff.js";
import { generateMigrationSQL } from "./diff-to-sql.js";

export { deepDiff, type DiagramDiff, type DiffEntry } from "./diff.js";
export {
  generateMigrationSQL,
  type MigrationSQLResult,
} from "./diff-to-sql.js";

const MIGRATION_IGNORED_KEYS = [
  "x",
  "y",
  "width",
  "height",
  "locked",
  "areaId",
  "color",
  "title",
  "transform",
  "notes",
  "areas",
  "subjectAreas",
  "database",
] as const;

function normalizeForDiff(diagram: CodecDiagram): CodecDiagram {
  const withRefs = withForeignKeys(diagram);
  return {
    ...withRefs,
    relationships: withRefs.references,
  };
}

export interface ExportMigrationResult {
  diff: DiagramDiff;
  up: string;
  down: string;
  database: string;
  changeCount: number;
}

/**
 * Diff two diagram snapshots (ignoring layout-only properties) and generate
 * forward (`up`) and rollback (`down`) SQL migration statements.
 */
export function exportMigration(
  fromDiagram: CodecDiagram,
  toDiagram: CodecDiagram,
  database?: string,
): ExportMigrationResult {
  const targetDb =
    database ?? toDiagram.database ?? fromDiagram.database ?? DB.GENERIC;
  if (targetDb === DB.GENERIC) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      "Cannot generate SQL migration for 'generic' database; pass a concrete SQL dialect (postgresql, mysql, mariadb, sqlite, transactsql, oraclesql).",
    );
  }

  const fromNorm = normalizeForDiff(fromDiagram);
  const toNorm = normalizeForDiff(toDiagram);
  const diff = deepDiff(
    fromNorm as unknown as Record<string, unknown>,
    toNorm as unknown as Record<string, unknown>,
    {},
    MIGRATION_IGNORED_KEYS,
  );
  const { up, down } = generateMigrationSQL(diff, targetDb, {
    from: fromNorm,
    to: toNorm,
  });

  return {
    diff,
    up,
    down,
    database: targetDb,
    changeCount: Object.keys(diff).length,
  };
}
