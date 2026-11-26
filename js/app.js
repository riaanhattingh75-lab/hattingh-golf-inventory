import * as db from "./db.js";
import { compressPhoto, blobToDataUrl, dataUrlToBlob, objectUrl, revokeUrl } from "./photos.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const cameraInput = $("#camera-input");
const galleryInput = $("#gallery-input");
const importInput = $("#import-input");
const grid = $("#item-grid");
const emptyState = $("#empty-state");
const searchInput = $("#search");
const nextNumberEl = $("#next-number");
const countEl = $("#item-count");
const toastEl = $("#toast");
const captureDialog = $("#capture-dialog");
const captureNumber = $("#capture-number");
const capturePhoto = $("#capture-photo");
const captureName = $("#capture-name");
const captureNotes = $("#capture-notes");
const detailDialog = $("#detail-dialog");
const detailNumber = $("#detail-number");
const detailPhoto = $("#detail-photo");
const detailName = $("#detail-name");
const detailNotes = $("#detail-notes");
const detailMeta = $("#detail-meta");
const confirmDialog = $("#confirm-dialog");
const confirmTitle = $("#confirm-title");
const confirmBody = $("#confirm-body");
const confirmOk = $("#confirm-ok");
const menuDialog = $("#menu-dialog");
const printRoot = $("#print-root");
const busyEl = $("#busy");

let items = [];
let objectUrls = new Set();
let currentCaptureId = null;
let currentDetailId = null;
let saveTimer = null;
let busy = false;

function trackUrl(url) {
  if (url && url.startsWith("blob:")) objectUrls.add(url);
  return url;
}

function clearTrackedUrls() {
  for (const url of objectUrls) revokeUrl(url);
  objectUrls.clear();
}

function toast(message, { error = false } = {}) {
  toastEl.textContent = message;
  toastEl.classList.toggle("is-error", error);
  toastEl.hidden = false;
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

function setBusy(on, label = "Saving photo…") {
  busy = on;
  busyEl.hidden = !on;
  $("#busy-label").textContent = label;
  $("#btn-take-photo").disabled = on;
  $("#btn-from-gallery").disabled = on;
}

function formatDate(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat("en-ZA", {
      timeZone: "Africa/Johannesburg",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(d);
  } catch {
    return iso;
  }
}

function csvDate(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Johannesburg",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(d).replace(",", "");
  } catch {
    return iso;
  }
}

function itemTitle(item) {
  return item.name && item.name.trim() ? item.name.trim() : `Item ${item.id}`;
}

function matchesQuery(item, q) {
  if (!q) return true;
  const name = (item.name || "").toLowerCase();
  const notes = (item.notes || "").toLowerCase();
  const id = String(item.id);
  return id === q || id.includes(q) || name.includes(q) || notes.includes(q);
}

async function refresh() {
  items = await db.listItems();
  const next = await db.getNextNumber();
  nextNumberEl.textContent = String(next);
  const q = (searchInput.value || "").trim().toLowerCase();
  const visible = items.filter((it) => matchesQuery(it, q));
  countEl.textContent = items.length === 0
    ? "No items yet"
    : q
      ? `${visible.length} of ${items.length} item${items.length === 1 ? "" : "s"}`
      : `${items.length} item${items.length === 1 ? "" : "s"}`;

  emptyState.hidden = !(items.length === 0 || visible.length === 0);
  emptyState.querySelector("[data-empty-default]").hidden = items.length !== 0;
  emptyState.querySelector("[data-empty-search]").hidden = !(items.length > 0 && visible.length === 0);

  clearTrackedUrls();
  grid.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const item of visible) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "item-card";
    card.dataset.itemId = String(item.id);
    card.setAttribute("aria-label", `${itemTitle(item)}, number ${item.id}`);
    const imgSrc = trackUrl(objectUrl(item.thumb || item.photo));
    card.innerHTML = `
      <span class="badge">${item.id}</span>
      <img alt="" width="320" height="320" ${imgSrc ? `src="${imgSrc}"` : ""}>
      <span class="item-meta">
        <span class="item-name">${escapeHtml(itemTitle(item))}</span>
        <span class="item-date">${escapeHtml(formatDate(item.createdAt))}</span>
      </span>
    `;
    card.addEventListener("click", () => openDetail(item.id));
    frag.appendChild(card);
  }
  grid.appendChild(frag);
  document.body.dataset.count = String(items.length);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function handlePhotoFile(file) {
  if (!file) return;
  if (busy) return;
  setBusy(true, "Saving photo…");
  try {
    const { photo, thumb } = await compressPhoto(file);
    const item = await db.addItem({ photo, thumb });
    await refresh();
    openCapture(item);
    toast(`Saved as number ${item.id}. Put sticker ${item.id} on the item.`);
    maybeWarnQuota();
  } catch (err) {
    console.error(err);
    toast(err.message || "Could not save that photo.", { error: true });
  } finally {
    setBusy(false);
    cameraInput.value = "";
    galleryInput.value = "";
  }
}

