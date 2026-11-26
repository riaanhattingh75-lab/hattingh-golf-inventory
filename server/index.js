import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import multer from "multer";
import * as db from "./db.js";
import * as models from "./models.js";
import { buildInventoryPdf, stamp, safeFilename } from "./pdf.js";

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

app.get("/api/me", async (req, res) => {
  if (!req.user?.id) return res.json({ user: null });
  const client = await models.findClientById(req.user.id);
  if (!client) return res.json({ user: null });
  const nextNumber = await models.getNextNumber(client.id);
  res.json({ user: { ...models.publicClient(client), nextNumber } });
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
    res.status(201).json({ user: models.publicClient(client) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create the account." });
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
    setSession(res, client);
    const nextNumber = await models.getNextNumber(client.id);
    res.json({ user: { ...models.publicClient(client), nextNumber } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not log in." });
  }
});

app.post("/api/logout", (req, res) => {
  res.clearCookie(COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure: isProd });
  res.json({ ok: true });
});

app.get("/api/items", requireAuth, async (req, res) => {
  const items = await models.listItems(req.user.id);
  const nextNumber = await models.getNextNumber(req.user.id);
  const q = String(req.query.q || "").trim().toLowerCase();
  const visible = q
    ? items.filter((it) => {
        const name = (it.name || "").toLowerCase();
        const notes = (it.notes || "").toLowerCase();
        const num = String(it.number);
        return num === q || num.includes(q) || name.includes(q) || notes.includes(q);
      })
    : items;
  res.json({ items: visible, total: items.length, nextNumber });
});

app.post("/api/items", requireAuth, (req, res) => {
  upload.single("photo")(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || "Could not read that photo." });
    }
    try {
      if (!req.file?.buffer) {
        return res.status(400).json({ error: "Please take or choose a photo." });
      }
      const item = await models.addItem(req.user.id, {
        name: req.body?.name,
        notes: req.body?.notes,
        photo: req.file.buffer,
        thumb: req.file.buffer
      });
      const nextNumber = await models.getNextNumber(req.user.id);
      res.status(201).json({ item, nextNumber });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Could not save that photo." });
    }
  });
});

app.patch("/api/items/:number", requireAuth, async (req, res) => {
  const number = Number(req.params.number);
  if (!Number.isFinite(number)) return res.status(400).json({ error: "Invalid item number." });
  const item = await models.updateItem(req.user.id, number, {
    name: req.body?.name,
    notes: req.body?.notes
  });
  if (!item) return res.status(404).json({ error: "Item not found." });
  res.json({ item });
});

app.post("/api/items/:number/photo", requireAuth, (req, res) => {
  upload.single("photo")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || "Could not read that photo." });
    try {
      if (!req.file?.buffer) return res.status(400).json({ error: "Please take or choose a photo." });
      const number = Number(req.params.number);
      const item = await models.updateItem(req.user.id, number, {
        photo: req.file.buffer,
        thumb: req.file.buffer
      });
      if (!item) return res.status(404).json({ error: "Item not found." });
      res.json({ item });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Could not update the photo." });
    }
  });
});

app.delete("/api/items/:number", requireAuth, async (req, res) => {
  const number = Number(req.params.number);
  const ok = await models.deleteItem(req.user.id, number);
  if (!ok) return res.status(404).json({ error: "Item not found." });
  const nextNumber = await models.getNextNumber(req.user.id);
  res.json({ ok: true, nextNumber });
});

app.get("/api/items/:number/photo", requireAuth, async (req, res) => {
  const number = Number(req.params.number);
  const row = await models.getItemMedia(req.user.id, number, "photo");
  if (!row?.data) return res.status(404).end();
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(row.data);
});

app.get("/api/items/:number/thumb", requireAuth, async (req, res) => {
  const number = Number(req.params.number);
  const row = (await models.getItemMedia(req.user.id, number, "thumb"))
    || (await models.getItemMedia(req.user.id, number, "photo"));
  if (!row?.data) return res.status(404).end();
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(row.data);
});

app.get("/api/export.csv", requireAuth, async (req, res) => {
  const items = (await models.listItems(req.user.id)).slice().sort((a, b) => a.number - b.number);
  const lines = ["number,name,notes,date"];
  for (const it of items) {
    lines.push([it.number, csvEscape(it.name || ""), csvEscape(it.notes || ""), csvEscape(csvDate(it.created_at))].join(","));
  }
  const name = `hattingh-inventory-${stamp()}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.send("\uFEFF" + lines.join("\r\n"));
});

app.get("/api/backup.json", requireAuth, async (req, res) => {
  const items = await models.getItemsWithPhotos(req.user.id);
  const nextNumber = await models.getNextNumber(req.user.id);
  const client = await models.findClientById(req.user.id);
  const payload = {
    app: "hattingh-inventory",
    version: 2,
    exportedAt: new Date().toISOString(),
    client: { name: client?.name, email: client?.email },
    nextNumber,
    items: items.map((it) => ({
      number: it.number,
      name: it.name || "",
      notes: it.notes || "",
      createdAt: it.created_at,
      updatedAt: it.updated_at,
      photo: it.photo ? `data:image/jpeg;base64,${Buffer.from(it.photo).toString("base64")}` : null,
      thumb: it.thumb ? `data:image/jpeg;base64,${Buffer.from(it.thumb).toString("base64")}` : null
    }))
  };
  const name = `hattingh-inventory-backup-${stamp()}.json`;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.send(JSON.stringify(payload));
});

app.post("/api/backup", requireAuth, async (req, res) => {
  try {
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
        createdAt: raw.createdAt || raw.created_at,
        updatedAt: raw.updatedAt || raw.updated_at,
        photo,
        thumb: dataUrlToBuffer(raw.thumb) || photo
      });
    }
    const result = await models.replaceAllItems(req.user.id, {
      items: restored,
      nextNumber: data.nextNumber
    });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not restore that backup." });
  }
});

app.get("/api/inventory.pdf", requireAuth, async (req, res) => {
  try {
    const client = await models.findClientById(req.user.id);
    const items = await models.getItemsWithPhotos(req.user.id);
    const pdf = await buildInventoryPdf({
      clientName: client?.name,
      clientEmail: client?.email,
      items
    });
    const name = `hattingh-inventory-${safeFilename(client?.name)}-${stamp()}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(pdf);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not build the PDF." });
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
      itemCount: Number(c.item_count) || 0,
      nextNumber: c.next_number,
      createdAt: c.created_at
    }))
  });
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
