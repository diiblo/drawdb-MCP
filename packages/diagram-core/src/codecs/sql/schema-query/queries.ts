import { DB } from "../../../constants.js";

export interface SchemaQuerySpec {
  query: string;
  minVersion: string;
  cli: string;
  note?: string;
}

const mysqlQuery = String.raw`WITH
idx AS (
  SELECT s.TABLE_NAME, s.INDEX_NAME,
    MIN(s.NON_UNIQUE) = 0 AS is_unique,
    COUNT(*) AS n,
    SUM(s.COLUMN_NAME IS NULL) AS exprs,
    MIN(s.COLUMN_NAME) AS first_col,
    CONCAT('[', GROUP_CONCAT(JSON_QUOTE(s.COLUMN_NAME) ORDER BY s.SEQ_IN_INDEX), ']') AS cols,
    GROUP_CONCAT(s.COLUMN_NAME ORDER BY s.COLUMN_NAME) AS col_set
  FROM information_schema.STATISTICS s
  WHERE s.TABLE_SCHEMA = DATABASE()
  GROUP BY s.TABLE_NAME, s.INDEX_NAME
),
fld AS (
  SELECT c.TABLE_NAME, GROUP_CONCAT(JSON_OBJECT(
    'name', c.COLUMN_NAME,
    'type', CASE
      WHEN c.COLUMN_TYPE LIKE 'tinyint(1)%' THEN 'BOOLEAN'
      WHEN c.DATA_TYPE = 'int' THEN 'INTEGER'
      ELSE UPPER(c.DATA_TYPE) END,
    'size', CASE
      WHEN c.DATA_TYPE IN ('char', 'varchar', 'binary', 'varbinary') THEN c.CHARACTER_MAXIMUM_LENGTH
      WHEN c.DATA_TYPE IN ('decimal', 'numeric') THEN CONCAT(c.NUMERIC_PRECISION, ',', c.NUMERIC_SCALE)
      WHEN c.DATA_TYPE = 'bit' THEN c.NUMERIC_PRECISION
      ELSE '' END,
    'values', CASE WHEN c.DATA_TYPE IN ('enum', 'set') THEN CAST(CONCAT('[', REPLACE(JSON_QUOTE(REPLACE(REPLACE(
      SUBSTRING(c.COLUMN_TYPE, LOCATE('(', c.COLUMN_TYPE) + 2, CHAR_LENGTH(c.COLUMN_TYPE) - LOCATE('(', c.COLUMN_TYPE) - 3),
      ''',''', CHAR(1)), '''''', '''')), CONCAT(CHAR(92), 'u0001'), '","'), ']') AS JSON) END,
    'default', c.COLUMN_DEFAULT,
    'primary', c.COLUMN_KEY = 'PRI',
    'unique', EXISTS (SELECT 1 FROM idx WHERE idx.TABLE_NAME = c.TABLE_NAME
      AND idx.INDEX_NAME <> 'PRIMARY' AND idx.is_unique AND idx.n = 1 AND idx.first_col = c.COLUMN_NAME),
    'notNull', c.IS_NULLABLE = 'NO',
    'increment', c.EXTRA LIKE '%auto_increment%',
    'unsigned', c.COLUMN_TYPE LIKE '%unsigned%',
    'comment', c.COLUMN_COMMENT
  ) ORDER BY c.ORDINAL_POSITION) AS j
  FROM information_schema.COLUMNS c
  WHERE c.TABLE_SCHEMA = DATABASE()
  GROUP BY c.TABLE_NAME
),
ix AS (
  SELECT TABLE_NAME, GROUP_CONCAT(JSON_OBJECT(
    'name', INDEX_NAME, 'unique', is_unique, 'fields', CAST(cols AS JSON)
  ) ORDER BY INDEX_NAME) AS j
  FROM idx
  WHERE INDEX_NAME <> 'PRIMARY' AND exprs = 0 AND NOT (is_unique AND n = 1)
  GROUP BY TABLE_NAME
),
fk AS (
  SELECT k.CONSTRAINT_NAME, k.TABLE_NAME, k.REFERENCED_TABLE_NAME,
    CONCAT('[', GROUP_CONCAT(JSON_QUOTE(k.COLUMN_NAME) ORDER BY k.ORDINAL_POSITION), ']') AS start_cols,
    CONCAT('[', GROUP_CONCAT(JSON_QUOTE(k.REFERENCED_COLUMN_NAME) ORDER BY k.ORDINAL_POSITION), ']') AS end_cols,
    GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.COLUMN_NAME) AS col_set
  FROM information_schema.KEY_COLUMN_USAGE k
  WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_SCHEMA = DATABASE()
  GROUP BY k.CONSTRAINT_NAME, k.TABLE_NAME, k.REFERENCED_TABLE_NAME
)
SELECT /*+ SET_VAR(group_concat_max_len = 1073741824) */ JSON_OBJECT(
  'tables', CAST((SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'name', t.TABLE_NAME,
      'comment', t.TABLE_COMMENT,
      'fields', CAST(CONCAT('[', fld.j, ']') AS JSON),
      'indices', CAST(CONCAT('[', COALESCE(ix.j, ''), ']') AS JSON)
    ) ORDER BY t.TABLE_NAME), ''), ']')
    FROM information_schema.TABLES t
    JOIN fld ON fld.TABLE_NAME = t.TABLE_NAME
    LEFT JOIN ix ON ix.TABLE_NAME = t.TABLE_NAME
    WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE') AS JSON),
  'relationships', CAST((SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'name', fk.CONSTRAINT_NAME,
      'startTableName', fk.TABLE_NAME,
      'startFieldNames', CAST(fk.start_cols AS JSON),
      'endTableName', fk.REFERENCED_TABLE_NAME,
      'endFieldNames', CAST(fk.end_cols AS JSON),
      'cardinality', IF(EXISTS (SELECT 1 FROM idx WHERE idx.TABLE_NAME = fk.TABLE_NAME
        AND idx.is_unique AND idx.col_set = fk.col_set), 'one_to_one', 'many_to_one'),
      'deleteConstraint', CASE rc.DELETE_RULE WHEN 'CASCADE' THEN 'Cascade' WHEN 'SET NULL' THEN 'Set null'
        WHEN 'SET DEFAULT' THEN 'Set default' WHEN 'RESTRICT' THEN 'Restrict' ELSE 'No action' END,
      'updateConstraint', CASE rc.UPDATE_RULE WHEN 'CASCADE' THEN 'Cascade' WHEN 'SET NULL' THEN 'Set null'
        WHEN 'SET DEFAULT' THEN 'Set default' WHEN 'RESTRICT' THEN 'Restrict' ELSE 'No action' END
    ) ORDER BY fk.CONSTRAINT_NAME), ''), ']')
    FROM fk
    JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
      ON rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.CONSTRAINT_NAME = fk.CONSTRAINT_NAME
      AND rc.TABLE_NAME = fk.TABLE_NAME) AS JSON),
  'enums', JSON_ARRAY(),
  'skipped', JSON_OBJECT(
    'views', (SELECT COUNT(*) FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'VIEW'),
    'indexes', (SELECT COUNT(*) FROM idx WHERE exprs > 0),
    'checks', (SELECT COUNT(*) FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE())
  )
) AS drawdb_schema;`;

