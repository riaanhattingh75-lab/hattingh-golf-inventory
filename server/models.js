import bcrypt from "bcryptjs";
import * as db from "./db.js";

const ROUNDS = 12;

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export async function hashPassword(password) {
  return bcrypt.hash(String(password), ROUNDS);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(String(password), String(hash || ""));
}

export async function findClientByEmail(email) {
  return db.one("SELECT * FROM clients WHERE email = ?", [normalizeEmail(email)]);
}

export async function findClientById(id) {
  return db.one("SELECT * FROM clients WHERE id = ?", [id]);
}

export async function createClient({ name, email, password }) {
  const password_hash = await hashPassword(password);
  const created_at = new Date().toISOString();
  const emailNorm = normalizeEmail(email);
  const displayName = String(name || "").trim();
  if (db.dialect() === "pg") {
    return db.one(
      `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
       VALUES (?, ?, ?, FALSE, 1, ?)
       RETURNING *`,
      [displayName, emailNorm, password_hash, created_at]
    );
  }
  const result = await db.run(
    `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
     VALUES (?, ?, ?, 0, 1, ?)`,
    [displayName, emailNorm, password_hash, created_at]
  );
  return findClientById(result.lastId);
}

export async function upsertAdmin({ email, password }) {
  const emailNorm = normalizeEmail(email);
  const existing = await findClientByEmail(emailNorm);
  const password_hash = await hashPassword(password);
  if (existing) {
    if (db.dialect() === "pg") {
      await db.run("UPDATE clients SET password_hash = ?, is_admin = TRUE WHERE id = ?", [password_hash, existing.id]);
    } else {
      await db.run("UPDATE clients SET password_hash = ?, is_admin = 1 WHERE id = ?", [password_hash, existing.id]);
    }
    return findClientById(existing.id);
  }
  const created_at = new Date().toISOString();
  if (db.dialect() === "pg") {
    return db.one(
      `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
       VALUES (?, ?, ?, TRUE, 1, ?)
       RETURNING *`,
      ["Admin", emailNorm, password_hash, created_at]
    );
  }
  const result = await db.run(
    `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
     VALUES (?, ?, ?, 1, 1, ?)`,
    ["Admin", emailNorm, password_hash, created_at]
  );
  return findClientById(result.lastId);
}

export function publicClient(client) {
  if (!client) return null;
  return {
    id: client.id,
    name: client.name,
    email: client.email,
    isAdmin: Boolean(client.is_admin),
    nextNumber: client.next_number
  };
}

