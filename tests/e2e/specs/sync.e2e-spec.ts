import { Browser, Page } from "playwright";

import { waitForWsConnected } from "../helpers/browser";
import {
  attachToKeeper,
  detachFromKeeper,
  dismissDatabasePicker,
  getGuiUrl,
  interceptRemoteControlSocket,
  setKeeperHealSuppressed,
} from "../helpers/keeper";
import { callTool } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

const POLL_TIMEOUT_MS = 25_000;
const POLL_INTERVAL_MS = 500;
const UI_TIMEOUT_MS = 20_000;
const RELOAD_TIMEOUT_MS = 30_000;

interface ToolResult {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

interface DiagramSummary {
  database: string;
  tableCount: number;
  relationshipCount: number;
  areaCount: number;
  noteCount: number;
  tables: Array<{ id: string; name: string; fieldCount: number }>;
  areas: Array<{ id: number; name: string }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntil<T>(
  fn: () => Promise<T | undefined | false>,
  description: string,
  timeoutMs = POLL_TIMEOUT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  const cause =
    lastError instanceof Error ? ` (last error: ${lastError.message})` : "";
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for: ${description}${cause}`,
  );
}

async function getSummary(): Promise<DiagramSummary> {
  const result = (await callTool("get_diagram")) as ToolResult;
  if (result.success !== true) {
    throw new Error(`get_diagram failed: ${JSON.stringify(result)}`);
  }
  return result.summary as DiagramSummary;
}

async function addTableViaMcp(name: string): Promise<string> {
  const result = (await callTool("add_table", {
    name,
    fields: [{ name: "id", type: "INTEGER", primary: true, increment: true }],
  })) as ToolResult;
  if (result.success !== true) {
    throw new Error(`add_table failed: ${JSON.stringify(result)}`);
  }
  return String(result.tableId);
}

async function ensureGuiReady(page: Page): Promise<void> {
  await waitForWsConnected(page);
  await dismissDatabasePicker(page);
  // The connection tag says the socket is up; the handshake is only done
  // once the read-only gate opens and "Add table" becomes clickable.
  await pollUntil(async () => addTableButton(page).isEnabled(), "GUI editable");
}

function addTableButton(page: Page) {
  return page.getByRole("button", { name: "Add table" }).first();
}

async function reloadAndEnsureReady(page: Page): Promise<void> {
  await page.reload({
    timeout: RELOAD_TIMEOUT_MS,
    waitUntil: "domcontentloaded",
  });
  await ensureGuiReady(page);
}

/**
 * After an intercepted socket, Playwright needs dispose -> detach CDP ->
 * re-attach -> reload for the page to hold a DIRECT socket; a reload while the
 * CDP connection that installed the route is attached leaves a ghost socket.
 */
async function detachAndReloadDirect(
  browser: Browser,
  page: Page,
): Promise<{ browser: Browser; page: Page }> {
  await setKeeperHealSuppressed(page, false).catch(() => {});
  await detachFromKeeper(browser);
  const next = await attachToKeeper();
  await reloadAndEnsureReady(next.page);
  return next;
}

describe("Remote-control synchronization with the GUI", () => {
  beforeEach(async () => {
    await resetDiagram();
  });

  afterAll(async () => {
    await resetDiagram();
  });

  it("writes from the GUI reach the backend", async () => {
    const { browser, page } = await attachToKeeper();
    try {
      await ensureGuiReady(page);
      await addTableButton(page).click();

      const header = page.getByText(/^table_[A-Za-z0-9_-]+$/).first();
      await header.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      const name = ((await header.textContent()) ?? "").trim();
      expect(name).toMatch(/^table_/);

      await pollUntil(async () => {
        const summary = await getSummary();
        return summary.tables.some((table) => table.name === name);
      }, `backend to contain GUI-created table ${name}`);
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("pushes an MCP write to the attached GUI", async () => {
    const { browser, page } = await attachToKeeper();
    try {
      await ensureGuiReady(page);
      await addTableViaMcp("pushed_table");
      await page
        .getByText("pushed_table", { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("works with no GUI attached and the returning GUI adopts the state", async () => {
    const { browser, page } = await attachToKeeper();
    try {
      await ensureGuiReady(page);
      await page.goto("about:blank");
      await pollUntil(async () => {
        const urls = browser
          .contexts()
          .flatMap((context) => context.pages().map((p) => p.url()));
        return (
          urls.length > 0 && urls.every((url) => !url.startsWith(getGuiUrl()))
        );
      }, "no page left on the GUI origin");

      const tableId = await addTableViaMcp("headless_table");
      expect(typeof tableId).toBe("string");
      const summary = await getSummary();
      expect(summary.tables.map((table) => table.name)).toContain(
        "headless_table",
      );

      await page.goto(`${getGuiUrl()}/editor`, {
        timeout: 30_000,
        waitUntil: "domcontentloaded",
      });
      await ensureGuiReady(page);
      await page
        .getByText("headless_table", { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("reloads and adopts the backend state", async () => {
    const { browser, page } = await attachToKeeper();
    try {
      await ensureGuiReady(page);
      await addTableViaMcp("reconnect_table");
      await page
        .getByText("reconnect_table", { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });

      await reloadAndEnsureReady(page);
      await page
        .getByText("reconnect_table", { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("goes read-only while the socket is down and accepts writes again after healing", async () => {
    const initial = await attachToKeeper();
    let { browser, page } = initial;
    await setKeeperHealSuppressed(page, true);
    const fault = await interceptRemoteControlSocket(page);
    try {
      await ensureGuiReady(page);
      await addTableViaMcp("existing_table");
      await page
        .getByText("existing_table", { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      await pollUntil(
        async () => addTableButton(page).isEnabled(),
        "Add table enabled",
      );

      await fault.break();

      const banner = page
        .getByText(/Disconnected from the MCP backend/)
        .first();
      await banner.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      await pollUntil(
        async () =>
          page
            .getByText("MCP disconnected", { exact: true })
            .first()
            .isVisible(),
        "MCP disconnected indicator",
      );
      await pollUntil(
        async () => !(await addTableButton(page).isEnabled()),
        "Add table disabled while read-only",
        UI_TIMEOUT_MS,
      );

      fault.heal();
      await ensureGuiReady(page);
      await pollUntil(
        async () => !(await banner.isVisible().catch(() => false)),
        "disconnected banner to clear",
      );
      await pollUntil(
        async () => addTableButton(page).isEnabled(),
        "Add table enabled again",
      );

      const summary = await getSummary();
      expect(summary.tables.map((table) => table.name)).toEqual([
        "existing_table",
      ]);
    } finally {
      await fault.dispose();
      try {
        const next = await detachAndReloadDirect(browser, page);
        browser = next.browser;
        page = next.page;
      } finally {
        await detachFromKeeper(browser);
      }
    }
  });

  it("creates distinct diagrams with the chosen dialect and preserves the previous document", async () => {
    const { browser, page } = await attachToKeeper();
    const readSaved = () =>
      page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const open = indexedDB.open("drawDB");
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const idb = open.result;
              const tx = idb.transaction("diagrams", "readonly");
              const req = tx.objectStore("diagrams").getAll();
              req.onerror = () => reject(req.error);
              req.onsuccess = () => resolve(req.result);
              tx.oncomplete = () => idb.close();
            };
          }),
      ) as Promise<
        Array<{
          diagramId: string;
          database: string;
          tables: Array<{ name: string }>;
        }>
      >;
    try {
      await ensureGuiReady(page);
      await addTableViaMcp("before_new");
      await page
        .getByText("before_new", { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      const originalId = page.url().split("/").pop();
      const originalCount = (await readSaved()).length;

      for (const [label, dialect] of [
        ["PostgreSQL", "postgresql"],
        ["SQLite", "sqlite"],
      ]) {
        const previousUrl = page.url();
        await page.getByText("File", { exact: true }).first().click();
        await page.getByRole("menuitem", { name: /^New/ }).first().click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(label, { exact: true }).click();
        if (dialect === "postgresql") {
          await addTableViaMcp("during_picker");
          expect(await dialog.isVisible()).toBe(true);
          expect(page.url()).toBe(previousUrl);
        }
        await dialog
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await dialog.waitFor({ state: "hidden", timeout: UI_TIMEOUT_MS });
        await pollUntil(async () => {
          const summary = await getSummary();
          return summary.database === dialect && summary.tableCount === 0;
        }, "empty document with selected dialect");
        expect(page.url()).not.toBe(previousUrl);
        const id = page.url().split("/").pop();
        expect(
          (await readSaved()).find((row) => row.diagramId === id),
        ).toMatchObject({ database: dialect, tables: [] });
        await reloadAndEnsureReady(page);
        expect((await getSummary()).database).toBe(dialect);
      }
      const saved = await readSaved();
      expect(saved).toHaveLength(originalCount + 2);
      expect(
        saved
          .find((row) => row.diagramId === originalId)
          ?.tables.map((table) => table.name),
      ).toEqual(expect.arrayContaining(["before_new", "during_picker"]));
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("creates a template diagram via File > New and allows closing after Back from import", async () => {
    const { browser, page } = await attachToKeeper();
    try {
      await ensureGuiReady(page);
      const previousUrl = page.url();

      await page.getByText("File", { exact: true }).first().click();
      await page.getByRole("menuitem", { name: /^New/ }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Generic", { exact: true }).click();
      await dialog
        .getByRole("button", { name: "Continue", exact: true })
        .click();
      await dialog.getByText("From a template", { exact: true }).click();
      await dialog.getByRole("button", { name: "Next", exact: true }).click();
      await dialog.getByText("Blog database schema", { exact: true }).click();
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: UI_TIMEOUT_MS });

      await pollUntil(async () => {
        const summary = await getSummary();
        return (
          summary.database === "generic" &&
          summary.tableCount === 5 &&
          summary.relationshipCount === 5
        );
      }, "backend to sync template diagram");
      expect(page.url()).not.toBe(previousUrl);

      await page.getByText("File", { exact: true }).first().click();
      await page.getByRole("menuitem", { name: /^New/ }).first().click();
      await dialog.getByText("PostgreSQL", { exact: true }).click();
      await dialog
        .getByRole("button", { name: "Continue", exact: true })
        .click();
      await dialog.getByText("Import from SQL", { exact: true }).click();
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
      await dialog.getByRole("button", { name: "Back", exact: true }).click();
      const dbDialog = page.getByRole("dialog", { name: "Choose a database" });
      await dbDialog.getByRole("button", { name: "Close" }).click();
      await dbDialog.waitFor({ state: "hidden", timeout: UI_TIMEOUT_MS });
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("keeps database picker closed after creating a diagram from /editor/templates/blank", async () => {
    const { browser, page } = await attachToKeeper();
    try {
      await page.goto(`${getGuiUrl()}/editor/templates/blank`, {
        waitUntil: "domcontentloaded",
      });
      await waitForWsConnected(page);
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });

      await dialog.getByText("PostgreSQL", { exact: true }).click();
      await dialog
        .getByRole("button", { name: "Continue", exact: true })
        .click();
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: UI_TIMEOUT_MS });

      await page.waitForURL(/\/editor\/diagrams\//, {
        timeout: UI_TIMEOUT_MS,
      });
      await sleep(300);
      expect(await page.getByRole("dialog").count()).toBe(0);
      await pollUntil(async () => {
        const summary = await getSummary();
        return summary.database === "postgresql";
      }, "backend to receive postgresql diagram");
    } finally {
      await detachFromKeeper(browser);
    }
  });

  it("serializes concurrent writes on index-addressed ids", async () => {
    const areaCount = 5;
    const areaResults = (await Promise.all(
      Array.from({ length: areaCount }, (_, index) =>
        callTool("add_area", { name: `area_${index}` }),
      ),
    )) as ToolResult[];
    for (const result of areaResults) {
      expect(result.success).toBe(true);
    }

    let summary = await getSummary();
    expect(summary.areaCount).toBe(areaCount);
    expect(summary.areas.map((area) => area.id).sort((a, b) => a - b)).toEqual(
      Array.from({ length: areaCount }, (_, index) => index),
    );
    expect(new Set(summary.areas.map((area) => area.name)).size).toBe(
      areaCount,
    );

    const noteCount = 4;
    const noteResults = (await Promise.all(
      Array.from({ length: noteCount }, (_, index) =>
        callTool("add_note", {
          title: `note_${index}`,
          content: `content_${index}`,
        }),
      ),
    )) as ToolResult[];
    for (const result of noteResults) {
      expect(result.success).toBe(true);
    }

    summary = await getSummary();
    expect(summary.noteCount).toBe(noteCount);
    const exported = (await callTool("export_diagram", {
      formatted: false,
    })) as ToolResult;
    expect(exported.success).toBe(true);
    const diagram = JSON.parse(String(exported.json)) as {
      notes: Array<{ id: number; content: string }>;
    };
    expect(diagram.notes).toHaveLength(noteCount);
    expect(diagram.notes.map((note) => note.id).sort((a, b) => a - b)).toEqual(
      Array.from({ length: noteCount }, (_, index) => index),
    );
    expect(new Set(diagram.notes.map((note) => note.content)).size).toBe(
      noteCount,
    );
  });

  it("does not fail a tool when the GUI push times out", async () => {
    const initial = await attachToKeeper();
    let { browser, page } = initial;
    await setKeeperHealSuppressed(page, true);
    const fault = await interceptRemoteControlSocket(page);
    try {
      await ensureGuiReady(page);
      await fault.stall();

      const started = Date.now();
      const result = (await callTool("add_table", {
        name: "stalled_push_table",
        fields: [
          { name: "id", type: "INTEGER", primary: true, increment: true },
        ],
      })) as ToolResult;
      const elapsed = Date.now() - started;

      // The tool waited for the backend's 30s push timeout, then still succeeded.
      expect(result.success).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(25_000);
      expect(elapsed).toBeLessThan(55_000);

      const summary = await getSummary();
      expect(summary.tables.map((table) => table.name)).toContain(
        "stalled_push_table",
      );
    } finally {
      await fault.dispose();
      try {
        const next = await detachAndReloadDirect(browser, page);
        browser = next.browser;
        page = next.page;
        await page
          .getByText("stalled_push_table", { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      } finally {
        await detachFromKeeper(browser);
      }
    }
  });
});
