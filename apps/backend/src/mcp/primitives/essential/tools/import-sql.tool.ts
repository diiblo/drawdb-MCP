import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import {
  DB,
  fromSchemaQuery,
  importSQL,
  supportsEnums,
  supportsTypes,
  type DrawDBDiagramImport,
  type ImportedTable,
  type SchemaQueryTable,
} from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";
import {
  describeDroppedRelationships,
  describeResolvedAway,
} from "./import-warnings";

const SQL_DIALECTS = [
  "postgresql",
  "mysql",
  "mariadb",
  "sqlite",
  "transactsql",
  "oraclesql",
] as const;

@Injectable()
export class ImportSQLTool {
  private readonly logger = new Logger(ImportSQLTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "import_sql",
    description:
      "Import a database schema from SQL DDL statements or from a database schema introspection query JSON output. Parses CREATE TABLE, columns, constraints, indexes, foreign key relationships, enums, and composite types, and reports any parser or dialect warnings.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    },
    parameters: z.object({
      sql: z
        .string()
        .optional()
        .describe(
          "SQL DDL script containing CREATE TABLE / CREATE TYPE statements",
        ),
      schemaQueryResult: z
        .string()
        .optional()
        .describe(
          "JSON string output from running a DrawDB schema introspection query against a live database",
        ),
      sourceDatabase: z
        .enum(SQL_DIALECTS)
        .optional()
        .describe(
          "SQL dialect of the input (postgresql, mysql, mariadb, sqlite, transactsql, oraclesql). Defaults to the current diagram dialect if it is not 'generic'.",
        ),
      clearCurrent: z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Clear current diagram before importing (default: true). When false, new entities are appended to the existing diagram.",
        ),
    }),
  })
  async importSQL(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      const hasSql =
        typeof input.sql === "string" && input.sql.trim().length > 0;
      const hasSchemaQuery =
        typeof input.schemaQueryResult === "string" &&
        input.schemaQueryResult.trim().length > 0;

      if (!hasSql && !hasSchemaQuery) {
        throw new Error(
          "Either 'sql' or 'schemaQueryResult' must be provided as a non-empty string",
        );
      }
      if (hasSql && hasSchemaQuery) {
        throw new Error("Pass either 'sql' or 'schemaQueryResult', not both");
      }

      const currentState = this.diagramState.getState();
      const clearCurrent = input.clearCurrent ?? true;
      const effectiveSourceDb =
        input.sourceDatabase ??
        (currentState.database !== DB.GENERIC
          ? currentState.database
          : undefined);

      if (!effectiveSourceDb) {
        throw new Error(
          "sourceDatabase is required when importing into a 'generic' diagram (choose one of: postgresql, mysql, mariadb, sqlite, transactsql, oraclesql)",
        );
      }

      const targetDiagramDb = clearCurrent
        ? effectiveSourceDb
        : currentState.database === DB.GENERIC
          ? effectiveSourceDb
          : currentState.database;

      await context.reportProgress({ progress: 35, total: 100 });

      const parsed = hasSql
        ? importSQL(input.sql, {
            targetDatabase: effectiveSourceDb,
            diagramDatabase: targetDiagramDb,
            existingTables: clearCurrent
              ? []
              : (currentState.tables as unknown as ImportedTable[]),
          })
        : fromSchemaQuery(
            input.schemaQueryResult,
            effectiveSourceDb,
            clearCurrent
              ? null
              : {
                  tables: currentState.tables as unknown as SchemaQueryTable[],
                  enums: currentState.enums,
                },
          );

      const { warnings: parseWarnings, ...parsedRest } = parsed;
      const parsedDiagram = parsedRest as unknown as DrawDBDiagramImport;

      let diagramToApply: DrawDBDiagramImport;
      if (clearCurrent) {
        diagramToApply = {
          ...parsedDiagram,
          database: targetDiagramDb,
        };
      } else {
        const maxY = currentState.tables.reduce(
          (max, t) => Math.max(max, (t.y ?? 0) + 320),
          0,
        );
        const offsetTables = (parsedDiagram.tables ?? []).map((t) => ({
          ...t,
          y:
            (typeof t.y === "number" ? t.y : 0) +
            (currentState.tables.length > 0 ? maxY : 0),
        }));
        diagramToApply = {
          database: targetDiagramDb,
          tables: [...currentState.tables, ...offsetTables],
          relationships: [
            ...currentState.relationships,
            ...(parsedDiagram.relationships ?? []),
          ],
          enums: supportsEnums(targetDiagramDb)
            ? [...currentState.enums, ...(parsedDiagram.enums ?? [])]
            : undefined,
          types: supportsTypes(targetDiagramDb)
            ? [...currentState.types, ...(parsedDiagram.types ?? [])]
            : undefined,
        };
      }

      const { result } = await this.diagramState.applyWithMeta({
        type: "importDiagram",
        diagram: diagramToApply,
        clearCurrent,
      });
      const state = this.diagramState.getState();

      await this.drawdbClient.push("importDiagram", {
        diagram: state,
        clearCurrent: true,
      });

      await context.reportProgress({ progress: 100, total: 100 });
      this.logger.log(
        `SQL imported (${effectiveSourceDb} -> ${state.database}): ${state.tables.length} tables`,
      );

      const warnings = [
        ...parseWarnings,
        ...describeDroppedRelationships(result.droppedRelationships),
        ...describeResolvedAway(
          "enum",
          parsedDiagram.enums,
          state.enums,
          state.database,
          "Switch the diagram to postgresql (set_database) and import again to keep them.",
        ),
        ...describeResolvedAway(
          "type",
          parsedDiagram.types,
          state.types,
          state.database,
          "Switch the diagram to postgresql (set_database) and import again to keep them.",
        ),
      ];

      return {
        success: true,
        message: "SQL imported successfully",
        database: state.database,
        imported: {
          tableCount: state.tables.length,
          relationshipCount: state.relationships.length,
          enumCount: state.enums.length,
          typeCount: state.types.length,
        },
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    } catch (error) {
      this.logger.error("Failed to import SQL", error);
      throw error;
    }
  }
}
