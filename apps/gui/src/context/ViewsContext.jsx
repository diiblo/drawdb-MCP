import { createContext, useEffect, useState } from "react";
import { Action, ObjectType, defaultBlue } from "../data/constants";
import { useTransform, useUndoRedo, useSelect } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { nanoid } from "nanoid";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";

export const ViewsContext = createContext(null);

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setViews` is in the list because the
 * document-level user paths — import, clear, open, version restore — go
 * through it and nothing else.
 */
const MUTATIONS = ["setViews", "addView", "updateView", "deleteView"];

export default function ViewsContextProvider({ children }) {
  const { t } = useTranslation();
  const [views, setViews] = useState([]);
  const { transform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { selectedElement, setSelectedElement } = useSelect();

  // Keep the submit layer's view of `views` tied to what the editor committed
  // - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("views", views), [views]);

  const addView = (data, addToHistory = true) => {
    let created;
    if (data) {
      created = data.view;
      setViews((prev) => {
        const temp = prev.slice();
        temp.splice(data.index ?? prev.length, 0, data.view);
        return temp;
      });
      // Splice-at-index is not an op, so the backend gets the resulting ARRAY.
      submitDerivedCollection("views", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index ?? prev.length, 0, data.view);
        return temp;
      });
    } else {
      const id = nanoid();
      created = {
        id,
        name: `view_${views.length}`,
        x: transform.pan.x,
        y: transform.pan.y,
        baseTableId: null,
        joins: [],
        columns: [],
        conditions: [],
        comment: "",
        materialized: false,
        color: defaultBlue,
        locked: false,
      };
      setViews((prev) => [...prev, created]);
      // MATERIALIZED add: the exact view the GUI committed, id included.
      submitOp({ type: "addView", data: created });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.VIEW,
          data: { view: created, index: data?.index ?? views.length },
          message: t("add_view"),
        },
      ]);
      setRedoStack([]);
    }
    return created;
  };

  const deleteView = (id, addToHistory = true) => {
    const index = views.findIndex((v) => v.id === id);
    if (index === -1) return;

    if (addToHistory) {
      Toast.success(t("view_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.VIEW,
          data: { view: views[index], index },
          message: t("delete_view", { viewName: views[index].name }),
        },
      ]);
      setRedoStack([]);
    }
    setViews((prev) => prev.filter((v) => v.id !== id));
    submitOp({ type: "deleteView", id });
    if (
      selectedElement.element === ObjectType.VIEW &&
      selectedElement.id === id
    ) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: -1,
        open: false,
      }));
    }
  };

  const updateView = (id, updatedValues) => {
    setViews((prev) =>
      prev.map((v) => (v.id === id ? { ...v, ...updatedValues } : v)),
    );
    submitOp({ type: "updateView", id, updates: updatedValues });
  };

  return (
    <ViewsContext.Provider
      value={guardMutations(
        {
          views,
          setViews,
          addView,
          updateView,
          deleteView,
          viewsCount: views.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </ViewsContext.Provider>
  );
}
