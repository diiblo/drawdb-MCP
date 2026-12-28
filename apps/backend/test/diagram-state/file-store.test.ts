import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEmptyState } from "@drawdb-mcp/diagram-core";

import { createDiagramStateStore } from "../../src/diagram-state/diagram-state.module";
import { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import { FileDiagramStateStore } from "../../src/diagram-state/file-diagram-state.store";
import { InMemoryDiagramStateStore } from "../../src/diagram-state/in-memory-diagram-state.store";
import { seqIds, stateWith, table } from "./helpers";

const tempDirs: string[] = [];

async function makeTempFile(relative = "nested/state.json"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "drawdb-file-store-"));
  tempDirs.push(dir);
  return path.join(dir, relative);
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0, tempDirs.length)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("FileDiagramStateStore", () => {
  it("loads null when file does not exist and restores full state across restarts", async () => {
    const filePath = await makeTempFile();
    const store1 = new FileDiagramStateStore(filePath);
    await expect(store1.load()).resolves.toBeNull();

    const firstService = new DiagramStateService(store1, {
      generateId: seqIds(),
    });
    await firstService.onModuleInit();
    expect(firstService.hasSessionState()).toBe(false);

    await firstService.apply({ type: "setDatabase", database: "postgresql" });
    await firstService.apply({ type: "addTable", data: null });
    await firstService.apply({
      type: "setSqlHeader",
      sqlHeader: "-- persisted across restart",
    });

    const entries = await fs.readdir(path.dirname(filePath));
    expect(entries).toEqual(["state.json"]);

    const store2 = new FileDiagramStateStore(filePath);
    const restartedService = new DiagramStateService(store2, {
      generateId: seqIds(),
    });
    await restartedService.onModuleInit();

    expect(restartedService.hasSessionState()).toBe(true);
    expect(restartedService.getState()).toEqual(firstService.getState());
  });

  it("rejects loudly on corrupted JSON or schema-invalid files instead of wiping data", async () => {
    const badJsonPath = await makeTempFile("bad-json.json");
    await fs.mkdir(path.dirname(badJsonPath), { recursive: true });
    await fs.writeFile(badJsonPath, "{not valid json", "utf-8");

    const badJsonStore = new FileDiagramStateStore(badJsonPath);
    await expect(badJsonStore.load()).rejects.toThrow(/Corrupted/i);

    const badJsonService = new DiagramStateService(badJsonStore, {
      generateId: seqIds(),
    });
    await expect(badJsonService.onModuleInit()).rejects.toThrow(/Corrupted/i);

    const badSchemaPath = await makeTempFile("bad-schema.json");
    await fs.writeFile(
      badSchemaPath,
      JSON.stringify({ ...createEmptyState(), database: "invalid_dialect" }),
      "utf-8",
    );

    const badSchemaStore = new FileDiagramStateStore(badSchemaPath);
    await expect(badSchemaStore.load()).rejects.toThrow(/Corrupted/i);
  });

  it("serializes concurrent saves atomically and fails when another writer holds the lockfile", async () => {
    const filePath = await makeTempFile("locked/state.json");
    const store = new FileDiagramStateStore(filePath, {
      lockTimeoutMs: 80,
      lockRetryMs: 10,
    });

    const first = stateWith({ tables: [table("t1")] });
    const second = stateWith({ tables: [table("t1"), table("t2")] });
    await Promise.all([store.save(first), store.save(second)]);
    expect(await store.load()).toEqual(second);

    await fs.writeFile(store.lockPath, "99999\n", "utf-8");
    await expect(store.save(first)).rejects.toThrow(/write lock/i);
    // The previously committed snapshot stays untouched after lock failure.
    expect(await store.load()).toEqual(second);

    await fs.unlink(store.lockPath);
    await expect(store.save(first)).resolves.toBeUndefined();
    expect(await store.load()).toEqual(first);
  });

  it("selects InMemory vs File store based on DIAGRAM_STATE_FILE", async () => {
    expect(createDiagramStateStore(undefined)).toBeInstanceOf(
      InMemoryDiagramStateStore,
    );
    expect(createDiagramStateStore("   ")).toBeInstanceOf(
      InMemoryDiagramStateStore,
    );

    const filePath = await makeTempFile("factory.json");
    const store = createDiagramStateStore(filePath);
    expect(store).toBeInstanceOf(FileDiagramStateStore);
  });
});
