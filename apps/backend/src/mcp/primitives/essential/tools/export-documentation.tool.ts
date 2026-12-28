import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { asCodecDiagram, exportDocumentation } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ExportDocumentationTool {
  private readonly logger = new Logger(ExportDocumentationTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "export_documentation",
    description:
      "Generate Markdown documentation for the current diagram, including a summary table of contents, an embedded Mermaid erDiagram, detailed table/field/index/relationship tables, custom types, and views.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({
      title: z
        .string()
        .optional()
        .describe("Document heading title (defaults to 'Untitled diagram')"),
    }),
  })
  async exportDocumentation(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      const state = this.diagramState.getState();
      const title = input.title?.trim() || "Untitled diagram";
      const markdown = exportDocumentation(asCodecDiagram(state), { title });

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log(`Exported Markdown documentation ("${title}")`);

      return {
        success: true,
        message: "Documentation exported successfully",
        markdown,
        database: state.database,
        title,
      };
    } catch (error) {
      this.logger.error("Failed to export documentation", error);
      throw error;
    }
  }
}
