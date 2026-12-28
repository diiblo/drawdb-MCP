import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

interface ToolResult {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

interface DiagramSummary {
  database: string;
  tableCount: number;
  relationshipCount: number;
  areaCount: number;
  noteCount: number;
  enumCount: number;
  typeCount: number;
  viewCount: number;
  tables: Array<{ id: string; name: string; fieldCount: number }>;
  relationships: Array<{ id: string; name: string; cardinality: string }>;
}

interface DiagramJson {
  database: string;
  tables: Array<{ id: string; name: string; fields: unknown[] }>;
  relationships: unknown[];
  areas: unknown[];
  notes: Array<{ id: number; content: string }>;
  enums: unknown[];
  types: unknown[];
  views: Array<{ id: string; name: string; baseTableId: string | null }>;
  sqlHeader: string;
}

function expectSuccess(result: unknown, context: string): ToolResult {
  if (
    !result ||
    typeof result !== "object" ||
    (result as ToolResult).success !== true
  ) {
    throw new Error(`${context} failed: ${JSON.stringify(result)}`);
  }
  return result as ToolResult;
}

async function getSummary(): Promise<DiagramSummary> {
  const result = expectSuccess(await callTool("get_diagram"), "get_diagram");
  return result.summary as DiagramSummary;
}

async function createPostsAndUsers(): Promise<{
  usersId: string;
  postsId: string;
}> {
  const users = expectSuccess(
    await callTool("add_table", {
      name: "users",
      fields: [
        { name: "id", type: "INTEGER", primary: true, increment: true },
        {
          name: "email",
          type: "VARCHAR",
          size: 120,
          unique: true,
          notNull: true,
        },
      ],
    }),
    "add_table users",
  );
  const posts = expectSuccess(
    await callTool("add_table", {
      name: "posts",
      fields: [
        { name: "id", type: "INTEGER", primary: true, increment: true },
        { name: "user_id", type: "INTEGER", notNull: true },
        { name: "title", type: "VARCHAR", size: 200 },
      ],
    }),
    "add_table posts",
  );
  const usersId = String(users.tableId);
  const postsId = String(posts.tableId);
  type FieldRef = { name: string; id: string };
  const fieldId = (fieldIds: unknown, name: string): string => {
    const found = (fieldIds as FieldRef[]).find((field) => field.name === name);
    if (!found) throw new Error(`field ${name} not found in add_table result`);
    return found.id;
  };

  expectSuccess(
    await callTool("add_relationship", {
      name: "fk_posts_user",
      startTableId: postsId,
      startFieldId: fieldId(posts.fieldIds, "user_id"),
      endTableId: usersId,
      endFieldId: fieldId(users.fieldIds, "id"),
      cardinality: "many_to_one",
    }),
    "add_relationship",
  );
  return { usersId, postsId };
}

describe("MCP tools over HTTP (short e2e)", () => {
  beforeEach(async () => {
    await resetDiagram();
  });

  afterAll(async () => {
    await resetDiagram();
  });

  it("lists the full tool set", async () => {
    const tools = await listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toHaveLength(41);
    for (const expected of [
      "add_table",
      "add_field",
      "add_relationship",
      "add_view",
      "get_views",
      "set_sql_header",
      "export_sql",
      "export_dbml",
      "import_dbml",
      "import_sql",
      "export_migration",
      "export_mermaid",
      "export_documentation",
      "validate_diagram",
      "auto_layout",
      "auto_relationships",
      "export_diagram",
      "import_diagram",
      "add_area",
      "add_note",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("creates, updates and deletes tables, fields and relationships", async () => {
    await createPostsAndUsers();

    const createdUsersId = (await getSummary()).tables.find(
      (t) => t.name === "users",
    )?.id as string;
    const field = expectSuccess(
      await callTool("add_field", {
        tableId: createdUsersId,
        name: "display_name",
        type: "VARCHAR",
        size: 80,
      }),
      "add_field",
    );
    expect(typeof field.fieldId).toBe("string");

    let summary = await getSummary();
    expect(summary.database).toBe("generic");
    expect(summary.tableCount).toBe(2);
    expect(summary.relationshipCount).toBe(1);
    expect(summary.tables.find((t) => t.name === "users")?.fieldCount).toBe(3);

    const usersId = summary.tables.find((t) => t.name === "users")
      ?.id as string;
    expectSuccess(
      await callTool("update_table", { tableId: usersId, name: "accounts" }),
      "update_table",
    );
    summary = await getSummary();
    expect(summary.tables.map((t) => t.name).sort()).toEqual([
      "accounts",
      "posts",
    ]);

    const accountsId = summary.tables.find((t) => t.name === "accounts")
      ?.id as string;
    expectSuccess(
      await callTool("update_field", {
        tableId: accountsId,
        fieldId: field.fieldId,
        name: "full_name",
      }),
      "update_field",
    );

    const postsId = summary.tables.find((t) => t.name === "posts")
      ?.id as string;
    expectSuccess(
      await callTool("delete_table", { tableId: postsId }),
      "delete_table",
    );
    summary = await getSummary();
    expect(summary.tableCount).toBe(1);
    expect(summary.relationshipCount).toBe(0);

    expectSuccess(
      await callTool("delete_table", { tableId: accountsId }),
      "delete_table accounts",
    );
    expect((await getSummary()).tableCount).toBe(0);
  });

  it("manages views and the SQL header, and export_sql carries both", async () => {
    const { usersId } = await createPostsAndUsers();
    const users = (await getSummary()).tables.find((t) => t.name === "users");
    expect(users).toBeDefined();

    const added = expectSuccess(
      await callTool("add_view", {
        name: "active_users",
        baseTableId: usersId,
      }),
      "add_view",
    );
    expect(typeof added.viewId).toBe("string");

    expectSuccess(
      await callTool("update_view", {
        viewId: added.viewId,
        comment: "one row per user",
      }),
      "update_view",
    );

    const views = expectSuccess(await callTool("get_views"), "get_views");
    expect(views.viewCount).toBe(1);
    expect((views.views as Array<{ name: string }>)[0].name).toBe(
      "active_users",
    );

    expectSuccess(
      await callTool("set_sql_header", { sqlHeader: "-- e2e header comment" }),
      "set_sql_header",
    );
    const sql = expectSuccess(await callTool("export_sql", {}), "export_sql");
    expect(String(sql.sql)).toContain("-- e2e header comment");
    expect(String(sql.sql)).toContain("active_users");

    expectSuccess(
      await callTool("delete_view", { viewId: added.viewId }),
      "delete_view",
    );
    expect(
      expectSuccess(await callTool("get_views"), "get_views").viewCount,
    ).toBe(0);
  });

  it("round-trips DBML through export and import to a fixed point", async () => {
    await createPostsAndUsers();

    const first = expectSuccess(
      await callTool("export_dbml", {}),
      "export_dbml",
    );
    const dbml = String(first.dbml);
    expect(dbml).toContain("users");
    expect(dbml).toContain("posts");

    await resetDiagram();
    expect((await getSummary()).tableCount).toBe(0);

    expectSuccess(
      await callTool("import_dbml", { dbml, clearCurrent: true }),
      "import_dbml",
    );
    const summary = await getSummary();
    expect(summary.tableCount).toBe(2);
    expect(summary.relationshipCount).toBe(1);

    const second = String(
      expectSuccess(await callTool("export_dbml", {}), "export_dbml 2").dbml,
    );
    expectSuccess(
      await callTool("import_dbml", { dbml: second, clearCurrent: true }),
      "import_dbml 2",
    );
    const third = String(
      expectSuccess(await callTool("export_dbml", {}), "export_dbml 3").dbml,
    );
    expect(third).toBe(second);
  });

  it("round-trips JSON export/import, preserving views and sqlHeader", async () => {
    const { usersId } = await createPostsAndUsers();
    expectSuccess(
      await callTool("add_view", { name: "v_users", baseTableId: usersId }),
      "add_view",
    );
    expectSuccess(
      await callTool("set_sql_header", {
        sqlHeader: "-- json round-trip header",
      }),
      "set_sql_header",
    );

    const firstExport = expectSuccess(
      await callTool("export_diagram", { formatted: false }),
      "export_diagram",
    );
    const json = String(firstExport.json);
    const parsed = JSON.parse(json) as DiagramJson;
    expect(parsed.tables).toHaveLength(2);
    expect(parsed.relationships).toHaveLength(1);
    expect(parsed.views).toHaveLength(1);
    expect(parsed.sqlHeader).toBe("-- json round-trip header");

    await resetDiagram();
    expect((await getSummary()).tableCount).toBe(0);

    expectSuccess(
      await callTool("import_diagram", { json, clearCurrent: true }),
      "import_diagram",
    );

    const secondExport = expectSuccess(
      await callTool("export_diagram", { formatted: false }),
      "export_diagram 2",
    );
    const second = JSON.parse(String(secondExport.json)) as DiagramJson;
    expect(second).toEqual(parsed);

    const summary = await getSummary();
    expect(summary.tableCount).toBe(2);
    expect(summary.relationshipCount).toBe(1);
    expect(summary.viewCount).toBe(1);
    expect(
      expectSuccess(await callTool("get_views"), "get_views").viewCount,
    ).toBe(1);
  });

  it("supports import_sql, auto_relationships, auto_layout, validate_diagram, and extra exports", async () => {
    const imported = expectSuccess(
      await callTool("import_sql", {
        sourceDatabase: "postgresql",
        clearCurrent: true,
        sql: `
          CREATE TABLE users (id SERIAL PRIMARY KEY, email VARCHAR(255) NOT NULL UNIQUE);
          CREATE TABLE orders (id SERIAL PRIMARY KEY, user_id INT NOT NULL);
        `,
      }),
      "import_sql",
    );
    expect(imported.imported).toMatchObject({ tableCount: 2 });

    const baseline = expectSuccess(
      await callTool("export_diagram", { formatted: false }),
      "export_diagram baseline",
    );

    const rels = expectSuccess(
      await callTool("auto_relationships"),
      "auto_relationships",
    );
    expect(rels.addedCount).toBe(1);

    const arranged = expectSuccess(
      await callTool("auto_layout"),
      "auto_layout",
    );
    expect(arranged.success).toBe(true);

    const validation = expectSuccess(
      await callTool("validate_diagram"),
      "validate_diagram",
    );
    expect(validation.valid).toBe(true);

    const mermaid = expectSuccess(
      await callTool("export_mermaid"),
      "export_mermaid",
    );
    expect(String(mermaid.mermaid)).toContain("erDiagram");

    const doc = expectSuccess(
      await callTool("export_documentation", { title: "E2E Schema" }),
      "export_documentation",
    );
    expect(String(doc.markdown)).toContain("# E2E Schema documentation");

    const migration = expectSuccess(
      await callTool("export_migration", { from: String(baseline.json) }),
      "export_migration",
    );
    expect(Number(migration.changeCount)).toBeGreaterThan(0);
    expect(String(migration.up)).toContain("FOREIGN KEY");
  });
});
