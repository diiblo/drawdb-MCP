import { Browser, Page, WebSocketRoute, chromium } from "playwright";

/**
 * Attach to the GUI page held open by `setup/browser-keeper.js`.
 *
 * A second GUI connection kicks the keeper (close code 4005), so specs drive
 * the keeper's page over CDP (`connectOverCDP`) instead of opening their own.
 * Do NOT close the page or context; only close the returned CDP handle.
 */
const CDP_CONNECT_TIMEOUT_MS = 30_000;
const MODAL_PROBE_TIMEOUT_MS = 1_500;
const RELOAD_TIMEOUT_MS = 30_000;

export interface KeeperSession {
  browser: Browser;
  page: Page;
}

export function getGuiUrl(): string {
  const url = process.env.GUI_URL;
  if (!url || url.length === 0) {
    throw new Error(
      "GUI_URL is not set. The e2e global setup must run before tests use the GUI.",
    );
  }
  return url;
}

export async function attachToKeeper(): Promise<KeeperSession> {
  const endpoint = process.env.BROWSER_CDP_ENDPOINT;
  if (!endpoint || endpoint.length === 0) {
    throw new Error(
      "BROWSER_CDP_ENDPOINT is not set. The e2e global setup must run before a spec can attach to the browser keeper.",
    );
  }
  const browser = await chromium.connectOverCDP(endpoint, {
    timeout: CDP_CONNECT_TIMEOUT_MS,
  });
  const pages = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((candidate) => !candidate.isClosed());
  const guiUrl = getGuiUrl();
  const page =
    pages.find((candidate) => candidate.url().startsWith(guiUrl)) ?? pages[0];
  if (!page) {
    await browser.close().catch(() => {});
    throw new Error("No page open in the keeper browser.");
  }
  return { browser, page };
}

export async function detachFromKeeper(browser: Browser): Promise<void> {
  try {
    await browser.close();
  } catch (err) {
    process.stderr.write(
      `[e2e] CDP detach failed (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

/**
 * Dismiss the editor's "Choose a database" modal if it is up.
 *
 * A brand-new browser profile has no saved diagram, so the editor opens this
 * modal on first load (and after "File > New"). It intercepts pointer events,
 * so every click a spec makes times out until it is answered.
 */
export async function dismissDatabasePicker(page: Page): Promise<void> {
  const dialog = page.locator('[role="dialog"]').first();
  try {
    await dialog.waitFor({ state: "visible", timeout: MODAL_PROBE_TIMEOUT_MS });
  } catch {
    return;
  }
  try {
    await dialog
      .getByText("PostgreSQL", { exact: true })
      .first()
      .click({ timeout: 10_000 });
    await dialog
      .getByRole("button", { name: "Continue", exact: true })
      .first()
      .click({ timeout: 10_000 });
    await dialog
      .getByRole("button", { name: "Create", exact: true })
      .first()
      .click({ timeout: 10_000 });
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  } catch (err) {
    process.stderr.write(
      `[e2e] database picker dismissal skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

/**
 * localStorage key the keeper polls before healing a disconnected page.
 * Duplicated verbatim in `setup/browser-keeper.js` (plain CommonJS process).
 */
export const HEAL_SUPPRESSED_KEY = "drawdb-e2e-suppress-heal";

/** Ask the keeper NOT to reload this page while it is disconnected (TTL 60s). */
export async function setKeeperHealSuppressed(
  page: Page,
  suppressed: boolean,
): Promise<void> {
  await page.evaluate(
    ({ key, on, expiresAt }) => {
      const storage = (
        globalThis as unknown as {
          localStorage?: {
            setItem(k: string, v: string): void;
            removeItem(k: string): void;
          };
        }
      ).localStorage;
      try {
        if (!storage) return;
        if (on) storage.setItem(key, String(expiresAt));
        else storage.removeItem(key);
      } catch {
        /* no storage on this origin */
      }
    },
    {
      key: HEAL_SUPPRESSED_KEY,
      on: suppressed,
      expiresAt: Date.now() + 60_000,
    },
  );
}

/** A handle on an intercepted remote-control socket. */
export interface SocketFault {
  /** Kill every live socket and refuse every reconnect until `heal()`. */
  break(): Promise<void>;
  /** Let the next reconnect attempt through. */
  heal(): void;
  /**
   * Silently drop server -> GUI messages on live sockets, so the next push
   * never gets a response and hits the backend's push timeout.
   */
  stall(): void;
  /** Stop intercepting (reload the page afterwards for a direct socket). */
  dispose(): Promise<void>;
}

/**
 * Put the keeper's remote-control socket behind a switch this spec can flip:
 * `page.routeWebSocket` proxies to the real server while healthy, `break()`
 * closes live sockets and refuses reconnects, `heal()` lets the next attempt
 * through, `stall()` drops server -> GUI messages.
 */
export async function interceptRemoteControlSocket(
  page: Page,
): Promise<SocketFault> {
  let blocked = false;
  const live = new Set<WebSocketRoute>();
  const pairs = new Map<WebSocketRoute, WebSocketRoute>();

  await page.routeWebSocket(/remote-control/, (ws) => {
    if (blocked) {
      void ws.close().catch(() => {});
      return;
    }
    const server = ws.connectToServer();
    live.add(ws);
    pairs.set(ws, server);
    ws.onClose((code, reason) => {
      live.delete(ws);
      pairs.delete(ws);
      void server.close({ code, reason }).catch(() => {});
    });
    server.onClose((code, reason) => {
      live.delete(ws);
      pairs.delete(ws);
      void ws.close({ code, reason }).catch(() => {});
    });
  });
  await page.reload({
    timeout: RELOAD_TIMEOUT_MS,
    waitUntil: "domcontentloaded",
  });

  return {
    async break() {
      blocked = true;
      const current = [...live];
      live.clear();
      pairs.clear();
      await Promise.all(current.map((ws) => ws.close().catch(() => {})));
    },
    heal() {
      blocked = false;
    },
    stall() {
      // Registering onMessage disables Playwright's default forwarding in that
      // direction; the handler does nothing, so pushes starve.
      for (const server of pairs.values()) {
        server.onMessage(() => {});
      }
    },
    async dispose() {
      blocked = false;
      await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    },
  };
}
