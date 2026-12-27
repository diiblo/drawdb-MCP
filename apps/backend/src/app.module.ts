import { Module, Logger } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { McpModule, McpTransportType } from "@rekog/mcp-nest";
import { OrpcWsModule, fromNestShape } from "@orpc-ws/server-nestjs";
import type { OrpcWsModuleOptions } from "@orpc-ws/server-nestjs";
import { clientContract } from "@drawdb-mcp/remote-control-contract";
import type { ClientContract } from "@drawdb-mcp/remote-control-contract";
import { McpPrimitivesDrawDBModule } from "./mcp/primitives/essential";
import { DrawDBModule } from "./drawdb";
import { DiagramStateModule, DiagramStateService } from "./diagram-state";
import {
  createProcedureErrorLogger,
  createServerRouter,
} from "./remote-control";
import type { ServerRouter } from "./remote-control";
import { HealthController } from "./http/health.controller";
import { OriginValidationGuard } from "./http/guards/origin-validation.guard";
import { getServerName, getServerVersion } from "./server-info";

/** MCP endpoint advertised to clients. `/` is rewritten to `/mcp` in main-http. */
export const MCP_ENDPOINT = "/mcp";

const serverName = getServerName();

const orpcWsLogger = new Logger("OrpcWs");

/**
 * Instructions the MCP server sends on `initialize`.
 *
 * Describe the domain, not any one MCP client: the tools are the same for
 * every agent or provider.
 */
const MCP_INSTRUCTIONS = [
  "DrawDB MCP server. The backend owns one authoritative diagram (database, tables, relationships, areas, notes, enums, types, views, sqlHeader).",
  "Call get_diagram for an overview and get_table for a table's fields. Write tools apply their change to the backend state first, then mirror it to a connected DrawDB GUI; no GUI is required.",
  "Entity ids are strings (tables, fields, relationships, enums, types, views); area and note ids are their array index. Views are SQL views built on a base table with joins and conditions. sqlHeader is a SQL script header prepended to exports.",
  "Import and export tools round-trip the full state; export_sql renders DDL for the diagram's database dialect.",
].join(" ");

/**
 * Root module for the HTTP (Streamable HTTP) transport with the ORPC
 * WebSocket remote-control server.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: [".env.local", ".env"],
    }),

    McpModule.forRoot({
      name: serverName,
      version: getServerVersion(),
      instructions: MCP_INSTRUCTIONS,
      transport: McpTransportType.STREAMABLE_HTTP,
      mcpEndpoint: MCP_ENDPOINT,
      guards: [OriginValidationGuard],
    }),

    // ORPC WebSocket server for the GUI remote-control connection.
    //
    // - `mode: "authless"`: every upgrade accepted; the single-global-
    //   connection default means a new GUI kicks the previous one
    //   (close code 4005) — the "one GUI at a time" model.
    // - `router`: the client->server half of the protocol (submitOp /
    //   openDiagram / pullDiagram), bound to `DiagramStateService`.
    // - `clientContract`: the server->client half — procedures the GUI
    //   hosts and the backend calls through `conn.client`.
    // - `path: "/remote-control"`: MUST stay — nginx proxies this path in
    //   the Docker image.
    // `forRootAsync` is used because the router needs the DI instance.
    // `OrpcWsModuleOptions` is annotated so `router` stays checked against
    // `serverContract` and the optional `clientContract` stays explicit.
    OrpcWsModule.forRootAsync({
      imports: [DiagramStateModule],
      inject: [DiagramStateService],
      useFactory: (
        diagramState: DiagramStateService,
      ): OrpcWsModuleOptions<unknown, ServerRouter, ClientContract> => ({
        mode: "authless",
        router: createServerRouter(diagramState),
        clientContract,
        connection: { path: "/remote-control" },
        logger: fromNestShape(orpcWsLogger),
        // Central error logging for every server-hosted procedure. Must be
        // `interceptors`, not `rootInterceptors` (see error-logging.ts).
        interceptors: [createProcedureErrorLogger(orpcWsLogger)],
      }),
    }),

    DrawDBModule,

    // Backend-owned diagram state (in-memory store + serialised single-writer
    // service) — the source of truth. Same singleton as the imports above.
    DiagramStateModule,

    McpPrimitivesDrawDBModule.forRoot(serverName),
  ],
  controllers: [HealthController],
})
export class AppModule {}
