import { nanoid } from "nanoid";
import { defaultBlue, tableWidth } from "../../../constants.js";
import { typeMeta } from "../../../data/datatypes.js";
import { isKeyword } from "../../../data/sql-literals.js";
import { arrangeTables } from "../../../layout.js";

const NEW_TABLE_GAP_X = 80;
const NEW_TABLE_GAP_Y = 240;

export interface SchemaQueryField {
  name: string;
  type: string;
  size?: string | number;
  values?: string[];
  default: string | number | boolean;
  primary: boolean;
  unique: boolean;
  notNull: boolean;
  increment: boolean;
  comment: string;
  isArray?: boolean;
  unsigned?: boolean;
}

export interface SchemaQueryIndex {
  id?: number;
  name: string;
  fields: string[];
  unique: boolean;
}

export interface SchemaQueryTable {
  id?: string;
  name: string;
  comment: string;
  color?: string;
  width?: number;
  x?: number;
  y?: number;
  locked?: boolean;
  collapsed?: boolean;
  fields: SchemaQueryField[];
  indices: SchemaQueryIndex[];
  uniqueConstraints?: Array<{ id?: number; name: string; fields: string[] }>;
}

export interface SchemaQueryRelationship {
  id?: string;
  name: string;
  startTableName: string;
  startFieldNames: string[];
  endTableName: string;
  endFieldNames: string[];
  cardinality: string;
  updateConstraint: string;
  deleteConstraint: string;
}

export interface SchemaQueryEnum {
  id?: string;
  name: string;
  values: string[];
}

export interface ParsedSchemaQuery {
  tables: SchemaQueryTable[];
  relationships: SchemaQueryRelationship[];
  enums: SchemaQueryEnum[];
  skipped?: Record<string, number>;
}

function isInlineEnumType(type: string): boolean {
  return type === "ENUM" || type === "SET";
}

function typeTakesSize(type: string, database: string): boolean {
  const meta = typeMeta(database, type);
  return Boolean(meta.isSized || meta.hasPrecision);
}