const postgresQuery = `WITH
tbl AS (
  SELECT c.oid, c.relname, n.nspname,
    CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
    AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
),
col AS (
  SELECT t.oid AS relid, a.attnum, a.attname,
    a.attndims > 0 OR ty.typcategory = 'A' AS is_array,
    COALESCE(el.typname, ty.typname) AS typname,
    COALESCE(el.typtype, ty.typtype) AS typtype,
    COALESCE(eln.nspname, tyn.nspname) AS typnsp,
    substring(format_type(a.atttypid, a.atttypmod) FROM '\\(([^)]*)\\)') AS size,
    a.attnotnull, a.attidentity <> '' AS is_identity,
    pg_get_expr(d.adbin, d.adrelid) AS default_expr,
    col_description(t.oid, a.attnum) AS comment
  FROM tbl t
  JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
  JOIN pg_type ty ON ty.oid = a.atttypid
  JOIN pg_namespace tyn ON tyn.oid = ty.typnamespace
  LEFT JOIN pg_type el ON el.oid = ty.typelem AND ty.typcategory = 'A'
  LEFT JOIN pg_namespace eln ON eln.oid = el.typnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
),
idx AS (
  SELECT i.indrelid AS relid, ic.relname AS name, i.indisunique, i.indisprimary,
    i.indkey::int2[] AS keys
  FROM pg_index i
  JOIN pg_class ic ON ic.oid = i.indexrelid
  WHERE i.indrelid IN (SELECT oid FROM tbl) AND i.indexprs IS NULL AND i.indpred IS NULL
),
fk AS (
  SELECT con.conname, con.conrelid, con.confrelid, con.conkey, con.confkey,
    con.confdeltype, con.confupdtype
  FROM pg_constraint con
  WHERE con.contype = 'f' AND con.conrelid IN (SELECT oid FROM tbl)
    AND con.confrelid IN (SELECT oid FROM tbl)
)
SELECT json_build_object(
  'tables', (SELECT COALESCE(json_agg(json_build_object(
    'name', t.name,
    'comment', COALESCE(obj_description(t.oid, 'pg_class'), ''),
    'fields', (SELECT COALESCE(json_agg(json_build_object(
      'name', c.attname,
      'type', CASE
        WHEN c.typtype = 'e' THEN upper(CASE WHEN c.typnsp = 'public' THEN c.typname ELSE c.typnsp || '.' || c.typname END)
        WHEN c.typname = 'int2' THEN 'SMALLINT'
        WHEN c.typname = 'int4' THEN 'INTEGER'
        WHEN c.typname = 'int8' THEN 'BIGINT'
        WHEN c.typname = 'float4' THEN 'REAL'
        WHEN c.typname = 'float8' THEN 'DOUBLE PRECISION'
        WHEN c.typname = 'bool' THEN 'BOOLEAN'
        WHEN c.typname = 'bpchar' THEN 'CHAR'
        ELSE upper(c.typname) END,
      'size', CASE WHEN c.typtype = 'e' THEN '' ELSE COALESCE(c.size, '') END,
      'isArray', c.is_array,
      'default', CASE
        WHEN c.default_expr IS NULL OR c.default_expr LIKE 'nextval(%' THEN ''
        ELSE regexp_replace(
          regexp_replace(c.default_expr, '::[a-z_ ."]+(\\(\\d+(,\\d+)?\\))?(\\[\\])*$', '', 'i'),
          '^''(.*)''$', '\\1') END,
      'primary', EXISTS (SELECT 1 FROM idx WHERE idx.relid = c.relid AND idx.indisprimary AND c.attnum = ANY (idx.keys)),
      'unique', EXISTS (SELECT 1 FROM idx WHERE idx.relid = c.relid AND idx.indisunique AND NOT idx.indisprimary AND cardinality(idx.keys) = 1 AND c.attnum = ANY (idx.keys)),
      'notNull', c.attnotnull,
      'increment', c.is_identity OR COALESCE(c.default_expr LIKE 'nextval(%', false),
      'comment', COALESCE(c.comment, '')
    ) ORDER BY c.attnum), '[]') FROM col c WHERE c.relid = t.oid),
    'indices', (SELECT COALESCE(json_agg(json_build_object(
      'name', i.name,
      'unique', i.indisunique,
      'fields', (SELECT json_agg(a.attname ORDER BY k.ord)
        FROM unnest(i.keys) WITH ORDINALITY k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = i.relid AND a.attnum = k.attnum)
    ) ORDER BY i.name), '[]') FROM idx i
      WHERE i.relid = t.oid AND NOT i.indisprimary
        AND NOT (i.indisunique AND cardinality(i.keys) = 1))
  ) ORDER BY t.name), '[]') FROM tbl t),
  'relationships', (SELECT COALESCE(json_agg(json_build_object(
    'name', f.conname,
    'startTableName', st.name,
    'startFieldNames', (SELECT json_agg(a.attname ORDER BY k.ord)
      FROM unnest(f.conkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.attnum),
    'endTableName', et.name,
    'endFieldNames', (SELECT json_agg(a.attname ORDER BY k.ord)
      FROM unnest(f.confkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = f.confrelid AND a.attnum = k.attnum),
    'cardinality', CASE WHEN EXISTS (
        SELECT 1 FROM idx WHERE idx.relid = f.conrelid AND idx.indisunique
          AND idx.keys::int2[] @> f.conkey AND idx.keys::int2[] <@ f.conkey)
      THEN 'one_to_one' ELSE 'many_to_one' END,
    'deleteConstraint', CASE f.confdeltype WHEN 'r' THEN 'Restrict' WHEN 'c' THEN 'Cascade'
      WHEN 'n' THEN 'Set null' WHEN 'd' THEN 'Set default' ELSE 'No action' END,
    'updateConstraint', CASE f.confupdtype WHEN 'r' THEN 'Restrict' WHEN 'c' THEN 'Cascade'
      WHEN 'n' THEN 'Set null' WHEN 'd' THEN 'Set default' ELSE 'No action' END
  ) ORDER BY f.conname), '[]')
    FROM fk f JOIN tbl st ON st.oid = f.conrelid JOIN tbl et ON et.oid = f.confrelid),
  'enums', (SELECT COALESCE(json_agg(json_build_object(
    'name', CASE WHEN n.nspname = 'public' THEN ty.typname ELSE n.nspname || '.' || ty.typname END,
    'values', (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = ty.oid)
  ) ORDER BY ty.typname), '[]')
    FROM pg_type ty JOIN pg_namespace n ON n.oid = ty.typnamespace
    WHERE ty.typtype = 'e' AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'),
  'skipped', json_build_object(
    'views', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('v', 'm') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'),
    'indexes', (SELECT count(*) FROM pg_index i
      WHERE i.indrelid IN (SELECT oid FROM tbl) AND (i.indexprs IS NOT NULL OR i.indpred IS NOT NULL)),
    'checks', (SELECT count(*) FROM pg_constraint con
      WHERE con.contype = 'c' AND con.conrelid IN (SELECT oid FROM tbl))
  )
) AS drawdb_schema;`;

