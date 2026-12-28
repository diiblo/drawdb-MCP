import { nanoid } from "nanoid";
import { Cardinality, Constraint } from "./constants.js";
import type { DrawDBRelationship, DrawDBTable } from "./schemas.js";

function singularize(name: string): string {
  if (!name) return "";
  const lower = name.trim().toLowerCase();
  if (lower.endsWith("ies")) return lower.slice(0, -3) + "y";
  if (lower.endsWith("es") && !lower.endsWith("sses"))
    return lower.slice(0, -2);
  if (lower.endsWith("s") && !lower.endsWith("ss")) return lower.slice(0, -1);
  return lower;
}

function relPairs(r: DrawDBRelationship) {
  const composite = (
    r as DrawDBRelationship & {
      fields?: Array<{ startFieldId: string; endFieldId: string }>;
    }
  ).fields;
  if (Array.isArray(composite) && composite.length > 0) return composite;
  return [{ startFieldId: r.startFieldId, endFieldId: r.endFieldId }];
}

/**
 * Infer missing foreign-key relationships by matching child column names
 * against parent primary key conventions (`<table_name>_<pk>`, `<singular>_<pk>`, etc.).
 */
export function findAutoFKRelationships(
  tables: readonly DrawDBTable[] = [],
  existingRelationships: readonly DrawDBRelationship[] = [],
): DrawDBRelationship[] {
  const newRelationships: DrawDBRelationship[] = [];
  const current: DrawDBRelationship[] = [...existingRelationships];

  const isFieldAlreadyLinked = (childTableId: string, fieldId: string) =>
    current.some(
      (r) =>
        r.startTableId === childTableId &&
        relPairs(r).some((p) => p.startFieldId === fieldId),
    );

  const isPairAlreadyLinked = (
    childTableId: string,
    fkFieldId: string,
    parentTableId: string,
    pkFieldId: string,
  ) =>
    current.some((r) => {
      const pairs = relPairs(r);
      const forward =
        r.startTableId === childTableId &&
        r.endTableId === parentTableId &&
        pairs.some(
          (p) => p.startFieldId === fkFieldId && p.endFieldId === pkFieldId,
        );
      const backward =
        r.startTableId === parentTableId &&
        r.endTableId === childTableId &&
        pairs.some(
          (p) => p.startFieldId === pkFieldId && p.endFieldId === fkFieldId,
        );
      return forward || backward;
    });

  for (const parentTable of tables) {
    const pkFields = (parentTable.fields ?? []).filter((f) => f.primary);
    if (pkFields.length === 0) continue;

    const pTableName = parentTable.name.trim().toLowerCase();
    const pSingularName = singularize(pTableName);

    for (const pkField of pkFields) {
      const pkFieldName = pkField.name.trim().toLowerCase();
      const candidateNames = new Set([
        `${pTableName}_${pkFieldName}`,
        `${pSingularName}_${pkFieldName}`,
        `${pTableName}${pkFieldName}`,
        `${pSingularName}${pkFieldName}`,
      ]);
      if (pkFieldName !== "id") candidateNames.add(pkFieldName);

      for (const childTable of tables) {
        if (childTable.id === parentTable.id) continue;
        for (const fkField of childTable.fields ?? []) {
          const fkFieldName = fkField.name.trim().toLowerCase();
          if (!candidateNames.has(fkFieldName)) continue;

          if (
            isFieldAlreadyLinked(childTable.id, fkField.id) ||
            isPairAlreadyLinked(
              childTable.id,
              fkField.id,
              parentTable.id,
              pkField.id,
            )
          ) {
            continue;
          }

          const rel: DrawDBRelationship = {
            id: nanoid(),
            name: `fk_${childTable.name}_${fkField.name}_${parentTable.name}`,
            startTableId: childTable.id,
            startFieldId: fkField.id,
            endTableId: parentTable.id,
            endFieldId: pkField.id,
            cardinality: fkField.unique
              ? Cardinality.ONE_TO_ONE
              : Cardinality.MANY_TO_ONE,
            updateConstraint: Constraint.NONE,
            deleteConstraint: Constraint.NONE,
          };
          newRelationships.push(rel);
          current.push(rel);
        }
      }
    }
  }

  return newRelationships;
}
