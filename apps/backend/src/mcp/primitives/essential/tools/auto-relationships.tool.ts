import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { findAutoFKRelationships } from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class AutoRelationshipsTool {
  private readonly logger = new Logger(AutoRelationshipsTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "auto_relationships",
    description:
      "Automatically detect and add missing foreign key relationships by matching column naming conventions (such as `<table_name>_id` or `<singular_table>_<pk>`) against parent tables' primary keys.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({}),
  })
  async autoRelationships(_input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 20, total: 100 });

      const state = this.diagramState.getState();
      const added = findAutoFKRelationships(state.tables, state.relationships);

      await context.reportProgress({ progress: 60, total: 100 });

      for (const rel of added) {
        await this.diagramState.apply({
          type: "addRelationship",
          data: rel,
          addToHistory: true,
        });
        await this.drawdbClient.push("addRelationship", {
          data: rel,
          addToHistory: true,
        });
      }

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log(`Added ${added.length} auto-detected relationship(s)`);

      return {
        success: true,
        message:
          added.length > 0
            ? `Added ${added.length} relationship(s)`
            : "No missing foreign key relationships detected",
        addedCount: added.length,
        relationships: added.map((r) => ({
          id: r.id,
          name: r.name,
          startTableId: r.startTableId,
          startFieldId: r.startFieldId,
          endTableId: r.endTableId,
          endFieldId: r.endFieldId,
        })),
      };
    } catch (error) {
      this.logger.error("Failed to auto-detect relationships", error);
      throw error;
    }
  }
}
