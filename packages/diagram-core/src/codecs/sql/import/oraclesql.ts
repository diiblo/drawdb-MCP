import { nanoid } from "nanoid";
import {
  Cardinality,
  Constraint,
  DB,
  defaultBlue,
} from "../../../constants.js";
import {
  createAffinityProxy,
  findReferencedTable,
  resolveFieldType,
  type ImportedField,
  type ImportedRelationship,
  type ImportedSqlDiagram,
  type ImportedTable,
  type SqlAstNode,
} from "./shared.js";

const affinity: Record<string, Record<string, string>> = {
  [DB.ORACLESQL]: createAffinityProxy(
    {
      INT: "INTEGER",
      NUMERIC: "NUMBER",
      DECIMAL: "NUMBER",
      CHARACTER: "CHAR",
    },
    "BLOB",
  ),
  [DB.GENERIC]: createAffinityProxy(
    {
      INTEGER: "INT",
      MEDIUMINT: "INTEGER",
    },
    "BLOB",
  ),
};

export function fromOracleSQLAst(
  ast: SqlAstNode[],
  diagramDb: string = DB.GENERIC,
  existingTables: readonly ImportedTable[] = [],
): ImportedSqlDiagram {
  const tables: ImportedTable[] = [];
  const relationships: ImportedRelationship[] = [];
  const enums: NonNullable<ImportedSqlDiagram["enums"]> = [];
  const warnings: string[] = [];

  const parseSingleStatement = (e: SqlAstNode) => {
    if (e.operation !== "create" || e.object !== "table") return;
    const table: ImportedTable = {
      id: nanoid(),
      name: e.name.name,
      comment: "",
      color: defaultBlue,
      fields: [],
      indices: [],
      uniqueConstraints: [],
    };
    for (const d of (e.table?.relational_properties ?? []) as SqlAstNode[]) {
      if (d.resource === "column") {
        const field: ImportedField = {
          id: nanoid(),
          name: d.name,
          type: resolveFieldType(
            String(d.type?.type ?? "").toUpperCase(),
            diagramDb,
            affinity,
          ),
          comment: "",
          check: "",
          default: d.default ? JSON.stringify(d.default.expr) : "",
          unique: false,
          increment: Boolean(d.identity),
          notNull: false,
          primary: false,
        };
        if (d.type?.scale && d.type?.precision) {
          field.size = `${d.type.precision},${d.type.scale}`;
        } else if (d.type?.size || d.type?.precision) {
          field.size = d.type.size || d.type.precision;
        }
        for (const c of (d.constraints ?? []) as SqlAstNode[]) {
          if (c.constraint?.primary_key === "primary key") field.primary = true;
          if (c.constraint?.not_null === "not null") field.notNull = true;
          if (c.constraint?.unique === "unique") field.unique = true;
        }
        table.fields.push(field);
      } else if (d.resource === "constraint") {
        if (
          d.constraint?.unique === "unique" &&
          Array.isArray(d.constraint.columns)
        ) {
          const constraints = (table.uniqueConstraints ??= []);
          const fields = d.constraint.columns as string[];
          const name =
            d.name && String(d.name).trim()
              ? d.name
              : `${table.name}_unique_${constraints.length}`;
          constraints.push({ name, fields });
          constraints.forEach((u, j) => {
            u.id = j;
          });
          continue;
        }
        if (!d.constraint?.reference) continue;

        const startFieldNames = d.constraint.columns as string[];
        const endFieldNames = d.constraint.reference.columns as string[];
        const startFieldName = startFieldNames[0];
        const endTableName = d.constraint.reference.object.name as string;
        if (!startFieldName || !endTableName) continue;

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
          continue;
        }

        const fieldPairs: Array<{ startFieldId: string; endFieldId: string }> =
          [];
        for (let i = 0; i < startFieldNames.length; i++) {
          const sf = table.fields.find((f) => f.name === startFieldNames[i]);
          const ef = endTable.fields.find((f) => f.name === endFieldNames[i]);
          if (!sf || !ef) break;
          fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
        }
        if (
          fieldPairs.length !== startFieldNames.length ||
          !fieldPairs.length
        ) {
          warnings.push(
            `Skipped foreign key on ${table.name} -> ${endTableName}: could not resolve matching columns.`,
          );
          continue;
        }

        const startField = table.fields.find((f) => f.name === startFieldName);
        const onDelete = d.constraint.reference.on_delete;
        const deleteConstraint =
          typeof onDelete === "string" && onDelete.trim()
            ? onDelete.trim()[0]!.toUpperCase() +
              onDelete.trim().toLowerCase().substring(1)
            : Constraint.NONE;

        relationships.push({
          id: nanoid(),
          name:
            d.name && String(d.name).trim()
              ? d.name
              : `fk_${table.name}_${startFieldName}_${endTableName}`,
          startTableId: table.id,
          startFieldId: fieldPairs[0]!.startFieldId,
          endTableId: endTable.id,
          endFieldId: fieldPairs[0]!.endFieldId,
          fields: fieldPairs,
          updateConstraint: Constraint.NONE,
          deleteConstraint,
          cardinality: startField?.unique
            ? Cardinality.ONE_TO_ONE
            : Cardinality.MANY_TO_ONE,
        });
      }
    }
    tables.push(table);
  };

  ast.forEach(parseSingleStatement);

  return { tables, relationships, enums, warnings };
}
