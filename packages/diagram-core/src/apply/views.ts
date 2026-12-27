import { defaultBlue } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBView } from "../schemas.js";
import type { ViewsSlice } from "../slices.js";
import { hasEntityWithId } from "../state.js";
import { assertUniqueId } from "./duplicate-id.js";

export function applyAddView<S extends ViewsSlice>(
  state: S,
  op: OpOf<"addView">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBView } {
  const view: DrawDBView = op.data ?? {
    id: deps.generateId(),
    name: `view_${state.views.length}`,
    x: deps.pan.x,
    y: deps.pan.y,
    baseTableId: null,
    joins: [],
    columns: [],
    conditions: [],
    comment: "",
    materialized: false,
    color: defaultBlue,
    locked: false,
  };
  assertUniqueId("View", view.id, state.views);
  return { state: { ...state, views: [...state.views, view] }, result: view };
}
export function applyUpdateView<S extends ViewsSlice>(
  state: S,
  op: OpOf<"updateView">,
): S {
  if (!hasEntityWithId(state.views, op.id))
    throw new DiagramCoreError(
      "NOT_FOUND",
      `View with id "${op.id}" not found`,
      { id: op.id },
    );
  return {
    ...state,
    views: state.views.map((view) =>
      view.id === op.id ? { ...view, ...op.updates } : view,
    ),
  };
}
export function applyDeleteView<S extends ViewsSlice>(
  state: S,
  op: OpOf<"deleteView">,
): S {
  if (!hasEntityWithId(state.views, op.id))
    throw new DiagramCoreError(
      "NOT_FOUND",
      `View with id "${op.id}" not found`,
      { id: op.id },
    );
  return { ...state, views: state.views.filter((view) => view.id !== op.id) };
}