function openCapture(item) {
  currentCaptureId = item.id;
  captureNumber.textContent = String(item.id);
  $("#capture-sticker-hint").textContent = `Put sticker ${item.id} on this item.`;
  revokeUrl(capturePhoto.dataset.url || "");
  const url = objectUrl(item.photo || item.thumb);
  capturePhoto.dataset.url = url;
  capturePhoto.src = url;
  capturePhoto.alt = `Item ${item.id}`;
  captureName.value = item.name || "";
  captureNotes.value = item.notes || "";
  if (!captureDialog.open) captureDialog.showModal();
  captureName.focus({ preventScroll: true });
}

async function persistCaptureFields() {
  if (!currentCaptureId) return;
  try {
    await db.updateItem(currentCaptureId, {
      name: captureName.value,
      notes: captureNotes.value
    });
  } catch (err) {
    console.error(err);
  }
}

function scheduleCaptureSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await persistCaptureFields();
    await refresh();
  }, 350);
}

async function closeCapture() {
  clearTimeout(saveTimer);
  await persistCaptureFields();
  currentCaptureId = null;
  if (captureDialog.open) captureDialog.close();
  revokeUrl(capturePhoto.dataset.url || "");
  capturePhoto.removeAttribute("src");
  await refresh();
}

async function openDetail(id) {
  const item = await db.getItem(id);
  if (!item) {
    toast("That item could not be found.", { error: true });
    return;
  }
  currentDetailId = item.id;
  detailNumber.textContent = String(item.id);
  revokeUrl(detailPhoto.dataset.url || "");
  const url = objectUrl(item.photo || item.thumb);
  detailPhoto.dataset.url = url;
  detailPhoto.src = url;
  detailPhoto.alt = itemTitle(item);
  detailName.value = item.name || "";
  detailNotes.value = item.notes || "";
  detailMeta.textContent = `Added ${formatDate(item.createdAt)}`;
  if (!detailDialog.open) detailDialog.showModal();
}

async function persistDetailFields() {
  if (!currentDetailId) return;
  await db.updateItem(currentDetailId, {
    name: detailName.value,
    notes: detailNotes.value
  });
}

function scheduleDetailSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await persistDetailFields();
      await refresh();
    } catch (err) {
      toast(err.message || "Could not save changes.", { error: true });
    }
  }, 350);
}

async function closeDetail() {
  clearTimeout(saveTimer);
  try {
    await persistDetailFields();
  } catch (err) {
    console.error(err);
  }
  currentDetailId = null;
  if (detailDialog.open) detailDialog.close();
  revokeUrl(detailPhoto.dataset.url || "");
  detailPhoto.removeAttribute("src");
  await refresh();
}

function confirmAction({ title, body, okLabel = "Delete", danger = true }) {
  return new Promise((resolve) => {
    let settled = false;
    confirmTitle.textContent = title;
    confirmBody.textContent = body;
    confirmOk.textContent = okLabel;
    confirmOk.classList.toggle("btn-danger", danger);
    confirmOk.classList.toggle("btn-primary", !danger);
    const onOk = () => done(true);
    const onCancel = () => done(false);
    const onClose = () => done(false);
    function done(value) {
      if (settled) return;
      settled = true;
      confirmOk.removeEventListener("click", onOk);
      $("#confirm-cancel").removeEventListener("click", onCancel);
      confirmDialog.removeEventListener("close", onClose);
      if (confirmDialog.open) confirmDialog.close();
      resolve(value);
    }
    confirmOk.addEventListener("click", onOk);
    $("#confirm-cancel").addEventListener("click", onCancel);
    confirmDialog.addEventListener("close", onClose);
    confirmDialog.showModal();
  });
}

