import bcrypt from "bcryptjs";
import * as db from "./db.js";

const ROUNDS = 12;

export const DEFAULT_LIST_NAME = "My Inventory";

const ITEM_META = `id, client_id, inventory_id, number, name, notes, brand, serial_number, purchase_date, value_cents, created_at, updated_at`;

export function parseRandToCents(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const s0 = String(raw).trim();
  if (s0 === "") return null;
  let s = s0.replace(/R/gi, "").replace(/\s/g, "");
  if (s.includes(",") && s.includes(".")) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  } else if (/,\d{1,2}$/.test(s)) {
    s = s.replace(",", ".");
  } else {
    s = s.replace(/,/g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) {
    const err = new Error("Please enter a replacement value in Rand, or leave it blank.");
    err.status = 400;
    throw err;
  }
  return Math.round(n * 100);
}

export function formatRand(cents) {
  if (cents == null || cents === "") return "";
  const n = Number(cents);
  if (!Number.isFinite(n)) return "";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(Math.round(n));
  const whole = String(Math.floor(abs / 100));
  const frac = String(abs % 100).padStart(2, "0");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}R ${grouped}.${frac}`;
}

export function normalizePurchaseDate(raw) {
  if (raw === undefined) return undefined;
  const s = String(raw || "").trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const err = new Error("Please use a purchase date like 2024-03-15, or leave it blank.");
    err.status = 400;
    throw err;
  }
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) {
    const err = new Error("That purchase date is not valid.");
    err.status = 400;
    throw err;
  }
  return s;
}

export function shapeItem(row) {
  if (!row) return null;
  const cents = row.value_cents == null ? null : Number(row.value_cents);
  return {
    id: row.id,
    client_id: row.client_id,
    inventory_id: row.inventory_id,
    number: row.number,
    name: row.name || "",
    notes: row.notes || "",
    brand: row.brand || "",
    serial_number: row.serial_number || "",
    purchase_date: row.purchase_date || "",
    value_cents: cents,
    value: cents == null ? null : cents / 100,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export function sumValueCents(items) {
  return (items || []).reduce((sum, it) => {
    const c = it.value_cents;
    return c == null || c === "" ? sum : sum + Number(c);
  }, 0);
}


export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function normalizeListName(name) {
  return String(name || "").trim().replace(/\s+/g, " ");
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

export async function ensureDefaultInventory(clientId) {
  const existing = await db.one(
    "SELECT * FROM inventories WHERE client_id = ? ORDER BY id ASC",
    [clientId]
  );
  if (existing) return existing;
  const client = await findClientById(clientId);
  const created_at = (client && client.created_at) || new Date().toISOString();
  const next = (client && client.next_number) || 1;
  if (db.dialect() === "pg") {
    return db.one(
      `INSERT INTO inventories (client_id, name, next_number, created_at)
       VALUES (?, ?, ?, ?) RETURNING *`,
      [clientId, DEFAULT_LIST_NAME, next, created_at]
    );
  }
  const result = await db.run(
    `INSERT INTO inventories (client_id, name, next_number, created_at)
     VALUES (?, ?, ?, ?)`,
    [clientId, DEFAULT_LIST_NAME, next, created_at]
  );
  return getInventory(result.lastId);
}

export async function createClient({ name, email, password }) {
  const password_hash = await hashPassword(password);
  const created_at = new Date().toISOString();
  const emailNorm = normalizeEmail(email);
  const displayName = String(name || "").trim();
  let client;
  if (db.dialect() === "pg") {
    client = await db.one(
      `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
       VALUES (?, ?, ?, FALSE, 1, ?)
       RETURNING *`,
      [displayName, emailNorm, password_hash, created_at]
    );
  } else {
    const result = await db.run(
      `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
       VALUES (?, ?, ?, 0, 1, ?)`,
      [displayName, emailNorm, password_hash, created_at]
    );
    client = await findClientById(result.lastId);
  }
  await ensureDefaultInventory(client.id);
  return findClientById(client.id);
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
    await ensureDefaultInventory(existing.id);
    return findClientById(existing.id);
  }
  const created_at = new Date().toISOString();
  let client;
  if (db.dialect() === "pg") {
    client = await db.one(
      `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
       VALUES (?, ?, ?, TRUE, 1, ?)
       RETURNING *`,
      ["Admin", emailNorm, password_hash, created_at]
    );
  } else {
    const result = await db.run(
      `INSERT INTO clients (name, email, password_hash, is_admin, next_number, created_at)
       VALUES (?, ?, ?, 1, 1, ?)`,
      ["Admin", emailNorm, password_hash, created_at]
    );
    client = await findClientById(result.lastId);
  }
  await ensureDefaultInventory(client.id);
  return findClientById(client.id);
}

export function publicClient(client) {
  if (!client) return null;
  return {
    id: client.id,
    name: client.name,
    email: client.email,
    isAdmin: Boolean(client.is_admin)
  };
}

export function publicInventory(inv) {
  if (!inv) return null;
  return {
    id: inv.id,
    clientId: inv.client_id,
    name: inv.name,
    nextNumber: inv.next_number,
    itemCount: Number(inv.item_count) || 0,
    createdAt: inv.created_at
  };
}

export async function getInventory(id) {
  return db.one("SELECT * FROM inventories WHERE id = ?", [id]);
}

export async function listInventories(clientId) {
  return db.all(
    `SELECT inv.*,
            (SELECT COUNT(*) FROM items i WHERE i.inventory_id = inv.id) AS item_count
     FROM inventories inv
     WHERE inv.client_id = ?
     ORDER BY inv.id ASC`,
    [clientId]
  );
}

export async function createInventory(clientId, rawName) {
  const name = normalizeListName(rawName);
  if (name.length < 1 || name.length > 80) {
    const err = new Error("Please enter a list name (1–80 characters).");
    err.status = 400;
    throw err;
  }
  const lists = await listInventories(clientId);
  if (lists.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
    const err = new Error("You already have a list with that name.");
    err.status = 409;
    throw err;
  }
  const created_at = new Date().toISOString();
  if (db.dialect() === "pg") {
    return db.one(
      `INSERT INTO inventories (client_id, name, next_number, created_at)
       VALUES (?, ?, 1, ?) RETURNING *`,
      [clientId, name, created_at]
    );
  }
  const result = await db.run(
    `INSERT INTO inventories (client_id, name, next_number, created_at)
     VALUES (?, ?, 1, ?)`,
    [clientId, name, created_at]
  );
  return getInventory(result.lastId);
}

export async function renameInventory(inventoryId, clientId, rawName) {
  const name = normalizeListName(rawName);
  if (name.length < 1 || name.length > 80) {
    const err = new Error("Please enter a list name (1–80 characters).");
    err.status = 400;
    throw err;
  }
  const lists = await listInventories(clientId);
  if (lists.some((l) => l.id !== inventoryId && l.name.toLowerCase() === name.toLowerCase())) {
    const err = new Error("You already have a list with that name.");
    err.status = 409;
    throw err;
  }
  await db.run("UPDATE inventories SET name = ? WHERE id = ? AND client_id = ?", [name, inventoryId, clientId]);
  return getInventory(inventoryId);
}

export async function deleteInventory(inventoryId, clientId) {
  const lists = await listInventories(clientId);
  if (lists.length <= 1) {
    const err = new Error("You need to keep at least one list. Create another list before deleting this one.");
    err.status = 400;
    throw err;
  }
  await db.run("DELETE FROM items WHERE inventory_id = ?", [inventoryId]);
  const result = await db.run("DELETE FROM inventories WHERE id = ? AND client_id = ?", [inventoryId, clientId]);
  return result.rowCount > 0;
}

export async function addItem(inventoryId, { name = "", notes = "", brand = "", serialNumber = "", purchaseDate = "", value, photo, thumb }) {
  const now = new Date().toISOString();
  const fields = {
    name: String(name || "").trim(),
    notes: String(notes || "").trim(),
    brand: String(brand || "").trim().slice(0, 120),
    serial: String(serialNumber || "").trim().slice(0, 120),
    purchase: normalizePurchaseDate(purchaseDate) || null,
    value_cents: parseRandToCents(value === undefined ? "" : value),
    photo,
    thumb: thumb || photo,
    now
  };
  if (db.dialect() === "pg") {
    return db.tx(async (t) => {
      const inv = await t.one("SELECT * FROM inventories WHERE id = ? FOR UPDATE", [inventoryId]);
      if (!inv) throw new Error("List not found");
      const number = inv.next_number;
      const row = await t.run(
        `INSERT INTO items (client_id, inventory_id, number, name, notes, brand, serial_number, purchase_date, value_cents, created_at, updated_at, photo, thumb)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING ${ITEM_META}`,
        [inv.client_id, inventoryId, number, fields.name, fields.notes, fields.brand, fields.serial, fields.purchase, fields.value_cents, now, now, fields.photo, fields.thumb]
      );
      await t.run("UPDATE inventories SET next_number = ? WHERE id = ?", [number + 1, inventoryId]);
      return shapeItem(row.rows[0]);
    });
  }
  return db.tx((t) => {
    const inv = t.one("SELECT * FROM inventories WHERE id = ?", [inventoryId]);
    if (!inv) throw new Error("List not found");
    const number = inv.next_number;
    t.run(
      `INSERT INTO items (client_id, inventory_id, number, name, notes, brand, serial_number, purchase_date, value_cents, created_at, updated_at, photo, thumb)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [inv.client_id, inventoryId, number, fields.name, fields.notes, fields.brand, fields.serial, fields.purchase, fields.value_cents, now, now, fields.photo, fields.thumb]
    );
    t.run("UPDATE inventories SET next_number = ? WHERE id = ?", [number + 1, inventoryId]);
    return shapeItem(t.one(
      `SELECT ${ITEM_META} FROM items WHERE inventory_id = ? AND number = ?`,
      [inventoryId, number]
    ));
  });
}