const sqliteQuery = String.raw`WITH
tbl AS (
  SELECT name, sql FROM sqlite_master
  WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!'
),
col AS (
  SELECT t.name AS tname, t.sql AS tsql, c.cid, c.name, c."notnull" AS nn, c.dflt_value, c.pk,
    upper(trim(CASE WHEN instr(c.type, '(') > 0 THEN substr(c.type, 1, instr(c.type, '(') - 1) ELSE c.type END)) AS base,
    CASE WHEN instr(c.type, '(') > 0
      THEN replace(substr(c.type, instr(c.type, '(') + 1, instr(c.type, ')') - instr(c.type, '(') - 1), ' ', '')
      ELSE '' END AS size
  FROM tbl t, pragma_table_info(t.name) c
),
idx AS (
  SELECT t.name AS tname, il."unique" AS uq, il.origin, il.partial,
    CASE WHEN il.name LIKE 'sqlite!_autoindex!_%' ESCAPE '!'
      THEN t.name || '_' || (SELECT group_concat(name, '_') FROM (SELECT name FROM pragma_index_info(il.name) ORDER BY seqno)) || '_key'
      ELSE il.name END AS iname,
    (SELECT count(*) FROM pragma_index_info(il.name)) AS n,
    (SELECT count(*) FROM pragma_index_info(il.name) WHERE cid = -2) AS exprs,
    (SELECT min(name) FROM pragma_index_info(il.name)) AS first_col,
    (SELECT json_group_array(name) FROM (SELECT name FROM pragma_index_info(il.name) ORDER BY seqno)) AS cols,
    (SELECT group_concat(name) FROM (SELECT name FROM pragma_index_info(il.name) ORDER BY name)) AS col_set
  FROM tbl t, pragma_index_list(t.name) il
),
fk AS (
  SELECT t.name AS tname, f.id, f."table" AS rtable, f.on_update, f.on_delete,
    (SELECT json_group_array(f2."from") FROM (SELECT "from" FROM pragma_foreign_key_list(t.name)
      WHERE id = f.id ORDER BY seq) f2) AS start_cols,
    (SELECT json_group_array(coalesce(f2."to",
        (SELECT p.name FROM pragma_table_info(f2."table") p WHERE p.pk = f2.seq + 1)))
      FROM (SELECT "to", "table", seq FROM pragma_foreign_key_list(t.name) WHERE id = f.id ORDER BY seq) f2) AS end_cols,
    (SELECT group_concat(f2."from") FROM (SELECT "from" FROM pragma_foreign_key_list(t.name)
      WHERE id = f.id ORDER BY "from") f2) AS col_set
  FROM tbl t, pragma_foreign_key_list(t.name) f
  WHERE f.seq = 0
)
SELECT json_object(
  'tables', (SELECT json_group_array(json_object(
      'name', t.name,
      'comment', '',
      'fields', (SELECT json_group_array(json(j)) FROM (SELECT json_object(
          'name', c.name,
          'type', CASE
            WHEN c.base IN ('INT', 'INTEGER', 'TINYINT', 'SMALLINT', 'MEDIUMINT', 'BIGINT', 'INT2', 'INT8', 'UNSIGNED BIG INT') THEN 'INTEGER'
            WHEN c.base IN ('CHAR', 'CHARACTER', 'VARCHAR', 'VARYING CHARACTER', 'NCHAR', 'NATIVE CHARACTER', 'NVARCHAR') THEN 'VARCHAR'
            WHEN c.base IN ('TEXT', 'CLOB', 'JSON', 'UUID') THEN 'TEXT'
            WHEN c.base IN ('REAL', 'DOUBLE', 'DOUBLE PRECISION', 'FLOAT') THEN 'REAL'
            WHEN c.base IN ('NUMERIC', 'DECIMAL') THEN 'NUMERIC'
            WHEN c.base IN ('BOOLEAN', 'BOOL') THEN 'BOOLEAN'
            WHEN c.base IN ('DATE', 'DATETIME', 'TIME', 'TIMESTAMP', 'BLOB') THEN c.base
            WHEN c.base = '' THEN 'BLOB'
            WHEN c.base LIKE '%INT%' THEN 'INTEGER'
            WHEN c.base LIKE '%CHAR%' OR c.base LIKE '%CLOB%' OR c.base LIKE '%TEXT%' THEN 'TEXT'
            WHEN c.base LIKE '%BLOB%' THEN 'BLOB'
            WHEN c.base LIKE '%REAL%' OR c.base LIKE '%FLOA%' OR c.base LIKE '%DOUB%' THEN 'REAL'
            ELSE 'NUMERIC' END,
          'size', CASE WHEN c.base IN ('CHAR', 'CHARACTER', 'VARCHAR', 'VARYING CHARACTER', 'NCHAR',
            'NATIVE CHARACTER', 'NVARCHAR', 'NUMERIC', 'DECIMAL') THEN c.size ELSE '' END,
          'default', CASE
            WHEN c.dflt_value IS NULL OR upper(c.dflt_value) = 'NULL' THEN ''
            WHEN c.dflt_value LIKE '''%''' THEN replace(substr(c.dflt_value, 2, length(c.dflt_value) - 2), '''''', '''')
            ELSE c.dflt_value END,
          'primary', c.pk > 0,
          'unique', EXISTS (SELECT 1 FROM idx WHERE idx.tname = c.tname AND idx.uq AND idx.n = 1
            AND idx.origin <> 'pk' AND idx.partial = 0 AND idx.first_col = c.name),
          'notNull', c.nn = 1,
          'increment', c.pk = 1 AND c.base = 'INTEGER' AND upper(c.tsql) LIKE '%AUTOINCREMENT%',
          'comment', ''
        ) AS j FROM col c WHERE c.tname = t.name ORDER BY c.cid)),
      'indices', (SELECT json_group_array(json_object(
          'name', i.iname, 'unique', i.uq = 1, 'fields', json(i.cols)
        )) FROM idx i WHERE i.tname = t.name AND i.origin <> 'pk' AND i.partial = 0 AND i.exprs = 0
          AND NOT (i.uq AND i.n = 1))
    )) FROM (SELECT * FROM tbl ORDER BY name) t),
  'relationships', (SELECT json_group_array(json_object(
      'name', 'fk_' || fk.tname || '_' || fk.id,
      'startTableName', fk.tname,
      'startFieldNames', json(fk.start_cols),
      'endTableName', fk.rtable,
      'endFieldNames', json(fk.end_cols),
      'cardinality', CASE WHEN EXISTS (SELECT 1 FROM idx WHERE idx.tname = fk.tname AND idx.uq
          AND idx.partial = 0 AND idx.col_set = fk.col_set)
        OR fk.col_set = (SELECT group_concat(name) FROM (SELECT name FROM col
          WHERE col.tname = fk.tname AND col.pk > 0 ORDER BY name))
        THEN 'one_to_one' ELSE 'many_to_one' END,
      'deleteConstraint', CASE fk.on_delete WHEN 'CASCADE' THEN 'Cascade' WHEN 'SET NULL' THEN 'Set null'
        WHEN 'SET DEFAULT' THEN 'Set default' WHEN 'RESTRICT' THEN 'Restrict' ELSE 'No action' END,
      'updateConstraint', CASE fk.on_update WHEN 'CASCADE' THEN 'Cascade' WHEN 'SET NULL' THEN 'Set null'
        WHEN 'SET DEFAULT' THEN 'Set default' WHEN 'RESTRICT' THEN 'Restrict' ELSE 'No action' END
    )) FROM fk),
  'enums', json_array(),
  'skipped', json_object(
    'views', (SELECT count(*) FROM sqlite_master WHERE type = 'view'),
    'indexes', (SELECT count(*) FROM idx WHERE idx.partial = 1 OR idx.exprs > 0),
    'checks', (SELECT coalesce(sum((length(sql) - length(replace(upper(sql), 'CHECK', ''))) / 5), 0) FROM tbl)
  )
) AS drawdb_schema;`;

