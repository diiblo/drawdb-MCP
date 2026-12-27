import { useViews } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for view commands: addView / updateView / deleteView.
 *
 * Views are single-shot, like relationships: the backend generates the nanoid
 * and sends the full view as `data`.
 */
export default function useViewHandlers() {
  const { views, addView, updateView, deleteView } = useViews();

  useServerHandler("addView", (params) => {
    // Two modes, matching the op: `data: null` creates a default view, a
    // non-null `data` is a MATERIALIZED append of that exact entity.
    if (params.data != null) {
      return addView(
        { view: params.data, index: views.length },
        params.addToHistory ?? true,
      );
    }
    return addView(null, params.addToHistory ?? true);
  });

  useServerHandler("updateView", (params) => {
    updateView(params.id, params.updates);
  });

  useServerHandler("deleteView", (params) => {
    const viewToDelete = views.find((v) => v.id === params.id);
    if (!viewToDelete) {
      throw new Error(`View with id "${params.id}" not found`);
    }
    deleteView(viewToDelete.id, params.addToHistory ?? true);
  });
}
