import { describe, expect, it, vi } from "vitest";
import { DB } from "../src/data/constants";
import * as ops from "../src/sync/ops";
import { applyDiagramPlan } from "../src/utils/dbml/applyPlan";
import { parseDbml } from "../src/utils/dbml/parse";
import { appendViews, buildViewSQL } from "../src/utils/views";

describe("GUI pure domain utilities", () => {
  it("builds and appends PostgreSQL materialized view DDL", () => {
    const tables = [
      {
        id: "t1",
        name: "users",
        fields: [
          { id: "f1", name: "id", type: "INT" },
          { id: "f2", name: "active", type: "BOOLEAN" },
        ],
      },
    ];
    const view = {
      id: "v1",
      name: "active_users",
      baseTableId: "t1",
      joins: [],
      columns: [{ id: "c1", tableId: "t1", fieldId: "f1", alias: "user_id" }],
      conditions: [
        {
          id: "w1",
          connector: "AND",
          tableId: "t1",
          fieldId: "f2",
          operator: "=",
          value: "true",
        },
      ],
      materialized: true,
      comment: "Active users only",
    };

    const body = buildViewSQL(view, tables, DB.POSTGRES);
    expect(body).toContain('SELECT\n  "users"."id" AS "user_id"');
    expect(body).toContain('FROM "users"');
    expect(body).toContain('WHERE "users"."active" = true');

    const sql = appendViews(
      'CREATE TABLE "users" ("id" INT);',
      { tables, views: [view], database: DB.POSTGRES },
      DB.POSTGRES,
    );
    expect(sql).toContain('CREATE MATERIALIZED VIEW "active_users" AS');
    expect(sql).toContain(
      `COMMENT ON MATERIALIZED VIEW "active_users" IS 'Active users only';`,
    );
  });

  it("parses DBML v2 tables, indexes, and relationships", () => {
    const parsed = parseDbml(`
      Table users {
        id int [pk, increment]
        email varchar(255) [unique, not null]
        indexes {
          (email) [name: 'idx_users_email', unique]
        }
      }
      Table posts {
        id int [pk]
        user_id int [ref: > users.id]
      }
    `);

    expect(parsed.tables.map((t) => t.name)).toEqual(["users", "posts"]);
    expect(parsed.tables[0].fields[1]).toMatchObject({
      name: "email",
      type: "VARCHAR",
      size: "255",
      unique: true,
      notNull: true,
    });
    expect(parsed.tables[0].indices).toEqual([
      { name: "idx_users_email", fields: ["email"], unique: true },
    ]);
    expect(parsed.relationships).toHaveLength(1);
    expect(parsed.relationships[0]).toMatchObject({
      startTableName: "posts",
      endTableName: "users",
    });
  });

  it("submits enums collection when applyDiagramPlan updates enums", () => {
    const submitSpy = vi
      .spyOn(ops, "submitCollection")
      .mockImplementation(() => {});
    const setEnums = vi.fn();
    const enums = [{ id: "e1", name: "role", values: ["admin", "user"] }];
    try {
      applyDiagramPlan([{ target: "enums", enums }], { setEnums });
      expect(setEnums).toHaveBeenCalledWith(enums);
      expect(submitSpy).toHaveBeenCalledWith("enums", enums);
    } finally {
      submitSpy.mockRestore();
    }
  });
});