const mariadbQuery = String.raw`SET STATEMENT group_concat_max_len = 1073741824 FOR WITH
jsoncol AS (
  SELECT TABLE_NAME, CONSTRAINT_NAME AS COLUMN_NAME
  FROM information_schema.CHECK_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND CHECK_CLAUSE = CONCAT('json_valid(', CHAR(96), CONSTRAINT_NAME, CHAR(96), ')')
),
idx AS (
  SELECT s.TABLE_NAME, s.INDEX_NAME,
    MIN(s.NON_UNIQUE) = 0 AS is_unique,
    COUNT(*) AS n,
    SUM(s.COLUMN_NAME IS NULL) AS exprs,
    MIN(s.COLUMN_NAME) AS first_col,
    CONCAT('[', GROUP_CONCAT(JSON_QUOTE(s.COLUMN_NAME) ORDER BY s.SEQ_IN_INDEX), ']') AS cols,
    GROUP_CONCAT(s.COLUMN_NAME ORDER BY s.COLUMN_NAME) AS col_set
  FROM information_schema.STATISTICS s
  WHERE s.TABLE_SCHEMA = DATABASE()
  GROUP BY s.TABLE_NAME, s.INDEX_NAME
),
fld AS (
  SELECT c.TABLE_NAME, GROUP_CONCAT(JSON_OBJECT(
    'name', c.COLUMN_NAME,
    'type', CASE
      WHEN EXISTS (SELECT 1 FROM jsoncol j WHERE j.TABLE_NAME = c.TABLE_NAME
        AND j.COLUMN_NAME = c.COLUMN_NAME) THEN 'JSON'
      WHEN c.COLUMN_TYPE LIKE 'tinyint(1)%' THEN 'BOOLEAN'
      WHEN c.DATA_TYPE = 'int' THEN 'INTEGER'
      ELSE UPPER(c.DATA_TYPE) END,
    'size', CASE
      WHEN c.DATA_TYPE IN ('char', 'varchar', 'binary', 'varbinary') THEN c.CHARACTER_MAXIMUM_LENGTH
      WHEN c.DATA_TYPE IN ('decimal', 'numeric') THEN CONCAT(c.NUMERIC_PRECISION, ',', c.NUMERIC_SCALE)
      WHEN c.DATA_TYPE = 'bit' THEN c.NUMERIC_PRECISION
      ELSE '' END,
    'values', CASE WHEN c.DATA_TYPE IN ('enum', 'set') THEN JSON_EXTRACT(CONCAT('[', REPLACE(JSON_QUOTE(REPLACE(REPLACE(
      SUBSTRING(c.COLUMN_TYPE, LOCATE('(', c.COLUMN_TYPE) + 2, CHAR_LENGTH(c.COLUMN_TYPE) - LOCATE('(', c.COLUMN_TYPE) - 3),
      ''',''', CHAR(1)), '''''', '''')), CONCAT(CHAR(92), 'u0001'), '","'), ']'), '$') END,
    'default', CASE
      WHEN c.COLUMN_DEFAULT IS NULL OR c.COLUMN_DEFAULT = 'NULL' THEN NULL
      WHEN c.COLUMN_DEFAULT LIKE '''%''' THEN
        REPLACE(SUBSTRING(c.COLUMN_DEFAULT, 2, CHAR_LENGTH(c.COLUMN_DEFAULT) - 2), '''''', '''')
      ELSE c.COLUMN_DEFAULT END,
    'primary', c.COLUMN_KEY = 'PRI',
    'unique', EXISTS (SELECT 1 FROM idx WHERE idx.TABLE_NAME = c.TABLE_NAME
      AND idx.INDEX_NAME <> 'PRIMARY' AND idx.is_unique AND idx.n = 1 AND idx.first_col = c.COLUMN_NAME),
    'notNull', c.IS_NULLABLE = 'NO',
    'increment', c.EXTRA LIKE '%auto_increment%',
    'unsigned', c.COLUMN_TYPE LIKE '%unsigned%',
    'comment', c.COLUMN_COMMENT
  ) ORDER BY c.ORDINAL_POSITION) AS j
  FROM information_schema.COLUMNS c
  WHERE c.TABLE_SCHEMA = DATABASE()
  GROUP BY c.TABLE_NAME
),
ix AS (
  SELECT TABLE_NAME, GROUP_CONCAT(JSON_OBJECT(
    'name', INDEX_NAME, 'unique', is_unique, 'fields', JSON_EXTRACT(cols, '$')
  ) ORDER BY INDEX_NAME) AS j
  FROM idx
  WHERE INDEX_NAME <> 'PRIMARY' AND exprs = 0 AND NOT (is_unique AND n = 1)
  GROUP BY TABLE_NAME
),
fk AS (
  SELECT k.CONSTRAINT_NAME, k.TABLE_NAME, k.REFERENCED_TABLE_NAME,
    CONCAT('[', GROUP_CONCAT(JSON_QUOTE(k.COLUMN_NAME) ORDER BY k.ORDINAL_POSITION), ']') AS start_cols,
    CONCAT('[', GROUP_CONCAT(JSON_QUOTE(k.REFERENCED_COLUMN_NAME) ORDER BY k.ORDINAL_POSITION), ']') AS end_cols,
    GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.COLUMN_NAME) AS col_set
  FROM information_schema.KEY_COLUMN_USAGE k
  WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_SCHEMA = DATABASE()
  GROUP BY k.CONSTRAINT_NAME, k.TABLE_NAME, k.REFERENCED_TABLE_NAME
)
SELECT JSON_OBJECT(
  'tables', JSON_EXTRACT((SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'name', t.TABLE_NAME,
      'comment', t.TABLE_COMMENT,
      'fields', JSON_EXTRACT(CONCAT('[', fld.j, ']'), '$'),
      'indices', JSON_EXTRACT(CONCAT('[', COALESCE(ix.j, ''), ']'), '$')
    ) ORDER BY t.TABLE_NAME), ''), ']')
    FROM information_schema.TABLES t
    JOIN fld ON fld.TABLE_NAME = t.TABLE_NAME
    LEFT JOIN ix ON ix.TABLE_NAME = t.TABLE_NAME
    WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'), '$'),
  'relationships', JSON_EXTRACT((SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'name', fk.CONSTRAINT_NAME,
      'startTableName', fk.TABLE_NAME,
      'startFieldNames', JSON_EXTRACT(fk.start_cols, '$'),
      'endTableName', fk.REFERENCED_TABLE_NAME,
      'endFieldNames', JSON_EXTRACT(fk.end_cols, '$'),
      'cardinality', IF(EXISTS (SELECT 1 FROM idx WHERE idx.TABLE_NAME = fk.TABLE_NAME
        AND idx.is_unique AND idx.col_set = fk.col_set), 'one_to_one', 'many_to_one'),
      'deleteConstraint', CASE rc.DELETE_RULE WHEN 'CASCADE' THEN 'Cascade' WHEN 'SET NULL' THEN 'Set null'
        WHEN 'SET DEFAULT' THEN 'Set default' WHEN 'RESTRICT' THEN 'Restrict' ELSE 'No action' END,
      'updateConstraint', CASE rc.UPDATE_RULE WHEN 'CASCADE' THEN 'Cascade' WHEN 'SET NULL' THEN 'Set null'
        WHEN 'SET DEFAULT' THEN 'Set default' WHEN 'RESTRICT' THEN 'Restrict' ELSE 'No action' END
    ) ORDER BY fk.CONSTRAINT_NAME), ''), ']')
    FROM fk
    JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
      ON rc.CONSTRAINT_SCHEMA = DATABASE() AND rc.CONSTRAINT_NAME = fk.CONSTRAINT_NAME
      AND rc.TABLE_NAME = fk.TABLE_NAME), '$'),
  'enums', JSON_ARRAY(),
  'skipped', JSON_OBJECT(
    'views', (SELECT COUNT(*) FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'VIEW'),
    'indexes', (SELECT COUNT(*) FROM idx WHERE exprs > 0),
    'checks', (SELECT COUNT(*) FROM information_schema.CHECK_CONSTRAINTS cc
      WHERE cc.CONSTRAINT_SCHEMA = DATABASE() AND NOT EXISTS (SELECT 1 FROM jsoncol j
        WHERE j.TABLE_NAME = cc.TABLE_NAME AND j.COLUMN_NAME = cc.CONSTRAINT_NAME))
  )
) AS drawdb_schema;`;

