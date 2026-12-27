import { Controller, Get } from "@nestjs/common";

import { DrawDBClientService } from "../drawdb";
import { getServerName, getServerVersion } from "../server-info";

/**
 * `GET /health`: liveness and identity of the backend.
 *
 * Always 200 while the process serves HTTP. `guiConnected` is informational:
 * MCP tools work with no GUI attached.
 */
@Controller("health")
export class HealthController {
  constructor(private readonly drawdbClient: DrawDBClientService) {}

  @Get()
  getHealth() {
    return {
      status: "ok",
      name: getServerName(),
      version: getServerVersion(),
      uptimeSeconds: Math.round(process.uptime()),
      guiConnected: this.drawdbClient.isConnected(),
    };
  }
}
