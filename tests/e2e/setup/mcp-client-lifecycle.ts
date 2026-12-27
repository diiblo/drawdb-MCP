import { closeMcpClient } from "../helpers/mcp";

/**
 * Close the worker's shared MCP client when a spec file is done with it.
 * Runs inside the worker (setupFilesAfterEnv), in the same module registry as
 * the spec; globalTeardown runs in a different process and cannot see it.
 */
afterAll(async () => {
  await closeMcpClient();
});
