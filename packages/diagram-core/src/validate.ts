import { typeMeta } from "./data/datatypes.js";
import { isFunction } from "./data/sql-literals.js";
import type { DrawDBDiagram, DrawDBField } from "./schemas.js";

export interface DiagramIssue {
  code: string;
  message: string;
  entityType:
    "table" | "field" | "index" | "type" | "enum" | "view" | "relationship";
  entityName?: string;
}

function checkDefault(field: DrawDBField, database: string): boolean {
  if (field.default === "") return true;
  if (field.isArray) return true;
  const defStr = String(field.default);
  if (isFunction(defStr)) return true;
  if (!field.notNull && defStr.toLowerCase() === "null") return true;
  const meta = typeMeta(database, field.type);
  if (!meta.checkDefault) return true;
  return meta.checkDefault({
    default: defStr,
    size: Number(field.size ?? 0),
    values: field.values,
  });
}

/**
 * Inspect a diagram for structural and semantic issues (missing primary keys,
 * duplicate names, invalid defaults, circular FKs, broken views).
 */
export function getDiagramIssues(diagram: DrawDBDiagram): DiagramIssue[] {
  const issues: DiagramIssue[] = [];
  const duplicateTableNames = new Set<string>();

  for (const table of diagram.tables) {
    if (table.name === "") {
      issues.push({
        code: "table_w_no_name",
        message: "Declared a table with no name",
        entityType: "table",
      });
    }
    if (duplicateTableNames.has(table.name)) {
      issues.push({
        code: "duplicate_table_by_name",
        message: `Duplicate table by the name '${table.name}'`,
        entityType: "table",
        entityName: table.name,
      });
    } else {
      duplicateTableNames.add(table.name);
    }

    const duplicateFieldNames = new Set<string>();
    let hasPrimaryKey = false;
    const inheritedFields = new Set(
      (table.inherits ?? []).flatMap((parentName) => {
        const parent = diagram.tables.find((t) => t.name === parentName);
        return parent ? parent.fields.map((f) => f.name) : [];
      }),
    );

    for (const field of table.fields) {
      if (field.primary) hasPrimaryKey = true;

      if (field.name === "") {
        issues.push({
          code: "empty_field_name",
          message: `Empty field name in table '${table.name}'`,
          entityType: "field",
          entityName: table.name,
        });
      }

      if (field.type === "") {
        issues.push({
          code: "empty_field_type",
          message: `Empty field type in table '${table.name}'`,
          entityType: "field",
          entityName: table.name,
        });
      } else if (
        (field.type === "ENUM" || field.type === "SET") &&
        (!field.values || field.values.length === 0)
      ) {
        issues.push({
          code: "no_values_for_field",
          message: `No values specified for ${field.type} field '${field.name}' in table '${table.name}'`,
          entityType: "field",
          entityName: `${table.name}.${field.name}`,
        });
      }

      if (!checkDefault(field, diagram.database)) {
        issues.push({
          code: "default_doesnt_match_type",
          message: `Default value for field '${field.name}' in table '${table.name}' does not match its type`,
          entityType: "field",
          entityName: `${table.name}.${field.name}`,
        });
      }

      if (
        field.notNull &&
        typeof field.default === "string" &&
        field.default.toLowerCase() === "null"
      ) {
        issues.push({
          code: "not_null_is_null",
          message: `Field '${field.name}' in table '${table.name}' is NOT NULL but has default NULL`,
          entityType: "field",
          entityName: `${table.name}.${field.name}`,
        });
      }

      if (duplicateFieldNames.has(field.name)) {
        issues.push({
          code: "duplicate_fields",
          message: `Duplicate field '${field.name}' in table '${table.name}'`,
          entityType: "field",
          entityName: `${table.name}.${field.name}`,
        });
      } else {
        duplicateFieldNames.add(field.name);
      }

      if (inheritedFields.has(field.name)) {
        issues.push({
          code: "merging_column_w_inherited_definition",
          message: `Merging column '${field.name}' in table '${table.name}' with an inherited definition`,
          entityType: "field",
          entityName: `${table.name}.${field.name}`,
        });
      }
    }

    const duplicateIndices = new Set<string>();
    for (const rawIndex of table.indices) {
      const index = rawIndex as { name?: string; fields?: unknown[] };
      const idxName = String(index.name ?? "");
      if (duplicateIndices.has(idxName)) {
        issues.push({
          code: "duplicate_index",
          message: `Duplicate index '${idxName}' in table '${table.name}'`,
          entityType: "index",
          entityName: `${table.name}.${idxName}`,
        });
      } else {
        duplicateIndices.add(idxName);
      }
      if (idxName.trim() === "") {
        issues.push({
          code: "empty_index_name",
          message: `Empty index name in table '${table.name}'`,
          entityType: "index",
          entityName: table.name,
        });
      }
      if (!Array.isArray(index.fields) || index.fields.length === 0) {
        issues.push({
          code: "empty_index",
          message: `Empty index in table '${table.name}'`,
          entityType: "index",
          entityName: `${table.name}.${idxName}`,
        });
      }
    }

    const duplicateUcs = new Set<string>();
    for (const uc of table.uniqueConstraints ?? []) {
      if (duplicateUcs.has(uc.name)) {
        issues.push({
          code: "duplicate_index",
          message: `Duplicate unique constraint '${uc.name}' in table '${table.name}'`,
          entityType: "index",
          entityName: `${table.name}.${uc.name}`,
        });
      } else {
        duplicateUcs.add(uc.name);
      }
      if (uc.fields.length === 0) {
        issues.push({
          code: "empty_index",
          message: `Empty unique constraint '${uc.name}' in table '${table.name}'`,
          entityType: "index",
          entityName: `${table.name}.${uc.name}`,
        });
      }
    }

    if (!hasPrimaryKey) {
      issues.push({
        code: "no_primary_key",
        message: `Table '${table.name}' has no primary key`,
        entityType: "table",
        entityName: table.name,
      });
    }
  }

  const duplicateTypeNames = new Set<string>();
  for (const type of diagram.types) {
    if (type.name === "") {
      issues.push({
        code: "type_with_no_name",
        message: "Declared a type with no name",
        entityType: "type",
      });
    }
    if (duplicateTypeNames.has(type.name)) {
      issues.push({
        code: "duplicate_types",
        message: `Duplicate type '${type.name}'`,
        entityType: "type",
        entityName: type.name,
      });
    } else {
      duplicateTypeNames.add(type.name);
    }
    if (type.fields.length === 0) {
      issues.push({
        code: "type_w_no_fields",
        message: `Type '${type.name}' has no fields`,
        entityType: "type",
        entityName: type.name,
      });
      continue;
    }

    const duplicateTypeFields = new Set<string>();
    for (const field of type.fields) {
      if (field.name === "") {
        issues.push({
          code: "empty_type_field_name",
          message: `Empty field name in type '${type.name}'`,
          entityType: "type",
          entityName: type.name,
        });
      }
      if (field.type === "") {
        issues.push({
          code: "empty_type_field_type",
          message: `Empty field type in type '${type.name}'`,
          entityType: "type",
          entityName: type.name,
        });
      } else if (
        (field.type === "ENUM" || field.type === "SET") &&
        (!field.values || field.values.length === 0)
      ) {
        issues.push({
          code: "no_values_for_type_field",
          message: `No values specified for ${field.type} field '${field.name}' in type '${type.name}'`,
          entityType: "type",
          entityName: `${type.name}.${field.name}`,
        });
      }
      if (duplicateTypeFields.has(field.name)) {
        issues.push({
          code: "duplicate_type_fields",
          message: `Duplicate field '${field.name}' in type '${type.name}'`,
          entityType: "type",
          entityName: `${type.name}.${field.name}`,
        });
      } else {
        duplicateTypeFields.add(field.name);
      }
    }
  }

  const duplicateEnumNames = new Set<string>();
  for (const e of diagram.enums) {
    if (e.name === "") {
      issues.push({
        code: "enum_w_no_name",
        message: "Declared an enum with no name",
        entityType: "enum",
      });
    }
    if (duplicateEnumNames.has(e.name)) {
      issues.push({
        code: "duplicate_enums",
        message: `Duplicate enum '${e.name}'`,
        entityType: "enum",
        entityName: e.name,
      });
    } else {
      duplicateEnumNames.add(e.name);
    }
    if (e.values.length === 0) {
      issues.push({
        code: "enum_w_no_values",
        message: `Enum '${e.name}' has no values`,
        entityType: "enum",
        entityName: e.name,
      });
    }
  }

  const duplicateViewNames = new Set<string>();
  const tableNames = new Set(diagram.tables.map((t) => t.name));
  for (const view of diagram.views ?? []) {
    if (view.name === "") {
      issues.push({
        code: "view_w_no_name",
        message: "Declared a view with no name",
        entityType: "view",
      });
      continue;
    }
    if (duplicateViewNames.has(view.name)) {
      issues.push({
        code: "duplicate_views",
        message: `Duplicate view '${view.name}'`,
        entityType: "view",
        entityName: view.name,
      });
    } else {
      duplicateViewNames.add(view.name);
    }
    if (tableNames.has(view.name)) {
      issues.push({
        code: "view_name_clashes_w_table",
        message: `View '${view.name}' shares a name with an existing table`,
        entityType: "view",
        entityName: view.name,
      });
    }
    if (!view.baseTableId) {
      issues.push({
        code: "view_w_no_base_table",
        message: `View '${view.name}' has no base table`,
        entityType: "view",
        entityName: view.name,
      });
      continue;
    }

    const joinScope = new Set<string>([view.baseTableId]);
    for (const join of view.joins ?? []) {
      if (!join.tableId) {
        issues.push({
          code: "join_w_no_table",
          message: `Join in view '${view.name}' has no target table`,
          entityType: "view",
          entityName: view.name,
        });
        continue;
      }
      const joined = diagram.tables.find((t) => t.id === join.tableId);
      if (!join.on?.leftFieldId || !join.on?.rightFieldId) {
        issues.push({
          code: "join_w_no_condition",
          message: `Join on '${joined?.name ?? ""}' in view '${view.name}' has no condition`,
          entityType: "view",
          entityName: view.name,
        });
      } else if (join.on.leftTableId && !joinScope.has(join.on.leftTableId)) {
        issues.push({
          code: "join_out_of_order",
          message: `Join on '${joined?.name ?? ""}' in view '${view.name}' references a table not yet in scope`,
          entityType: "view",
          entityName: view.name,
        });
      }
      joinScope.add(join.tableId);
    }

    const duplicateViewCols = new Set<string>();
    for (const column of view.columns ?? []) {
      if (!column.fieldId) {
        issues.push({
          code: "empty_view_column",
          message: `Empty column selection in view '${view.name}'`,
          entityType: "view",
          entityName: view.name,
        });
        continue;
      }
      const name =
        column.alias?.trim() ||
        diagram.tables
          .find((t) => t.id === column.tableId)
          ?.fields.find((f) => f.id === column.fieldId)?.name;
      if (!name) continue;
      if (duplicateViewCols.has(name)) {
        issues.push({
          code: "duplicate_view_columns",
          message: `Duplicate column '${name}' in view '${view.name}'`,
          entityType: "view",
          entityName: `${view.name}.${name}`,
        });
      } else {
        duplicateViewCols.add(name);
      }
    }
  }

  const duplicateFKName = new Set<string>();
  for (const r of diagram.relationships) {
    if (duplicateFKName.has(r.name)) {
      issues.push({
        code: "duplicate_reference",
        message: `Duplicate relationship name '${r.name}'`,
        entityType: "relationship",
        entityName: r.name,
      });
    } else {
      duplicateFKName.add(r.name);
    }
  }

  const visitedTables = new Set<string>();
  const checkCircular = (tableId: string, visited: string[] = []) => {
    if (visited.includes(tableId)) {
      const name = diagram.tables.find((t) => t.id === tableId)?.name;
      issues.push({
        code: "circular_dependency",
        message: `Circular relationship dependency involving table '${name ?? tableId}'`,
        entityType: "relationship",
        entityName: name,
      });
      return;
    }
    const nextVisited = [...visited, tableId];
    visitedTables.add(tableId);
    for (const r of diagram.relationships) {
      if (r.startTableId === tableId && r.startTableId !== r.endTableId) {
        checkCircular(r.endTableId, nextVisited);
      }
    }
  };
  for (const table of diagram.tables) {
    if (!visitedTables.has(table.id)) checkCircular(table.id);
  }

  return issues;
}

export function validateDiagram(diagram: DrawDBDiagram) {
  const issues = getDiagramIssues(diagram);
  return { valid: issues.length === 0, issues };
}
