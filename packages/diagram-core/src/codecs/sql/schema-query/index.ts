import { DB } from "../../../constants.js";
import { DiagramCoreError } from "../../../errors.js";
import { schemaQueries, type SchemaQuerySpec } from "./queries.js";
import {
  reconcileSchemaQuery,
  type ParsedSchemaQuery,
  type SchemaQueryEnum,
  type SchemaQueryTable,
} from "./reconcile.js";

export { schemaQueries, type SchemaQuerySpec } from "./queries.js";
export type {
  SchemaQueryEnum,
  SchemaQueryField,
  SchemaQueryIndex,
  SchemaQueryRelationship,
  SchemaQueryTable,
} from "./reconcile.js";

const structuralKeys = new Set([
  "tables",
  "fields",
  "indices",
  "relationships",
  "enums",
  "values",
  "startFieldNames",
  "endFieldNames",
  "skipped",
]);
const flagKeys = new Set([
  "primary",
  "unique",
  "notNull",
  "increment",
  "isArray",
  "unsigned",
]);
const textKeys = new Set(["comment", "default", "size"]);

function reviver(key: string, value: unknown): unknown {
  if (flagKeys.has(key)) {
    return value === true || value === 1 || value === "1" || value === "true";
  }
  if (textKeys.has(key)) return value == null ? "" : String(value);
  if (
    structuralKeys.has(key) &&
    typeof value === "string" &&
    /^\s*[[{]/.test(value)
  ) {
    return JSON.parse(value, reviver);
  }
  return value;
}

export function getSchemaQuery(database: string): SchemaQuerySpec {
  const spec = schemaQueries[database];
  if (!spec) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      `No schema introspection query for database "${database}". Supported: ${Object.keys(schemaQueries).join(", ")}.`,
    );
  }
  return spec;
}

export function fromSchemaQuery(
  raw: string,
  database: string = DB.GENERIC,
  existing: {
    tables?: SchemaQueryTable[];
    enums?: SchemaQueryEnum[];
  } | null = null,
) {
  const src = raw.replace(/[\r\n]/g, "");
  const start = src.indexOf("{");
  if (start === -1) {
    throw new DiagramCoreError(
      "VALIDATION",
      "Invalid schema query output: no JSON object found.",
    );
  }

  let depth = 0;
  let inString = false;
  let end = -1;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      end = i;
      break;
    }
  }

  let text = src.slice(start, end === -1 ? src.lastIndexOf("}") + 1 : end + 1);
  let parsed: ParsedSchemaQuery;
  try {
    parsed = JSON.parse(text, reviver) as ParsedSchemaQuery;
  } catch {
    text = text.replace(/""/g, '"');
    try {
      parsed = JSON.parse(text, reviver) as ParsedSchemaQuery;
    } catch {
      throw new DiagramCoreError(
        "VALIDATION",
        end === -1
          ? "Schema query JSON output appears truncated."
          : "Invalid schema query JSON output.",
      );
    }
  }

  if (!Array.isArray(parsed?.tables) || !Array.isArray(parsed?.relationships)) {
    throw new DiagramCoreError(
      "VALIDATION",
      "Schema query JSON must include 'tables' and 'relationships' arrays.",
    );
  }

  const reconciled = reconcileSchemaQuery(
    { ...parsed, enums: parsed.enums ?? [] },
    existing,
    database,
  );
  const warnings = [...reconciled.warnings];
  const skipped = parsed.skipped ?? {};
  for (const key of ["views", "indexes", "checks"] as const) {
    const count = skipped[key];
    if (typeof count === "number" && count > 0) {
      warnings.push(
        `Schema query skipped ${count} ${key} that cannot be represented directly.`,
      );
    }
  }

  return {
    tables: reconciled.tables,
    relationships: reconciled.relationships,
    enums: reconciled.enums,
    types: [],
    skipped,
    warnings,
  };
}
