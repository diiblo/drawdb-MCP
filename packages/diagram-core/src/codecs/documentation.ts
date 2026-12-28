import {
  DB,
  databaseDisplayNames,
  supportsTypes,
  type DatabaseId,
} from "../constants.js";
import { typeMeta } from "../data/datatypes.js";
import { exportMermaid } from "./mermaid.js";
import { foreignKeyList } from "./sql/shared.js";
import { buildViewSQL, resolveViewColumns } from "./sql/views.js";
import type { CodecDiagram, CodecRelationship } from "./types.js";

function formatMarkdownTable(headers: string[], rows: string[][]): string {
  const allRows = [headers, ...rows];
  const colWidths = headers.map((_, colIndex) =>
    Math.max(...allRows.map((row) => (row[colIndex] ?? "").length)),
  );
  const pad = (cell: string | undefined, width: number) =>
    (cell ?? "").padEnd(width);
  const separator = colWidths.map((w) => "-".repeat(w)).join(" | ");
  const headerRow = headers.map((h, i) => pad(h, colWidths[i]!)).join(" | ");
  const dataRows = rows
    .map(
      (row) =>
        `| ${row.map((cell, i) => pad(cell, colWidths[i]!)).join(" | ")} |`,
    )
    .join("\n");

  return `| ${headerRow} |\n| ${separator} |\n${dataRows}`;
}

function relationshipPairs(rel: CodecRelationship) {
  const composite = (
    rel as CodecRelationship & {
      fields?: Array<{ startFieldId: string; endFieldId: string }>;
    }
  ).fields;
  if (Array.isArray(composite) && composite.length > 0) return composite;
  return [{ startFieldId: rel.startFieldId, endFieldId: rel.endFieldId }];
}

/** Export a diagram as Markdown documentation including Mermaid diagram. */
export function exportDocumentation(
  diagram: CodecDiagram,
  options: { title?: string } = {},
): string {
  const database = diagram.database ?? DB.GENERIC;
  const title = options.title?.trim() || "Untitled diagram";
  const tables = diagram.tables ?? [];
  const relationships = foreignKeyList(diagram);
  const types = diagram.types ?? [];
  const views = diagram.views ?? [];
  const hasTypes = supportsTypes(database);
  const dbName =
    databaseDisplayNames[database as DatabaseId] ??
    databaseDisplayNames[DB.GENERIC];

  const summary = tables
    .map((table) => `\t- [${table.name}](#${table.name.toLowerCase()})`)
    .join("\n");

  const entities = tables
    .map((table) => {
      let enums = "";
      const fieldRows = table.fields.map((field) => {
        const meta = typeMeta(database, field.type);
        const fieldType =
          field.type +
          ((meta.isSized || meta.hasPrecision) &&
          field.size !== undefined &&
          field.size !== ""
            ? `(${field.size})`
            : "");

        if (
          field.type === "ENUM" &&
          Array.isArray(field.values) &&
          field.values.length > 0
        ) {
          enums += `##### ${field.name}\n\n${field.values.map((v) => `- ${v}`).join("\n")}\n`;
        }

        const settings =
          `${field.primary ? "🔑 PK, " : ""}` +
          `${field.notNull ? "not null" : "null"}` +
          `${field.unique ? ", unique" : ""}` +
          `${field.increment ? ", autoincrement" : ""}` +
          `${field.default !== undefined && field.default !== "" ? `, default: ${field.default}` : ""}`;

        const references = relationships
          .filter(
            (r) =>
              r.startTableId === table.id &&
              relationshipPairs(r).some((p) => p.startFieldId === field.id),
          )
          .map((rel) => rel.name)
          .join(", ");

        return [
          `**${field.name}**`,
          fieldType,
          settings,
          references,
          field.comment ?? "",
        ];
      });

      const fieldsTable = formatMarkdownTable(
        ["Name", "Type", "Settings", "References", "Note"],
        fieldRows,
      );

      let indexesSection = "";
      if ((table.indices ?? []).length > 0) {
        const indexRows = table.indices.map((index) => [
          index.name,
          index.unique ? "✅" : "",
          index.fields.join(", "),
        ]);
        indexesSection =
          "\n#### Indexes\n" +
          formatMarkdownTable(["Name", "Unique", "Columns"], indexRows);
      }

      let uniqueConstraintsSection = "";
      if ((table.uniqueConstraints ?? []).length > 0) {
        const ucRows = (table.uniqueConstraints ?? []).map((uc) => [
          uc.name,
          uc.fields.join(", "),
        ]);
        uniqueConstraintsSection =
          "\n#### Unique constraints\n" +
          formatMarkdownTable(["Name", "Columns"], ucRows);
      }

      return (
        `### ${table.name}\n${table.comment ? table.comment : ""}\n` +
        `${fieldsTable} \n${enums.length > 0 ? "\n#### Enums\n" + enums : ""}\n` +
        indexesSection +
        uniqueConstraintsSection
      );
    })
    .join("\n");

  const relLines = relationships
    .map((r) => {
      const startTable = tables.find((t) => t.id === r.startTableId);
      const endTable = tables.find((t) => t.id === r.endTableId);
      if (!startTable || !endTable) return null;
      return `- **${startTable.name} to ${endTable.name}**: ${r.cardinality ?? ""}\n`;
    })
    .filter((line): line is string => line !== null)
    .join("");

  const typesSection =
    hasTypes && types.length > 0
      ? types
          .map((type) =>
            formatMarkdownTable(
              ["Name", "Columns", "Note"],
              [
                [
                  type.name,
                  type.fields.map((f) => f.name).join(", "),
                  type.comment ?? "",
                ],
              ],
            ),
          )
          .join("\n")
      : "";

  const viewsSection = views.length
    ? views
        .map((view) => {
          const columns = resolveViewColumns(view, tables);
          const columnsTable = columns.length
            ? formatMarkdownTable(
                ["Name", "Type", "Source"],
                columns.map((c) => [c.name, c.type ?? "", c.source ?? ""]),
              )
            : "";
          const sql = buildViewSQL(view, tables, database);
          return (
            `### ${view.name}${view.materialized ? " (materialized)" : ""}\n\n` +
            `${view.comment ? `${view.comment}\n\n` : ""}` +
            `${columnsTable}${columnsTable ? "\n" : ""}` +
            `${sql ? `\`\`\`sql\n${sql}\n\`\`\`\n` : ""}`
          );
        })
        .join("\n")
    : "";

  return (
    `# ${title} documentation\n## Summary\n\n- [Introduction](#introduction)\n- [Database Type](#database-type)\n` +
    `- [Table Structure](#table-structure)\n${summary}\n- [Relationships](#relationships)\n${views.length > 0 ? `- [Views](#views)\n` : ""}- [Database Diagram](#database-diagram)\n\n` +
    `## Introduction\n\n## Database type\n\n- **Database system:** ` +
    `${dbName}\n## Table structure\n\n${entities}` +
    `\n## Relationships\n\n${relLines}\n` +
    `${hasTypes && types.length > 0 ? `## Types\n\n${typesSection}\n\n` : ""}` +
    `${views.length > 0 ? `## Views\n\n${viewsSection}\n` : ""}` +
    `## Database Diagram\n\n\`\`\`mermaid\n${exportMermaid(diagram)}\n\`\`\``
  );
}
