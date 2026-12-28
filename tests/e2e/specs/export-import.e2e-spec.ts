import * as fs from "fs";
import * as path from "path";
import { callTool } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

const FIXTURES_DIR = path.resolve(__dirname, "..", "fixtures");

interface ToolResult {
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), "utf-8");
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

describe("Canonical fixtures and export/import round-trips", () => {
  beforeEach(async () => {
    await resetDiagram();
  });

  afterAll(async () => {
    await resetDiagram();
  });

  it("imports PostgreSQL canonical SQL fixture and validates/exports SQL, Mermaid, Docs and migrations", async () => {
    const pgSql = readFixture("postgres-canonical.sql");
    const imported = expectSuccess(
      await callTool("import_sql", {
        sql: pgSql,
        sourceDatabase: "postgresql",
        clearCurrent: true,
      }),
      "import_sql postgres-canonical.sql",
    );
    expect(imported.database).toBe("postgresql");
    expect(imported.imported).toMatchObject({
      tableCount: 4,
      relationshipCount: 3,
      enumCount: 1,
    });

    const validation = expectSuccess(
      await callTool("validate_diagram"),
      "validate_diagram",
    );
    expect(validation.valid).toBe(true);

    const exportedSql = String(
      expectSuccess(await callTool("export_sql"), "export_sql postgres").sql,
    );
    expect(exportedSql).toContain('CREATE TYPE "account_role" AS ENUM');
    expect(exportedSql).toContain('CREATE TABLE IF NOT EXISTS "users"');
    expect(exportedSql).toContain('CREATE TABLE IF NOT EXISTS "post_tags"');

    const mermaid = String(
      expectSuccess(await callTool("export_mermaid"), "export_mermaid").mermaid,
    );
    expect(mermaid).toContain("erDiagram");
    expect(mermaid).toContain("posts }o--|| users : references");

    const docs = String(
      expectSuccess(
        await callTool("export_documentation", { title: "Blog Fixture" }),
        "export_documentation",
      ).markdown,
    );
    expect(docs).toContain("# Blog Fixture documentation");
    expect(docs).toContain("PostgreSQL");

    // Snapshot before adding an audit column and verifying up/down SQL migration.
    const beforeJson = String(
      expectSuccess(
        await callTool("export_diagram", { formatted: false }),
        "export_diagram before",
      ).json,
    );
    const summary = expectSuccess(await callTool("get_diagram"), "get_diagram")
      .summary as { tables: Array<{ id: string; name: string }> };
    const usersTable = summary.tables.find((t) => t.name === "users")!;
    expectSuccess(
      await callTool("add_field", {
        tableId: usersTable.id,
        name: "last_login_ip",
        type: "VARCHAR",
        size: 45,
      }),
      "add_field last_login_ip",
    );

    const migration = expectSuccess(
      await callTool("export_migration", { from: beforeJson }),
      "export_migration",
    );
    expect(Number(migration.changeCount)).toBeGreaterThan(0);
    expect(String(migration.up)).toContain("last_login_ip");
    expect(String(migration.down)).toContain("last_login_ip");
  });

  it("imports MySQL and SQLite canonical SQL fixtures with dialect-specific SQL export", async () => {
    const mysqlSql = readFixture("mysql-canonical.sql");
    const mysqlImported = expectSuccess(
      await callTool("import_sql", {
        sql: mysqlSql,
        sourceDatabase: "mysql",
        clearCurrent: true,
      }),
      "import_sql mysql-canonical.sql",
    );
    expect(mysqlImported.database).toBe("mysql");
    expect(mysqlImported.imported).toMatchObject({
      tableCount: 2,
      relationshipCount: 1,
    });
    const mysqlExport = String(
      expectSuccess(await callTool("export_sql"), "export_sql mysql").sql,
    );
    expect(mysqlExport).toContain("CREATE TABLE IF NOT EXISTS `customers`");
    expect(mysqlExport).toContain("CREATE TABLE IF NOT EXISTS `orders`");

    const sqliteSql = readFixture("sqlite-canonical.sql");
    const sqliteImported = expectSuccess(
      await callTool("import_sql", {
        sql: sqliteSql,
        sourceDatabase: "sqlite",
        clearCurrent: true,
      }),
      "import_sql sqlite-canonical.sql",
    );
    expect(sqliteImported.database).toBe("sqlite");
    expect(sqliteImported.imported).toMatchObject({
      tableCount: 2,
      relationshipCount: 1,
    });
    const sqliteExport = String(
      expectSuccess(await callTool("export_sql"), "export_sql sqlite").sql,
    );
    expect(sqliteExport).toContain('CREATE TABLE IF NOT EXISTS "notebooks"');
    expect(sqliteExport).toContain('CREATE TABLE IF NOT EXISTS "entries"');
  });

  it("round-trips canonical DBML fixture to a fixed point", async () => {
    const canonicalDbml = readFixture("export-import-canonical.dbml");
    expectSuccess(
      await callTool("set_database", { database: "postgresql" }),
      "set_database postgresql",
    );
    const firstImport = expectSuccess(
      await callTool("import_dbml", {
        dbml: canonicalDbml,
        clearCurrent: true,
      }),
      "import_dbml 1",
    );
    expect(firstImport.imported).toMatchObject({
      tableCount: 2,
      relationshipCount: 1,
      enumCount: 1,
    });

    const firstExport = String(
      expectSuccess(await callTool("export_dbml"), "export_dbml 1").dbml,
    );
    expectSuccess(
      await callTool("import_dbml", {
        dbml: firstExport,
        clearCurrent: true,
      }),
      "import_dbml 2",
    );
    const secondExport = String(
      expectSuccess(await callTool("export_dbml"), "export_dbml 2").dbml,
    );
    expect(secondExport).toBe(firstExport);
  });

  it("round-trips 9-key canonical views-and-header JSON fixture without loss", async () => {
    const fixtureJson = readFixture("views-and-header.json");
    const expected = JSON.parse(fixtureJson) as Record<string, unknown>;

    const imported = expectSuccess(
      await callTool("import_diagram", {
        json: fixtureJson,
        clearCurrent: true,
      }),
      "import_diagram views-and-header.json",
    );
    expect(imported.imported).toMatchObject({
      tableCount: 2,
      relationshipCount: 1,
      areaCount: 1,
      noteCount: 1,
      enumCount: 1,
      typeCount: 1,
      viewCount: 1,
    });

    const exportedSql = String(
      expectSuccess(await callTool("export_sql"), "export_sql fixture").sql,
    );
    expect(exportedSql).toContain("-- Canonical fixture header");
    expect(exportedSql).toContain("SET search_path TO public;");
    expect(exportedSql).toContain('CREATE TYPE "role_kind" AS ENUM');
    expect(exportedSql).toContain("CREATE TYPE audit_stamp AS");
    expect(exportedSql).toContain('CREATE OR REPLACE VIEW "v_user_posts"');
    expect(exportedSql).toContain(
      'INNER JOIN "users" ON "posts"."user_id" = "users"."id"',
    );

    const exportedDiagram = expectSuccess(
      await callTool("export_diagram", { formatted: false }),
      "export_diagram views-and-header",
    );
    const roundTripped = JSON.parse(String(exportedDiagram.json)) as Record<
      string,
      unknown
    >;
    expect(roundTripped).toEqual(expected);
  });
});
