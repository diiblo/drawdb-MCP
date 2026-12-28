import { describe, expect, it } from "vitest";
import type { Context } from "@rekog/mcp-nest";

import type { DrawDBClientService } from "../../src/drawdb";
import type { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import { FakeStore, makeService, seqIds } from "../diagram-state/helpers";
import { AddTableTool } from "../../src/mcp/primitives/essential/tools/add-table.tool";
import { ImportSQLTool } from "../../src/mcp/primitives/essential/tools/import-sql.tool";
import { ExportMigrationTool } from "../../src/mcp/primitives/essential/tools/export-migration.tool";
import { ExportMermaidTool } from "../../src/mcp/primitives/essential/tools/export-mermaid.tool";
import { ExportDocumentationTool } from "../../src/mcp/primitives/essential/tools/export-documentation.tool";
import { ValidateDiagramTool } from "../../src/mcp/primitives/essential/tools/validate-diagram.tool";
import { AutoLayoutTool } from "../../src/mcp/primitives/essential/tools/auto-layout.tool";
import { AutoRelationshipsTool } from "../../src/mcp/primitives/essential/tools/auto-relationships.tool";

class FakeClient {
  readonly pushes: { command: string; params: any }[] = [];
  isConnected(): boolean {
    return false;
  }
  async push(command: string, params: unknown): Promise<void> {
    this.pushes.push({ command, params });
  }
}

const context = {
  reportProgress: async () => undefined,
} as unknown as Context;

interface Harness {
  service: DiagramStateService;
  client: FakeClient;
  drawdb: DrawDBClientService;
}

async function setup(): Promise<Harness> {
  const service = await makeService(new FakeStore(), seqIds());
  const client = new FakeClient();
  return { service, client, drawdb: client as unknown as DrawDBClientService };
}

async function addTable(
  h: Harness,
  name: string,
  fields: any[],
  opts: { x?: number; y?: number; locked?: boolean } = {},
): Promise<string> {
  const tool = new AddTableTool(h.service, h.drawdb);
  const normalized = fields.map((f) => ({
    primary: false,
    unique: false,
    notNull: false,
    increment: false,
    default: "",
    check: "",
    comment: "",
    ...f,
  }));
  const res = await tool.addTable(
    { name, fields: normalized, ...opts },
    context,
  );
  if (opts.locked) {
    await h.service.apply({
      type: "updateTable",
      id: res.tableId,
      updates: { locked: true },
    });
  }
  return res.tableId;
}

describe("WAF-61 optional MCP tools", () => {
  it("import_sql parses SQL DDL, pushes importDiagram, and supports merge + schemaQueryResult + warnings", async () => {
    const h = await setup();
    const tool = new ImportSQLTool(h.service, h.drawdb);

    const res = await tool.importSQL(
      {
        sql: `
          CREATE TYPE role_enum AS ENUM ('admin', 'member');
          CREATE TABLE users (id SERIAL PRIMARY KEY, role role_enum NOT NULL);
          CREATE TABLE posts (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id));
        `,
        sourceDatabase: "postgresql",
        clearCurrent: true,
      },
      context,
    );

    expect(res.success).toBe(true);
    expect(res.database).toBe("postgresql");
    expect(res.imported).toMatchObject({
      tableCount: 2,
      relationshipCount: 1,
      enumCount: 1,
    });
    expect(h.client.pushes.at(-1)?.command).toBe("importDiagram");

    const merged = await tool.importSQL(
      {
        sql: `CREATE TABLE comments (id SERIAL PRIMARY KEY, post_id INT REFERENCES posts(id));`,
        sourceDatabase: "postgresql",
        clearCurrent: false,
      },
      context,
    );
    expect(merged.imported.tableCount).toBe(3);
    expect(merged.imported.relationshipCount).toBe(2);

    const fromSchema = await tool.importSQL(
      {
        sourceDatabase: "postgresql",
        clearCurrent: true,
        schemaQueryResult: JSON.stringify({
          tables: [
            {
              name: "metrics",
              comment: "",
              fields: [
                { name: "id", type: "int4", primary: true, notNull: true },
                { name: "payload", type: "weird_custom_col" },
              ],
              indices: [],
            },
          ],
          relationships: [],
          enums: [],
          skipped: { views: 1 },
        }),
      },
      context,
    );
    expect(fromSchema.imported.tableCount).toBe(1);
    expect(fromSchema.warnings?.length).toBeGreaterThan(0);

    await expect(tool.importSQL({}, context)).rejects.toThrow();
  });

  it("auto_relationships infers missing FK edges and avoids duplicates", async () => {
    const h = await setup();
    await addTable(h, "users", [
      { name: "id", type: "INT", primary: true, notNull: true },
    ]);
    await addTable(h, "orders", [
      { name: "id", type: "INT", primary: true, notNull: true },
      { name: "user_id", type: "INT", notNull: true },
    ]);

    const tool = new AutoRelationshipsTool(h.service, h.drawdb);
    const first = await tool.autoRelationships({}, context);
    expect(first.addedCount).toBe(1);
    expect(h.service.getState().relationships).toHaveLength(1);
    expect(h.client.pushes.at(-1)?.command).toBe("addRelationship");

    const second = await tool.autoRelationships({}, context);
    expect(second.addedCount).toBe(0);
  });

  it("auto_layout repositions unlocked tables and preserves locked tables", async () => {
    const h = await setup();
    const lockedId = await addTable(
      h,
      "users",
      [{ name: "id", type: "INT", primary: true, notNull: true }],
      { x: 123, y: 456, locked: true },
    );
    const freeId = await addTable(
      h,
      "orders",
      [
        { name: "id", type: "INT", primary: true, notNull: true },
        { name: "user_id", type: "INT", notNull: true },
      ],
      { x: 123, y: 456 },
    );
    await new AutoRelationshipsTool(h.service, h.drawdb).autoRelationships(
      {},
      context,
    );

    const res = await new AutoLayoutTool(h.service, h.drawdb).autoLayout(
      { showComments: true },
      context,
    );
    expect(res.success).toBe(true);
    expect(res.updatedCount).toBe(1);

    const state = h.service.getState();
    expect(state.tables.find((t) => t.id === lockedId)).toMatchObject({
      x: 123,
      y: 456,
    });
    const moved = state.tables.find((t) => t.id === freeId)!;
    expect(moved.x !== 123 || moved.y !== 456).toBe(true);
    expect(h.client.pushes.at(-1)).toMatchObject({
      command: "updateTable",
      params: { id: freeId, updates: { x: moved.x, y: moved.y } },
    });
  });

  it("validate_diagram reports structural issues and passes on valid schemas", async () => {
    const h = await setup();
    await addTable(h, "users", [
      { name: "id", type: "INT", primary: true, notNull: true },
    ]);
    const tool = new ValidateDiagramTool(h.service);

    const ok = await tool.validateDiagram({}, context);
    expect(ok.valid).toBe(true);
    expect(ok.issueCount).toBe(0);

    await addTable(h, "broken", [{ name: "title", type: "VARCHAR" }]);
    const bad = await tool.validateDiagram({}, context);
    expect(bad.valid).toBe(false);
    expect(bad.issues.some((i) => i.code === "no_primary_key")).toBe(true);
  });

  it("export_mermaid, export_documentation, and export_migration produce valid artifacts", async () => {
    const h = await setup();
    await new ImportSQLTool(h.service, h.drawdb).importSQL(
      {
        sql: `CREATE TABLE users (id SERIAL PRIMARY KEY, email VARCHAR(255) NOT NULL);`,
        sourceDatabase: "postgresql",
        clearCurrent: true,
      },
      context,
    );
    const beforeSnapshot = structuredClone(h.service.getState());

    await h.service.apply({
      type: "addField",
      tableId: h.service.getState().tables[0]!.id,
      field: {
        id: "f_nickname",
        name: "nickname",
        type: "VARCHAR",
        size: 64,
        default: "",
        check: "",
        primary: false,
        unique: false,
        notNull: false,
        increment: false,
        comment: "",
      },
    });

    const mermaid = await new ExportMermaidTool(h.service).exportMermaid(
      {},
      context,
    );
    expect(mermaid.mermaid).toContain("erDiagram");
    expect(mermaid.mermaid).toContain("nickname");

    const doc = await new ExportDocumentationTool(
      h.service,
    ).exportDocumentation({ title: "Billing DB" }, context);
    expect(doc.markdown).toContain("# Billing DB documentation");
    expect(doc.markdown).toContain("```mermaid");

    const migration = await new ExportMigrationTool(h.service).exportMigration(
      { from: JSON.stringify(beforeSnapshot) },
      context,
    );
    expect(migration.changeCount).toBeGreaterThan(0);
    expect(migration.up).toContain('ADD COLUMN "nickname"');
    expect(migration.down).toContain('DROP COLUMN "nickname"');
  });
});
