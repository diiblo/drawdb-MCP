import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { autoArrange } from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class AutoLayoutTool {
  private readonly logger = new Logger(AutoLayoutTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "auto_layout",
    description:
      "Automatically arrange unlocked tables on the canvas using directed graph layout based on foreign key relationships and estimated table dimensions, minimizing overlaps and edge crossings.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({
      showComments: z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Account for table and field comment heights when spacing nodes (default: true)",
        ),
    }),
  })
  async autoLayout(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 15, total: 100 });

      const state = this.diagramState.getState();
      if (state.tables.length === 0) {
        await context.reportProgress({ progress: 100, total: 100 });
        return {
          success: true,
          message: "No tables to arrange",
          updatedCount: 0,
          positions: [],
        };
      }

      const positions = autoArrange(state.tables, state.relationships, {
        showComments: input.showComments ?? true,
      });
      const tableById = new Map(state.tables.map((t) => [t.id, t]));
      let updatedCount = 0;

      await context.reportProgress({ progress: 50, total: 100 });

      for (const pos of positions) {
        const table = tableById.get(pos.id);
        if (!table || table.locked) continue;
        if (table.x === pos.x && table.y === pos.y) continue;
        const updates = { x: pos.x, y: pos.y };
        await this.diagramState.apply({
          type: "updateTable",
          id: pos.id,
          updates,
        });
        await this.drawdbClient.push("updateTable", {
          id: pos.id,
          updates,
        });
        updatedCount++;
      }

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log(`Auto-arranged ${updatedCount} table(s)`);

      return {
        success: true,
        message: `Arranged ${updatedCount} table(s)`,
        updatedCount,
        positions,
      };
    } catch (error) {
      this.logger.error("Failed to auto-layout diagram", error);
      throw error;
    }
  }
}