function sameList(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function matchByName<P extends { name: string }, B extends { name: string }>(
  parsedItems: P[],
  baseItems: B[],
  canRename: (p: P, b: B) => boolean,
): Map<number, B> {
  const matched = new Map<number, B>();
  const usedBase = new Set<number>();

  const claim = (parsedIndex: number, baseIndex: number) => {
    matched.set(parsedIndex, baseItems[baseIndex]!);
    usedBase.add(baseIndex);
  };
  const findFreeBase = (predicate: (item: B) => boolean) =>
    baseItems.findIndex((item, i) => !usedBase.has(i) && predicate(item));

  parsedItems.forEach((parsed, i) => {
    const exact = findFreeBase((item) => item.name === parsed.name);
    if (exact !== -1) claim(i, exact);
  });
  parsedItems.forEach((parsed, i) => {
    if (matched.has(i)) return;
    const name = String(parsed.name).toLowerCase();
    const insensitive = findFreeBase(
      (item) => String(item.name).toLowerCase() === name,
    );
    if (insensitive !== -1) claim(i, insensitive);
  });

  const unmatchedParsed = parsedItems
    .map((_, i) => i)
    .filter((i) => !matched.has(i));
  const unmatchedBase = baseItems
    .map((_, i) => i)
    .filter((i) => !usedBase.has(i));
  unmatchedParsed.forEach((parsedIndex, position) => {
    const baseIndex = unmatchedBase[position];
    if (baseIndex === undefined) return;
    if (!canRename(parsedItems[parsedIndex]!, baseItems[baseIndex]!)) return;
    claim(parsedIndex, baseIndex);
  });
  return matched;
}

function createField(parsed: SchemaQueryField) {
  const field: Record<string, unknown> = {
    id: nanoid(),
    name: parsed.name,
    type: parsed.type,
    default: parsed.default ?? "",
    check: "",
    primary: Boolean(parsed.primary),
    unique: Boolean(parsed.unique),
    notNull: Boolean(parsed.notNull),
    increment: Boolean(parsed.increment),
    comment: parsed.comment ?? "",
  };
  if (parsed.size !== undefined && parsed.size !== "") field.size = parsed.size;
  if (parsed.isArray) field.isArray = true;
  if (parsed.unsigned) field.unsigned = true;
  if (isInlineEnumType(parsed.type)) field.values = parsed.values ?? [];
  return field as unknown as SchemaQueryField & { id: string; check: string };
}

function createTable(parsed: SchemaQueryTable) {
  return {
    id: nanoid(),
    name: parsed.name,
    comment: parsed.comment ?? "",
    color: parsed.color ?? defaultBlue,
    fields: (parsed.fields ?? []).map(createField),
    indices: (parsed.indices ?? []).map((index, i) => ({
      id: i,
      name: index.name,
      fields: index.fields,
      unique: Boolean(index.unique),
    })),
    uniqueConstraints: [],
    locked: false,
    collapsed: false,
  };
}

function mergeTable(
  parsed: SchemaQueryTable,
  base: SchemaQueryTable,
  database: string,
) {
  const matchedFields = matchByName(
    parsed.fields,
    base.fields ?? [],
    () => true,
  );
  const fields = parsed.fields.map((pf, i) => {
    const bf = matchedFields.get(i);
    if (!bf) return createField(pf);
    const type =
      isInlineEnumType(pf.type) && isInlineEnumType(bf.type)
        ? bf.type
        : pf.type;
    const merged: Record<string, unknown> = {
      ...bf,
      name: pf.name,
      type,
      default:
        isKeyword(bf.default) &&
        String(bf.default).toLowerCase() ===
          String(pf.default ?? "").toLowerCase()
          ? bf.default
          : (pf.default ?? ""),
      primary: Boolean(pf.primary),
      unique: Boolean(pf.unique),
      notNull: Boolean(pf.notNull),
      increment: Boolean(pf.increment),
      comment: pf.comment ?? "",
    };
    if (isInlineEnumType(type)) {
      merged.values = sameList(bf.values, pf.values)
        ? bf.values
        : (pf.values ?? []);
    }
    if (typeTakesSize(type, database)) {
      if (pf.size === "") delete merged.size;
      else if (String(bf.size) !== String(pf.size)) merged.size = pf.size;
    }
    return merged as unknown as SchemaQueryField & { id: string };
  });

  const baseIndices = base.indices ?? [];
  const baseConstraints = base.uniqueConstraints ?? [];
  const constraintNames = new Set(
    baseConstraints.filter((c) => c.name).map((c) => c.name),
  );
  const indices: SchemaQueryIndex[] = [];
  const uniqueConstraints: Array<{
    id: number;
    name: string;
    fields: string[];
  }> = [];
  for (const pi of parsed.indices) {
    if (pi.unique && constraintNames.has(pi.name)) {
      const bc = baseConstraints.find((c) => c.name === pi.name);
      uniqueConstraints.push({
        ...bc,
        id: uniqueConstraints.length,
        name: pi.name,
        fields: sameList(bc?.fields, pi.fields) ? bc!.fields : pi.fields,
      });
    } else {
      const bi =
        baseIndices.find((idx) => idx.name === pi.name) ??
        baseIndices[indices.length];
      indices.push({
        ...bi,
        id: indices.length,
        name: pi.name,
        fields: sameList(bi?.fields, pi.fields) ? bi!.fields : pi.fields,
        unique: pi.unique,
      });
    }
  }

  return {
    ...base,
    id: base.id ?? nanoid(),
    name: parsed.name,
    comment: parsed.comment,
    color: parsed.color ?? base.color ?? defaultBlue,
    fields,
    indices,
    uniqueConstraints,
  };
}

export function reconcileSchemaQuery(
  parsed: ParsedSchemaQuery,
  base: {
    tables?: SchemaQueryTable[];
    enums?: SchemaQueryEnum[];
  } | null,
  database: string,
) {
  const baseTables = base?.tables ?? [];
  const matched = matchByName(parsed.tables, baseTables, (pt, bt) => {
    const names = new Set((bt.fields ?? []).map((f) => f.name));
    return pt.fields.some((f) => names.has(f.name));
  });

  const tables = parsed.tables.map((pt, i) => {
    const bt = matched.get(i);
    return bt ? mergeTable(pt, bt, database) : createTable(pt);
  });

  const unplaced = tables.filter(
    (t) => (t as SchemaQueryTable).x === undefined,
  );
  if (unplaced.length > 0) {
    const placed = tables.filter(
      (t) => (t as SchemaQueryTable).x !== undefined,
    ) as Array<SchemaQueryTable & { x: number; y: number }>;
    if (!placed.length) {
      arrangeTables({ tables });
    } else {
      const x =
        Math.max(...placed.map((t) => t.x + (t.width ?? tableWidth))) +
        NEW_TABLE_GAP_X;
      const y = Math.min(...placed.map((t) => t.y));
      unplaced.forEach((t, i) => {
        (t as SchemaQueryTable).x = x;
        (t as SchemaQueryTable).y = y + i * NEW_TABLE_GAP_Y;
      });
    }
  }

  const relationships: Array<{
    id: string;
    name: string;
    startTableId: string;
    endTableId: string;
    startFieldId: string;
    endFieldId: string;
    fields: Array<{ startFieldId: string; endFieldId: string }>;
    cardinality: string;
    updateConstraint: string;
    deleteConstraint: string;
  }> = [];
  const warnings: string[] = [];

  for (const rel of parsed.relationships) {
    const startTable = tables.find((t) => t.name === rel.startTableName);
    const endTable = tables.find((t) => t.name === rel.endTableName);
    if (!startTable || !endTable) {
      warnings.push(
        `Skipped relationship "${rel.name}": referenced table not found.`,
      );
      continue;
    }
    const pairs: Array<{ startFieldId: string; endFieldId: string }> = [];
    for (let i = 0; i < rel.startFieldNames.length; i++) {
      const sf = startTable.fields.find(
        (f) => f.name === rel.startFieldNames[i],
      );
      const ef = endTable.fields.find((f) => f.name === rel.endFieldNames[i]);
      if (!sf || !ef) break;
      pairs.push({ startFieldId: sf.id, endFieldId: ef.id });
    }
    if (pairs.length !== rel.startFieldNames.length || pairs.length === 0) {
      warnings.push(
        `Skipped relationship "${rel.name}": could not resolve column endpoints.`,
      );
      continue;
    }
    relationships.push({
      id: nanoid(),
      name: rel.name,
      startTableId: startTable.id,
      endTableId: endTable.id,
      fields: pairs,
      startFieldId: pairs[0]!.startFieldId,
      endFieldId: pairs[0]!.endFieldId,
      cardinality: rel.cardinality,
      updateConstraint: rel.updateConstraint,
      deleteConstraint: rel.deleteConstraint,
    });
  }

  const enums = (parsed.enums ?? []).map((e) => ({
    id: nanoid(),
    name: e.name,
    values: e.values,
  }));

  return { tables, relationships, enums, warnings };
}
