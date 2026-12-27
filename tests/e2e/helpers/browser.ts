import { Page } from "playwright";

const WS_WAIT_TIMEOUT_MS = 30_000;

/**
 * Wait for the ControlPanel's "MCP connected" tag — the GUI's durable signal
 * that the remote-control socket is up (English locale in the keeper context).
 */
export async function waitForWsConnected(page: Page): Promise<void> {
  try {
    await page
      .getByText("MCP connected", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: WS_WAIT_TIMEOUT_MS });
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Timed out waiting for the "MCP connected" indicator. Check that the GUI dev server was started with VITE_REMOTE_CONTROL_ENABLED=true and VITE_REMOTE_CONTROL_WS pointing at the backend. Underlying error: ${cause}`,
      { cause: err },
    );
  }
}
