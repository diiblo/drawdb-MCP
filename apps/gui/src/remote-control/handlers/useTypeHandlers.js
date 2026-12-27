import { useTypes } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for custom-type commands:
 * addType / updateType / deleteType. PostgreSQL-only entities.
 */
export default function useTypeHandlers() {
  const { types, addType, updateType, deleteType } = useTypes();

  useServerHandler("addType", (params) => {
    if (params.data != null) {
      return addType(
        { index: types.length, type: params.data },
        params.addToHistory ?? true,
      );
    }
    return addType(null, params.addToHistory ?? true);
  });

  useServerHandler("updateType", (params) => {
    updateType(params.id, params.updates);
  });

  useServerHandler("deleteType", (params) => {
    const typeToDelete = types.find((t) => t.id === params.id);
    if (!typeToDelete) {
      throw new Error(`Type with id "${params.id}" not found`);
    }
    deleteType(typeToDelete.id, params.addToHistory ?? true);
  });
}