const mssqlQuery = String.raw`SELECT (
  SELECT
    JSON_QUERY(ISNULL((
      SELECT
        CASE WHEN s.name = 'dbo' THEN t.name ELSE s.name + '.' + t.name END AS name,
        ISNULL(CAST(ep.value AS nvarchar(max)), '') AS comment,
        JSON_QUERY(ISNULL((
          SELECT
            c.name AS name,
            CASE ty.base WHEN 'int' THEN 'INTEGER' ELSE UPPER(ty.base) END AS type,
            CASE
              WHEN ty.base IN ('varchar', 'char', 'varbinary', 'binary')
                THEN CASE WHEN c.max_length = -1 THEN 'MAX' ELSE CAST(c.max_length AS varchar(10)) END
              WHEN ty.base IN ('nvarchar', 'nchar')
                THEN CASE WHEN c.max_length = -1 THEN 'MAX' ELSE CAST(c.max_length / 2 AS varchar(10)) END
              WHEN ty.base IN ('decimal', 'numeric')
                THEN CAST(c.precision AS varchar(5)) + ',' + CAST(c.scale AS varchar(5))
              ELSE '' END AS size,
            ISNULL(CASE
              WHEN d.v LIKE 'N''%''' THEN REPLACE(SUBSTRING(d.v, 3, LEN(d.v) - 3), '''''', '''')
              WHEN d.v LIKE '''%''' THEN REPLACE(SUBSTRING(d.v, 2, LEN(d.v) - 2), '''''', '''')
              ELSE d.v END, '') AS [default],
            CAST(CASE WHEN EXISTS (
              SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic
                ON ic.object_id = i.object_id AND ic.index_id = i.index_id
              WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id
            ) THEN 1 ELSE 0 END AS bit) AS [primary],
            CAST(CASE WHEN EXISTS (
              SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic
                ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
              WHERE i.object_id = c.object_id AND i.is_unique = 1 AND i.is_primary_key = 0
                AND i.has_filter = 0 AND ic.column_id = c.column_id
                AND (SELECT COUNT(*) FROM sys.index_columns k WHERE k.object_id = i.object_id
                  AND k.index_id = i.index_id AND k.is_included_column = 0) = 1
            ) THEN 1 ELSE 0 END AS bit) AS [unique],
            CAST(CASE WHEN c.is_nullable = 0 THEN 1 ELSE 0 END AS bit) AS notNull,
            c.is_identity AS increment,
            ISNULL(CAST(cep.value AS nvarchar(max)), '') AS comment
          FROM sys.columns c
          JOIN sys.types ut ON ut.user_type_id = c.user_type_id
          CROSS APPLY (SELECT CASE WHEN ut.is_user_defined = 1 AND ut.is_assembly_type = 0
            THEN TYPE_NAME(ut.system_type_id) ELSE ut.name END AS base) ty
          LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
          CROSS APPLY (SELECT CASE WHEN dc.definition LIKE '(%)'
            THEN SUBSTRING(dc.definition, 2, LEN(dc.definition) - 2) ELSE dc.definition END AS v1) d1
          CROSS APPLY (SELECT CASE WHEN d1.v1 LIKE '(%)'
            THEN SUBSTRING(d1.v1, 2, LEN(d1.v1) - 2) ELSE d1.v1 END AS v) d
          LEFT JOIN sys.extended_properties cep ON cep.class = 1 AND cep.major_id = c.object_id
            AND cep.minor_id = c.column_id AND cep.name = 'MS_Description'
          WHERE c.object_id = t.object_id
          ORDER BY c.column_id
          FOR JSON PATH
        ), '[]')) AS fields,
        JSON_QUERY(ISNULL((
          SELECT i.name AS name, i.is_unique AS [unique], JSON_QUERY(k.cols) AS fields
          FROM sys.indexes i
          CROSS APPLY (
            SELECT COUNT(*) AS n,
              '[' + STRING_AGG(CAST('"' + STRING_ESCAPE(col.name, 'json') + '"' AS nvarchar(max)), ',')
                WITHIN GROUP (ORDER BY ic.key_ordinal) + ']' AS cols
            FROM sys.index_columns ic
            JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
            WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
          ) k
          WHERE i.object_id = t.object_id AND i.type IN (1, 2) AND i.is_primary_key = 0
            AND i.has_filter = 0 AND i.is_hypothetical = 0 AND NOT (i.is_unique = 1 AND k.n = 1)
          ORDER BY i.name
          FOR JSON PATH
        ), '[]')) AS indices
      FROM sys.tables t
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = t.object_id
        AND ep.minor_id = 0 AND ep.name = 'MS_Description'
      WHERE t.is_ms_shipped = 0
      ORDER BY name
      FOR JSON PATH
    ), '[]')) AS tables,
    JSON_QUERY(ISNULL((
      SELECT
        fk.name AS name,
        CASE WHEN ps.name = 'dbo' THEN pt.name ELSE ps.name + '.' + pt.name END AS startTableName,
        JSON_QUERY(cols.start_cols) AS startFieldNames,
        CASE WHEN rs.name = 'dbo' THEN rt.name ELSE rs.name + '.' + rt.name END AS endTableName,
        JSON_QUERY(cols.end_cols) AS endFieldNames,
        CASE WHEN EXISTS (
          SELECT 1 FROM sys.indexes i
          CROSS APPLY (SELECT STRING_AGG(CAST(ic.column_id AS varchar(10)), ',')
              WITHIN GROUP (ORDER BY ic.column_id) AS col_set
            FROM sys.index_columns ic
            WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0) ik
          WHERE i.object_id = fk.parent_object_id AND i.is_unique = 1 AND i.has_filter = 0
            AND ik.col_set = fkset.col_set
        ) THEN 'one_to_one' ELSE 'many_to_one' END AS cardinality,
        CASE fk.delete_referential_action WHEN 1 THEN 'Cascade' WHEN 2 THEN 'Set null'
          WHEN 3 THEN 'Set default' ELSE 'No action' END AS deleteConstraint,
        CASE fk.update_referential_action WHEN 1 THEN 'Cascade' WHEN 2 THEN 'Set null'
          WHEN 3 THEN 'Set default' ELSE 'No action' END AS updateConstraint
      FROM sys.foreign_keys fk
      JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
      JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
      JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
      JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
      CROSS APPLY (
        SELECT
          '[' + STRING_AGG(CAST('"' + STRING_ESCAPE(pc.name, 'json') + '"' AS nvarchar(max)), ',')
            WITHIN GROUP (ORDER BY fkc.constraint_column_id) + ']' AS start_cols,
          '[' + STRING_AGG(CAST('"' + STRING_ESCAPE(rc.name, 'json') + '"' AS nvarchar(max)), ',')
            WITHIN GROUP (ORDER BY fkc.constraint_column_id) + ']' AS end_cols
        FROM sys.foreign_key_columns fkc
        JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
        JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
        WHERE fkc.constraint_object_id = fk.object_id
      ) cols
      CROSS APPLY (
        SELECT STRING_AGG(CAST(fkc.parent_column_id AS varchar(10)), ',')
          WITHIN GROUP (ORDER BY fkc.parent_column_id) AS col_set
        FROM sys.foreign_key_columns fkc
        WHERE fkc.constraint_object_id = fk.object_id
      ) fkset
      WHERE pt.is_ms_shipped = 0
      ORDER BY fk.name
      FOR JSON PATH
    ), '[]')) AS relationships,
    JSON_QUERY('[]') AS enums,
    JSON_QUERY((
      SELECT
        (SELECT COUNT(*) FROM sys.views WHERE is_ms_shipped = 0) AS views,
        (SELECT COUNT(*) FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
          WHERE t.is_ms_shipped = 0 AND i.has_filter = 1) AS indexes,
        (SELECT COUNT(*) FROM sys.check_constraints WHERE is_ms_shipped = 0) AS checks
      FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
    )) AS skipped
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
) AS drawdb_schema;`;

