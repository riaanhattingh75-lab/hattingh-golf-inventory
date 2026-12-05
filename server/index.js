import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import multer from "multer";
import * as db from "./db.js";
import * as models from "./models.js";
import { buildInventoryPdf, buildInsurancePdf, insuranceFilename, stamp, safeFilename } from "./pdf.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const COOKIE = "hg_inventory_session";
const PORT = Number(process.env.PORT) || 43150;
const HOST = process.env.HOST || "127.0.0.1";
const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.RENDER) || process.env.TRUST_PROXY === "1";

function requireJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("JWT_SECRET must be set to a long random string");
  }
  return secret;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    const ok = /^image\/(jpeg|jpg|png|webp|gif|heic|heif)$/i.test(file.mimetype || "");
    cb(ok ? null : new Error("Please upload a photo (JPEG or PNG)."), ok);
  }
});

const loginAttempts = new Map();
function rateLimit(key, max = 8, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const row = loginAttempts.get(key) || { n: 0, start: now };
  if (now - row.start > windowMs) {
    row.n = 0;
    row.start = now;
  }
  row.n += 1;
  loginAttempts.set(key, row);
  return row.n <= max;
}

function setSession(res, client) {
  const token = jwt.sign(
    { id: client.id, email: client.email, isAdmin: Boolean(client.is_admin) },
    requireJwtSecret(),
    { expiresIn: "30d" }
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

function authOptional(req, _res, next) {
  const token = req.cookies?.[COOKIE];
  if (!token) return next();
  try {
    req.user = jwt.verify(token, requireJwtSecret());
  } catch {
    req.user = null;
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user?.id) {
    return res.status(401).json({ error: "Please log in." });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) {
    return res.status(403).json({ error: "Admin only." });
  }
  next();
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvDate(iso) {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Johannesburg",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(new Date(iso)).replace(",", "");
  } catch {
    return iso;
  }
}

function dataUrlToBuffer(dataUrl) {
  if (!dataUrl) return null;
  if (Buffer.isBuffer(dataUrl)) return dataUrl;
  const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/s);
  if (m) return Buffer.from(m[2], "base64");
  try {
    return Buffer.from(String(dataUrl), "base64");
  } catch {
    return null;
  }
}

const app = express();
if (isProd) app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(cookieParser());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(authOptional);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, app: "hattingh-inventory", test: true });
});


async function loadInventory(req, inventoryId, { write = false } = {}) {
  const id = Number(inventoryId);
  if (!Number.isFinite(id)) {
    const err = new Error("Invalid list.");
    err.status = 400;
    throw err;
  }
  const inv = await models.getInventory(id);
  if (!inv) {
    const err = new Error("List not found.");
    err.status = 404;
    throw err;
  }
  const isOwner = Number(inv.client_id) === Number(req.user.id);
  const isAdmin = Boolean(req.user.isAdmin);
  if (write && !isOwner) {
    const err = new Error("You can only change your own lists.");
    err.status = 403;
    throw err;
  }
  if (!isOwner && !isAdmin) {
    const err = new Error("List not found.");
    err.status = 404;
    throw err;
  }
  return inv;
}

function sendErr(res, err, fallback) {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.status ? err.message : (fallback || "Something went wrong.") });
}

function sendPhoto(res, data) {
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(data);
}

function filenameList(inv, client, ext) {
  return `hattingh-inventory-${safeFilename(inv?.name)}-${safeFilename(client?.name)}-${stamp()}.${ext}`;
}

app.get("/api/me", async (req, res) => {
  if (!req.user?.id) return res.json({ user: null });
  const client = await models.findClientById(req.user.id);
  if (!client) return res.json({ user: null });
  await models.ensureDefaultInventory(client.id);
  const inventories = (await models.listInventories(client.id)).map(models.publicInventory);
  res.json({ user: models.publicClient(client), inventories });
});

