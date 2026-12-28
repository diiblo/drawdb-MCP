import { execFileSync, spawn } from "child_process";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { chromium } from "playwright";

import { callTool, closeMcpClient, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

interface PersistedState {
  guiUrl: string;
  mcpUrl: string;
  browserWsEndpoint: string;
  browserCdpEndpoint: string;
  browserServerPid: number | null;
  keeperPid: number | null;
  guiPid: number | null;
  backendPid: number | null;
  containerName: string | null;
  dockerLogFile: string | null;
}

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const STATE_FILE = path.join(os.tmpdir(), "drawdb-e2e-state.json");
const LOG_DIR = process.env.DRAWDB_E2E_LOG_DIR
  ? path.resolve(REPO_ROOT, process.env.DRAWDB_E2E_LOG_DIR)
  : os.tmpdir();
const BACKEND_LOG = path.join(LOG_DIR, "drawdb-e2e-backend.log");
const GUI_LOG = path.join(LOG_DIR, "drawdb-e2e-gui.log");
const KEEPER_LOG = path.join(LOG_DIR, "drawdb-e2e-keeper.log");
const DOCKER_LOG = path.join(LOG_DIR, "drawdb-e2e-docker.log");
const KEEPER_SCRIPT = path.resolve(__dirname, "browser-keeper.js");
const READY_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 500;
const KEEPER_READY_TOKEN = "KEEPER_READY";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Settle the GUI's first-document cycle before any spec runs.
 *
 * The editor starts on `/editor` with no saved diagram; its first remote push
 * triggers autosave, which creates the IndexedDB row, navigates to
 * `/editor/diagrams/<uuid>` and reloads/`submitDocument`s that row. That load
 * can race with MCP writes, so trigger it once here and wait it out, then reset
 * the backend to an empty diagram.
 */
async function settleGuiFirstDocument(cdpEndpoint: string): Promise<void> {
  await resetDiagram();
  const browser = await chromium.connectOverCDP(cdpEndpoint, {
    timeout: 30_000,
  });
  try {
    const pages = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter((candidate) => !candidate.isClosed());
    const page = pages.find((candidate) =>
      candidate.url().startsWith(process.env.GUI_URL ?? ""),
    );
    if (page) {
      await page
        .waitForURL(/\/editor\/diagrams\/[^/]+/, { timeout: 15_000 })
        .catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
  await sleep(800);
  await resetDiagram();
  await sleep(400);
  const summary = (await callTool("get_diagram", {})) as {
    success?: boolean;
    summary?: { tableCount?: number; relationshipCount?: number };
  };
  if (
    summary.success !== true ||
    summary.summary?.tableCount !== 0 ||
    summary.summary?.relationshipCount !== 0
  ) {
    throw new Error(
      `GUI did not settle on an empty diagram after setup: ${JSON.stringify(summary)}`,
    );
  }
}

async function reserveFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("failed to reserve a free port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastErr = new Error(`HTTP ${response.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  const cause = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Timed out waiting for ${url}: ${cause}`);
}

async function waitForMcpReady(): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      await listTools();
      return;
    } catch (err) {
      lastErr = err;
      await sleep(POLL_INTERVAL_MS);
    } finally {
      await closeMcpClient();
    }
  }
  const cause = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(
    `MCP server did not become ready within ${READY_TIMEOUT_MS}ms: ${cause}`,
  );
}

function spawnLogged(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; logFile: string },
): number {
  const fd = fs.openSync(options.logFile, "w");
  try {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      detached: true,
      stdio: ["ignore", fd, fd],
    });
    if (child.pid === undefined) {
      throw new Error(`failed to spawn ${command} (no pid)`);
    }
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(fd);
  }
}

async function spawnBrowserKeeper(
  wsEndpoint: string,
  guiUrl: string,
): Promise<number> {
  const fd = fs.openSync(KEEPER_LOG, "w");
  const child = spawn(process.execPath, [KEEPER_SCRIPT], {
    detached: true,
    stdio: ["ignore", "pipe", fd],
    env: {
      ...process.env,
      BROWSER_WS_ENDPOINT: wsEndpoint,
      GUI_URL: guiUrl,
      READY_TOKEN: KEEPER_READY_TOKEN,
    },
  });
  if (child.pid === undefined) {
    fs.closeSync(fd);
    throw new Error("failed to spawn browser keeper (no pid)");
  }
  const pid = child.pid;
  let buffered = "";
  let resolved = false;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        reject(
          new Error(`browser keeper did not signal ready. Log: ${KEEPER_LOG}`),
        );
      }, READY_TIMEOUT_MS);
      child.stdout?.on("data", (chunk: Buffer) => {
        buffered += chunk.toString("utf-8");
        if (buffered.includes(KEEPER_READY_TOKEN) && !resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve();
        }
      });
      child.on("exit", (code, signal) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        reject(
          new Error(
            `browser keeper exited before ready (code=${code} signal=${signal}). Log: ${KEEPER_LOG}`,
          ),
        );
      });
      child.on("error", (err) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  } catch (err) {
    if (!child.killed) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    throw err;
  } finally {
    child.stdout?.removeAllListeners("data");
    child.stdout?.destroy();
    child.unref();
    fs.closeSync(fd);
  }
  return pid;
}

