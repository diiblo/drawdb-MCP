import { callTool } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

interface ToolResult {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

interface DiagramSnapshot {
  database: string;
  sqlHeader: string;
  tables: Array<{
    id: string;
    name: string;
    x: number;
    y: number;
    color: string;
    comment: string;
    indices: Array<{ name: string; fields: string[]; unique: boolean }>;
    fields: Array<{
      id: string;
      name: string;
      type: string;
      size?: string | number;
      default: unknown;
      check: string;
      comment: string;
      primary: boolean;
      unique: boolean;
      notNull: boolean;
      increment: boolean;
    }>;
  }>;
  relationships: Array<{
    id: string;
    name: string;
    cardinality: string;
    updateConstraint: string;
    deleteConstraint: string;
  }>;
  areas: Array<{ id: number; name: string; color: string; width: number }>;
  notes: Array<{ id: number; title: string; content: string }>;
  enums: Array<{ id: string; name: string; values: string[] }>;
  types: Array<{
    id: string;
    name: string;
    comment?: string;
    fields: Array<{ name: string; type: string }>;
  }>;
  views: Array<{
    id: string;
    name: string;
    baseTableId: string | null;
    materialized?: boolean;
  }>;
}

function expectSuccess(result: unknown, label: string): ToolResult {
  if (
    !result ||
    typeof result !== "object" ||
    (result as ToolResult).success !== true
  ) {
    throw new Error(`${label} failed: ${JSON.stringify(result)}`);
  }
  return result as ToolResult;
}

function expectFailure(result: unknown, label: string): ToolResult {
  if (
    !result ||
    typeof result !== "object" ||
    (result as ToolResult).success !== false
  ) {
    throw new Error(
      `Expected ${label} to fail, got: ${JSON.stringify(result)}`,
    );
  }
  return result as ToolResult;
}

async function snapshot(): Promise<DiagramSnapshot> {
  const exported = expectSuccess(
    await callTool("export_diagram", { formatted: false }),
    "export_diagram",
  );
  return JSON.parse(String(exported.json)) as DiagramSnapshot;
}

describe("Complete entity specifications over MCP", () => {
  beforeEach(async () => {
    await resetDiagram();
  });

  afterAll(async () => {
    await resetDiagram();
  });

  it("handles full CRUD and validation errors for tables, fields, and relationships", async () => {
    expectSuccess(
      await callTool("set_database", { database: "postgresql" }),
      "set_database",
    );

    const users = expectSuccess(
      await callTool("add_table", {
        name: "users",
        x: 40,
        y: 60,
        color: "#225588",
        comment: "User directory",
        fields: [
          {
            name: "id",
            type: "INT",
            primary: true,
            unique: true,
            notNull: true,
            increment: true,
          },
        ],
      }),
      "add_table users",
    );
    const usersId = String(users.tableId);

    const fetched = expectSuccess(
      await callTool("get_table", { tableId: usersId }),
      "get_table users",
    );
    expect((fetched.table as { name: string }).name).toBe("users");

    const emailField = expectSuccess(
      await callTool("add_field", {
        tableId: usersId,
        name: "email",
        type: "VARCHAR",
        size: 160,
        unique: true,
        notNull: true,
      }),
      "add_field email",
    );
    const emailFieldId = String(emailField.fieldId);

    expectSuccess(
      await callTool("update_field", {
        tableId: usersId,
        fieldId: emailFieldId,
        size: 255,
        default: "'anon@example.com'",
        check: "email LIKE '%@%'",
        comment: "Contact email",
      }),
      "update_field email",
    );

    expectSuccess(
      await callTool("update_table", {
        tableId: usersId,
        name: "accounts",
        x: 100,
        y: 120,
        indices: [
          { name: "idx_accounts_email", fields: ["email"], unique: true },
        ],
      }),
      "update_table accounts",
    );

    const orders = expectSuccess(
      await callTool("add_table", {
        name: "orders",
        fields: [
          { name: "id", type: "INT", primary: true, notNull: true },
          { name: "account_id", type: "INT", notNull: true },
        ],
      }),
      "add_table orders",
    );
    const ordersId = String(orders.tableId);

    let snap = await snapshot();
    const accountIdField = snap.tables
      .find((t) => t.id === ordersId)!
      .fields.find((f) => f.name === "account_id")!;
    const pkField = snap.tables
      .find((t) => t.id === usersId)!
      .fields.find((f) => f.name === "id")!;

    const rel = expectSuccess(
      await callTool("add_relationship", {
        name: "fk_orders_account",
        startTableId: ordersId,
        startFieldId: accountIdField.id,
        endTableId: usersId,
        endFieldId: pkField.id,
        cardinality: "many_to_one",
        updateConstraint: "No action",
        deleteConstraint: "Cascade",
      }),
      "add_relationship",
    );
    const relId = String(rel.relationshipId);

    expectSuccess(
      await callTool("update_relationship", {
        relationshipId: relId,
        cardinality: "one_to_one",
        updateConstraint: "Cascade",
      }),
      "update_relationship",
    );

    snap = await snapshot();
    expect(snap.tables).toHaveLength(2);
    expect(snap.tables.find((t) => t.id === usersId)?.name).toBe("accounts");
    expect(snap.tables.find((t) => t.id === usersId)?.indices).toHaveLength(1);
    expect(snap.relationships[0]).toMatchObject({
      cardinality: "one_to_one",
      updateConstraint: "Cascade",
      deleteConstraint: "Cascade",
    });

    expectSuccess(
      await callTool("delete_relationship", { relationshipId: relId }),
      "delete_relationship",
    );
    expectSuccess(
      await callTool("delete_field", {
        tableId: usersId,
        fieldId: emailFieldId,
      }),
      "delete_field",
    );
    expectSuccess(
      await callTool("delete_table", { tableId: ordersId }),
      "delete_table orders",
    );
    expectFailure(
      await callTool("get_table", { tableId: ordersId }),
      "get_table missing",
    );

    snap = await snapshot();
    expect(snap.relationships).toHaveLength(0);
    expect(snap.tables).toHaveLength(1);
  });

  it("handles areas and notes lifecycle with index compaction", async () => {
    expectSuccess(
      await callTool("add_area", { name: "Zone A", width: 220 }),
      "add_area A",
    );
    expectSuccess(
      await callTool("add_area", { name: "Zone B", width: 260 }),
      "add_area B",
    );
    expectSuccess(
      await callTool("add_area", { name: "Zone C", width: 300 }),
      "add_area C",
    );
    expectSuccess(
      await callTool("update_area", {
        areaId: "1",
        name: "Zone B Updated",
        color: "#0ea5e9",
      }),
      "update_area 1",
    );
    expectSuccess(
      await callTool("delete_area", { areaId: "0" }),
      "delete_area 0",
    );

    expectSuccess(
      await callTool("add_note", { title: "Note 0", content: "First" }),
      "add_note 0",
    );
    expectSuccess(
      await callTool("add_note", { title: "Note 1", content: "Second" }),
      "add_note 1",
    );
    expectSuccess(
      await callTool("update_note", {
        noteId: "1",
        title: "Note 1 Edited",
        content: "Updated content",
      }),
      "update_note 1",
    );
    expectSuccess(
      await callTool("delete_note", { noteId: "0" }),
      "delete_note 0",
    );

    const snap = await snapshot();
    expect(snap.areas.map((a) => ({ id: a.id, name: a.name }))).toEqual([
      { id: 0, name: "Zone B Updated" },
      { id: 1, name: "Zone C" },
    ]);
    expect(snap.notes.map((n) => ({ id: n.id, title: n.title }))).toEqual([
      { id: 0, title: "Note 1 Edited" },
    ]);
  });

  it("handles PostgreSQL enums, custom types, views, sqlHeader, and dialect guards", async () => {
    expectFailure(
      await callTool("add_enum", { name: "bad_enum", values: ["a"] }),
      "add_enum on generic",
    );
    expectSuccess(
      await callTool("set_database", { database: "mysql" }),
      "set_database mysql",
    );
    expectFailure(
      await callTool("add_enum", { name: "bad_enum", values: ["a"] }),
      "add_enum on mysql",
    );
    expectFailure(
      await callTool("add_type", {
        name: "bad_type",
        fields: [{ name: "v", type: "TEXT" }],
      }),
      "add_type on mysql",
    );

    expectSuccess(
      await callTool("set_database", { database: "postgresql" }),
      "set_database postgresql",
    );

    const enumRes = expectSuccess(
      await callTool("add_enum", {
        name: "order_state",
        values: ["pending", "paid"],
      }),
      "add_enum",
    );
    const enumId = String(enumRes.enumId);

    expectSuccess(
      await callTool("update_enum", {
        enumId,
        values: ["pending", "paid", "shipped"],
      }),
      "update_enum",
    );

    const typeRes = expectSuccess(
      await callTool("add_type", {
        name: "money_amount",
        comment: "Monetary tuple",
        fields: [
          { name: "cents", type: "INT" },
          { name: "currency", type: "CHAR", size: 3 },
        ],
      }),
      "add_type",
    );
    const typeId = String(typeRes.typeId);

    expectSuccess(
      await callTool("update_type", {
        typeId,
        comment: "Updated monetary tuple",
      }),
      "update_type",
    );

    // Switching away from postgresql must refuse while enums or types exist.
    expectFailure(
      await callTool("set_database", { database: "mysql" }),
      "set_database mysql with enums/types",
    );

    const tbl = expectSuccess(
      await callTool("add_table", {
        name: "invoices",
        fields: [
          { name: "id", type: "INT", primary: true, notNull: true },
          { name: "total", type: "INT", notNull: true },
        ],
      }),
      "add_table invoices",
    );
    const viewRes = expectSuccess(
      await callTool("add_view", {
        name: "v_invoices",
        baseTableId: String(tbl.tableId),
        materialized: true,
      }),
      "add_view",
    );
    const viewId = String(viewRes.viewId);
    expectSuccess(
      await callTool("update_view", {
        viewId,
        name: "mv_invoices",
      }),
      "update_view",
    );
    expectSuccess(
      await callTool("set_sql_header", { sqlHeader: "-- pg header" }),
      "set_sql_header",
    );

    const sql = String(
      expectSuccess(await callTool("export_sql"), "export_sql").sql,
    );
    expect(sql).toContain("-- pg header");
    expect(sql).toContain('CREATE TYPE "order_state" AS ENUM');
    expect(sql).toContain("CREATE TYPE money_amount AS");
    expect(sql).toContain('CREATE MATERIALIZED VIEW "mv_invoices"');

    expectSuccess(await callTool("delete_view", { viewId }), "delete_view");
    expectSuccess(await callTool("delete_type", { typeId }), "delete_type");
    expectSuccess(await callTool("delete_enum", { enumId }), "delete_enum");

    // Now switching dialect succeeds cleanly.
    expectSuccess(
      await callTool("set_database", { database: "mysql" }),
      "set_database mysql after cleanup",
    );
  });
});
