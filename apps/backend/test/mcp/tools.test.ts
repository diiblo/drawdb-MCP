// Coverage for the MCP tool catalogue: every tool is constructed by hand with
// a real DiagramStateService (fake store) and a fake GUI client, then called
// with a stub MCP context. Each write is checked twice: the committed state
// changed, and the matching push reached the GUI client.

import { describe, expect, it } from "vitest";
import type { Context } from "@rekog/mcp-nest";

import type { DrawDBClientService } from "../../src/drawdb";
import type { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import { FakeStore, makeService, seqIds } from "../diagram-state/helpers";
import { AddTableTool } from "../../src/mcp/primitives/essential/tools/add-table.tool";
import { UpdateTableTool } from "../../src/mcp/primitives/essential/tools/update-table.tool";
import { DeleteTableTool } from "../../src/mcp/primitives/essential/tools/delete-table.tool";
import { GetTableTool } from "../../src/mcp/primitives/essential/tools/get-table.tool";
import { GetDiagramTool } from "../../src/mcp/primitives/essential/tools/get-diagram.tool";
import { AddFieldTool } from "../../src/mcp/primitives/essential/tools/add-field.tool";
import { UpdateFieldTool } from "../../src/mcp/primitives/essential/tools/update-field.tool";
import { DeleteFieldTool } from "../../src/mcp/primitives/essential/tools/delete-field.tool";
import { AddRelationshipTool } from "../../src/mcp/primitives/essential/tools/add-relationship.tool";
import { UpdateRelationshipTool } from "../../src/mcp/primitives/essential/tools/update-relationship.tool";
import { DeleteRelationshipTool } from "../../src/mcp/primitives/essential/tools/delete-relationship.tool";
import { AddAreaTool } from "../../src/mcp/primitives/essential/tools/add-area.tool";
import { UpdateAreaTool } from "../../src/mcp/primitives/essential/tools/update-area.tool";
import { DeleteAreaTool } from "../../src/mcp/primitives/essential/tools/delete-area.tool";
import { AddNoteTool } from "../../src/mcp/primitives/essential/tools/add-note.tool";
import { UpdateNoteTool } from "../../src/mcp/primitives/essential/tools/update-note.tool";
import { DeleteNoteTool } from "../../src/mcp/primitives/essential/tools/delete-note.tool";
import { AddEnumTool } from "../../src/mcp/primitives/essential/tools/add-enum.tool";
import { UpdateEnumTool } from "../../src/mcp/primitives/essential/tools/update-enum.tool";
import { DeleteEnumTool } from "../../src/mcp/primitives/essential/tools/delete-enum.tool";
import { AddTypeTool } from "../../src/mcp/primitives/essential/tools/add-type.tool";
import { UpdateTypeTool } from "../../src/mcp/primitives/essential/tools/update-type.tool";
import { DeleteTypeTool } from "../../src/mcp/primitives/essential/tools/delete-type.tool";
import { SetDatabaseTool } from "../../src/mcp/primitives/essential/tools/set-database.tool";
import { SetSqlHeaderTool } from "../../src/mcp/primitives/essential/tools/set-sql-header.tool";
import { GetViewsTool } from "../../src/mcp/primitives/essential/tools/get-views.tool";
import { AddViewTool } from "../../src/mcp/primitives/essential/tools/add-view.tool";
import { UpdateViewTool } from "../../src/mcp/primitives/essential/tools/update-view.tool";
import { DeleteViewTool } from "../../src/mcp/primitives/essential/tools/delete-view.tool";
import { ExportSQLTool } from "../../src/mcp/primitives/essential/tools/export-sql.tool";
import { ExportDBMLTool } from "../../src/mcp/primitives/essential/tools/export-dbml.tool";
import { ExportDiagramTool } from "../../src/mcp/primitives/essential/tools/export-diagram.tool";
import { ImportDiagramTool } from "../../src/mcp/primitives/essential/tools/import-diagram.tool";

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
  fields?: any[],
): Promise<string> {
  const tool = new AddTableTool(h.service, h.drawdb);
  // The MCP layer parses tool inputs with their zod schema before calling the
  // method, which applies the field defaults; mirror that here.
  const normalized = fields?.map((f) => ({
    primary: false,
    unique: false,
    notNull: false,
    increment: false,
    default: "",
    check: "",
    comment: "",
    ...f,
  }));
  const result = await tool.addTable(
    { name, ...(normalized ? { fields: normalized } : {}) },
    context,
  );
  return result.tableId;
}