app.post("/api/register", async (req, res) => {
  try {
    const ip = req.ip || "local";
    if (!rateLimit(`reg:${ip}`, 10)) {
      return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
    }
    const name = String(req.body?.name || "").trim();
    const email = models.normalizeEmail(req.body?.email);
    const password = String(req.body?.password || "");
    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: "Please enter your name (2–80 characters)." });
    }
    if (!validEmail(email)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (password.length < 8 || password.length > 200) {
      return res.status(400).json({ error: "Password must be at least 8 characters." });
    }
    if (await models.findClientByEmail(email)) {
      return res.status(409).json({ error: "That email is already registered. Please log in." });
    }
    const client = await models.createClient({ name, email, password });
    setSession(res, client);
    const inventories = (await models.listInventories(client.id)).map(models.publicInventory);
    res.status(201).json({ user: models.publicClient(client), inventories });
  } catch (err) {
    sendErr(res, err, "Could not create the account.");
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const ip = req.ip || "local";
    const email = models.normalizeEmail(req.body?.email);
    if (!rateLimit(`login:${ip}:${email}`, 8)) {
      return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
    }
    const password = String(req.body?.password || "");
    const client = await models.findClientByEmail(email);
    if (!client || !(await models.verifyPassword(password, client.password_hash))) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }
    await models.ensureDefaultInventory(client.id);
    setSession(res, client);
    const inventories = (await models.listInventories(client.id)).map(models.publicInventory);
    res.json({ user: models.publicClient(client), inventories });
  } catch (err) {
    sendErr(res, err, "Could not log in.");
  }
});

app.post("/api/logout", (req, res) => {
  res.clearCookie(COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure: isProd });
  res.json({ ok: true });
});

app.get("/api/inventories", requireAuth, async (req, res) => {
  try {
    let clientId = req.user.id;
    if (req.query.clientId && req.user.isAdmin) {
      clientId = Number(req.query.clientId);
    } else if (req.query.clientId && Number(req.query.clientId) !== req.user.id) {
      return res.status(403).json({ error: "Admin only." });
    }
    await models.ensureDefaultInventory(clientId);
    const inventories = (await models.listInventories(clientId)).map(models.publicInventory);
    res.json({ inventories });
  } catch (err) {
    sendErr(res, err, "Could not load lists.");
  }
});

app.post("/api/inventories", requireAuth, async (req, res) => {
  try {
    const inv = await models.createInventory(req.user.id, req.body?.name);
    res.status(201).json({ inventory: models.publicInventory({ ...inv, item_count: 0 }) });
  } catch (err) {
    sendErr(res, err, "Could not create the list.");
  }
});

app.patch("/api/inventories/:id", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id, { write: true });
    const updated = await models.renameInventory(inv.id, req.user.id, req.body?.name);
    const itemCount = (await models.listItems(updated.id)).length;
    res.json({ inventory: models.publicInventory({ ...updated, item_count: itemCount }) });
  } catch (err) {
    sendErr(res, err, "Could not rename the list.");
  }
});

app.delete("/api/inventories/:id", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id, { write: true });
    await models.deleteInventory(inv.id, req.user.id);
    const inventories = (await models.listInventories(req.user.id)).map(models.publicInventory);
    res.json({ ok: true, inventories });
  } catch (err) {
    sendErr(res, err, "Could not delete the list.");
  }
});

app.get("/api/inventories/:id/items", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const items = await models.listItems(inv.id);
    const q = String(req.query.q || "").trim().toLowerCase();
    const visible = q
      ? items.filter((it) => {
          const name = (it.name || "").toLowerCase();
          const notes = (it.notes || "").toLowerCase();
          const num = String(it.number);
          return num === q || num.includes(q) || name.includes(q) || notes.includes(q);
        })
      : items;
    res.json({
      inventory: models.publicInventory({ ...inv, item_count: items.length }),
      items: visible,
      total: items.length,
      nextNumber: inv.next_number,
      readOnly: Number(inv.client_id) !== Number(req.user.id)
    });
  } catch (err) {
    sendErr(res, err, "Could not load items.");
  }
});

