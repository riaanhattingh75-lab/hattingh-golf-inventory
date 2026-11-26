/**
 * IndexedDB storage for Hattingh Golf Inventory.
 * Item numbers only ever increase. Deleted numbers are not reused.
 */
const DB_NAME = "hattingh-golf-inventory";
const DB_VERSION = 1;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("items")) {
        const items = db.createObjectStore("items", { keyPath: "id" });
        items.createIndex("createdAt", "createdAt");
        items.createIndex("name", "name");
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open inventory storage"));
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Storage transaction aborted"));
  });
}

function reqDone(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getNextNumber() {
  const db = await openDb();
  const tx = db.transaction("meta", "readonly");
  const row = await reqDone(tx.objectStore("meta").get("nextNumber"));
  return row && Number.isFinite(row.value) ? row.value : 1;
}

export async function listItems() {
  const db = await openDb();
  const tx = db.transaction("items", "readonly");
  const items = await reqDone(tx.objectStore("items").getAll());
  items.sort((a, b) => b.id - a.id);
  return items;
}

export async function getItem(id) {
  const db = await openDb();
  const tx = db.transaction("items", "readonly");
  return reqDone(tx.objectStore("items").get(Number(id)));
}

/**
 * Save a new item with the next sticker number.
 * Number is reserved in the same transaction as the insert.
 */
export async function addItem({ photo, thumb, name = "", notes = "" }) {
  const db = await openDb();
  const tx = db.transaction(["items", "meta"], "readwrite");
  const metaStore = tx.objectStore("meta");
  const itemsStore = tx.objectStore("items");
  const meta = await reqDone(metaStore.get("nextNumber"));
  const id = meta && Number.isFinite(meta.value) ? meta.value : 1;
  const now = new Date().toISOString();
  const item = {
    id,
    name: String(name || "").trim(),
    notes: String(notes || "").trim(),
    createdAt: now,
    updatedAt: now,
    photo,
    thumb
  };
  itemsStore.put(item);
  metaStore.put({ key: "nextNumber", value: id + 1 });
  await txDone(tx);
  return item;
}

export async function updateItem(id, patch) {
  const db = await openDb();
  const tx = db.transaction("items", "readwrite");
  const store = tx.objectStore("items");
  const item = await reqDone(store.get(Number(id)));
  if (!item) throw new Error("Item not found");
  const next = {
    ...item,
    ...patch,
    id: item.id,
    createdAt: item.createdAt,
    updatedAt: new Date().toISOString()
  };
  store.put(next);
  await txDone(tx);
  return next;
}

export async function deleteItem(id) {
  const db = await openDb();
  const tx = db.transaction("items", "readwrite");
  tx.objectStore("items").delete(Number(id));
  await txDone(tx);
}

/**
 * Replace the whole inventory from a backup.
 * nextNumber is set to at least max(backup.nextNumber, max id + 1).
 */
export async function replaceAll(backup) {
  const items = Array.isArray(backup.items) ? backup.items : [];
  let nextNumber = Number(backup.nextNumber) || 1;
  const maxId = items.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0);
  nextNumber = Math.max(nextNumber, maxId + 1, 1);

  const db = await openDb();
  const tx = db.transaction(["items", "meta"], "readwrite");
  const itemStore = tx.objectStore("items");
  const metaStore = tx.objectStore("meta");
  itemStore.clear();
  for (const raw of items) {
    const id = Number(raw.id);
    if (!Number.isFinite(id) || id < 1) continue;
    itemStore.put({
      id,
      name: String(raw.name || "").trim(),
      notes: String(raw.notes || "").trim(),
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
      photo: raw.photo,
      thumb: raw.thumb || raw.photo
    });
  }
  metaStore.put({ key: "nextNumber", value: nextNumber });
  await txDone(tx);
  return { count: items.length, nextNumber };
}

export async function storageEstimate() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  try {
    return await navigator.storage.estimate();
  } catch {
    return null;
  }
}
