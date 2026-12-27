import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { getServerName, getServerVersion } from "./server-info";

export interface StdioBridgeOptions {
  /** HTTP backend MCP endpoint (e.g. `http://127.0.0.1:3000/mcp`). */
  url: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Stateless stdio bridge to the HTTP backend.
 *
 * Starts an MCP server on stdin/stdout and forwards `tools/list` and
 * `tools/call` to the backend's Streamable HTTP endpoint, so a stdio-only
 * MCP client shares the SAME diagram as HTTP clients and the GUI.
 *
 * STDOUT IS THE PROTOCOL CHANNEL: this module writes nothing to stdout except
 * through the stdio transport. Diagnostics go to stderr only.
 */
export async function runStdioBridge(
  options: StdioBridgeOptions,
): Promise<void> {
  const headers: Record<string, string> = {};
  const token = process.env.MCP_AUTH_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let transport: StreamableHTTPClientTransport;
  try {
    transport = new StreamableHTTPClientTransport(new URL(options.url), {
      requestInit: { headers },
    });
  } catch (error) {
    console.error(
      `drawdb-mcp --stdio: invalid backend URL "${options.url}": ${errorMessage(error)}`,
    );
    process.exit(1);
  }

  const client = new Client({
    name: "drawdb-mcp-stdio-bridge",
    version: getServerVersion(),
  });

  try {
    await client.connect(transport);
  } catch (error) {
    console.error(
      `drawdb-mcp --stdio: cannot reach HTTP backend at ${options.url}: ${errorMessage(error)}`,
    );
    process.exit(1);
  }

  const upstreamInfo = client.getServerVersion();
  const instructions = client.getInstructions();
  const server = new Server(
    {
      name: upstreamInfo?.name ?? getServerName(),
      version: upstreamInfo?.version ?? getServerVersion(),
    },
    {
      capabilities: { tools: {} },
      ...(instructions ? { instructions } : {}),
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () =>
    client.listTools(),
  );
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await client.callTool({
        name: request.params.name,
        arguments: request.params.arguments,
      });
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `drawdb-mcp stdio bridge: ${errorMessage(error)}`,
          },
        ],
      };
    }
  });

  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    await server.sendToolListChanged();
  });

  server.onclose = () => {
    void client.close().catch(() => undefined);
  };

  const stdio = new StdioServerTransport();
  await server.connect(stdio);

  const shutdown = async () => {
    await server.close().catch(() => undefined);
    await client.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
