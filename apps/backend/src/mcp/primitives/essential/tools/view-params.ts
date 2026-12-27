import { z } from "zod";

/**
 * Shared zod parameter fragments for the view tools.
 *
 * They mirror `viewSchema` / `viewUpdatesSchema` in `@drawdb-mcp/diagram-core`
 * so the tool inputs document the exact fields the core accepts.
 */
export const viewJoinSchema = z.object({
  type: z
    .string()
    .describe(
      "Join type prefixed to JOIN in the generated SQL (e.g. INNER, LEFT, RIGHT, FULL)",
    ),
  tableId: z.string().nullable().optional().describe("Id of the joined table"),
  on: z
    .object({
      leftTableId: z.string().describe("Left table id of the join condition"),
      leftFieldId: z.string().describe("Left field id of the join condition"),
      rightFieldId: z.string().describe("Right field id of the join condition"),
    })
    .nullable()
    .optional()
    .describe("Join condition: leftTable.leftField = tableId.rightField"),
});

export const viewColumnSchema = z.object({
  tableId: z
    .string()
    .nullable()
    .optional()
    .describe("Table id the column comes from"),
  fieldId: z
    .string()
    .nullable()
    .optional()
    .describe("Field id the column selects"),
  alias: z.string().optional().describe("Optional output alias (AS alias)"),
});

export const viewConditionSchema = z.object({
  connector: z
    .string()
    .optional()
    .describe("Connector before this condition (AND / OR)"),
  tableId: z
    .string()
    .nullable()
    .optional()
    .describe("Table id of the filtered field"),
  fieldId: z
    .string()
    .nullable()
    .optional()
    .describe("Field id of the filtered field"),
  operator: z
    .string()
    .optional()
    .describe("Comparison operator (e.g. =, !=, >, LIKE, IN, IS NULL)"),
  value: z
    .union([z.string(), z.number()])
    .optional()
    .describe("Comparison value"),
});