describe("table tools", () => {
  it("add_table creates a table, applies the fields and pushes addTable", async () => {
    const h = await setup();
    const tool = new AddTableTool(h.service, h.drawdb);

    const result = await tool.addTable(
      {
        name: "users",
        fields: [
          { name: "id", type: "INT", primary: true },
          { name: "email", type: "VARCHAR", size: 255, notNull: true },
        ],
        comment: "app users",
      },
      context,
    );

    expect(result.success).toBe(true);
    expect(result.fieldIds).toHaveLength(2);
    const table = h.service.getState().tables[0]!;
    expect(table.id).toBe(result.tableId);
    expect(table.name).toBe("users");
    expect(table.fields.map((f) => f.name)).toEqual(["id", "email"]);
    expect(table.comment).toBe("app users");
    expect(h.client.pushes[0]?.command).toBe("addTable");
    expect(h.client.pushes[0]?.params.data.name).toBe("users");
  });

  it("update_table, get_table and delete_table", async () => {
    const h = await setup();
    const tableId = await addTable(h, "users");

    const update = await new UpdateTableTool(h.service, h.drawdb).updateTable(
      { tableId, name: "accounts", comment: "renamed" },
      context,
    );
    expect(update.updates).toEqual({ name: "accounts", comment: "renamed" });
    expect(h.service.getState().tables[0]?.name).toBe("accounts");
    expect(h.client.pushes.at(-1)?.command).toBe("updateTable");

    const getTool = new GetTableTool(h.service);
    const byId = await getTool.getTable({ tableId }, context);
    expect(byId.table.name).toBe("accounts");
    const byName = await getTool.getTable({ tableName: "accounts" }, context);
    expect(byName.table.id).toBe(tableId);
    await expect(
      getTool.getTable({ tableId: "missing" }, context),
    ).rejects.toThrow();

    const summary = await new GetDiagramTool(h.service).getDiagram({}, context);
    expect(summary.summary.tableCount).toBe(1);
    expect(summary.summary.viewCount).toBe(0);

    const del = await new DeleteTableTool(h.service, h.drawdb).deleteTable(
      { tableId },
      context,
    );
    expect(del.success).toBe(true);
    expect(h.service.getState().tables).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteTable");
    await expect(
      new DeleteTableTool(h.service, h.drawdb).deleteTable(
        { tableId },
        context,
      ),
    ).rejects.toThrow();
  });
});

describe("field tools", () => {
  it("add_field, update_field, delete_field", async () => {
    const h = await setup();
    const tableId = await addTable(h, "users");

    const added = await new AddFieldTool(h.service, h.drawdb).addField(
      { tableId, name: "email", type: "VARCHAR", size: 255, notNull: true },
      context,
    );
    expect(added.success).toBe(true);
    const field = h.service
      .getState()
      .tables[0]!.fields.find((f) => f.id === added.fieldId)!;
    expect(field).toMatchObject({
      name: "email",
      type: "VARCHAR",
      size: 255,
      notNull: true,
    });
    expect(h.client.pushes.at(-1)?.command).toBe("addField");
    expect(h.client.pushes.at(-1)?.params.field.id).toBe(added.fieldId);

    await new UpdateFieldTool(h.service, h.drawdb).updateField(
      { tableId, fieldId: added.fieldId, name: "login", unique: true },
      context,
    );
    expect(
      h.service
        .getState()
        .tables[0]!.fields.find((f) => f.id === added.fieldId),
    ).toMatchObject({ name: "login", unique: true });
    expect(h.client.pushes.at(-1)?.command).toBe("updateField");

    await new DeleteFieldTool(h.service, h.drawdb).deleteField(
      { tableId, fieldId: added.fieldId },
      context,
    );
    expect(
      h.service
        .getState()
        .tables[0]!.fields.some((f) => f.id === added.fieldId),
    ).toBe(false);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteField");

    await expect(
      new DeleteFieldTool(h.service, h.drawdb).deleteField(
        { tableId, fieldId: "missing" },
        context,
      ),
    ).rejects.toThrow();
  });
});

