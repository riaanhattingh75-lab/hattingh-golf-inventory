/**
 * Tiny SQLite / Postgres adapter.
 * Use DATABASE_URL on Render (Postgres). Local tests use SQLite.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let driver = null; // "pg" | "sqlite"
let pool = null;
let sqlite = null;

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

export function dialect() {
  return driver;
}

export async function connect() {
  if (driver) return;
  const url = process.env.DATABASE_URL;
  if (url) {
    const { default: pg } = await import("pg");
    pool = new pg.Pool({
      connectionString: url,
      ssl: url.includes("localhost") || url.includes("127.0.0.1")
        ? false
        : { rejectUnauthorized: false },
      max: 5
    });
    driver = "pg";
    await migratePg();
    return;
  }
  const { default: Database } = await import("better-sqlite3");
  const dbPath = process.env.DATABASE_PATH || path.join(__dirname, "..", "data", "inventory.sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  driver = "sqlite";
  migrateSqlite();
}

async function migratePg() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS clients (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      is_admin BOOLEAN NOT NULL DEFAULT FALSE,
      next_number INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS inventories (
      id SERIAL PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      next_number INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS inventories_client_id_idx ON inventories (client_id);
    CREATE TABLE IF NOT EXISTS items (
      id SERIAL PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      photo BYTEA NOT NULL,
      thumb BYTEA
    );
  `);
  await pool.query(`
    INSERT INTO inventories (client_id, name, next_number, created_at)
    SELECT c.id, 'My Inventory', c.next_number, c.created_at
    FROM clients c
    WHERE NOT EXISTS (SELECT 1 FROM inventories inv WHERE inv.client_id = c.id)
  `);
  const col = await pool.query(`
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'items' AND column_name = 'inventory_id'
  `);
  if (!col.rowCount) {
    await pool.query(`
      ALTER TABLE items ADD COLUMN inventory_id INTEGER REFERENCES inventories(id) ON DELETE CASCADE;
      UPDATE items i SET inventory_id = (
        SELECT inv.id FROM inventories inv
        WHERE inv.client_id = i.client_id
        ORDER BY inv.id ASC LIMIT 1
      );
      ALTER TABLE items ALTER COLUMN inventory_id SET NOT NULL;
      ALTER TABLE items DROP CONSTRAINT IF EXISTS items_client_id_number_key;
      ALTER TABLE items ADD CONSTRAINT items_inventory_id_number_key UNIQUE (inventory_id, number);
    `);
  }
  await pool.query(`
    CREATE INDEX IF NOT EXISTS items_client_id_idx ON items (client_id);
    CREATE INDEX IF NOT EXISTS items_inventory_id_idx ON items (inventory_id);
  `);
  await ensurePgItemColumn("value_cents", "INTEGER");
  await ensurePgItemColumn("brand", "TEXT NOT NULL DEFAULT ''");
  await ensurePgItemColumn("serial_number", "TEXT NOT NULL DEFAULT ''");
  await ensurePgItemColumn("purchase_date", "TEXT");
}

async function ensurePgItemColumn(name, ddl) {
  const col = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_name = 'items' AND column_name = $1`,
    [name]
  );
  if (!col.rowCount) {
    await pool.query(`ALTER TABLE items ADD COLUMN ${name} ${ddl}`);
  }
}

function hasColumn(table, column) {
  return sqlite.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function migrateSqlite() {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      next_number INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS inventories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      next_number INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS inventories_client_id_idx ON inventories (client_id);
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      photo BLOB NOT NULL,
      thumb BLOB
    );
  `);

  sqlite.exec(`
    INSERT INTO inventories (client_id, name, next_number, created_at)
    SELECT c.id, 'My Inventory', c.next_number, c.created_at
    FROM clients c
    WHERE NOT EXISTS (SELECT 1 FROM inventories inv WHERE inv.client_id = c.id)
  `);

  if (!hasColumn("items", "inventory_id")) {
    sqlite.exec(`
      CREATE TABLE items_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        inventory_id INTEGER NOT NULL REFERENCES inventories(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        photo BLOB NOT NULL,
        thumb BLOB,
        UNIQUE (inventory_id, number)
      );
      INSERT INTO items_v2 (id, client_id, inventory_id, number, name, notes, created_at, updated_at, photo, thumb)
      SELECT i.id, i.client_id, inv.id, i.number, i.name, i.notes, i.created_at, i.updated_at, i.photo, i.thumb
      FROM items i
      JOIN inventories inv ON inv.client_id = i.client_id
      WHERE inv.id = (
        SELECT MIN(inv2.id) FROM inventories inv2 WHERE inv2.client_id = i.client_id
      );
      DROP TABLE items;
      ALTER TABLE items_v2 RENAME TO items;
    `);
  }

  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS items_client_id_idx ON items (client_id);
    CREATE INDEX IF NOT EXISTS items_inventory_id_idx ON items (inventory_id);
  `);
  addSqliteColumn("items", "value_cents", "INTEGER");
  addSqliteColumn("items", "brand", "TEXT NOT NULL DEFAULT ''");
  addSqliteColumn("items", "serial_number", "TEXT NOT NULL DEFAULT ''");
  addSqliteColumn("items", "purchase_date", "TEXT");
}

function addSqliteColumn(table, column, ddl) {
  if (!hasColumn(table, column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

function rowify(row) {
  if (!row) return null;
  const out = { ...row };
  if (typeof out.is_admin === "boolean") out.is_admin = out.is_admin ? 1 : 0;
  if (out.photo && !Buffer.isBuffer(out.photo)) out.photo = Buffer.from(out.photo);
  if (out.thumb && !Buffer.isBuffer(out.thumb)) out.thumb = Buffer.from(out.thumb);
  if (out.created_at instanceof Date) out.created_at = out.created_at.toISOString();
  if (out.updated_at instanceof Date) out.updated_at = out.updated_at.toISOString();
  return out;
}

export async function one(sql, params = []) {
  if (driver === "pg") {
    const res = await pool.query(toPg(sql), params);
    return rowify(res.rows[0] || null);
  }
  return rowify(sqlite.prepare(sql).get(...params) || null);
}

export async function all(sql, params = []) {
  if (driver === "pg") {
    const res = await pool.query(toPg(sql), params);
    return res.rows.map(rowify);
  }
  return sqlite.prepare(sql).all(...params).map(rowify);
}

export async function run(sql, params = []) {
  if (driver === "pg") {
    const res = await pool.query(toPg(sql), params);
    return { rowCount: res.rowCount, rows: res.rows.map(rowify) };
  }
  const info = sqlite.prepare(sql).run(...params);
  return { rowCount: info.changes, lastId: Number(info.lastInsertRowid) };
}

export async function tx(fn) {
  if (driver === "pg") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const wrapped = {
        async one(sql, params = []) {
          const res = await client.query(toPg(sql), params);
          return rowify(res.rows[0] || null);
        },
        async run(sql, params = []) {
          const res = await client.query(toPg(sql), params);
          return { rowCount: res.rowCount, rows: res.rows.map(rowify) };
        }
      };
      const result = await fn(wrapped);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  }
  const result = sqlite.transaction(() => {
    const wrapped = {
      one(sql, params = []) {
        return rowify(sqlite.prepare(sql).get(...params) || null);
      },
      run(sql, params = []) {
        const info = sqlite.prepare(sql).run(...params);
        return { rowCount: info.changes, lastId: Number(info.lastInsertRowid) };
      }
    };
    // better-sqlite3 transactions cannot be async
    return fn(wrapped);
  })();
  return result;
}

export async function close() {
  if (pool) await pool.end();
  if (sqlite) sqlite.close();
  driver = null;
  pool = null;
  sqlite = null;
}
