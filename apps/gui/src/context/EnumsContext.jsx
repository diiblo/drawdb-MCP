import { createContext, useEffect, useState } from "react";
import { Action, ObjectType } from "../data/constants";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { useUndoRedo } from "../hooks";
import { nanoid } from "nanoid";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";

export const EnumsContext = createContext(null);

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setEnums` is in the list because the
 * document-level user paths — import, clear, open, version restore — go
 * through it and nothing else.
 */
const MUTATIONS = ["setEnums", "addEnum", "updateEnum", "deleteEnum"];

export default function EnumsContextProvider({ children }) {
  const { t } = useTranslation();
  const [enums, setEnums] = useState([]);
  const { setUndoStack, setRedoStack } = useUndoRedo();

  // Keep the submit layer's view of `enums` tied to what the editor committed
  // - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("enums", enums), [enums]);

  // `data`, when provided, is an undo/redo restore payload of the shape
  // { index, enum } - the enum object (with its original nanoid id) is
  // re-inserted at its original position.
  const addEnum = (data, addToHistory = true) => {
    let created;
    if (data) {
      created = data.enum;
      setEnums((prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.enum);
        return temp;
      });
      // Splice-at-index is not an op, so the backend gets the resulting ARRAY.
      // DERIVED, so repeated restores in one tick compose.
      submitDerivedCollection("enums", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.enum);
        return temp;
      });
    } else {
      created = {
        id: nanoid(),
        name: `enum_${enums.length}`,
        values: [],
      };
      setEnums((prev) => [...prev, created]);
      // MATERIALIZED add: the exact enum the GUI committed, id included.
      submitOp({ type: "addEnum", data: created });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          data: {
            index: data?.index ?? enums.length,
            enum: created,
          },
          element: ObjectType.ENUM,
          message: t("add_enum"),
        },
      ]);
      setRedoStack([]);
    }
    return created;
  };

  const deleteEnum = (id, addToHistory = true) => {
    const enumIndex = enums.findIndex((e) => e.id === id);
    if (addToHistory) {
      Toast.success(t("enum_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.ENUM,
          data: {
            index: enumIndex,
            enum: enums[enumIndex],
          },
          message: t("delete_enum", {
            enumName: enums[enumIndex]?.name,
          }),
        },
      ]);
      setRedoStack([]);
    }
    setEnums((prev) => prev.filter((e) => e.id !== id));
    submitOp({ type: "deleteEnum", id });
  };

  const updateEnum = (id, values) => {
    setEnums((prev) =>
      prev.map((e) => (e.id === id ? { ...e, ...values } : e)),
    );
    submitOp({ type: "updateEnum", id, updates: values });
  };

  return (
    <EnumsContext.Provider
      value={guardMutations(
        {
          enums,
          setEnums,
          addEnum,
          updateEnum,
          deleteEnum,
          enumsCount: enums.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </EnumsContext.Provider>
  );
}