async function probeCdpEndpoint(endpoint: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${endpoint}/json/version`);
      if (response.ok) return;
      lastErr = new Error(`HTTP ${response.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `CDP endpoint ${endpoint} never answered: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

function killPid(pid: number | null): void {
  if (pid === null) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {}
}

function captureAndRemoveDocker(containerName: string | null): void {
  if (!containerName) return;
  try {
    const logs = execFileSync("docker", ["logs", containerName], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
    fs.writeFileSync(DOCKER_LOG, logs, "utf-8");
  } catch (err) {
    process.stderr.write(
      `[e2e] failed to capture docker logs for ${containerName}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
  try {
    execFileSync("docker", ["rm", "-f", containerName], {
      stdio: "ignore",
      timeout: 10_000,
    });
  } catch {}
}

export default async function globalSetup(): Promise<void> {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const dockerImage = process.env.DRAWDB_E2E_IMAGE?.trim() || "";

  let backendPid: number | null = null;
  let guiPid: number | null = null;
  let browserServerPid: number | null = null;
  let keeperPid: number | null = null;
  let containerName: string | null = null;
  let mcpUrl: string;
  let guiUrl: string;

  try {
    if (dockerImage) {
      const guiPort = await reserveFreePort();
      const backendPort = await reserveFreePort();
      containerName = `drawdb-e2e-${process.pid}-${Date.now()}`;
      process.stderr.write(
        `[e2e] starting Docker container ${containerName} from ${dockerImage} (gui=${guiPort}, mcp=${backendPort})...\n`,
      );
      execFileSync(
        "docker",
        [
          "run",
          "-d",
          "--name",
          containerName,
          "-p",
          `127.0.0.1:${guiPort}:80`,
          "-p",
          `127.0.0.1:${backendPort}:3000`,
          dockerImage,
        ],
        { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
      );
      guiUrl = `http://127.0.0.1:${guiPort}`;
      mcpUrl = `${guiUrl}/mcp`;

      await waitForHttp(`${guiUrl}/health`, READY_TIMEOUT_MS);
      await waitForHttp(`${guiUrl}/`, READY_TIMEOUT_MS);
    } else {
      const backendMain = path.join(
        REPO_ROOT,
        "apps/backend/dist/main-http.js",
      );
      const viteBin = path.join(REPO_ROOT, "apps/gui/node_modules/.bin/vite");
      if (!fs.existsSync(backendMain) || !fs.existsSync(viteBin)) {
        throw new Error(
          "The e2e suite needs the built backend (apps/backend/dist/main-http.js) and the GUI dev server. Run `pnpm build` first (or set DRAWDB_E2E_IMAGE for Docker mode).",
        );
      }

      const backendPort = await reserveFreePort();
      const guiPort = await reserveFreePort();
      mcpUrl = `http://127.0.0.1:${backendPort}/mcp`;
      guiUrl = `http://127.0.0.1:${guiPort}`;

      process.stderr.write(
        `[e2e] starting local backend on ${backendPort} and GUI on ${guiPort}...\n`,
      );

      backendPid = spawnLogged(
        process.execPath,
        [backendMain, "--host", "127.0.0.1", "--port", String(backendPort)],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            LOG_LEVEL: process.env.E2E_BACKEND_LOG_LEVEL ?? "info",
          },
          logFile: BACKEND_LOG,
        },
      );
      guiPid = spawnLogged(
        viteBin,
        ["--host", "127.0.0.1", "--port", String(guiPort), "--strictPort"],
        {
          cwd: path.join(REPO_ROOT, "apps/gui"),
          env: {
            ...process.env,
            VITE_REMOTE_CONTROL_ENABLED: "true",
            VITE_REMOTE_CONTROL_WS: `ws://127.0.0.1:${backendPort}/remote-control`,
          },
          logFile: GUI_LOG,
        },
      );

      await waitForHttp(
        `http://127.0.0.1:${backendPort}/health`,
        READY_TIMEOUT_MS,
      );
      await waitForHttp(`${guiUrl}/`, READY_TIMEOUT_MS);
    }

    process.env.MCP_URL = mcpUrl;
    process.env.GUI_URL = guiUrl;

    await waitForMcpReady();

    const cdpPort = await reserveFreePort();
    const server = await chromium.launchServer({
      headless: true,
      args: [`--remote-debugging-port=${cdpPort}`],
    });
    const wsEndpoint = server.wsEndpoint();
    const cdpEndpoint = `http://127.0.0.1:${cdpPort}`;
    const browserProcess = server.process();
    browserServerPid = browserProcess ? (browserProcess.pid ?? null) : null;
    await probeCdpEndpoint(cdpEndpoint);

    keeperPid = await spawnBrowserKeeper(wsEndpoint, guiUrl);
    process.env.BROWSER_CDP_ENDPOINT = cdpEndpoint;

    await settleGuiFirstDocument(cdpEndpoint);

    const state: PersistedState = {
      guiUrl,
      mcpUrl,
      browserWsEndpoint: wsEndpoint,
      browserCdpEndpoint: cdpEndpoint,
      browserServerPid,
      keeperPid,
      guiPid,
      backendPid,
      containerName,
      dockerLogFile: dockerImage ? DOCKER_LOG : null,
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
    process.stderr.write(
      `[e2e] ${dockerImage ? "docker" : "local"} stack ready: gui=${guiUrl} mcp=${mcpUrl}\n`,
    );
  } catch (err) {
    process.stderr.write(
      `[e2e] global setup failed: ${err instanceof Error ? err.message : String(err)}\n` +
        `[e2e] logs: docker=${DOCKER_LOG} backend=${BACKEND_LOG} gui=${GUI_LOG} keeper=${KEEPER_LOG}\n`,
    );
    killPid(keeperPid);
    killPid(browserServerPid);
    killPid(guiPid);
    killPid(backendPid);
    captureAndRemoveDocker(containerName);
    throw err;
  }
}
