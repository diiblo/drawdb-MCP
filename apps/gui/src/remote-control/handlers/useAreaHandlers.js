import { useAreas } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for area commands: addArea / updateArea / deleteArea.
 *
 * Areas use numeric array-index ids on the GUI side but string ids on the
 * wire, hence the `parseInt(params.id, 10)` lookups.
 */
export default function useAreaHandlers() {
  const { areas, addArea, updateArea, deleteArea } = useAreas();

  useServerHandler("addArea", (params) =>
    // Two modes, matching the op: `data: null` creates a default area, a
    // non-null `data` is a MATERIALIZED APPEND of that exact entity.
    // `requireAppendIndex` is enforced by the provider, where `nextIdRef`
    // lives, so area ids stay their array index.
    addArea(params.data ?? null, params.addToHistory ?? true, {
      requireAppendIndex: true,
    }),
  );

  useServerHandler("updateArea", (params) => {
    const areaToUpdate = areas.find((a) => a.id === parseInt(params.id, 10));
    if (!areaToUpdate) {
      throw new Error(`Area with id "${params.id}" not found`);
    }
    updateArea(areaToUpdate.id, params.updates);
  });

  useServerHandler("deleteArea", (params) => {
    const areaToDelete = areas.find((a) => a.id === parseInt(params.id, 10));
    if (!areaToDelete) {
      throw new Error(`Area with id "${params.id}" not found`);
    }
    deleteArea(areaToDelete.id, params.addToHistory ?? true);
  });
}
