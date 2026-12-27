import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class GetViewsTool {
  private readonly logger = new Logger(GetViewsTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "get_views",
    description:
      "List the SQL views of the diagram. Each view names a base table, selected columns, joins and filter conditions; export_sql renders them after the tables.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({}),
  })
  async getViews(_input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      const diagram = this.diagramState.getState();
      const views = diagram.views ?? [];

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Retrieved ${views.length} views`);

      return {
        success: true,
        viewCount: views.length,
        views,
      };
    } catch (error) {
      this.logger.error("Failed to get views", error);
      throw error;
    }
  }
}
