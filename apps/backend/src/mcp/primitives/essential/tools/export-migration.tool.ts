import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { asCodecDiagram, exportMigration } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

const SQL_DIALECTS = [
  "postgresql",
  "mysql",
  "mariadb",
  "sqlite",
  "transactsql",
  "oraclesql",
] as const;

function parseSnapshot(value: unknown, label: string): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch (error) {
      throw new Error(
        `Invalid ${label} JSON snapshot: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new Error(`${label} must be a diagram object or JSON string`);
}

@Injectable()
export class ExportMigrationTool {
  private readonly logger = new Logger(ExportMigrationTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "export_migration",
    description:
      "Compare two diagram snapshots and generate forward (up) and rollback (down) SQL migration statements. Compares the provided 'from' baseline snapshot against 'to' (or the current active diagram when 'to' is omitted), ignoring canvas-only metadata (positions, colors, notes, areas).",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    parameters: z.object({
      from: z
        .union([z.string(), z.record(z.string(), z.unknown())])
        .describe(
          "Baseline ('before') diagram snapshot as an object or JSON string",
        ),
      to: z
        .union([z.string(), z.record(z.string(), z.unknown())])
        .optional()
        .describe(
          "Target ('after') diagram snapshot as an object or JSON string (defaults to the current diagram state)",
        ),
      database: z
        .enum(SQL_DIALECTS)
        .optional()
        .describe(
          "SQL dialect for generated DDL statements (defaults to the target diagram database)",
        ),
    }),
  })
  async exportMigration(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      const fromSnapshot = parseSnapshot(input.from, "from");
      const toSnapshot =
        input.to !== undefined
          ? parseSnapshot(input.to, "to")
          : this.diagramState.getState();

      const result = exportMigration(
        asCodecDiagram(fromSnapshot as any),
        asCodecDiagram(toSnapshot as any),
        input.database,
      );

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log(
        `Exported SQL migration (${result.database}, ${result.changeCount} diff entries)`,
      );

      return {
        success: true,
        message: `Generated ${result.database} migration with ${result.changeCount} diff entries`,
        ...result,
      };
    } catch (error) {
      this.logger.error("Failed to export migration", error);
      throw error;
    }
  }
}
