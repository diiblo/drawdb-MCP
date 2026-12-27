import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";

import {
  getMcpAuthToken,
  isAuthorizedHeader,
  isOriginAllowed,
} from "../origin-policy";

/**
 * Guards the MCP HTTP endpoint.
 *
 * - Origin check: rejects browser requests from origins that are not in
 *   `ALLOWED_ORIGINS` (default: any localhost / loopback origin). Requests
 *   without an Origin header are allowed (non-browser MCP clients).
 * - Optional bearer token: when `MCP_AUTH_TOKEN` is set, every request must
 *   carry `Authorization: Bearer <token>`.
 *
 * Only rejections are logged. The guard is registered on the MCP module
 * (`McpModule.forRoot({ guards: [OriginValidationGuard] })`), not globally.
 */
@Injectable()
export class OriginValidationGuard implements CanActivate {
  private readonly logger = new Logger(OriginValidationGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = request.headers.origin;

    if (!isOriginAllowed(origin)) {
      this.logger.warn(`Rejected request from unauthorized origin: ${origin}`);
      throw new ForbiddenException("Origin not allowed");
    }

    const token = getMcpAuthToken();
    if (token && !isAuthorizedHeader(request.headers.authorization, token)) {
      this.logger.warn(
        `Rejected unauthorized ${request.method} ${request.path}`,
      );
      throw new UnauthorizedException("Missing or invalid bearer token");
    }

    return true;
  }
}