export async function listItems(inventoryId) {
  const rows = await db.all(
    `SELECT ${ITEM_META} FROM items WHERE inventory_id = ? ORDER BY number DESC`,
    [inventoryId]
  );
  return rows.map(shapeItem);
}

export async function getItem(inventoryId, number) {
  return shapeItem(await db.one(
    `SELECT ${ITEM_META} FROM items WHERE inventory_id = ? AND number = ?`,
    [inventoryId, number]
  ));
}

export async function getItemMedia(inventoryId, number, kind = "photo") {
  const col = kind === "thumb" ? "thumb" : "photo";
  return db.one(
    `SELECT ${col} AS data, number FROM items WHERE inventory_id = ? AND number = ?`,
    [inventoryId, number]
  );
}

export async function getItemsWithPhotos(inventoryId) {
  const rows = await db.all(
    `SELECT ${ITEM_META}, photo, thumb FROM items WHERE inventory_id = ? ORDER BY number ASC`,
    [inventoryId]
  );
  return rows.map((row) => ({ ...shapeItem(row), photo: row.photo, thumb: row.thumb }));
}

export async function updateItem(inventoryId, number, patch) {
  const item = await getItem(inventoryId, number);
  if (!item) return null;
  const name = patch.name !== undefined ? String(patch.name || "").trim() : item.name;
  const notes = patch.notes !== undefined ? String(patch.notes || "").trim() : item.notes;
  const brand = patch.brand !== undefined ? String(patch.brand || "").trim().slice(0, 120) : (item.brand || "");
  const serial = (patch.serialNumber !== undefined ? patch.serialNumber : patch.serial_number) !== undefined
    ? String(patch.serialNumber ?? patch.serial_number ?? "").trim().slice(0, 120)
    : (item.serial_number || "");
  let purchase = item.purchase_date || null;
  if (patch.purchaseDate !== undefined || patch.purchase_date !== undefined) {
    purchase = normalizePurchaseDate(patch.purchaseDate !== undefined ? patch.purchaseDate : patch.purchase_date);
  }
  let valueCents = item.value_cents;
  if (patch.value !== undefined || patch.value_cents !== undefined) {
    valueCents = patch.value_cents !== undefined ? parseRandToCents(patch.value_cents == null ? "" : (Number(patch.value_cents) / 100)) : parseRandToCents(patch.value);
  }
  const now = new Date().toISOString();
  if (patch.photo) {
    await db.run(
      `UPDATE items SET name = ?, notes = ?, brand = ?, serial_number = ?, purchase_date = ?, value_cents = ?, updated_at = ?, photo = ?, thumb = ?
       WHERE inventory_id = ? AND number = ?`,
      [name, notes, brand, serial, purchase, valueCents, now, patch.photo, patch.thumb || patch.photo, inventoryId, number]
    );
  } else {
    await db.run(
      `UPDATE items SET name = ?, notes = ?, brand = ?, serial_number = ?, purchase_date = ?, value_cents = ?, updated_at = ?
       WHERE inventory_id = ? AND number = ?`,
      [name, notes, brand, serial, purchase, valueCents, now, inventoryId, number]
    );
  }
  return getItem(inventoryId, number);
}

