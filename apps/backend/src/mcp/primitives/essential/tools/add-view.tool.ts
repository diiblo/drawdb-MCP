import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";
import {
  viewColumnSchema,
  viewConditionSchema,
  viewJoinSchema,
} from "./view-params";

@Injectable()
export class AddViewTool {
  private readonly logger = new Logger(AddViewTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "add_view",
    description:
      "Add a SQL view to the diagram. A view selects columns from a base table, optionally joins other tables and filters rows; export_sql renders it as CREATE VIEW.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
    parameters: z.object({
      name: z.string().describe("View name"),
      baseTableId: z
        .string()
        .nullable()
        .optional()
        .describe("Id of the base table (required for the view to render SQL)"),
      columns: z
        .array(viewColumnSchema)
        .optional()
        .describe("Columns to select (optional, defaults to SELECT *)"),
      joins: z
        .array(viewJoinSchema)
        .optional()
        .describe("Joins on additional tables (optional)"),
      conditions: z
        .array(viewConditionSchema)
        .optional()
        .describe("WHERE conditions (optional)"),
      comment: z.string().optional().describe("View comment (optional)"),
      materialized: z
        .boolean()
        .optional()
        .describe("Create a materialized view (optional, defaults to false)"),
      color: z.string().optional().describe("View color (optional)"),
      x: z
        .number()
        .optional()
        .describe("X coordinate on canvas (optional, defaults to 0)"),
      y: z
        .number()
        .optional()
        .describe("Y coordinate on canvas (optional, defaults to 0)"),
      width: z.number().optional().describe("View width in pixels (optional)"),
    }),
  })
  async addView(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      // Two-phase add, like add_table: the core mints the view id (nanoid).
      const createdView = await this.diagramState.apply({
        type: "addView",
        data: null,
        addToHistory: true,
      });

      await context.reportProgress({ progress: 40, total: 100 });

      const updates: Record<string, unknown> = { name: input.name };
      if (input.baseTableId !== undefined)
        updates.baseTableId = input.baseTableId;
      if (input.columns !== undefined) updates.columns = input.columns;
      if (input.joins !== undefined) updates.joins = input.joins;
      if (input.conditions !== undefined) updates.conditions = input.conditions;
      if (input.comment !== undefined) updates.comment = input.comment;
      if (input.materialized !== undefined)
        updates.materialized = input.materialized;
      if (input.color !== undefined) updates.color = input.color;
      if (input.x !== undefined) updates.x = input.x;
      if (input.y !== undefined) updates.y = input.y;
      if (input.width !== undefined) updates.width = input.width;

      await this.diagramState.apply({
        type: "updateView",
        id: createdView.id,
        updates,
      });

      const finalView =
        this.diagramState
          .getState()
          .views.find((view) => view.id === createdView.id) ?? createdView;
      await this.drawdbClient.push("addView", {
        data: finalView,
        addToHistory: true,
      });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`View "${input.name}" added successfully`);

      return {
        success: true,
        message: `View "${input.name}" added successfully`,
        viewId: finalView.id,
      };
    } catch (error) {
      this.logger.error("Failed to add view", error);
      throw error;
    }
  }
}