const oraclesqlQuery = String.raw`SELECT JSON_OBJECT(
  'tables' VALUE NVL((
    SELECT JSON_ARRAYAGG(JSON_OBJECT(
      'name' VALUE t.table_name,
      'comment' VALUE tc.comments,
      'fields' VALUE NVL((
        SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'name' VALUE c.column_name,
          'type' VALUE CASE
            WHEN c.data_type = 'NUMBER' AND c.data_precision IS NULL AND c.data_scale = 0 THEN 'INTEGER'
            WHEN c.data_type LIKE 'TIMESTAMP%' THEN 'TIMESTAMP'
            WHEN c.data_type LIKE 'INTERVAL%' THEN 'INTERVAL'
            WHEN c.data_type IN ('BINARY_FLOAT', 'BINARY_DOUBLE') THEN 'FLOAT'
            ELSE c.data_type END,
          'size' VALUE CASE
            WHEN c.data_type IN ('VARCHAR2', 'NVARCHAR2', 'CHAR', 'NCHAR') THEN TO_CHAR(c.char_length)
            WHEN c.data_type = 'RAW' THEN TO_CHAR(c.data_length)
            WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL
              THEN c.data_precision || CASE WHEN c.data_scale > 0 THEN ',' || c.data_scale END
            WHEN c.data_type = 'FLOAT' THEN TO_CHAR(c.data_precision)
            END,
          'default' VALUE '',
          'primary' VALUE CASE WHEN EXISTS (
            SELECT 1 FROM user_constraints pk JOIN user_cons_columns pc ON pc.constraint_name = pk.constraint_name
            WHERE pk.table_name = c.table_name AND pk.constraint_type = 'P' AND pc.column_name = c.column_name
          ) THEN 1 ELSE 0 END,
          'unique' VALUE CASE WHEN EXISTS (
            SELECT 1 FROM user_indexes ui JOIN user_ind_columns uc ON uc.index_name = ui.index_name
            WHERE ui.table_name = c.table_name AND ui.uniqueness = 'UNIQUE' AND ui.index_type = 'NORMAL'
              AND uc.column_name = c.column_name
              AND (SELECT COUNT(*) FROM user_ind_columns k WHERE k.index_name = ui.index_name) = 1
              AND NOT EXISTS (SELECT 1 FROM user_constraints pk WHERE pk.constraint_type = 'P'
                AND pk.table_name = c.table_name AND pk.index_name = ui.index_name)
          ) THEN 1 ELSE 0 END,
          'notNull' VALUE CASE WHEN c.nullable = 'N' THEN 1 ELSE 0 END,
          'increment' VALUE CASE WHEN EXISTS (
            SELECT 1 FROM user_tab_identity_cols ic
            WHERE ic.table_name = c.table_name AND ic.column_name = c.column_name
          ) THEN 1 ELSE 0 END,
          'comment' VALUE cc.comments
          RETURNING CLOB) ORDER BY c.column_id RETURNING CLOB)
        FROM user_tab_columns c
        LEFT JOIN user_col_comments cc ON cc.table_name = c.table_name AND cc.column_name = c.column_name
        WHERE c.table_name = t.table_name
      ), '[]') FORMAT JSON,
      'indices' VALUE NVL((
        SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'name' VALUE i.index_name,
          'unique' VALUE CASE WHEN i.uniqueness = 'UNIQUE' THEN 1 ELSE 0 END,
          'fields' VALUE (SELECT JSON_ARRAYAGG(ic.column_name ORDER BY ic.column_position RETURNING CLOB)
            FROM user_ind_columns ic WHERE ic.index_name = i.index_name) FORMAT JSON
          RETURNING CLOB) ORDER BY i.index_name RETURNING CLOB)
        FROM user_indexes i
        WHERE i.table_name = t.table_name AND i.index_type = 'NORMAL'
          AND NOT EXISTS (SELECT 1 FROM user_constraints pk WHERE pk.constraint_type = 'P'
            AND pk.table_name = t.table_name AND pk.index_name = i.index_name)
          AND NOT (i.uniqueness = 'UNIQUE'
            AND (SELECT COUNT(*) FROM user_ind_columns k WHERE k.index_name = i.index_name) = 1)
      ), '[]') FORMAT JSON
      RETURNING CLOB) ORDER BY t.table_name RETURNING CLOB)
    FROM user_tables t
    LEFT JOIN user_tab_comments tc ON tc.table_name = t.table_name
    WHERE t.nested = 'NO' AND t.secondary = 'N' AND t.dropped = 'NO' AND t.iot_type IS NULL
      AND t.table_name NOT IN (SELECT mview_name FROM user_mviews)
  ), '[]') FORMAT JSON,
  'relationships' VALUE NVL((
    SELECT JSON_ARRAYAGG(JSON_OBJECT(
      'name' VALUE r.constraint_name,
      'startTableName' VALUE r.table_name,
      'startFieldNames' VALUE (SELECT JSON_ARRAYAGG(rc.column_name ORDER BY rc.position RETURNING CLOB)
        FROM user_cons_columns rc WHERE rc.constraint_name = r.constraint_name) FORMAT JSON,
      'endTableName' VALUE p.table_name,
      'endFieldNames' VALUE (SELECT JSON_ARRAYAGG(pc.column_name ORDER BY pc.position RETURNING CLOB)
        FROM user_cons_columns pc WHERE pc.constraint_name = p.constraint_name) FORMAT JSON,
      'cardinality' VALUE CASE WHEN EXISTS (
        SELECT 1 FROM user_indexes ui
        WHERE ui.table_name = r.table_name AND ui.uniqueness = 'UNIQUE' AND ui.index_type = 'NORMAL'
          AND (SELECT LISTAGG(k.column_name, ',') WITHIN GROUP (ORDER BY k.column_name)
            FROM user_ind_columns k WHERE k.index_name = ui.index_name)
            = (SELECT LISTAGG(k.column_name, ',') WITHIN GROUP (ORDER BY k.column_name)
            FROM user_cons_columns k WHERE k.constraint_name = r.constraint_name)
      ) THEN 'one_to_one' ELSE 'many_to_one' END,
      'deleteConstraint' VALUE CASE r.delete_rule WHEN 'CASCADE' THEN 'Cascade'
        WHEN 'SET NULL' THEN 'Set null' ELSE 'No action' END,
      'updateConstraint' VALUE 'No action'
      RETURNING CLOB) ORDER BY r.constraint_name RETURNING CLOB)
    FROM user_constraints r
    JOIN user_constraints p ON p.constraint_name = r.r_constraint_name AND p.owner = r.r_owner
    WHERE r.constraint_type = 'R' AND r.r_owner = USER
  ), '[]') FORMAT JSON,
  'enums' VALUE '[]' FORMAT JSON,
  'skipped' VALUE JSON_OBJECT(
    'views' VALUE (SELECT COUNT(*) FROM user_views),
    'indexes' VALUE (SELECT COUNT(*) FROM user_indexes WHERE index_type LIKE 'FUNCTION-BASED%'),
    'checks' VALUE (SELECT COUNT(*) FROM user_constraints
      WHERE constraint_type = 'C' AND search_condition_vc NOT LIKE '% IS NOT NULL')
  )
  RETURNING CLOB
) AS drawdb_schema FROM dual;`;

