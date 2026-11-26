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
    CREATE TABLE IF NOT EXISTS items (
      id SERIAL PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      photo BYTEA NOT NULL,
      thumb BYTEA,
      UNIQUE (client_id, number)
    );
    CREATE INDEX IF NOT EXISTS items_client_id_idx ON items (client_id);
  `);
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
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      photo BLOB NOT NULL,
      thumb BLOB,
      UNIQUE (client_id, number)
    );
    CREATE INDEX IF NOT EXISTS items_client_id_idx ON items (client_id);
  `);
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