async function deleteCurrentDetail() {
  if (!currentDetailId) return;
  const id = currentDetailId;
  const ok = await confirmAction({
    title: `Delete item ${id}?`,
    body: `This cannot be undone. Number ${id} will not be reused. The next photo will still get a new number.`,
    okLabel: "Delete item",
    danger: true
  });
  if (!ok) return;
  await db.deleteItem(id);
  currentDetailId = null;
  if (detailDialog.open) detailDialog.close();
  await refresh();
  toast(`Item ${id} deleted. That number will not be used again.`);
}

async function replaceDetailPhoto(file) {
  if (!file || !currentDetailId) return;
  setBusy(true, "Updating photo…");
  try {
    const { photo, thumb } = await compressPhoto(file);
    const item = await db.updateItem(currentDetailId, { photo, thumb });
    await openDetail(item.id);
    await refresh();
    toast(`Photo updated. Number stays ${item.id}.`);
  } catch (err) {
    toast(err.message || "Could not update the photo.", { error: true });
  } finally {
    setBusy(false);
    $("#replace-input").value = "";
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stamp() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Johannesburg",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
  return parts.replace(/-/g, "");
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

async function exportCsv() {
  const rows = [...items].sort((a, b) => a.id - b.id);
  const header = ["number", "name", "notes", "date"];
  const lines = [header.join(",")];
  for (const it of rows) {
    lines.push([it.id, csvEscape(it.name || ""), csvEscape(it.notes || ""), csvEscape(csvDate(it.createdAt))].join(","));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  downloadBlob(blob, `hattingh-golf-inventory-${stamp()}.csv`);
  toast("CSV list downloaded.");
}

async function exportBackup() {
  setBusy(true, "Preparing backup…");
  try {
    const all = [...items].sort((a, b) => a.id - b.id);
    const nextNumber = await db.getNextNumber();
    const packed = [];
    for (const it of all) {
      packed.push({
        id: it.id,
        name: it.name || "",
        notes: it.notes || "",
        createdAt: it.createdAt,
        updatedAt: it.updatedAt,
        photo: it.photo ? await blobToDataUrl(it.photo) : null,
        thumb: it.thumb ? await blobToDataUrl(it.thumb) : null
      });
    }
    const payload = {
      app: "hattingh-golf-inventory",
      version: 1,
      exportedAt: new Date().toISOString(),
      nextNumber,
      items: packed
    };
    const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
    downloadBlob(blob, `hattingh-golf-inventory-backup-${stamp()}.json`);
    toast("Backup downloaded. Keep this file somewhere safe.");
  } catch (err) {
    console.error(err);
    toast(err.message || "Could not build the backup.", { error: true });
  } finally {
    setBusy(false);
  }
}

async function importBackup(file) {
  setBusy(true, "Restoring backup…");
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.items)) {
      throw new Error("That file is not a Hattingh Golf Inventory backup.");
    }
    const count = data.items.length;
    const ok = await confirmAction({
      title: "Replace current list?",
      body: `This backup has ${count} item${count === 1 ? "" : "s"}. Restoring it will replace everything currently on this phone in this browser.`,
      okLabel: "Replace list",
      danger: true
    });
    if (!ok) return;
    const restored = [];
    for (const raw of data.items) {
      const photo = raw.photo ? await dataUrlToBlob(raw.photo) : null;
      const thumb = raw.thumb ? await dataUrlToBlob(raw.thumb) : photo;
      restored.push({ ...raw, photo, thumb });
    }
    await db.replaceAll({ items: restored, nextNumber: data.nextNumber });
    await refresh();
    toast(`Restored ${restored.length} item${restored.length === 1 ? "" : "s"} from backup.`);
  } catch (err) {
    console.error(err);
    toast(err.message || "Could not restore that backup.", { error: true });
  } finally {
    setBusy(false);
    importInput.value = "";
  }
}

