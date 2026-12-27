import { Toast } from "@douyinfe/semi-ui";
import { createContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Action, ObjectType, defaultBlue } from "../data/constants";
import { useSelect, useTransform, useUndoRedo } from "../hooks";
import { cascadePosition } from "../utils/rect";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";

export const AreasContext = createContext(null);

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setAreas` is in the list because the
 * document-level user paths — import, clear, open, version restore — go
 * through it and nothing else.
 */
const MUTATIONS = ["setAreas", "addArea", "updateArea", "deleteArea"];

export default function AreasContextProvider({ children }) {
  const { t } = useTranslation();
  const [areas, setAreas] = useState([]);
  const { transform } = useTransform();
  const { selectedElement, setSelectedElement } = useSelect();
  const { setUndoStack, setRedoStack } = useUndoRedo();

  // Next available numeric id, advanced SYNCHRONOUSLY so two adds inside one
  // React batch cannot collide, and re-synced from state on every commit.
  // Area ids ARE their array index (the wire model the backend shares).
  const nextIdRef = useRef(0);
  useEffect(() => {
    nextIdRef.current = areas.length;
  }, [areas]);

  // Keep the submit layer's view of `areas` tied to what the editor committed
  // - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("areas", areas), [areas]);

  /**
   * @param data                        `null` -> build a default area; an entity -> insert THAT
   *                                    entity at `data.id`, re-packing the index ids.
   * @param addToHistory                push an undo entry.
   * @param options.requireAppendIndex  enforce `data.id === <next index>` before touching state
   *                                    (used by the materialized remote push).
   */
  const addArea = (data, addToHistory = true, options = {}) => {
    const { requireAppendIndex = false } = options ?? {};
    let created;
    if (data) {
      if (requireAppendIndex && data.id !== nextIdRef.current) {
        throw new Error(
          `addArea with data must carry the next index as its id: expected ${nextIdRef.current}, got ${data.id}`,
        );
      }
      created = data;
      nextIdRef.current += 1;
      setAreas((prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((a, i) => ({ ...a, id: i }));
      });
      // Splice-at-index + re-pack is not an op, so the backend gets the
      // resulting ARRAY. DERIVED, so repeated restores in one tick compose.
      submitDerivedCollection("areas", (prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((a, i) => ({ ...a, id: i }));
      });
    } else {
      const width = 200;
      const height = 200;
      const id = nextIdRef.current;
      nextIdRef.current = id + 1;
      created = {
        id,
        name: `area_${id}`,
        ...cascadePosition(
          { x: transform.pan.x - width / 2, y: transform.pan.y - height / 2 },
          areas,
        ),
        width,
        height,
        color: defaultBlue,
        locked: false,
      };
      setAreas((prev) => [...prev, created]);
      // MATERIALIZED add carrying the exact area that was committed.
      submitOp({ type: "addArea", data: created });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.AREA,
          data: created,
          message: t("add_area"),
        },
      ]);
      setRedoStack([]);
    }
    return created;
  };

  const deleteArea = (id, addToHistory = true) => {
    if (addToHistory) {
      const index = areas.findIndex((a) => a.id === id);
      Toast.success(t("area_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.AREA,
          data: areas[index],
          index,
          message: t("delete_area", { areaName: areas[index]?.name }),
        },
      ]);
      setRedoStack([]);
    }
    // The removal re-packs the numeric index ids, locally and on the backend
    // (the `deleteArea` op does the same re-pack).
    setAreas((prev) =>
      prev.filter((e) => e.id !== id).map((e, i) => ({ ...e, id: i })),
    );
    submitOp({ type: "deleteArea", id: String(id) });
    if (
      selectedElement.element === ObjectType.AREA &&
      id === selectedElement.id
    ) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: -1,
        open: false,
      }));
    }
  };

  const updateArea = (id, values) => {
    setAreas((prev) =>
      prev.map((t) => {
        if (t.id === id) {
          return {
            ...t,
            ...values,
          };
        }
        return t;
      }),
    );
    submitOp({ type: "updateArea", id: String(id), updates: values });
  };

  return (
    <AreasContext.Provider
      value={guardMutations(
        {
          areas,
          setAreas,
          updateArea,
          addArea,
          deleteArea,
          areasCount: areas.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </AreasContext.Provider>
  );
}
