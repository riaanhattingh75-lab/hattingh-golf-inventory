import { compressPhoto } from "./photos.js";

const $ = (sel, root = document) => root.querySelector(sel);

const authView = $("#auth-view");
const appView = $("#app-view");
const adminView = $("#admin-view");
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
const busyEl = $("#busy");

let user = null;
let items = [];
let nextNumber = 1;
let currentCaptureId = null;
let currentDetailId = null;
let saveTimer = null;
let busy = false;
let currentView = "auth";

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...opts,
    headers: {
      ...(opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(opts.headers || {})
    }
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(message, { error = false } = {}) {
  toastEl.textContent = message;
  toastEl.classList.toggle("is-error", error);
  toastEl.hidden = false;
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => { toastEl.hidden = true; }, 3200);
}

function setBusy(on, label = "Saving photo…") {
  busy = on;
  busyEl.hidden = !on;
  $("#busy-label").textContent = label;
  const take = $("#btn-take-photo");
  const gal = $("#btn-from-gallery");
  if (take) take.disabled = on;
  if (gal) gal.disabled = on;
}

function formatDate(iso) {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("en-ZA", {
      timeZone: "Africa/Johannesburg",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function itemTitle(item) {
  return item.name && item.name.trim() ? item.name.trim() : `Item ${item.number}`;
}

function cacheBust(number) {
  return `/api/items/${number}/thumb?t=${Date.now()}`;
}
function photoUrl(number) {
  return `/api/items/${number}/photo?t=${Date.now()}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showView(name) {
  currentView = name;
  authView.hidden = name !== "auth";
  appView.hidden = name !== "app";
  adminView.hidden = name !== "admin";
  $("#btn-menu").hidden = name === "auth";
  $("#user-chip").hidden = !user;
  if (user) $("#user-chip").textContent = user.name || user.email;
  $("#btn-admin").hidden = !(user && user.isAdmin);
}

async function refresh() {
  const q = (searchInput.value || "").trim();
  const data = await api(`/api/items${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  items = data.items || [];
  nextNumber = data.nextNumber || 1;
  nextNumberEl.textContent = String(nextNumber);
  const total = data.total ?? items.length;
  countEl.textContent = total === 0
    ? "No items yet"
    : q
      ? `${items.length} of ${total} item${total === 1 ? "" : "s"}`
      : `${total} item${total === 1 ? "" : "s"}`;
  emptyState.hidden = !(total === 0 || items.length === 0);
  emptyState.querySelector("[data-empty-default]").hidden = total !== 0;
  emptyState.querySelector("[data-empty-search]").hidden = !(total > 0 && items.length === 0);
  grid.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const item of items) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "item-card";
    card.dataset.itemId = String(item.number);
    card.setAttribute("aria-label", `${itemTitle(item)}, number ${item.number}`);
    card.innerHTML = `
      <span class="badge">${item.number}</span>
      <img alt="" width="320" height="320" src="${cacheBust(item.number)}">
      <span class="item-meta">
        <span class="item-name">${escapeHtml(itemTitle(item))}</span>
        <span class="item-date">${escapeHtml(formatDate(item.created_at || item.createdAt))}</span>
      </span>
    `;
    card.addEventListener("click", () => openDetail(item.number));
    frag.appendChild(card);
  }
  grid.appendChild(frag);
}

async function handlePhotoFile(file) {
  if (!file || busy) return;
  setBusy(true, "Saving photo…");
  try {
    const { photo } = await compressPhoto(file);
    const body = new FormData();
    body.append("photo", photo, "photo.jpg");
    const data = await api("/api/items", { method: "POST", body });
    nextNumber = data.nextNumber;
    await refresh();
    openCapture(data.item);
    toast(`Saved as number ${data.item.number}. Put sticker ${data.item.number} on the item.`);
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
  currentCaptureId = item.number;
  captureNumber.textContent = String(item.number);
  $("#capture-sticker-hint").textContent = `Put sticker ${item.number} on this item.`;
  capturePhoto.src = photoUrl(item.number);
  capturePhoto.alt = `Item ${item.number}`;
  captureName.value = item.name || "";
  captureNotes.value = item.notes || "";
  if (!captureDialog.open) captureDialog.showModal();
  captureName.focus({ preventScroll: true });
}

async function persistCaptureFields() {
  if (!currentCaptureId) return;
  await api(`/api/items/${currentCaptureId}`, {
    method: "PATCH",
    body: JSON.stringify({ name: captureName.value, notes: captureNotes.value })
  });
}

function scheduleCaptureSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await persistCaptureFields();
      await refresh();
    } catch (err) {
      toast(err.message || "Could not save details.", { error: true });
    }
  }, 400);
}

