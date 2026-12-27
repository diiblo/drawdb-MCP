import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class SetSqlHeaderTool {
  private readonly logger = new Logger(SetSqlHeaderTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "set_sql_header",
    description:
      "Set the SQL header of the diagram: a script block (comments, session settings, transaction wrappers) prepended to every export_sql output. Pass an empty string to clear it.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({
      sqlHeader: z.string().describe("SQL header text; empty string clears it"),
    }),
  })
  async setSqlHeader(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      await this.diagramState.apply({
        type: "setSqlHeader",
        sqlHeader: input.sqlHeader,
      });
      await this.drawdbClient.push("setSqlHeader", {
        sqlHeader: input.sqlHeader,
      });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("SQL header updated successfully");

      return {
        success: true,
        message: "SQL header updated successfully",
        sqlHeader: input.sqlHeader,
      };
    } catch (error) {
      this.logger.error("Failed to set SQL header", error);
      throw error;
    }
  }
}
