import type { Server } from "node:http";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { createPinoLogger, createLoggerService } from "./bootstrap";
import { parseCliArgs, displayStartupBanner } from "./cli";
import {
  getMcpAuthToken,
  isAuthorizedHeader,
  isOriginAllowed,
} from "./http/origin-policy";
import { runStdioBridge } from "./stdio-bridge";

/**
 * Guards WebSocket upgrades on `/remote-control` with the same rules as the
 * MCP HTTP endpoint: Origin allow-list, and `MCP_AUTH_TOKEN` when configured.
 *
 * Runs before the ORPC WebSocket server's own upgrade listener (prepended on
 * the HTTP server before `app.listen()`), so a rejected upgrade never reaches
 * the handshake.
 */
function guardWebSocketUpgrades(server: Server): void {
  server.prependListener("upgrade", (request, socket) => {
    const path = (request.url ?? "").split("?")[0] ?? "";
    if (!path.startsWith("/remote-control")) {
      return;
    }
    const token = getMcpAuthToken();
    const originOk = isOriginAllowed(request.headers.origin);
    const tokenOk =
      !token || isAuthorizedHeader(request.headers.authorization, token);
    if (originOk && tokenOk) {
      return;
    }
    const status = originOk ? "401 Unauthorized" : "403 Forbidden";
    socket.on("error", () => undefined);
    socket.write(
      `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
    socket.destroy();
  });
}

async function bootstrap() {
  const options = parseCliArgs();

  // Stdio mode: a stdio MCP server that relays to the HTTP backend. Nothing
  // may be written to stdout in this mode (it is the protocol channel).
  if (options.stdio) {
    await runStdioBridge({ url: options.url });
    return;
  }

  // Set environment variables from CLI options
  process.env.PORT = options.port.toString();
  process.env.HOST = options.host;

  // Create logger that writes to stdout (fd 1)
  const pinoLogger = createPinoLogger(1);
  const loggerService = createLoggerService(pinoLogger);

  // Create NestJS HTTP application; the ORPC WebSocket server (OrpcWsModule)
  // attaches itself to the underlying http.Server at OnApplicationBootstrap.
  const app = await NestFactory.create(AppModule, {
    logger: loggerService,
    bufferLogs: true,
  });

  // Required for OrpcWsService's BeforeApplicationShutdown hook — without it
  // dispose() never runs and GUI clients see a TCP RST instead of the clean
  // 4009 close frame on shutdown.
  app.enableShutdownHooks();

  // CORS follows the same allow-list as the Origin guard (ALLOWED_ORIGINS).
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => callback(null, isOriginAllowed(origin)),
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Mcp-Session-Id",
      "MCP-Protocol-Version",
      "Last-Event-ID",
    ],
    exposedHeaders: ["Mcp-Session-Id"],
  });

  // `/` is kept as an alias of the canonical `/mcp` endpoint.
  app.use((req: { url?: string }, _res: unknown, next: () => void) => {
    const url = req.url ?? "/";
    if (url === "/" || url.startsWith("/?")) {
      req.url = `/mcp${url.slice(1)}`;
    }
    next();
  });

  guardWebSocketUpgrades(app.getHttpServer() as Server);

  // Show startup information
  displayStartupBanner(options);
  await app.listen(options.port, options.host);
}

bootstrap().catch((err) => {
  console.error("Failed to start DrawDB MCP HTTP server:", err);
  process.exit(1);
});
