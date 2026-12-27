import { describe, expect, it } from "vitest";
import { applyOp, createEmptyState, diagramStateSchema } from "../src/index.js";
import { testDeps } from "./helpers.js";

describe("views", () => {
  it("creates defaults, edits, deletes, and rejects unknown ids", () => {
    const deps = testDeps({ pan: { x: 7, y: 9 } });
    const initial = createEmptyState();
    const added = applyOp(initial, { type: "addView", data: null }, deps);
    expect(added.result).toMatchObject({
      name: "view_0",
      x: 7,
      y: 9,
      baseTableId: null,
      color: "#175e7a",
    });
    expect(diagramStateSchema.parse(added.state)).toEqual(added.state);
    const edited = applyOp(added.state, {
      type: "updateView",
      id: added.result.id,
      updates: { name: "renamed" },
    });
    expect(edited.state.views[0]?.name).toBe("renamed");
    expect(
      applyOp(edited.state, { type: "deleteView", id: added.result.id }).state
        .views,
    ).toEqual([]);
    expect(() =>
      applyOp(initial, { type: "updateView", id: "missing", updates: {} }),
    ).toThrow(/not found/);
    expect(() =>
      applyOp(initial, { type: "deleteView", id: "missing" }),
    ).toThrow(/not found/);
  });
  it("accepts materialized views and rejects duplicate ids", () => {
    const view = {
      id: "v",
      name: "v",
      x: 0,
      y: 0,
      baseTableId: null,
      joins: [],
      columns: [],
      color: "#175e7a",
    };
    const added = applyOp(createEmptyState(), { type: "addView", data: view });
    expect(added.result).toEqual(view);
    expect(() =>
      applyOp(added.state, { type: "addView", data: view }),
    ).toThrow();
  });
});
