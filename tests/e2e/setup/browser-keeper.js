"use strict";

/**
 * Holds ONE GUI page open for the whole e2e run.
 *
 * Jest's globalSetup and the test workers do not share a heap, so the keeper
 * owns the page in its own process; specs attach over CDP (helpers/keeper.ts)
 * instead of opening a second GUI tab (which would kick this one, close code
 * 4005). Self-heal: if the page loses its socket and no spec suppressed it, it
 * reloads to reclaim the connection.
 */

const { chromium } = require("playwright");

const wsEndpoint = process.env.BROWSER_WS_ENDPOINT;
const guiUrl = process.env.GUI_URL;
const readyToken = process.env.READY_TOKEN || "KEEPER_READY";
const HEAL_POLL_MS = 5000;
/** Mirrors helpers/keeper.ts#HEAL_SUPPRESSED_KEY (expiry timestamp value). */
const HEAL_SUPPRESSED_KEY = "drawdb-e2e-suppress-heal";

if (!wsEndpoint || !guiUrl) {
  process.stderr.write("[keeper] BROWSER_WS_ENDPOINT and GUI_URL are required\n");
  process.exit(2);
}

let browser = null;
let context = null;
let page = null;
let shuttingDown = false;
let healTimer = null;

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (healTimer) clearInterval(healTimer);
  try {
    if (context) await context.close().catch(() => {});
  } catch {}
  try {
    if (browser) await browser.close().catch(() => {});
  } catch {}
  process.exit(code);
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));

async function dismissDatabasePicker(target) {
  const dialog = target.locator('[role="dialog"]').first();
  try {
    await dialog.waitFor({ state: "visible", timeout: 5000 });
  } catch {
    return;
  }
  try {
    await dialog.getByText("PostgreSQL", { exact: true }).first().click({ timeout: 10000 });
    await dialog.getByRole("button", { name: "Continue", exact: true }).first().click({ timeout: 10000 });
    await dialog.getByRole("button", { name: "Create", exact: true }).first().click({ timeout: 10000 });
    await dialog.waitFor({ state: "hidden", timeout: 15000 });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    process.stderr.write(`[keeper] database picker dismissal skipped: ${msg}\n`);
  }
}

async function healIfDisconnected() {
  if (shuttingDown || !page || page.isClosed()) return;
  try {
    if (!page.url().startsWith(guiUrl)) return;
    const suppressed = await page
      .evaluate((key) => {
        try {
          const value = window.localStorage.getItem(key);
          return value !== null && Number(value) > Date.now();
        } catch {
          return false;
        }
      }, HEAL_SUPPRESSED_KEY)
      .catch(() => false);
    if (suppressed) return;
    const disconnected = await page
      .getByText("MCP disconnected", { exact: true })
      .first()
      .isVisible();
    if (!disconnected) return;
    process.stderr.write("[keeper] page lost the connection; reloading to reclaim it\n");
    await page.reload({ timeout: 30000, waitUntil: "domcontentloaded" });
    await dismissDatabasePicker(page);
  } catch {
    // Navigating, detached, or not on the GUI.
  }
}

(async () => {
  try {
    browser = await chromium.connect(wsEndpoint);
    // The specs and the dismissal below use the English UI strings.
    context = await browser.newContext({ locale: "en-US" });
    page = await context.newPage();
    await page.goto(`${guiUrl}/editor`, {
      timeout: 30000,
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText("MCP connected", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
    await dismissDatabasePicker(page);
    // Wait for the read-only gate to open (the sync handshake is done).
    await page
      .waitForFunction(
        () => {
          const button = [...document.querySelectorAll("button")].find((el) =>
            (el.textContent || "").includes("Add table"),
          );
          return Boolean(button) && !button.disabled;
        },
        { timeout: 15000 },
      )
      .catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 200));

    browser.on("disconnected", () => {
      process.stderr.write("[keeper] browser disconnected unexpectedly\n");
      shutdown(1);
    });

    healTimer = setInterval(() => {
      void healIfDisconnected();
    }, HEAL_POLL_MS);
    healTimer.unref?.();

    process.stdout.write(`${readyToken}\n`);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    process.stderr.write(`[keeper] failed to open page: ${msg}\n`);
    await shutdown(1);
  }
})();
