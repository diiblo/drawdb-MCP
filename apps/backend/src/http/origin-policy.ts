import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Default allowed origins: any localhost / loopback origin on any port.
 * Override with the `ALLOWED_ORIGINS` environment variable (comma-separated,
 * `*` wildcard supported).
 */
export const DEFAULT_ALLOWED_ORIGINS =
  "http://localhost:*,http://127.0.0.1:*,https://localhost:*,https://127.0.0.1:*";

/** The configured origin patterns, read on demand so `.env` is honoured. */
export function getAllowedOrigins(): string[] {
  const raw = process.env.ALLOWED_ORIGINS?.trim() || DEFAULT_ALLOWED_ORIGINS;
  return raw
    .split(",")
    .map((pattern) => pattern.trim())
    .filter(Boolean);
}

/** Match an origin against a pattern (exact, or `*` wildcard). */
export function matchesOriginPattern(origin: string, pattern: string): boolean {
  if (origin === pattern) {
    return true;
  }
  if (!pattern.includes("*")) {
    return false;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`^${escaped.replace(/\*/g, ".*")}$`);
  return regex.test(origin);
}

/**
 * Whether a request Origin is allowed.
 *
 * A missing Origin is allowed: non-browser clients (curl, MCP SDKs) do not
 * send one. Browsers always do, which is what makes the check meaningful
 * against DNS-rebinding.
 */
export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) {
    return true;
  }
  return getAllowedOrigins().some((pattern) =>
    matchesOriginPattern(origin, pattern),
  );
}

/** The optional bearer token guarding `/mcp` and the WebSocket upgrade. */
export function getMcpAuthToken(): string | undefined {
  const token = process.env.MCP_AUTH_TOKEN?.trim();
  return token ? token : undefined;
}

/** Constant-time comparison of an `Authorization: Bearer <token>` header. */
export function isAuthorizedHeader(
  authorization: string | undefined,
  expectedToken: string,
): boolean {
  if (!authorization) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) {
    return false;
  }
  const received = createHash("sha256").update(match[1]!).digest();
  const expected = createHash("sha256").update(expectedToken).digest();
  return timingSafeEqual(received, expected);
}
