import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Action, DB, ObjectType, defaultBlue } from "../data/constants";
import { useTransform, useUndoRedo, useSelect } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { nanoid } from "nanoid";
import { getRelationshipFields } from "../utils/utils";
import { cascadePosition } from "../utils/rect";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";

export const DiagramContext = createContext(null);
export const DiagramActionsContext = createContext(null);

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). The raw setters are in the list because the
 * document-level user paths — import, clear, open, version restore — go
 * through them and nothing else.
 */
const MUTATIONS = [
  "setTables",
  "addTable",
  "updateTable",
  "updateTables",
  "updateField",
  "deleteField",
  "deleteTable",
  "setRelationships",
  "addRelationship",
  "deleteRelationship",
  "updateRelationship",
  "setDatabase",
  "setSqlHeader",
];

export default function DiagramContextProvider({ children }) {
  const { t } = useTranslation();
  const [database, setDatabaseRaw] = useState(DB.GENERIC);
  const [tables, setTables] = useState([]);
  const [relationships, setRelationships] = useState([]);
  const [sqlHeader, setSqlHeaderRaw] = useState("");
  const { transform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { selectedElement, setSelectedElement } = useSelect();

  // Keep the submit layer's view of these collections tied to what the editor
  // actually committed - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("tables", tables), [tables]);
  useEffect(
    () => syncCommittedCollection("relationships", relationships),
    [relationships],
  );

  const setDatabase = useCallback((next) => {
    setDatabaseRaw(next);
    submitOp({ type: "setDatabase", database: next });
  }, []);

  const setSqlHeader = useCallback((next) => {
    setSqlHeaderRaw(next);
    submitOp({ type: "setSqlHeader", sqlHeader: next });
  }, []);

  const addTable = (data, addToHistory = true) => {
    if (data) {
      // TOLERANCE: a bare table (no `{ table, index }` shape) would splice
      // `undefined` into the array and submit a malformed collection.
      if (data.table == null) return undefined;
      // UI-only: an undo/redo restore, paste or duplicate re-inserting a
      // ready-made table at a recorded index. Not expressible as a core op.
      setTables((prev) => {
        const temp = prev.slice();
        temp.splice(data.index ?? prev.length, 0, data.table);
        return temp;
      });
      // ...so the backend gets the resulting ARRAY instead. DERIVED, so that
      // several restores in one tick compose; never computed from inside the
      // updater above.
      submitDerivedCollection("tables", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index ?? prev.length, 0, data.table);
        return temp;
      });
      if (addToHistory) {
        setUndoStack((prev) => [
          ...prev,
          {
            data,
            action: Action.ADD,
            element: ObjectType.TABLE,
            message: t("add_table"),
          },
        ]);
        setRedoStack([]);
      }
      return data.table;
    }

    const id = nanoid();
    const newTable = {
      id,
      name: `table_${id}`,
      ...cascadePosition(transform.pan, tables),
      locked: false,
      fields: [
        {
          name: "id",
          type: database === DB.GENERIC ? "INT" : "INTEGER",
          default: "",
          check: "",
          primary: true,
          unique: false,
          unsigned: true,
          notNull: true,
          increment: true,
          comment: "",
          id: nanoid(),
        },
      ],
      comment: "",
      indices: [],
      uniqueConstraints: [],
      color: defaultBlue,
      collapsed: false,
    };
    setTables((prev) => [...prev, newTable]);
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          data: { table: newTable, index: tables.length },
          action: Action.ADD,
          element: ObjectType.TABLE,
          message: t("add_table"),
        },
      ]);
      setRedoStack([]);
    }
    // MATERIALIZED add: the op carries the exact table the GUI just committed,
    // so the backend appends that entity verbatim instead of minting its own
    // ids, name and position.
    submitOp({ type: "addTable", data: newTable });
    return newTable;
  };

  const deleteTable = (id, addToHistory = true) => {
    if (addToHistory) {
      const rels = relationships.reduce((acc, r) => {
        if (r.startTableId === id || r.endTableId === id) {
          acc.push(r);
        }
        return acc;
      }, []);
      const deletedTable = tables.find((t) => t.id === id);
      const deletedTableIndex = tables.findIndex((t) => t.id === id);
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.TABLE,
          data: {
            table: deletedTable,
            relationship: rels,
            index: deletedTableIndex,
          },
          message: t("delete_table", { tableName: deletedTable.name }),
        },
      ]);
      setRedoStack([]);
      Toast.success(t("table_deleted"));
    }
    setRelationships((prevR) =>
      prevR.filter((e) => !(e.startTableId === id || e.endTableId === id)),
    );
    setTables((prev) => prev.filter((e) => e.id !== id));
    if (id === selectedElement.id) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: null,
        open: false,
      }));
    }
    // One op for both halves: the backend cascades the relationships itself.
    submitOp({ type: "deleteTable", id });
  };

  const updateTable = (id, updatedValues) => {
    setTables((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...updatedValues } : t)),
    );
    submitOp({ type: "updateTable", id, updates: updatedValues });
  };

  const updateTables = (updatesById) => {
    setTables((prev) =>
      prev.map((t) =>
        updatesById.has(t.id) ? { ...t, ...updatesById.get(t.id) } : t,
      ),
    );
    updatesById.forEach((updatedValues, id) => {
      submitOp({ type: "updateTable", id, updates: updatedValues });
    });
  };

  const updateField = (tid, fid, updatedValues) => {
    setTables((prev) =>
      prev.map((table) => {
        if (tid === table.id) {
          return {
            ...table,
            fields: table.fields.map((field) =>
              fid === field.id ? { ...field, ...updatedValues } : field,
            ),
          };
        }
        return table;
      }),
    );
    submitOp({
      type: "updateField",
      tableId: tid,
      fieldId: fid,
      updates: updatedValues,
    });
  };

  const deleteField = (field, tid, addToHistory = true) => {
    const { fields, name } = tables.find((t) => t.id === tid);
    const referencesField = (r) =>
      getRelationshipFields(r).some(
        (p) =>
          (r.startTableId === tid && p.startFieldId === field.id) ||
          (r.endTableId === tid && p.endFieldId === field.id),
      );
    if (addToHistory) {
      const rels = relationships.reduce((acc, r) => {
        if (referencesField(r)) {
          acc.push(r);
        }
        return acc;
      }, []);
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.EDIT,
          element: ObjectType.TABLE,
          component: "field_delete",
          tid: tid,
          data: {
            field: field,
            index: fields.findIndex((f) => f.id === field.id),
            relationship: rels,
          },
          message: t("edit_table", {
            tableName: name,
            extra: "[delete field]",
          }),
        },
      ]);
      setRedoStack([]);
    }
    setRelationships((prev) => prev.filter((e) => !referencesField(e)));
    setTables((prev) =>
      prev.map((t) =>
        t.id === tid
          ? { ...t, fields: t.fields.filter((e) => e.id !== field.id) }
          : t,
      ),
    );
    // One op for both halves: the backend cascades the relationships itself.
    submitOp({ type: "deleteField", tableId: tid, fieldId: field.id });
  };

  const addRelationship = (data, addToHistory = true) => {
    const created = data?.relationship ?? data;
    if (addToHistory) {
      setRelationships((prev) => {
        setUndoStack((prevUndo) => [
          ...prevUndo,
          {
            action: Action.ADD,
            element: ObjectType.RELATIONSHIP,
            data: {
              relationship: data,
              index: prevUndo.length,
            },
            message: t("add_relationship"),
          },
        ]);
        setRedoStack([]);
        return [...prev, data];
      });
      submitOp({ type: "addRelationship", data: created });
    } else {
      setRelationships((prev) => {
        const temp = prev.slice();
        temp.splice(
          data.index ?? data.id ?? temp.length,
          0,
          data.relationship || data,
        );
        return temp;
      });
      // Restore / paste re-inserting at a recorded index: the backend gets
      // the resulting ARRAY instead. DERIVED so cascaded restores compose.
      submitDerivedCollection("relationships", (prev) => {
        const temp = prev.slice();
        temp.splice(
          data.index ?? data.id ?? temp.length,
          0,
          data.relationship || data,
        );
        return temp;
      });
    }
    return created;
  };

  const deleteRelationship = (id, addToHistory = true) => {
    if (addToHistory) {
      const relationshipIndex = relationships.findIndex((r) => r.id === id);
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.RELATIONSHIP,
          data: {
            relationship: relationships[relationshipIndex],
            index: relationshipIndex,
          },
          message: t("delete_relationship", {
            refName: relationships[relationshipIndex].name,
          }),
        },
      ]);
      setRedoStack([]);
    }
    setRelationships((prev) => prev.filter((e) => e.id !== id));
    submitOp({ type: "deleteRelationship", id });
    if (
      selectedElement.element === ObjectType.RELATIONSHIP &&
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

  const updateRelationship = (id, updatedValues) => {
    setRelationships((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...updatedValues } : t)),
    );
    submitOp({ type: "updateRelationship", id, updates: updatedValues });
  };

  const latestActionsRef = useRef(null);
  latestActionsRef.current = {
    getTables: () => tables,
    getRelationships: () => relationships,
    addTable,
    updateTable,
    updateTables,
    updateField,
    deleteField,
    deleteTable,
    addRelationship,
    deleteRelationship,
    updateRelationship,
  };

  const actions = useMemo(
    () =>
      guardMutations(
        {
          ...Object.fromEntries(
            Object.keys(latestActionsRef.current).map((name) => [
              name,
              (...args) => latestActionsRef.current[name](...args),
            ]),
          ),
          setTables,
          setRelationships,
          setDatabase,
          setSqlHeader,
        },
        MUTATIONS,
      ),
    [setDatabase, setSqlHeader],
  );

  const value = useMemo(
    () => ({
      ...actions,
      tables,
      relationships,
      database,
      sqlHeader,
      tablesCount: tables.length,
      relationshipsCount: relationships.length,
    }),
    [actions, tables, relationships, database, sqlHeader],
  );

  return (
    <DiagramActionsContext.Provider value={actions}>
      <DiagramContext.Provider value={value}>
        {children}
      </DiagramContext.Provider>
    </DiagramActionsContext.Provider>
  );
}
