import { Command } from "commander";
import { readFileSync } from "fs";
import { join } from "path";

export interface CliOptions {
  port: number;
  host: string;
  http: boolean;
  stdio: boolean;
  url: string;
}

function getPackageJson() {
  try {
    return JSON.parse(
      readFileSync(join(__dirname, "../package.json"), "utf-8"),
    );
  } catch {
    return { version: "0.1.0", name: "drawdb-mcp-server" };
  }
}

function getVersion(): string {
  return getPackageJson().version;
}

export function parseCliArgs(argv: string[] = process.argv): CliOptions {
  const program = new Command();

  program
    .name("drawdb-mcp")
    .description(
      "DrawDB MCP server — Streamable HTTP MCP endpoint and remote-control backend",
    )
    .version(getVersion())
    .option("-p, --port <number>", "Port to listen on", "3000")
    .option("-h, --host <address>", "Host to bind to", "127.0.0.1")
    .option("--http", "Serve MCP over Streamable HTTP (default mode)")
    .option(
      "--stdio",
      "Run as a stdio MCP server that relays to the HTTP backend",
    )
    .option(
      "--url <url>",
      "HTTP backend MCP endpoint used by --stdio (default: DRAWDB_MCP_URL or http://127.0.0.1:3000/mcp)",
    )
    .addHelpText(
      "after",
      `
Examples:
  $ drawdb-mcp --http                            # defaults: 127.0.0.1:3000
  $ drawdb-mcp --http --port 8080                # custom port
  $ drawdb-mcp --http --host 0.0.0.0 --port 3000 # listen on all interfaces
  $ drawdb-mcp --stdio                           # relay stdio to http://127.0.0.1:3000/mcp
  $ drawdb-mcp --stdio --url http://127.0.0.1:3000/mcp

Environment Variables:
  MCP_SERVER_NAME     Override server name (default: drawdb-mcp-server)
  MCP_SERVER_VERSION  Override server version
  ALLOWED_ORIGINS     Comma-separated origin patterns allowed for CORS/Origin checks
                      (default: http://localhost:*,http://127.0.0.1:*,https://localhost:*,https://127.0.0.1:*)
  MCP_AUTH_TOKEN      Optional bearer token required on /mcp and /remote-control
                      (used for the backend call in --stdio mode too)
  DRAWDB_MCP_URL      Default backend URL for --stdio (default: http://127.0.0.1:3000/mcp)
  LOG_LEVEL           Pino log level (default: info)

Endpoints (HTTP mode):
  MCP (Streamable HTTP): /mcp   (alias: /)
  Health:                GET /health
  GUI WebSocket:         ws://<host>:<port>/remote-control

In --stdio mode stdout carries only MCP protocol messages; logs go to stderr.
`,
    )
    .parse(argv);

  const options = program.opts();

  return {
    port: parseInt(options.port, 10),
    host: options.host,
    http: Boolean(options.http),
    stdio: Boolean(options.stdio),
    url:
      options.url || process.env.DRAWDB_MCP_URL || "http://127.0.0.1:3000/mcp",
  };
}

export function displayStartupBanner(options: CliOptions): void {
  const base = `http://${options.host}:${options.port}`;
  const lines = [
    "",
    "DrawDB MCP Server started",
    "",
    `  HTTP server listening on ${base}`,
    `  MCP endpoint: ${base}/mcp`,
    `  Health endpoint: ${base}/health`,
    `  WebSocket endpoint: ws://${options.host}:${options.port}/remote-control`,
    "",
    "  Configure the DrawDB frontend with:",
    "    VITE_REMOTE_CONTROL_ENABLED=true",
    `    VITE_REMOTE_CONTROL_WS=ws://${options.host}:${options.port}/remote-control`,
    "",
    "  Press Ctrl+C to stop the server",
    "",
  ];
  console.log(lines.join("\n"));
}