export async function deleteItem(inventoryId, number) {
  const result = await db.run(
    "DELETE FROM items WHERE inventory_id = ? AND number = ?",
    [inventoryId, number]
  );
  return result.rowCount > 0;
}

export async function getNextNumber(inventoryId) {
  const row = await db.one("SELECT next_number FROM inventories WHERE id = ?", [inventoryId]);
  return row ? row.next_number : 1;
}

export async function replaceAllItems(inventoryId, { items, nextNumber }) {
  const inv = await getInventory(inventoryId);
  if (!inv) throw new Error("List not found");
  const now = new Date().toISOString();
  const packed = Array.isArray(items) ? items : [];
  let next = Number(nextNumber) || 1;
  const maxNum = packed.reduce((m, it) => Math.max(m, Number(it.number || it.id) || 0), 0);
  next = Math.max(next, maxNum + 1, 1);

  const apply = (t, awaitable) => {
    const writeOne = (raw) => {
      const number = Number(raw.number || raw.id);
      if (!Number.isFinite(number) || number < 1 || !raw.photo) return false;
      const photo = Buffer.isBuffer(raw.photo) ? raw.photo : Buffer.from(raw.photo);
      const thumb = raw.thumb
        ? (Buffer.isBuffer(raw.thumb) ? raw.thumb : Buffer.from(raw.thumb))
        : photo;
      let valueCents = null;
      try {
        if (raw.value_cents != null && raw.value_cents !== "") valueCents = parseRandToCents(Number(raw.value_cents) / 100);
        else if (raw.value !== undefined) valueCents = parseRandToCents(raw.value);
      } catch {
        valueCents = null;
      }
      let purchase = null;
      try {
        purchase = normalizePurchaseDate(raw.purchaseDate || raw.purchase_date) || null;
      } catch {
        purchase = null;
      }
      return t.run(
        `INSERT INTO items (client_id, inventory_id, number, name, notes, brand, serial_number, purchase_date, value_cents, created_at, updated_at, photo, thumb)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          inv.client_id,
          inventoryId,
          number,
          String(raw.name || "").trim(),
          String(raw.notes || "").trim(),
          String(raw.brand || "").trim().slice(0, 120),
          String(raw.serialNumber || raw.serial_number || "").trim().slice(0, 120),
          purchase,
          valueCents,
          raw.createdAt || raw.created_at || now,
          raw.updatedAt || raw.updated_at || raw.createdAt || now,
          photo,
          thumb
        ]
      );
    };
    if (awaitable) {
      return (async () => {
        await t.run("DELETE FROM items WHERE inventory_id = ?", [inventoryId]);
        let stored = 0;
        for (const raw of packed) {
          if (await writeOne(raw)) stored += 1;
        }
        await t.run("UPDATE inventories SET next_number = ? WHERE id = ?", [next, inventoryId]);
        return { count: stored, nextNumber: next };
      })();
    }
    t.run("DELETE FROM items WHERE inventory_id = ?", [inventoryId]);
    let stored = 0;
    for (const raw of packed) {
      if (writeOne(raw)) stored += 1;
    }
    t.run("UPDATE inventories SET next_number = ? WHERE id = ?", [next, inventoryId]);
    return { count: stored, nextNumber: next };
  };

  if (db.dialect() === "pg") {
    return db.tx(async (t) => apply(t, true));
  }
  return db.tx((t) => apply(t, false));
}

export async function listClientsForAdmin() {
  return db.all(
    `SELECT c.id, c.name, c.email, c.created_at, c.is_admin,
            (SELECT COUNT(*) FROM inventories inv WHERE inv.client_id = c.id) AS list_count,
            (SELECT COUNT(*) FROM items i WHERE i.client_id = c.id) AS item_count
     FROM clients c
     ORDER BY c.is_admin ASC, c.name ASC`
  );
}