describe("relationship tools", () => {
  it("add_relationship, update_relationship, delete_relationship", async () => {
    const h = await setup();
    const posts = await addTable(h, "posts");
    const users = await addTable(h, "users");
    const [postField, userField] = h.service
      .getState()
      .tables.map((t) => t.fields[0]!);

    const added = await new AddRelationshipTool(
      h.service,
      h.drawdb,
    ).addRelationship(
      {
        name: "fk_posts_user",
        startTableId: posts,
        startFieldId: postField!.id,
        endTableId: users,
        endFieldId: userField!.id,
        deleteConstraint: "Cascade",
      },
      context,
    );
    expect(added.success).toBe(true);
    expect(h.service.getState().relationships[0]).toMatchObject({
      id: added.relationshipId,
      cardinality: "many_to_one",
      deleteConstraint: "Cascade",
    });
    expect(h.client.pushes.at(-1)?.command).toBe("addRelationship");

    await new UpdateRelationshipTool(h.service, h.drawdb).updateRelationship(
      {
        relationshipId: added.relationshipId,
        name: "fk_author",
        cardinality: "one_to_many",
      },
      context,
    );
    expect(h.service.getState().relationships[0]).toMatchObject({
      name: "fk_author",
      cardinality: "one_to_many",
    });
    expect(h.client.pushes.at(-1)?.command).toBe("updateRelationship");

    await new DeleteRelationshipTool(h.service, h.drawdb).deleteRelationship(
      { relationshipId: added.relationshipId },
      context,
    );
    expect(h.service.getState().relationships).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteRelationship");
    await expect(
      new DeleteRelationshipTool(h.service, h.drawdb).deleteRelationship(
        { relationshipId: added.relationshipId },
        context,
      ),
    ).rejects.toThrow();
  });
});

describe("area and note tools", () => {
  it("add_area, update_area, delete_area", async () => {
    const h = await setup();
    const added = await new AddAreaTool(h.service, h.drawdb).addArea(
      { name: "auth", x: 10, y: 20, width: 300, height: 200 },
      context,
    );
    expect(added.areaId).toBe(0);
    expect(h.service.getState().areas[0]).toMatchObject({
      id: 0,
      name: "auth",
      width: 300,
      height: 200,
    });
    expect(h.client.pushes.at(-1)?.command).toBe("addArea");
    expect(h.client.pushes.at(-1)?.params.data.id).toBe(0);

    await new UpdateAreaTool(h.service, h.drawdb).updateArea(
      { areaId: "0", name: "identity" },
      context,
    );
    expect(h.service.getState().areas[0]?.name).toBe("identity");
    expect(h.client.pushes.at(-1)?.command).toBe("updateArea");

    await new DeleteAreaTool(h.service, h.drawdb).deleteArea(
      { areaId: "0" },
      context,
    );
    expect(h.service.getState().areas).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteArea");
    await expect(
      new DeleteAreaTool(h.service, h.drawdb).deleteArea(
        { areaId: "0" },
        context,
      ),
    ).rejects.toThrow();
  });

  it("add_note, update_note, delete_note", async () => {
    const h = await setup();
    const added = await new AddNoteTool(h.service, h.drawdb).addNote(
      { title: "todo", content: "add soft deletes" },
      context,
    );
    expect(added.noteId).toBe(0);
    expect(h.service.getState().notes[0]).toMatchObject({
      id: 0,
      title: "todo",
      content: "add soft deletes",
    });
    expect(h.client.pushes.at(-1)?.command).toBe("addNote");

    await new UpdateNoteTool(h.service, h.drawdb).updateNote(
      { noteId: "0", title: "done", color: "#ffd8a8" },
      context,
    );
    expect(h.service.getState().notes[0]).toMatchObject({
      title: "done",
      color: "#ffd8a8",
    });
    expect(h.client.pushes.at(-1)?.command).toBe("updateNote");

    await new DeleteNoteTool(h.service, h.drawdb).deleteNote(
      { noteId: "0" },
      context,
    );
    expect(h.service.getState().notes).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteNote");
    await expect(
      new DeleteNoteTool(h.service, h.drawdb).deleteNote(
        { noteId: "0" },
        context,
      ),
    ).rejects.toThrow();
  });
});