async function closeCapture() {
  clearTimeout(saveTimer);
  try { await persistCaptureFields(); } catch (err) { console.error(err); }
  currentCaptureId = null;
  if (captureDialog.open) captureDialog.close();
  capturePhoto.removeAttribute("src");
  await refresh();
}

async function openDetail(number) {
  const item = items.find((it) => it.number === number) || { number };
  currentDetailId = number;
  detailNumber.textContent = String(number);
  detailPhoto.src = photoUrl(number);
  detailPhoto.alt = itemTitle(item);
  detailName.value = item.name || "";
  detailNotes.value = item.notes || "";
  detailMeta.textContent = item.created_at ? `Added ${formatDate(item.created_at)}` : "";
  if (!detailDialog.open) detailDialog.showModal();
}

async function persistDetailFields() {
  if (!currentDetailId) return;
  await api(`/api/items/${currentDetailId}`, {
    method: "PATCH",
    body: JSON.stringify({ name: detailName.value, notes: detailNotes.value })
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
  }, 400);
}

async function closeDetail() {
  clearTimeout(saveTimer);
  try { await persistDetailFields(); } catch (err) { console.error(err); }
  currentDetailId = null;
  if (detailDialog.open) detailDialog.close();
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
  await api(`/api/items/${id}`, { method: "DELETE" });
  currentDetailId = null;
  if (detailDialog.open) detailDialog.close();
  await refresh();
  toast(`Item ${id} deleted. That number will not be used again.`);
}

async function replaceDetailPhoto(file) {
  if (!file || !currentDetailId) return;
  setBusy(true, "Updating photo…");
  try {
    const { photo } = await compressPhoto(file);
    const body = new FormData();
    body.append("photo", photo, "photo.jpg");
    await api(`/api/items/${currentDetailId}/photo`, { method: "POST", body });
    detailPhoto.src = photoUrl(currentDetailId);
    await refresh();
    toast(`Photo updated. Number stays ${currentDetailId}.`);
  } catch (err) {
    toast(err.message || "Could not update the photo.", { error: true });
  } finally {
    setBusy(false);
    $("#replace-input").value = "";
  }
}

async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast("That file is not a Hattingh Inventory backup.", { error: true });
    importInput.value = "";
    return;
  }
  const count = Array.isArray(data.items) ? data.items.length : 0;
  const ok = await confirmAction({
    title: "Replace current list?",
    body: `This backup has ${count} item${count === 1 ? "" : "s"}. Restoring it will replace everything in your account.`,
    okLabel: "Replace list",
    danger: true
  });
  if (!ok) {
    importInput.value = "";
    return;
  }
  setBusy(true, "Restoring backup…");
  try {
    const result = await api("/api/backup", { method: "POST", body: JSON.stringify(data) });
    await refresh();
    toast(`Restored ${result.count} item${result.count === 1 ? "" : "s"} from backup.`);
  } catch (err) {
    toast(err.message || "Could not restore that backup.", { error: true });
  } finally {
    setBusy(false);
    importInput.value = "";
  }
}

