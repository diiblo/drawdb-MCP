import { createContext, useEffect, useState } from "react";
import { Action, ObjectType } from "../data/constants";
import { useUndoRedo } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { nanoid } from "nanoid";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";

export const TypesContext = createContext(null);

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setTypes` is in the list because the
 * document-level user paths — import, clear, open, version restore — go
 * through it and nothing else.
 */
const MUTATIONS = ["setTypes", "addType", "updateType", "deleteType"];

export default function TypesContextProvider({ children }) {
  const { t } = useTranslation();
  const [types, setTypes] = useState([]);
  const { setUndoStack, setRedoStack } = useUndoRedo();

  // Keep the submit layer's view of `types` tied to what the editor committed
  // - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("types", types), [types]);

  // `data`, when provided, is an undo/redo restore payload of the shape
  // { index, type } - the type object (with its original nanoid id) is
  // re-inserted at its original position.
  const addType = (data, addToHistory = true) => {
    let created;
    if (data) {
      created = data.type;
      setTypes((prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.type);
        return temp;
      });
      submitDerivedCollection("types", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.type);
        return temp;
      });
    } else {
      created = {
        id: nanoid(),
        name: `type_${types.length}`,
        fields: [],
        comment: "",
      };
      setTypes((prev) => [...prev, created]);
      // MATERIALIZED add: the exact type the GUI committed, id included.
      submitOp({ type: "addType", data: created });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          data: {
            index: data?.index ?? types.length,
            type: created,
          },
          action: Action.ADD,
          element: ObjectType.TYPE,
          message: t("add_type"),
        },
      ]);
      setRedoStack([]);
    }
    return created;
  };

  // `id` is normally a nanoid string. Numeric ids are still accepted for
  // legacy index-based callers (e.g. TypeField edits).
  const deleteType = (id, addToHistory = true) => {
    const deletedTypeIndex = types.findIndex((e, i) =>
      typeof id === "number" ? i === id : e.id === id,
    );
    if (addToHistory) {
      Toast.success(t("type_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.TYPE,
          data: { type: types[deletedTypeIndex], index: deletedTypeIndex },
          message: t("delete_type", {
            typeName: types[deletedTypeIndex]?.name,
          }),
        },
      ]);
      setRedoStack([]);
    }
    setTypes((prev) =>
      prev.filter((e, i) => (typeof id === "number" ? i !== id : e.id !== id)),
    );
    if (typeof id === "number") {
      // Nothing on the wire can express "delete by index", so the backend
      // gets the resulting ARRAY instead.
      submitDerivedCollection("types", (prev) =>
        prev.filter((e, i) => i !== id),
      );
    } else {
      submitOp({ type: "deleteType", id });
    }
  };

  const updateType = (id, values) => {
    if (typeof id === "number") {
      // UI-only legacy index shim - core is string-id only by design.
      setTypes((prev) =>
        prev.map((item, index) =>
          index === id ? { ...item, ...values } : item,
        ),
      );
      submitDerivedCollection("types", (prev) =>
        prev.map((item, index) =>
          index === id ? { ...item, ...values } : item,
        ),
      );
      return;
    }
    setTypes((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...values } : item)),
    );
    if (values?.fields) {
      // A `fields` update carries field ids; ship the resulting ARRAY so the
      // backend stores exactly the ids the editor holds.
      submitDerivedCollection("types", (prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...values } : item)),
      );
    } else {
      submitOp({ type: "updateType", id, updates: values });
    }
  };

  return (
    <TypesContext.Provider
      value={guardMutations(
        {
          types,
          setTypes,
          addType,
          updateType,
          deleteType,
          typesCount: types.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </TypesContext.Provider>
  );
}
