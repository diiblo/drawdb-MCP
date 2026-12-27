import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/**
 * Ceiling for a single MCP request.
 *
 * Higher than the backend's 30s push timeout on purpose: a tool whose GUI push
 * stalls must still return its (successful) result instead of turning into a
 * client-side timeout.
 */
const REQUEST_TIMEOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = 30_000;
const CLIENT_INFO = { name: "drawdb-mcp-e2e", version: "1.0.0" };

interface McpSession {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

/**
 * Shared MCP client, lazily opened per Jest worker/module registry.
 *
 * The backend runs stateless (a fresh McpServer per POST, no session id), so
 * only the client object and the pooled HTTP socket are reused across calls.
 */
let session: Promise<McpSession> | null = null;

function getMcpUrl(): string {
  const url = process.env.MCP_URL;
  if (!url || url.length === 0) {
    throw new Error(
      "MCP_URL is not set. The e2e global setup must run before tests can call MCP tools.",
    );
  }
  return url;
}

function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message !== err.message) {
    return `${err.message} (${cause.message})`;
  }
  return err.message;
}

async function connect(): Promise<McpSession> {
  const url = getMcpUrl();
  const client = new Client(CLIENT_INFO);
  const transport = new StreamableHTTPClientTransport(new URL(url));
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (err) {
    await client.close().catch(() => {});
    throw new Error(
      `Failed to connect to the MCP server at ${url}: ${describeError(err)}`,
      { cause: err },
    );
  }
  return { client, transport };
}

function getSession(): Promise<McpSession> {
  if (session === null) {
    // A failed connect must not be cached (the readiness probe retries).
    session = connect().catch((err: unknown) => {
      session = null;
      throw err;
    });
  }
  return session;
}

export async function closeMcpClient(): Promise<void> {
  const pending = session;
  session = null;
  if (pending === null) return;
  let open: McpSession;
  try {
    open = await pending;
  } catch {
    return;
  }
  await open.transport.close().catch(() => {});
  await open.client.close().catch(() => {});
}

interface ToolPayload {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

function extractResult(result: {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}): unknown {
  const firstText = result.content?.find((item) => item.type === "text")?.text;
  let payload: unknown = firstText;

  if (typeof firstText === "string") {
    try {
      payload = JSON.parse(firstText);
    } catch {
      payload = firstText;
    }
  } else if (result.structuredContent) {
    payload = result.structuredContent;
  }

  if (result.isError) {
    const message =
      payload && typeof payload === "object" && "message" in payload
        ? String((payload as { message?: unknown }).message)
        : String(payload ?? "Tool call failed");
    if (payload && typeof payload === "object") {
      return { ...(payload as ToolPayload), success: false, message };
    }
    return { success: false, message };
  }

  return payload;
}

/** Drop null/undefined arguments instead of sending them. */
function toolArguments(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined) continue;
    out[key] = value;
  }
  return out;
}

/** Call an MCP tool over the shared session. Safe to fire concurrently. */
export async function callTool(
  name: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const { client } = await getSession();
  const result = await client.callTool(
    { name, arguments: toolArguments(args) },
    undefined,
    { timeout: REQUEST_TIMEOUT_MS },
  );
  return extractResult(
    result as {
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    },
  );
}

export async function listTools(): Promise<Tool[]> {
  const { client } = await getSession();
  const result = await client.listTools(undefined, {
    timeout: REQUEST_TIMEOUT_MS,
  });
  return result.tools;
}