function downloadUrl(path) {
  const a = document.createElement("a");
  a.href = path;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function showAuth(which) {
  const login = which === "login";
  $("#tab-login").setAttribute("aria-selected", String(login));
  $("#tab-register").setAttribute("aria-selected", String(!login));
  $("#login-form").hidden = !login;
  $("#register-form").hidden = login;
  $("#auth-heading").textContent = login ? "Log in" : "Create an account";
  $("#auth-lead").textContent = login
    ? "Each client has their own numbered photo list."
    : "Register, then take photos. Your numbers start at 1.";
  $("#auth-error").textContent = "";
}

async function loadAdmin() {
  const data = await api("/api/admin/clients");
  const body = $("#admin-body");
  body.replaceChildren();
  const rows = data.clients || [];
  $("#admin-empty").hidden = rows.length > 0;
  $("#admin-table").hidden = rows.length === 0;
  for (const c of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(c.name)}${c.isAdmin ? " (admin)" : ""}</td>
      <td>${escapeHtml(c.email)}</td>
      <td class="num">${c.itemCount}</td>
      <td class="num">${c.nextNumber}</td>
      <td>${escapeHtml(formatDate(c.createdAt))}</td>`;
    body.appendChild(tr);
  }
}

async function afterLogin(nextUser) {
  user = nextUser;
  showView(user.isAdmin ? "admin" : "app");
  if (user.isAdmin) {
    try { await loadAdmin(); } catch (err) { toast(err.message, { error: true }); }
  }
  if (!user.isAdmin) await refresh();
}

function bind() {
  $("#tab-login").addEventListener("click", () => showAuth("login"));
  $("#tab-register").addEventListener("click", () => showAuth("register"));
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#auth-error").textContent = "";
    try {
      const data = await api("/api/login", {
        method: "POST",
        body: JSON.stringify({
          email: $("#login-email").value,
          password: $("#login-password").value
        })
      });
      await afterLogin(data.user);
    } catch (err) {
      $("#auth-error").textContent = err.message;
    }
  });
  $("#register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#auth-error").textContent = "";
    if ($("#reg-password").value !== $("#reg-password2").value) {
      $("#auth-error").textContent = "Passwords do not match.";
      return;
    }
    try {
      const data = await api("/api/register", {
        method: "POST",
        body: JSON.stringify({
          name: $("#reg-name").value,
          email: $("#reg-email").value,
          password: $("#reg-password").value
        })
      });
      await afterLogin(data.user);
    } catch (err) {
      $("#auth-error").textContent = err.message;
    }
  });

  $("#btn-take-photo").addEventListener("click", () => cameraInput.click());
  $("#btn-from-gallery").addEventListener("click", () => galleryInput.click());
  cameraInput.addEventListener("change", (e) => handlePhotoFile(e.target.files && e.target.files[0]));
  galleryInput.addEventListener("change", (e) => handlePhotoFile(e.target.files && e.target.files[0]));
  searchInput.addEventListener("input", () => refresh());

  $("#btn-menu").addEventListener("click", () => menuDialog.showModal());
  $("#menu-close").addEventListener("click", () => menuDialog.close());
  $("#btn-pdf").addEventListener("click", () => { menuDialog.close(); downloadUrl("/api/inventory.pdf"); toast("Downloading PDF…"); });
  $("#btn-export-csv").addEventListener("click", () => { menuDialog.close(); downloadUrl("/api/export.csv"); });
  $("#btn-backup").addEventListener("click", () => { menuDialog.close(); downloadUrl("/api/backup.json"); });
  $("#btn-import").addEventListener("click", () => { menuDialog.close(); importInput.click(); });
  importInput.addEventListener("change", (e) => importBackup(e.target.files && e.target.files[0]));
  $("#btn-admin").addEventListener("click", async () => {
    menuDialog.close();
    showView("admin");
    try { await loadAdmin(); } catch (err) { toast(err.message, { error: true }); }
  });
  $("#btn-open-inventory").addEventListener("click", async () => {
    showView("app");
    await refresh();
  });
  $("#btn-logout").addEventListener("click", async () => {
    menuDialog.close();
    await api("/api/logout", { method: "POST" });
    user = null;
    items = [];
    showView("auth");
    showAuth("login");
  });

  captureName.addEventListener("input", scheduleCaptureSave);
  captureNotes.addEventListener("input", scheduleCaptureSave);
  $("#btn-take-another").addEventListener("click", async () => {
    await closeCapture();
    cameraInput.click();
  });
  $("#btn-capture-done").addEventListener("click", () => closeCapture());
  captureDialog.addEventListener("close", () => { if (currentCaptureId) closeCapture(); });

  detailName.addEventListener("input", scheduleDetailSave);
  detailNotes.addEventListener("input", scheduleDetailSave);
  $("#btn-detail-close").addEventListener("click", () => closeDetail());
  $("#btn-delete").addEventListener("click", () => deleteCurrentDetail());
  $("#btn-replace-photo").addEventListener("click", () => $("#replace-input").click());
  $("#replace-input").addEventListener("change", (e) => replaceDetailPhoto(e.target.files && e.target.files[0]));
  detailDialog.addEventListener("close", () => { if (currentDetailId) closeDetail(); });
}

async function init() {
  bind();
  showAuth("login");
  try {
    const data = await api("/api/me");
    if (data.user) {
      await afterLogin(data.user);
      if (!data.user.isAdmin) await refresh();
    } else {
      showView("auth");
    }
  } catch {
    showView("auth");
  }
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("./sw.js"); } catch (err) { console.warn(err); }
  }
  window.HGInventory = { refresh, list: () => items, getNextNumber: () => nextNumber, user: () => user };
}

init();