app.post("/api/inventories/:id/items", requireAuth, (req, res) => {
  upload.single("photo")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || "Could not read that photo." });
    try {
      const inv = await loadInventory(req, req.params.id, { write: true });
      if (!req.file?.buffer) return res.status(400).json({ error: "Please take or choose a photo." });
      const item = await models.addItem(inv.id, {
        name: req.body?.name,
        notes: req.body?.notes,
        photo: req.file.buffer,
        thumb: req.file.buffer
      });
      const nextNumber = await models.getNextNumber(inv.id);
      res.status(201).json({ item, nextNumber });
    } catch (e) {
      sendErr(res, e, "Could not save that photo.");
    }
  });
});

app.patch("/api/inventories/:id/items/:number", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id, { write: true });
    const number = Number(req.params.number);
    if (!Number.isFinite(number)) return res.status(400).json({ error: "Invalid item number." });
    const item = await models.updateItem(inv.id, number, {
      name: req.body?.name,
      notes: req.body?.notes,
      brand: req.body?.brand,
      serialNumber: req.body?.serialNumber ?? req.body?.serial_number,
      purchaseDate: req.body?.purchaseDate ?? req.body?.purchase_date,
      value: req.body?.value
    });
    if (!item) return res.status(404).json({ error: "Item not found." });
    res.json({ item });
  } catch (err) {
    sendErr(res, err, "Could not save changes.");
  }
});

app.post("/api/inventories/:id/items/:number/photo", requireAuth, (req, res) => {
  upload.single("photo")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || "Could not read that photo." });
    try {
      const inv = await loadInventory(req, req.params.id, { write: true });
      if (!req.file?.buffer) return res.status(400).json({ error: "Please take or choose a photo." });
      const number = Number(req.params.number);
      const item = await models.updateItem(inv.id, number, { photo: req.file.buffer, thumb: req.file.buffer });
      if (!item) return res.status(404).json({ error: "Item not found." });
      res.json({ item });
    } catch (e) {
      sendErr(res, e, "Could not update the photo.");
    }
  });
});

app.delete("/api/inventories/:id/items/:number", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id, { write: true });
    const number = Number(req.params.number);
    const ok = await models.deleteItem(inv.id, number);
    if (!ok) return res.status(404).json({ error: "Item not found." });
    const nextNumber = await models.getNextNumber(inv.id);
    res.json({ ok: true, nextNumber });
  } catch (err) {
    sendErr(res, err, "Could not delete the item.");
  }
});

app.get("/api/inventories/:id/items/:number/photo", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const row = await models.getItemMedia(inv.id, Number(req.params.number), "photo");
    if (!row?.data) return res.status(404).end();
    sendPhoto(res, row.data);
  } catch (err) {
    sendErr(res, err, "Could not open that photo.");
  }
});

app.get("/api/inventories/:id/items/:number/thumb", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const number = Number(req.params.number);
    const row = (await models.getItemMedia(inv.id, number, "thumb"))
      || (await models.getItemMedia(inv.id, number, "photo"));
    if (!row?.data) return res.status(404).end();
    sendPhoto(res, row.data);
  } catch (err) {
    sendErr(res, err, "Could not open that photo.");
  }
});

app.get("/api/inventories/:id/export.csv", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const client = await models.findClientById(inv.client_id);
    const items = (await models.listItems(inv.id)).slice().sort((a, b) => a.number - b.number);
    const lines = ["number,name,notes,brand,serial_number,purchase_date,value_zar,date"];
    for (const it of items) {
      const value = it.value_cents == null ? "" : (Number(it.value_cents) / 100).toFixed(2);
      lines.push([
        it.number,
        csvEscape(it.name || ""),
        csvEscape(it.notes || ""),
        csvEscape(it.brand || ""),
        csvEscape(it.serial_number || ""),
        csvEscape(it.purchase_date || ""),
        value,
        csvEscape(csvDate(it.created_at))
      ].join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameList(inv, client, "csv")}"`);
    res.send("\uFEFF" + lines.join("\r\n"));
  } catch (err) {
    sendErr(res, err, "Could not export the CSV.");
  }
});

