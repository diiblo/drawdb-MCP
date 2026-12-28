import { promises as fs } from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { diagramStateSchema } from "@drawdb-mcp/diagram-core";
import type { DiagramState } from "@drawdb-mcp/diagram-core";

import type { DiagramStateStore } from "./diagram-state.store";

export interface FileDiagramStateStoreOptions {
  /** Maximum time to wait for an existing write lock before rejecting (ms). */
  lockTimeoutMs?: number;
  /** Poll interval while waiting for a write lock (ms). */
  lockRetryMs?: number;
}

const DEFAULT_LOCK_TIMEOUT_MS = 2_000;
const DEFAULT_LOCK_RETRY_MS = 20;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * File-backed {@link DiagramStateStore} storing the whole 9-key snapshot as
 * JSON on disk.
 *
 * Uses an in-process serialization chain combined with an exclusive lockfile
 * (`<file>.lock`) and atomic write-then-rename (`write` + `fsync` + `rename`)
 * so crashes or overlapping writers never leave a half-written snapshot behind.
 */
export class FileDiagramStateStore implements DiagramStateStore {
  readonly filePath: string;
  readonly lockPath: string;
  private readonly lockTimeoutMs: number;
  private readonly lockRetryMs: number;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(filePath: string, options: FileDiagramStateStoreOptions = {}) {
    if (!filePath || !filePath.trim()) {
      throw new Error("FileDiagramStateStore requires a non-empty file path.");
    }
    this.filePath = path.resolve(filePath.trim());
    this.lockPath = `${this.filePath}.lock`;
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.lockRetryMs = options.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS;
  }

  async load(): Promise<DiagramState | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf-8");
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return null;
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Corrupted diagram state file "${this.filePath}": invalid JSON (${detail}).`,
        { cause: error },
      );
    }

    const result = diagramStateSchema.safeParse(parsed);
    if (!result.success) {
      const issue = result.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
        .join("; ");
      throw new Error(
        `Corrupted diagram state file "${this.filePath}": ${issue}.`,
      );
    }

    return result.data;
  }

  save(state: DiagramState): Promise<void> {
    const run = this.writeChain.then(() => this.writeAtomically(state));
    // Keep the chain healthy even if one write rejects.
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  private async writeAtomically(state: DiagramState): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await this.withLock(async () => {
      const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      const payload = JSON.stringify(state, null, 2) + "\n";
      const handle = await fs.open(tmpPath, "w", 0o600);
      try {
        await handle.writeFile(payload, "utf-8");
        await handle.sync();
      } catch (error) {
        await handle.close().catch(() => undefined);
        await fs.unlink(tmpPath).catch(() => undefined);
        throw error;
      }
      await handle.close();
      try {
        await fs.rename(tmpPath, this.filePath);
      } catch (error) {
        await fs.unlink(tmpPath).catch(() => undefined);
        throw error;
      }
    });
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + this.lockTimeoutMs;
    let lockHandle: fs.FileHandle | null = null;

    while (lockHandle === null) {
      try {
        lockHandle = await fs.open(this.lockPath, "wx", 0o600);
        await lockHandle.writeFile(`${process.pid}\n`, "utf-8").catch(() => {});
      } catch (error) {
        if (!isErrorCode(error, "EEXIST")) throw error;
        if (Date.now() >= deadline) {
          throw new Error(
            `Cannot acquire write lock for diagram state file "${this.filePath}" (${this.lockPath} exists).`,
            { cause: error },
          );
        }
        await sleep(this.lockRetryMs);
      }
    }

    try {
      return await fn();
    } finally {
      await lockHandle.close().catch(() => undefined);
      await fs.unlink(this.lockPath).catch(() => undefined);
    }
  }
}
