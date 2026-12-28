import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { validateDiagram } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ValidateDiagramTool {
  private readonly logger = new Logger(ValidateDiagramTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "validate_diagram",
    description:
      "Validate the current diagram for structural and semantic issues (missing primary keys, duplicate table/field/index/enum/type/view/relationship names, empty names or types, invalid default values, incomplete enum values, invalid custom views, and circular foreign key dependencies).",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({}),
  })
  async validateDiagram(_input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      const state = this.diagramState.getState();
      const { valid, issues } = validateDiagram(state);

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log(
        `Validated diagram: valid=${valid}, issues=${issues.length}`,
      );

      return {
        success: true,
        message: valid
          ? "Diagram validation passed with no issues"
          : `Found ${issues.length} issue(s) in diagram`,
        valid,
        issueCount: issues.length,
        issues,
      };
    } catch (error) {
      this.logger.error("Failed to validate diagram", error);
      throw error;
    }
  }
}