app.get("/api/inventories/:id/backup.json", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id, { write: true });
    const items = await models.getItemsWithPhotos(inv.id);
    const client = await models.findClientById(inv.client_id);
    const payload = {
      app: "hattingh-inventory",
      version: 4,
      exportedAt: new Date().toISOString(),
      client: { name: client?.name, email: client?.email },
      inventory: { name: inv.name, nextNumber: inv.next_number },
      nextNumber: inv.next_number,
      items: items.map((it) => ({
        number: it.number,
        name: it.name || "",
        notes: it.notes || "",
        brand: it.brand || "",
        serialNumber: it.serial_number || "",
        purchaseDate: it.purchase_date || "",
        value: it.value,
        value_cents: it.value_cents,
        createdAt: it.created_at,
        updatedAt: it.updated_at,
        photo: it.photo ? `data:image/jpeg;base64,${Buffer.from(it.photo).toString("base64")}` : null,
        thumb: it.thumb ? `data:image/jpeg;base64,${Buffer.from(it.thumb).toString("base64")}` : null
      }))
    };
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameList(inv, client, "json")}"`);
    res.send(JSON.stringify(payload));
  } catch (err) {
    sendErr(res, err, "Could not build the backup.");
  }
});

app.post("/api/inventories/:id/backup", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id, { write: true });
    const data = req.body;
    if (!data || !Array.isArray(data.items)) {
      return res.status(400).json({ error: "That file is not a Hattingh Inventory backup." });
    }
    const restored = [];
    for (const raw of data.items) {
      const photo = dataUrlToBuffer(raw.photo);
      if (!photo) continue;
      restored.push({
        number: raw.number || raw.id,
        name: raw.name,
        notes: raw.notes,
        brand: raw.brand,
        serialNumber: raw.serialNumber || raw.serial_number,
        purchaseDate: raw.purchaseDate || raw.purchase_date,
        value: raw.value,
        value_cents: raw.value_cents,
        createdAt: raw.createdAt || raw.created_at,
        updatedAt: raw.updatedAt || raw.updated_at,
        photo,
        thumb: dataUrlToBuffer(raw.thumb) || photo
      });
    }
    const result = await models.replaceAllItems(inv.id, { items: restored, nextNumber: data.nextNumber || data.inventory?.nextNumber });
    res.json(result);
  } catch (err) {
    sendErr(res, err, "Could not restore that backup.");
  }
});

app.get("/api/inventories/:id/inventory.pdf", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const client = await models.findClientById(inv.client_id);
    const items = await models.getItemsWithPhotos(inv.id);
    const pdf = await buildInventoryPdf({
      clientName: client?.name,
      clientEmail: client?.email,
      listName: inv.name,
      items
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameList(inv, client, "pdf")}"`);
    res.send(pdf);
  } catch (err) {
    sendErr(res, err, "Could not build the PDF.");
  }
});


function insuranceCsv(client, lists) {
  const lines = ["folder,number,name,description,brand,serial_number,purchase_date,value_zar,date_added"];
  let grand = 0;
  for (const folder of lists) {
    let sub = 0;
    let valued = 0;
    const items = (folder.items || []).slice().sort((a, b) => a.number - b.number);
    for (const it of items) {
      const value = it.value_cents == null ? "" : (Number(it.value_cents) / 100).toFixed(2);
      if (it.value_cents != null) {
        sub += Number(it.value_cents);
        valued += 1;
      }
      lines.push([
        csvEscape(folder.name || ""),
        it.number,
        csvEscape(it.name || ""),
        csvEscape(it.notes || ""),
        csvEscape(it.brand || ""),
        csvEscape(it.serial_number || ""),
        csvEscape(it.purchase_date || ""),
        value,
        csvEscape(csvDate(it.created_at))
      ].join(","));
    }
    grand += sub;
    lines.push([
      csvEscape(`Subtotal — ${folder.name || "Folder"}`),
      "", "", "", "", "", "",
      (sub / 100).toFixed(2),
      csvEscape(`${valued} of ${items.length} items have a value`)
    ].join(","));
  }
  lines.push(["Grand total", "", "", "", "", "", "", (grand / 100).toFixed(2), ""].join(","));
  return "\uFEFF" + lines.join("\r\n");
}

