import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { asCodecDiagram, exportMermaid } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ExportMermaidTool {
  private readonly logger = new Logger(ExportMermaidTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "export_mermaid",
    description:
      "Export the current diagram as a Mermaid erDiagram text definition, including tables, typed fields, and entity relationships.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({}),
  })
  async exportMermaid(_input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      const state = this.diagramState.getState();
      const mermaid = exportMermaid(asCodecDiagram(state));

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log("Exported diagram as Mermaid erDiagram");

      return {
        success: true,
        message: "Mermaid diagram exported successfully",
        mermaid,
        database: state.database,
        tableCount: state.tables.length,
        relationshipCount: state.relationships.length,
      };
    } catch (error) {
      this.logger.error("Failed to export Mermaid diagram", error);
      throw error;
    }
  }
}
