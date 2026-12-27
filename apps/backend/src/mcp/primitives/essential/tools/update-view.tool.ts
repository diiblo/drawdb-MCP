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
export class UpdateViewTool {
  private readonly logger = new Logger(UpdateViewTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "update_view",
    description:
      "Update an existing SQL view: name, base table, selected columns, joins, conditions, comment, materialized flag, color, position or width.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({
      viewId: z.string().describe("Id of the view to update"),
      name: z.string().optional().describe("New view name"),
      baseTableId: z
        .string()
        .nullable()
        .optional()
        .describe("New base table id (null clears it)"),
      columns: z
        .array(viewColumnSchema)
        .optional()
        .describe("New selected columns"),
      joins: z.array(viewJoinSchema).optional().describe("New joins"),
      conditions: z
        .array(viewConditionSchema)
        .optional()
        .describe("New WHERE conditions"),
      comment: z.string().optional().describe("New view comment"),
      materialized: z.boolean().optional().describe("Materialized view flag"),
      color: z.string().optional().describe("New view color"),
      x: z.number().optional().describe("New X coordinate on canvas"),
      y: z.number().optional().describe("New Y coordinate on canvas"),
      width: z.number().optional().describe("New view width in pixels"),
    }),
  })
  async updateView(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      const updates: Record<string, unknown> = {};
      if (input.name !== undefined) updates.name = input.name;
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
        id: input.viewId,
        updates,
      });
      await this.drawdbClient.push("updateView", {
        id: input.viewId,
        updates,
      });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`View ${input.viewId} updated successfully`);

      return {
        success: true,
        message: `View ${input.viewId} updated successfully`,
        viewId: input.viewId,
        updates,
      };
    } catch (error) {
      this.logger.error("Failed to update view", error);
      throw error;
    }
  }
}