async function resolveExportClient(req) {
  let clientId = req.user.id;
  if (req.query.clientId) {
    const requested = Number(req.query.clientId);
    if (!Number.isFinite(requested)) {
      const err = new Error("Invalid client.");
      err.status = 400;
      throw err;
    }
    const isSelf = requested === Number(req.user.id);
    if (!isSelf && !req.user.isAdmin) {
      const err = new Error("Admin only.");
      err.status = 403;
      throw err;
    }
    clientId = requested;
  }
  const client = await models.findClientById(clientId);
  if (!client) {
    const err = new Error("Client not found.");
    err.status = 404;
    throw err;
  }
  return client;
}

async function listsWithPhotos(clientId) {
  const inventories = await models.listInventories(clientId);
  const lists = [];
  for (const inv of inventories) {
    lists.push({ id: inv.id, name: inv.name, items: await models.getItemsWithPhotos(inv.id) });
  }
  return lists;
}

app.get("/api/inventories/:id/insurance.pdf", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const client = await models.findClientById(inv.client_id);
    const items = await models.getItemsWithPhotos(inv.id);
    const pdf = await buildInsurancePdf({
      clientName: client?.name,
      clientEmail: client?.email,
      lists: [{ name: inv.name, items }],
      scopeLabel: inv.name
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${insuranceFilename(client, inv.name, "pdf")}"`);
    res.send(pdf);
  } catch (err) {
    sendErr(res, err, "Could not build the insurance file.");
  }
});

app.get("/api/inventories/:id/insurance.csv", requireAuth, async (req, res) => {
  try {
    const inv = await loadInventory(req, req.params.id);
    const client = await models.findClientById(inv.client_id);
    const items = await models.getItemsWithPhotos(inv.id);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${insuranceFilename(client, inv.name, "csv")}"`);
    res.send(insuranceCsv(client, [{ name: inv.name, items }]));
  } catch (err) {
    sendErr(res, err, "Could not export the insurance list.");
  }
});

app.get("/api/insurance.pdf", requireAuth, async (req, res) => {
  try {
    const client = await resolveExportClient(req);
    const lists = await listsWithPhotos(client.id);
    const pdf = await buildInsurancePdf({
      clientName: client.name,
      clientEmail: client.email,
      lists,
      scopeLabel: "All folders"
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${insuranceFilename(client, "all-folders", "pdf")}"`);
    res.send(pdf);
  } catch (err) {
    sendErr(res, err, "Could not build the insurance file.");
  }
});

app.get("/api/insurance.csv", requireAuth, async (req, res) => {
  try {
    const client = await resolveExportClient(req);
    const lists = await listsWithPhotos(client.id);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${insuranceFilename(client, "all-folders", "csv")}"`);
    res.send(insuranceCsv(client, lists));
  } catch (err) {
    sendErr(res, err, "Could not export the insurance list.");
  }
});

app.get("/api/admin/clients", requireAuth, requireAdmin, async (_req, res) => {
  const rows = await models.listClientsForAdmin();
  res.json({
    clients: rows.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      isAdmin: Boolean(c.is_admin),
      listCount: Number(c.list_count) || 0,
      itemCount: Number(c.item_count) || 0,
      createdAt: c.created_at
    }))
  });
});

app.get("/api/admin/clients/:clientId", requireAuth, requireAdmin, async (req, res) => {
  try {
    const client = await models.findClientById(Number(req.params.clientId));
    if (!client) return res.status(404).json({ error: "Client not found." });
    await models.ensureDefaultInventory(client.id);
    const inventories = (await models.listInventories(client.id)).map(models.publicInventory);
    res.json({ client: models.publicClient(client), inventories });
  } catch (err) {
    sendErr(res, err, "Could not load that client.");
  }
});

app.use(express.static(PUBLIC, { extensions: ["html"] }));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Not found." });
  res.sendFile(path.join(PUBLIC, "index.html"), (err) => (err ? next(err) : undefined));
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong." });
});

async function start() {
  requireJwtSecret();
  await db.connect();
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await models.upsertAdmin({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD
    });
  }
  const server = app.listen(PORT, HOST, () => {
    console.log(`Hattingh Inventory listening on http://${HOST}:${PORT}`);
  });
  const shutdown = async () => {
    server.close();
    await db.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
