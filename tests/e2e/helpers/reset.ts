import { callTool } from "./mcp";

interface ToolResult {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

const EMPTY_DIAGRAM = {
  database: "generic",
  tables: [],
  relationships: [],
  areas: [],
  notes: [],
  enums: [],
  types: [],
  views: [],
  sqlHeader: "",
};

/** Reset backend state through the MCP tools (import_diagram clears all 9 keys). */
export async function resetDiagram(): Promise<void> {
  const result = (await callTool("import_diagram", {
    json: JSON.stringify(EMPTY_DIAGRAM),
    clearCurrent: true,
  })) as ToolResult;

  if (result && result.success === false) {
    throw new Error(
      `resetDiagram failed: ${result.message ?? JSON.stringify(result)}`,
    );
  }
}
