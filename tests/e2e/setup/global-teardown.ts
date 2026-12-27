import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

interface PersistedState {
  guiUrl: string;
  mcpUrl: string;
  browserServerPid: number | null;
  keeperPid: number | null;
  guiPid: number | null;
  backendPid: number | null;
}

const STATE_FILE = path.join(os.tmpdir(), "drawdb-e2e-state.json");

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isStillOurs(pid: number, marker: string): boolean {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    });
    return command.includes(marker);
  } catch {
    return false;
  }
}

async function stopProcess(pid: number | null, marker: string): Promise<void> {
  if (pid === null || !isStillOurs(pid, marker)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  for (let i = 0; i < 20; i += 1) {
    await sleep(250);
    if (!isStillOurs(pid, marker)) return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
}

export default async function globalTeardown(): Promise<void> {
  let state: PersistedState | null = null;
  try {
    if (fs.existsSync(STATE_FILE)) {
      state = JSON.parse(
        fs.readFileSync(STATE_FILE, "utf-8"),
      ) as PersistedState;
    }
  } catch (err) {
    process.stderr.write(
      `[e2e] failed to read state file (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }

  if (state) {
    await stopProcess(state.keeperPid, "browser-keeper.js");
    await stopProcess(state.browserServerPid, "ms-playwright");
    await stopProcess(state.guiPid, "vite");
    await stopProcess(state.backendPid, "main-http");
  }

  try {
    fs.unlinkSync(STATE_FILE);
  } catch {}
}
