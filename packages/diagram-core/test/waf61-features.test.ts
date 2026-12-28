import { describe, expect, it } from "vitest";
import {
  asCodecDiagram,
  autoArrange,
  createEmptyState,
  DB,
  exportDocumentation,
  exportMermaid,
  exportMigration,
  findAutoFKRelationships,
  fromSchemaQuery,
  getSchemaQuery,
  importSQL,
  validateDiagram,
  type DrawDBDiagram,
} from "../src/index.js";

function samplePostgresDiagram(): DrawDBDiagram {
  return {
    ...createEmptyState(),
    database: DB.POSTGRES,
    tables: [
      {
        id: "t_users",
        name: "users",
        x: 0,
        y: 0,
        color: "#175e7a",
        comment: "Registered accounts",
        indices: [],
        fields: [
          {
            id: "f_user_id",
            name: "id",
            type: "INT",
            default: "",
            check: "",
            primary: true,
            unique: true,
            notNull: true,
            increment: true,
            comment: "",
          },
          {
            id: "f_user_email",
            name: "email",
            type: "VARCHAR",
            size: 255,
            default: "",
            check: "",
            primary: false,
            unique: true,
            notNull: true,
            increment: false,
            comment: "",
          },
        ],
      },
      {
        id: "t_orders",
        name: "orders",
        x: 0,
        y: 0,
        color: "#175e7a",
        comment: "",
        indices: [],
        fields: [
          {
            id: "f_order_id",
            name: "id",
            type: "INT",
            default: "",
            check: "",
            primary: true,
            unique: true,
            notNull: true,
            increment: true,
            comment: "",
          },
          {
            id: "f_order_user_id",
            name: "user_id",
            type: "INT",
            default: "",
            check: "",
            primary: false,
            unique: false,
            notNull: true,
            increment: false,
            comment: "",
          },
        ],
      },
    ],
    relationships: [],
  };
}

describe("WAF-61 diagram-core features", () => {
  it("imports SQL DDL for PostgreSQL, MySQL, SQLite, and Oracle with warnings", () => {
    const pg = importSQL(
      `
      CREATE TYPE status_enum AS ENUM ('open', 'closed');
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE
      );
      CREATE TABLE posts (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status status_enum NOT NULL
      );
      `,
      { targetDatabase: DB.POSTGRES },
    );
    expect(pg.tables.map((t) => t.name)).toEqual(["users", "posts"]);
    expect(pg.relationships).toHaveLength(1);
    expect(pg.enums).toHaveLength(1);

    const mysql = importSQL(
      `
      CREATE TABLE categories (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(80) NOT NULL);
      CREATE TABLE items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        category_id INT,
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
      );
      `,
      { targetDatabase: DB.MYSQL },
    );
    expect(mysql.tables.map((t) => t.name)).toEqual(["categories", "items"]);
    expect(mysql.relationships).toHaveLength(1);

    const sqlite = importSQL(
      `CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);`,
      { targetDatabase: DB.SQLITE },
    );
    expect(sqlite.tables[0]?.name).toBe("notes");
    expect(sqlite.tables[0]?.fields[0]?.increment).toBe(true);

    const oracle = importSQL(
      `CREATE TABLE accounts (id NUMBER PRIMARY KEY, code VARCHAR2(32) NOT NULL);`,
      { targetDatabase: DB.ORACLESQL },
    );
    expect(oracle.tables[0]?.name).toBe("accounts");

    expect(() =>
      importSQL("CREATE TABLE x (id INT);", { targetDatabase: DB.GENERIC }),
    ).toThrow(/generic/i);
  });

  it("provides schema introspection query and parses schema query JSON", () => {
    const spec = getSchemaQuery(DB.POSTGRES);
    expect(spec.query).toContain("information_schema");
    expect(spec.minVersion.length).toBeGreaterThan(0);

    const imported = fromSchemaQuery(
      JSON.stringify({
        tables: [
          {
            name: "users",
            comment: "",
            fields: [
              { name: "id", type: "int4", primary: true, notNull: true },
              { name: "meta", type: "custom_unknown_type", notNull: false },
            ],
            indices: [],
          },
        ],
        relationships: [],
        enums: [],
        skipped: { views: 2 },
      }),
      DB.POSTGRES,
    );
    expect(imported.tables).toHaveLength(1);
    expect(imported.warnings.length).toBeGreaterThan(0);
  });

  it("finds automatic FK relationships without duplicating existing links", () => {
    const diagram = samplePostgresDiagram();
    const added = findAutoFKRelationships(
      diagram.tables,
      diagram.relationships,
    );
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      startTableId: "t_orders",
      startFieldId: "f_order_user_id",
      endTableId: "t_users",
      endFieldId: "f_user_id",
    });

    const secondPass = findAutoFKRelationships(diagram.tables, added);
    expect(secondPass).toHaveLength(0);
  });

  it("arranges tables without overlapping and validates diagram issues", () => {
    const diagram = samplePostgresDiagram();
    diagram.relationships = findAutoFKRelationships(diagram.tables);

    const positions = autoArrange(diagram.tables, diagram.relationships);
    expect(positions).toHaveLength(2);
    const [p1, p2] = positions;
    expect(p1?.x !== p2?.x || p1?.y !== p2?.y).toBe(true);

    const clean = validateDiagram(diagram);
    expect(clean.valid).toBe(true);
    expect(clean.issues).toHaveLength(0);

    const broken = samplePostgresDiagram();
    broken.tables.push({
      id: "t_nopk",
      name: "users",
      x: 0,
      y: 0,
      color: "#175e7a",
      comment: "",
      indices: [],
      fields: [],
    });
    const result = validateDiagram(broken);
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.code === "duplicate_table_by_name"),
    ).toBe(true);
    expect(result.issues.some((i) => i.code === "no_primary_key")).toBe(true);
  });

  it("exports Mermaid, Markdown documentation, and SQL migrations (up/down)", () => {
    const before = samplePostgresDiagram();
    before.relationships = findAutoFKRelationships(before.tables);

    const mermaid = exportMermaid(asCodecDiagram(before));
    expect(mermaid).toContain("erDiagram");
    expect(mermaid).toContain("orders }o--|| users : references");

    const doc = exportDocumentation(asCodecDiagram(before), {
      title: "Shop Schema",
    });
    expect(doc).toContain("# Shop Schema documentation");
    expect(doc).toContain("PostgreSQL");
    expect(doc).toContain("```mermaid");

    const after = samplePostgresDiagram();
    after.relationships = [...before.relationships];
    after.tables[0]!.fields.push({
      id: "f_user_bio",
      name: "bio",
      type: "TEXT",
      default: "",
      check: "",
      primary: false,
      unique: false,
      notNull: false,
      increment: false,
      comment: "",
    });

    const migration = exportMigration(
      asCodecDiagram(before),
      asCodecDiagram(after),
      DB.POSTGRES,
    );
    expect(migration.changeCount).toBeGreaterThan(0);
    expect(migration.up).toContain('ALTER TABLE "users" ADD COLUMN "bio" TEXT');
    expect(migration.down).toContain('ALTER TABLE "users" DROP COLUMN "bio"');
  });
});