export const schemaQueries: Record<string, SchemaQuerySpec> = {
  [DB.MYSQL]: {
    query: mysqlQuery,
    minVersion: "MySQL 8.0.16",
    cli: "mysql -N -r -D <database> < drawdb-schema.sql > drawdb-schema.json",
  },
  [DB.POSTGRES]: {
    query: postgresQuery,
    minVersion: "PostgreSQL 9.4",
    cli: "psql -At -d <database> -f drawdb-schema.sql > drawdb-schema.json",
  },
  [DB.SQLITE]: {
    query: sqliteQuery,
    minVersion: "SQLite 3.38",
    cli: "sqlite3 <database-file> < drawdb-schema.sql > drawdb-schema.json",
  },
  [DB.MARIADB]: {
    query: mariadbQuery,
    minVersion: "MariaDB 10.5",
    cli: "mariadb -N -r -D <database> < drawdb-schema.sql > drawdb-schema.json",
  },
  [DB.MSSQL]: {
    query: mssqlQuery,
    minVersion: "SQL Server 2017",
    cli: "sqlcmd -S <server> -d <database> -y 0 -i drawdb-schema.sql -o drawdb-schema.json",
  },
  [DB.ORACLESQL]: {
    query: oraclesqlQuery,
    minVersion: "Oracle 12.2",
    note: "Requires Oracle 12.2+ for JSON_OBJECT / JSON_ARRAYAGG.",
    cli: "printf 'SET LONG 2000000000 LONGCHUNKSIZE 32767 LINESIZE 32767 PAGESIZE 0 FEEDBACK OFF HEADING OFF TRIMSPOOL ON\\n@drawdb-schema.sql\\nexit\\n' | sqlplus -s <user>/<password>@<database> > drawdb-schema.json",
  },
};