describe("enum and type tools", () => {
  it("set_database, enum tools and type tools on postgresql", async () => {
    const h = await setup();
    const setDb = await new SetDatabaseTool(h.service, h.drawdb).setDatabase(
      { database: "postgresql" },
      context,
    );
    expect(setDb.database).toBe("postgresql");
    expect(h.service.getState().database).toBe("postgresql");
    expect(h.client.pushes.at(-1)?.command).toBe("setDatabase");

    const enumAdded = await new AddEnumTool(h.service, h.drawdb).addEnum(
      { name: "user_status", values: ["active", "suspended"] },
      context,
    );
    expect(h.service.getState().enums[0]).toMatchObject({
      id: enumAdded.enumId,
      name: "user_status",
      values: ["active", "suspended"],
    });
    expect(h.client.pushes.at(-1)?.command).toBe("addEnum");

    await new UpdateEnumTool(h.service, h.drawdb).updateEnum(
      { enumId: enumAdded.enumId, values: ["active", "suspended", "deleted"] },
      context,
    );
    expect(h.service.getState().enums[0]?.values).toContain("deleted");
    expect(h.client.pushes.at(-1)?.command).toBe("updateEnum");

    await new DeleteEnumTool(h.service, h.drawdb).deleteEnum(
      { enumId: enumAdded.enumId },
      context,
    );
    expect(h.service.getState().enums).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteEnum");

    const typeAdded = await new AddTypeTool(h.service, h.drawdb).addType(
      {
        name: "address",
        fields: [
          { name: "city", type: "VARCHAR" },
          { name: "zip", type: "VARCHAR" },
        ],
        comment: "postal address",
      },
      context,
    );
    const storedType = h.service
      .getState()
      .types.find((t) => t.id === typeAdded.typeId)!;
    expect(storedType.name).toBe("address");
    expect(storedType.fields).toHaveLength(2);
    expect(h.client.pushes.at(-1)?.command).toBe("addType");

    await new UpdateTypeTool(h.service, h.drawdb).updateType(
      { typeId: typeAdded.typeId, comment: "updated" },
      context,
    );
    expect(h.service.getState().types[0]?.comment).toBe("updated");
    expect(h.client.pushes.at(-1)?.command).toBe("updateType");

    await new DeleteTypeTool(h.service, h.drawdb).deleteType(
      { typeId: typeAdded.typeId },
      context,
    );
    expect(h.service.getState().types).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteType");
    await expect(
      new DeleteTypeTool(h.service, h.drawdb).deleteType(
        { typeId: typeAdded.typeId },
        context,
      ),
    ).rejects.toThrow();
  });
});