export async function addItem(clientId, { name = "", notes = "", photo, thumb }) {
  const now = new Date().toISOString();
  const fields = {
    name: String(name || "").trim(),
    notes: String(notes || "").trim(),
    photo,
    thumb: thumb || photo,
    now
  };
  if (db.dialect() === "pg") {
    return db.tx(async (t) => {
      const client = await t.one("SELECT next_number FROM clients WHERE id = ? FOR UPDATE", [clientId]);
      if (!client) throw new Error("Client not found");
      const number = client.next_number;
      const row = await t.run(
        `INSERT INTO items (client_id, number, name, notes, created_at, updated_at, photo, thumb)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id, client_id, number, name, notes, created_at, updated_at`,
        [clientId, number, fields.name, fields.notes, now, now, fields.photo, fields.thumb]
      );
      await t.run("UPDATE clients SET next_number = ? WHERE id = ?", [number + 1, clientId]);
      return row.rows[0];
    });
  }
  return db.tx((t) => {
    const client = t.one("SELECT next_number FROM clients WHERE id = ?", [clientId]);
    if (!client) throw new Error("Client not found");
    const number = client.next_number;
    t.run(
      `INSERT INTO items (client_id, number, name, notes, created_at, updated_at, photo, thumb)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [clientId, number, fields.name, fields.notes, now, now, fields.photo, fields.thumb]
    );
    t.run("UPDATE clients SET next_number = ? WHERE id = ?", [number + 1, clientId]);
    return t.one(
      `SELECT id, client_id, number, name, notes, created_at, updated_at
       FROM items WHERE client_id = ? AND number = ?`,
      [clientId, number]
    );
  });
}

export async function listItems(clientId) {
  return db.all(
    `SELECT id, client_id, number, name, notes, created_at, updated_at
     FROM items WHERE client_id = ? ORDER BY number DESC`,
    [clientId]
  );
}

export async function getItem(clientId, number) {
  return db.one(
    `SELECT id, client_id, number, name, notes, created_at, updated_at
     FROM items WHERE client_id = ? AND number = ?`,
    [clientId, number]
  );
}

export async function getItemMedia(clientId, number, kind = "photo") {
  const col = kind === "thumb" ? "thumb" : "photo";
  return db.one(
    `SELECT ${col} AS data, number FROM items WHERE client_id = ? AND number = ?`,
    [clientId, number]
  );
}

export async function getItemsWithPhotos(clientId) {
  return db.all(
    `SELECT id, client_id, number, name, notes, created_at, updated_at, photo, thumb
     FROM items WHERE client_id = ? ORDER BY number ASC`,
    [clientId]
  );
}

export async function updateItem(clientId, number, patch) {
  const item = await getItem(clientId, number);
  if (!item) return null;
  const name = patch.name !== undefined ? String(patch.name || "").trim() : item.name;
  const notes = patch.notes !== undefined ? String(patch.notes || "").trim() : item.notes;
  const now = new Date().toISOString();
  if (patch.photo) {
    await db.run(
      `UPDATE items SET name = ?, notes = ?, updated_at = ?, photo = ?, thumb = ? WHERE client_id = ? AND number = ?`,
      [name, notes, now, patch.photo, patch.thumb || patch.photo, clientId, number]
    );
  } else {
    await db.run(
      `UPDATE items SET name = ?, notes = ?, updated_at = ? WHERE client_id = ? AND number = ?`,
      [name, notes, now, clientId, number]
    );
  }
  return getItem(clientId, number);
}

export async function deleteItem(clientId, number) {
  const result = await db.run(
    "DELETE FROM items WHERE client_id = ? AND number = ?",
    [clientId, number]
  );
  return result.rowCount > 0;
}

export async function getNextNumber(clientId) {
  const row = await db.one("SELECT next_number FROM clients WHERE id = ?", [clientId]);
  return row ? row.next_number : 1;
}

export async function replaceAllItems(clientId, { items, nextNumber }) {
  const now = new Date().toISOString();
  const packed = Array.isArray(items) ? items : [];
  let next = Number(nextNumber) || 1;
  const maxNum = packed.reduce((m, it) => Math.max(m, Number(it.number || it.id) || 0), 0);
  next = Math.max(next, maxNum + 1, 1);

  const apply = (t, awaitable) => {
    const go = async () => {
      await t.run("DELETE FROM items WHERE client_id = ?", [clientId]);
      let stored = 0;
      for (const raw of packed) {
        const number = Number(raw.number || raw.id);
        if (!Number.isFinite(number) || number < 1 || !raw.photo) continue;
        const photo = Buffer.isBuffer(raw.photo) ? raw.photo : Buffer.from(raw.photo);
        const thumb = raw.thumb
          ? (Buffer.isBuffer(raw.thumb) ? raw.thumb : Buffer.from(raw.thumb))
          : photo;
        await t.run(
          `INSERT INTO items (client_id, number, name, notes, created_at, updated_at, photo, thumb)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            clientId,
            number,
            String(raw.name || "").trim(),
            String(raw.notes || "").trim(),
            raw.createdAt || raw.created_at || now,
            raw.updatedAt || raw.updated_at || raw.createdAt || now,
            photo,
            thumb
          ]
        );
        stored += 1;
      }
      await t.run("UPDATE clients SET next_number = ? WHERE id = ?", [next, clientId]);
      return { count: stored, nextNumber: next };
    };
    return awaitable ? go() : (function syncWrite() {
      t.run("DELETE FROM items WHERE client_id = ?", [clientId]);
      let stored = 0;
      for (const raw of packed) {
        const number = Number(raw.number || raw.id);
        if (!Number.isFinite(number) || number < 1 || !raw.photo) continue;
        const photo = Buffer.isBuffer(raw.photo) ? raw.photo : Buffer.from(raw.photo);
        const thumb = raw.thumb
          ? (Buffer.isBuffer(raw.thumb) ? raw.thumb : Buffer.from(raw.thumb))
          : photo;
        t.run(
          `INSERT INTO items (client_id, number, name, notes, created_at, updated_at, photo, thumb)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            clientId,
            number,
            String(raw.name || "").trim(),
            String(raw.notes || "").trim(),
            raw.createdAt || raw.created_at || now,
            raw.updatedAt || raw.updated_at || raw.createdAt || now,
            photo,
            thumb
          ]
        );
        stored += 1;
      }
      t.run("UPDATE clients SET next_number = ? WHERE id = ?", [next, clientId]);
      return { count: stored, nextNumber: next };
    })();
  };

  if (db.dialect() === "pg") {
    return db.tx(async (t) => apply(t, true));
  }
  return db.tx((t) => apply(t, false));
}

export async function listClientsForAdmin() {
  return db.all(
    `SELECT c.id, c.name, c.email, c.created_at, c.next_number, c.is_admin,
            (SELECT COUNT(*) FROM items i WHERE i.client_id = c.id) AS item_count
     FROM clients c
     ORDER BY c.created_at DESC`
  );
}
