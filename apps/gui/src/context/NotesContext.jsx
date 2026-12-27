import { createContext, useState, useCallback, useEffect, useRef } from "react";
import {
  Action,
  ObjectType,
  defaultNoteTheme,
  noteWidth,
} from "../data/constants";
import { useUndoRedo, useTransform, useSelect } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { cascadePosition } from "../utils/rect";
import { useTranslation } from "react-i18next";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";

export const NotesContext = createContext(null);

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setNotes` is in the list because the
 * document-level user paths — import, clear, open, version restore — go
 * through it and nothing else.
 */
const MUTATIONS = ["setNotes", "addNote", "updateNote", "deleteNote"];

export default function NotesContextProvider({ children }) {
  const { t } = useTranslation();
  const [notes, setNotes] = useState([]);
  const { transform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { selectedElement, setSelectedElement } = useSelect();

  // Next available numeric id, advanced SYNCHRONOUSLY so two adds inside one
  // React batch cannot collide, and re-synced from state on every commit.
  // Note ids ARE their array index.
  const nextIdRef = useRef(0);
  useEffect(() => {
    nextIdRef.current = notes.length;
  }, [notes]);

  useEffect(() => syncCommittedCollection("notes", notes), [notes]);

  /**
   * @param data                        `null` -> build a default note; an entity -> insert THAT
   *                                    entity at `data.id`, re-packing the index ids.
   * @param addToHistory                push an undo entry.
   * @param options.requireAppendIndex  enforce `data.id === <next index>` (materialized remote push).
   */
  const addNote = (data, addToHistory = true, options = {}) => {
    const { requireAppendIndex = false } = options ?? {};
    let created;
    if (data) {
      if (requireAppendIndex && data.id !== nextIdRef.current) {
        throw new Error(
          `addNote with data must carry the next index as its id: expected ${nextIdRef.current}, got ${data.id}`,
        );
      }
      created = data;
      nextIdRef.current += 1;
      setNotes((prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((n, i) => ({ ...n, id: i }));
      });
      submitDerivedCollection("notes", (prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((n, i) => ({ ...n, id: i }));
      });
    } else {
      const height = 88;
      const id = nextIdRef.current;
      nextIdRef.current = id + 1;
      created = {
        id,
        ...cascadePosition(
          { x: transform.pan.x, y: transform.pan.y - height / 2 },
          notes,
        ),
        title: `note_${id}`,
        content: "",
        locked: false,
        color: defaultNoteTheme,
        height,
        width: noteWidth,
      };
      setNotes((prev) => [...prev, created]);
      submitOp({ type: "addNote", data: created });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.NOTE,
          data: created,
          message: t("add_note"),
        },
      ]);
      setRedoStack([]);
    }
    return created;
  };

  const deleteNote = (id, addToHistory = true) => {
    if (addToHistory) {
      Toast.success(t("note_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.NOTE,
          data: notes[id],
          message: t("delete_note", { noteTitle: notes[id]?.title }),
        },
      ]);
      setRedoStack([]);
    }
    // The removal re-packs the numeric index ids, locally and on the backend.
    setNotes((prev) =>
      prev.filter((e) => e.id !== id).map((e, i) => ({ ...e, id: i })),
    );
    submitOp({ type: "deleteNote", id: String(id) });
    if (id === selectedElement.id) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: -1,
        open: false,
      }));
    }
  };

  const updateNote = useCallback((id, values) => {
    setNotes((prev) =>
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
    submitOp({ type: "updateNote", id: String(id), updates: values });
  }, []);

  return (
    <NotesContext.Provider
      value={guardMutations(
        {
          notes,
          setNotes,
          updateNote,
          addNote,
          deleteNote,
          notesCount: notes.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </NotesContext.Provider>
  );
}