describe("view tools", () => {
  it("add_view, get_views, update_view, delete_view", async () => {
    const h = await setup();
    await new SetDatabaseTool(h.service, h.drawdb).setDatabase(
      { database: "postgresql" },
      context,
    );
    const users = await addTable(h, "users", [
      { name: "id", type: "INT", primary: true },
      { name: "email", type: "VARCHAR", size: 255 },
    ]);
    const fields = h.service.getState().tables[0]!.fields;

    const added = await new AddViewTool(h.service, h.drawdb).addView(
      {
        name: "active_users",
        baseTableId: users,
        columns: [{ tableId: users, fieldId: fields[0]!.id }],
        conditions: [
          { tableId: users, fieldId: fields[1]!.id, operator: "IS NOT NULL" },
        ],
        materialized: true,
      },
      context,
    );
    expect(added.success).toBe(true);
    const view = h.service.getState().views[0]!;
    expect(view).toMatchObject({
      id: added.viewId,
      name: "active_users",
      baseTableId: users,
      materialized: true,
    });
    expect(view.columns).toHaveLength(1);
    expect(h.client.pushes.at(-1)?.command).toBe("addView");
    expect(h.client.pushes.at(-1)?.params.data.id).toBe(added.viewId);

    const listed = await new GetViewsTool(h.service).getViews({}, context);
    expect(listed.viewCount).toBe(1);
    expect(listed.views[0].name).toBe("active_users");

    await new UpdateViewTool(h.service, h.drawdb).updateView(
      { viewId: added.viewId, name: "current_users", materialized: false },
      context,
    );
    expect(h.service.getState().views[0]).toMatchObject({
      name: "current_users",
      materialized: false,
    });
    expect(h.client.pushes.at(-1)?.command).toBe("updateView");

    await new DeleteViewTool(h.service, h.drawdb).deleteView(
      { viewId: added.viewId },
      context,
    );
    expect(h.service.getState().views).toEqual([]);
    expect(h.client.pushes.at(-1)?.command).toBe("deleteView");
    await expect(
      new DeleteViewTool(h.service, h.drawdb).deleteView(
        { viewId: added.viewId },
        context,
      ),
    ).rejects.toThrow();
  });
});

describe("export tools", () => {
  async function seeded(): Promise<Harness> {
    const h = await setup();
    await new SetDatabaseTool(h.service, h.drawdb).setDatabase(
      { database: "postgresql" },
      context,
    );
    const users = await addTable(h, "users", [
      { name: "id", type: "INT", primary: true },
      { name: "email", type: "VARCHAR", size: 255 },
    ]);
    const fields = h.service.getState().tables[0]!.fields;
    await new AddViewTool(h.service, h.drawdb).addView(
      {
        name: "user_emails",
        baseTableId: users,
        columns: [{ tableId: users, fieldId: fields[1]!.id }],
      },
      context,
    );
    await new SetSqlHeaderTool(h.service, h.drawdb).setSqlHeader(
      { sqlHeader: "-- generated by drawdb-mcp" },
      context,
    );
    return h;
  }

  it("set_sql_header commits and pushes the header", async () => {
    const h = await seeded();
    expect(h.service.getState().sqlHeader).toBe("-- generated by drawdb-mcp");
    expect(h.client.pushes.at(-1)).toMatchObject({
      command: "setSqlHeader",
      params: { sqlHeader: "-- generated by drawdb-mcp" },
    });
  });

  it("export_sql includes the sqlHeader, the view and its CREATE VIEW statement", async () => {
    const h = await seeded();
    const result = await new ExportSQLTool(h.service).exportSQL({}, context);

    expect(result.database).toBe("postgresql");
    expect(result.viewCount).toBe(1);
    expect(result.sql.startsWith("-- generated by drawdb-mcp")).toBe(true);
    expect(result.sql).toContain('CREATE TABLE IF NOT EXISTS "users"');
    expect(result.sql).toContain('CREATE OR REPLACE VIEW "user_emails" AS');
  });

  it("export_dbml renders the tables with the fork DBML engine", async () => {
    const h = await seeded();
    const result = await new ExportDBMLTool(h.service).exportDBML({}, context);

    expect(result.dbml).toContain("Table users");
    expect(result.dbml).toContain("email");
  });

  it("export_diagram serialises all nine state keys and a summary", async () => {
    const h = await seeded();
    const result = await new ExportDiagramTool(h.service).exportDiagram(
      { formatted: false },
      context,
    );
    const parsed = JSON.parse(result.json);

    expect(Object.keys(parsed)).toEqual(
      expect.arrayContaining([
        "database",
        "tables",
        "relationships",
        "areas",
        "notes",
        "enums",
        "types",
        "views",
        "sqlHeader",
      ]),
    );
    expect(parsed.views).toHaveLength(1);
    expect(parsed.sqlHeader).toBe("-- generated by drawdb-mcp");
    expect(result.summary).toMatchObject({ viewCount: 1, hasSqlHeader: true });
  });
});

