import { resolveDeps, withTypeDefaults } from "@drawdb-mcp/diagram-core";

/**
 * The field type-default backfill, re-exported from the domain core.
 * It is injected as `applyFieldTypeDefaults` only on the remote-control path
 * (see `mcpCoreDeps`), which is the boundary the MCP tools have always had.
 */
export { withTypeDefaults };

/**
 * Deps for mutations that originate INSIDE the GUI (context functions driven
 * by the editor UI and undo/redo). `applyFieldTypeDefaults` stays at the
 * core's identity default.
 */
export const coreDeps = resolveDeps();

/**
 * Deps for mutations that arrive over the remote-control (MCP) wire: adds the
 * field type-default backfill for MCP-created and MCP-retyped fields.
 */
export const mcpCoreDeps = resolveDeps({
  applyFieldTypeDefaults: withTypeDefaults,
});
