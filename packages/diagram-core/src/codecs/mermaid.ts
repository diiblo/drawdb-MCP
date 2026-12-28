import { Cardinality, DB } from "../constants.js";
import { typeMeta } from "../data/datatypes.js";
import { foreignKeyList } from "./sql/shared.js";
import type { CodecDiagram } from "./types.js";

function mermaidCardinality(cardinality: string | undefined): string {
  switch (cardinality) {
    case Cardinality.ONE_TO_ONE:
    case "One to one":
      return "||--||";
    case Cardinality.MANY_TO_ONE:
    case "Many to one":
      return "}o--||";
    case Cardinality.ONE_TO_MANY:
    case "One to many":
      return "||--o{";
    default:
      return "--";
  }
}

/** Export a diagram as a Mermaid `erDiagram` string. */
export function exportMermaid(diagram: CodecDiagram): string {
  const database = diagram.database ?? DB.GENERIC;
  const tables = diagram.tables ?? [];
  const relationships = foreignKeyList(diagram);

  const entities = tables
    .map((table) => {
      const fields = table.fields
        .map((field) => {
          const meta = typeMeta(database, field.type);
          const sized =
            (meta.isSized || meta.hasPrecision) &&
            field.size !== undefined &&
            field.size !== ""
              ? `(${field.size})`
              : "";
          return `\t\t${field.type}${sized} ${field.name}`;
        })
        .join("\n");
      return `\t${table.name} {\n${fields}\n\t}`;
    })
    .join("\n\n");

  const relLines = relationships
    .map((r) => {
      const startTable = tables.find((t) => t.id === r.startTableId);
      const endTable = tables.find((t) => t.id === r.endTableId);
      if (!startTable || !endTable) return null;
      return `\t${startTable.name} ${mermaidCardinality(r.cardinality)} ${endTable.name} : references`;
    })
    .filter((line): line is string => line !== null)
    .join("\n");

  return `erDiagram\n${relLines ? `${relLines}\n\n` : ""}${entities}`;
}