describe("import_diagram against export_diagram", () => {
  it("round-trips views, sqlHeader and title and accepts subjectAreas/references", async () => {
    const source = await setup();
    await new SetDatabaseTool(source.service, source.drawdb).setDatabase(
      { database: "postgresql" },
      context,
    );
    const users = await addTable(source, "users", [
      { name: "id", type: "INT", primary: true },
      { name: "email", type: "VARCHAR", size: 255 },
    ]);
    const posts = await addTable(source, "posts");
    const [usersFields, postsFields] = source.service
      .getState()
      .tables.map((t) => t.fields);
    await new AddRelationshipTool(
      source.service,
      source.drawdb,
    ).addRelationship(
      {
        name: "fk_posts_user",
        startTableId: posts,
        startFieldId: postsFields[0]!.id,
        endTableId: users,
        endFieldId: usersFields[0]!.id,
      },
      context,
    );
    await new AddAreaTool(source.service, source.drawdb).addArea(
      { name: "core", x: 0, y: 0 },
      context,
    );
    await new AddViewTool(source.service, source.drawdb).addView(
      {
        name: "user_emails",
        baseTableId: users,
        columns: [{ tableId: users, fieldId: usersFields[1]!.id }],
      },
      context,
    );
    await new SetSqlHeaderTool(source.service, source.drawdb).setSqlHeader(
      { sqlHeader: "SET search_path TO public;" },
      context,
    );

    const exported = JSON.parse(
      (
        await new ExportDiagramTool(source.service).exportDiagram(
          { formatted: false },
          context,
        )
      ).json,
    );

    // Re-shape the export the way the GUI's own JSON export does: areas under
    // `subjectAreas`, relationships under `references`, plus a `title`.
    const guiPayload = {
      title: "app schema",
      database: exported.database,
      tables: exported.tables,
      references: exported.relationships,
      subjectAreas: exported.areas,
      notes: exported.notes,
      enums: exported.enums,
      types: exported.types,
      views: exported.views,
      sqlHeader: exported.sqlHeader,
    };

    const target = await setup();
    const result = await new ImportDiagramTool(
      target.service,
      target.drawdb,
    ).importDiagram({ json: JSON.stringify(guiPayload) }, context);

    expect(result.success).toBe(true);
    expect(result.imported).toMatchObject({
      database: "postgresql",
      tableCount: 2,
      relationshipCount: 1,
      areaCount: 1,
      viewCount: 1,
    });
    const state = target.service.getState();
    expect(state.areas).toHaveLength(1);
    expect(state.relationships).toHaveLength(1);
    expect(state.views).toHaveLength(1);
    expect(state.views[0]).toMatchObject({
      name: "user_emails",
      baseTableId: users,
    });
    expect(state.sqlHeader).toBe("SET search_path TO public;");
    expect((state as unknown as { title?: string }).title).toBe("app schema");
    expect(target.client.pushes.at(-1)?.command).toBe("importDiagram");

    // Exporting the imported state produces the same JSON again (title included).
    const reExported = JSON.parse(
      (
        await new ExportDiagramTool(target.service).exportDiagram(
          { formatted: false },
          context,
        )
      ).json,
    );
    expect(reExported).toMatchObject({
      title: "app schema",
      views: state.views,
      sqlHeader: state.sqlHeader,
      areas: state.areas,
      relationships: state.relationships,
    });
  });
});
