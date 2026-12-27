/**
 * Server identity shared by the MCP module, the health endpoint and the CLI.
 *
 * Both values are read from the environment on demand (not once at import)
 * because `ConfigModule` loads `.env` files after this module is imported.
 */
export function getServerName(): string {
  return process.env.MCP_SERVER_NAME || "drawdb-mcp-server";
}

export function getServerVersion(): string {
  return process.env.MCP_SERVER_VERSION || "0.1.0";
}