async function openPrintView() {
  menuDialog.close();
  setBusy(true, "Preparing print list…");
  try {
    const all = [...items].sort((a, b) => a.id - b.id);
    printRoot.replaceChildren();
    const heading = document.createElement("div");
    heading.className = "print-heading";
    heading.innerHTML = `
      <h1>Hattingh Golf Inventory</h1>
      <p>${all.length} item${all.length === 1 ? "" : "s"} · printed ${escapeHtml(formatDate(new Date().toISOString()))}</p>
    `;
    printRoot.appendChild(heading);
    const list = document.createElement("div");
    list.className = "print-grid";
    for (const it of all) {
      const url = trackUrl(objectUrl(it.photo || it.thumb));
      const card = document.createElement("article");
      card.className = "print-card";
      card.innerHTML = `
        <div class="print-photo">${url ? `<img src="${url}" alt="">` : ""}<span>${it.id}</span></div>
        <h2>${escapeHtml(itemTitle(it))}</h2>
        <p class="print-notes">${escapeHtml(it.notes || "")}</p>
        <p class="print-date">${escapeHtml(formatDate(it.createdAt))}</p>
      `;
      list.appendChild(card);
    }
    printRoot.appendChild(list);
    printRoot.hidden = false;
    document.body.classList.add("printing");
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.print();
  } catch (err) {
    toast(err.message || "Could not open the print list.", { error: true });
  } finally {
    setBusy(false);
  }
}

function endPrint() {
  document.body.classList.remove("printing");
  printRoot.hidden = true;
}

async function maybeWarnQuota() {
  const est = await db.storageEstimate();
  if (!est || !est.quota) return;
  const used = est.usage || 0;
  if (used / est.quota >= 0.85) {
    toast("This phone is running low on space for photos. Download a backup soon.", { error: true });
  }
}

function bind() {
  $("#btn-take-photo").addEventListener("click", () => cameraInput.click());
  $("#btn-from-gallery").addEventListener("click", () => galleryInput.click());
  cameraInput.addEventListener("change", (e) => handlePhotoFile(e.target.files && e.target.files[0]));
  galleryInput.addEventListener("change", (e) => handlePhotoFile(e.target.files && e.target.files[0]));
  searchInput.addEventListener("input", () => refresh());

  $("#btn-menu").addEventListener("click", () => menuDialog.showModal());
  $("#menu-close").addEventListener("click", () => menuDialog.close());
  $("#btn-export-csv").addEventListener("click", () => { menuDialog.close(); exportCsv(); });
  $("#btn-print").addEventListener("click", () => openPrintView());
  $("#btn-backup").addEventListener("click", () => { menuDialog.close(); exportBackup(); });
  $("#btn-import").addEventListener("click", () => { menuDialog.close(); importInput.click(); });
  importInput.addEventListener("change", (e) => importBackup(e.target.files && e.target.files[0]));

  captureName.addEventListener("input", scheduleCaptureSave);
  captureNotes.addEventListener("input", scheduleCaptureSave);
  $("#btn-take-another").addEventListener("click", async () => {
    await closeCapture();
    cameraInput.click();
  });
  $("#btn-capture-done").addEventListener("click", () => closeCapture());
  captureDialog.addEventListener("close", () => {
    if (currentCaptureId) closeCapture();
  });

  detailName.addEventListener("input", scheduleDetailSave);
  detailNotes.addEventListener("input", scheduleDetailSave);
  $("#btn-detail-close").addEventListener("click", () => closeDetail());
  $("#btn-delete").addEventListener("click", () => deleteCurrentDetail());
  $("#btn-replace-photo").addEventListener("click", () => $("#replace-input").click());
  $("#replace-input").addEventListener("change", (e) => replaceDetailPhoto(e.target.files && e.target.files[0]));
  detailDialog.addEventListener("close", () => {
    if (currentDetailId) closeDetail();
  });

  window.addEventListener("afterprint", endPrint);
}

async function init() {
  bind();
  try {
    await refresh();
  } catch (err) {
    console.error(err);
    toast("Could not open inventory storage in this browser.", { error: true });
  }
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js");
    } catch (err) {
      console.warn("Service worker not registered", err);
    }
  }
  window.HGInventory = {
    refresh,
    list: () => items,
    getNextNumber: () => db.getNextNumber()
  };
}

init();
