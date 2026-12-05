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
const foldersView = $("#folders-view");

let user = null;
let inventories = [];
let currentInventory = null;
let viewingClient = null;
let readOnly = false;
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

function invPath(extra = "") {
  return `/api/inventories/${currentInventory.id}${extra}`;
}

function cacheBust(number) {
  return `${invPath(`/items/${number}/thumb`)}?t=${Date.now()}`;
}
function photoUrl(number) {
  return `${invPath(`/items/${number}/photo`)}?t=${Date.now()}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function insuranceClientQuery() {
  if (viewingClient && Number(viewingClient.id) !== Number(user?.id)) {
    return `?clientId=${viewingClient.id}`;
  }
  return "";
}

function allInsurancePdfUrl() {
  return `/api/insurance.pdf${insuranceClientQuery()}`;
}

function allInsuranceCsvUrl() {
  return `/api/insurance.csv${insuranceClientQuery()}`;
}

function updateMenuButtons() {
  const listOpen = currentView === "app" && Boolean(currentInventory);
  const allOpen = listOpen || currentView === "folders" || (currentView === "admin" && Boolean(viewingClient));
  $("#btn-pdf").hidden = !listOpen;
  $("#btn-export-csv").hidden = !listOpen;
  $("#btn-insurance-pdf").hidden = !listOpen;
  $("#btn-insurance-csv").hidden = !listOpen;
  $("#btn-insurance-all-pdf-menu").hidden = !allOpen;
  $("#btn-insurance-all-csv-menu").hidden = !allOpen;
  $("#insurance-menu-label").hidden = !allOpen;
  $("#btn-backup").hidden = !listOpen || readOnly;
  $("#btn-import").hidden = !listOpen || readOnly;
  const adminIns = $("#admin-insurance-actions");
  if (adminIns) adminIns.hidden = !(currentView === "admin" && viewingClient);
}

function itemPatchFrom(prefix) {
  return {
    name: $(`#${prefix}-name`).value,
    notes: $(`#${prefix}-notes`).value,
    brand: $(`#${prefix}-brand`).value,
    serialNumber: $(`#${prefix}-serial`).value,
    purchaseDate: $(`#${prefix}-purchase-date`).value,
    value: $(`#${prefix}-value`).value
  };
}

function fillItemFields(prefix, item) {
  $(`#${prefix}-brand`).value = item.brand || "";
  $(`#${prefix}-serial`).value = item.serial_number || item.serialNumber || "";
  $(`#${prefix}-purchase-date`).value = item.purchase_date || item.purchaseDate || "";
  if (item.value === 0 || item.value) {
    const n = Number(item.value);
    $(`#${prefix}-value`).value = Number.isInteger(n) ? String(n) : n.toFixed(2);
  } else if (item.value_cents != null) {
    const n = Number(item.value_cents) / 100;
    $(`#${prefix}-value`).value = Number.isInteger(n) ? String(n) : n.toFixed(2);
  } else {
    $(`#${prefix}-value`).value = "";
  }
}

function setInsuranceFieldsDisabled(on) {
  for (const id of ["detail-value", "detail-brand", "detail-serial", "detail-purchase-date"]) {
    const el = document.getElementById(id);
    if (el) el.disabled = on;
  }
}

function setReadOnly(on, label = "") {
  readOnly = on;
  appView.classList.toggle("is-readonly", on);
  $("#readonly-banner").hidden = !on;
  $("#readonly-banner").textContent = label;
  $("#btn-delete").hidden = on;
  $("#btn-replace-photo").hidden = on;
  detailName.disabled = on;
  detailNotes.disabled = on;
  setInsuranceFieldsDisabled(on);
  updateMenuButtons();
}

function showView(name) {
  currentView = name;
  authView.hidden = name !== "auth";
  foldersView.hidden = name !== "folders";
  appView.hidden = name !== "app";
  adminView.hidden = name !== "admin";
  $("#btn-menu").hidden = name === "auth";
  $("#user-chip").hidden = !user;
  if (user) $("#user-chip").textContent = user.name || user.email;
  $("#btn-admin").hidden = !(user && user.isAdmin);
  updateMenuButtons();
}

async function loadInventories(clientId) {
  const q = clientId && (!user || Number(clientId) !== Number(user.id)) ? `?clientId=${clientId}` : "";
  const data = await api(`/api/inventories${q}`);
  inventories = data.inventories || [];
  if (currentInventory) {
    currentInventory = inventories.find((i) => i.id === currentInventory.id) || null;
  }
}

function itemsLabel(count) {
  return Number(count) === 1 ? "1 item" : `${Number(count) || 0} items`;
}

function renderUserFolders() {
  const wrap = $("#user-folders");
  wrap.replaceChildren();
  $("#folders-empty").hidden = inventories.length > 0;
  for (const inv of inventories) {
    wrap.appendChild(folderCard({
      title: inv.name,
      meta: itemsLabel(inv.itemCount),
      onClick: () => openFolder(inv.id).catch((err) => toast(err.message, { error: true }))
    }));
  }
}

async function showFoldersHome() {
  viewingClient = null;
  setReadOnly(false);
  currentInventory = null;
  items = [];
  await loadInventories(user.id);
  renderUserFolders();
  showView("folders");
}

async function openFolder(id) {
  const inv = inventories.find((i) => Number(i.id) === Number(id));
  if (!inv) throw new Error("Folder not found.");
  currentInventory = inv;
  searchInput.value = "";
  showView("app");
  await refresh();
}

async function backToFolders() {
  currentInventory = null;
  items = [];
  if (viewingClient) {
    setReadOnly(false, "");
    $("#readonly-banner").hidden = true;
    await showAdminClient(viewingClient);
    return;
  }
  await showFoldersHome();
}

async function refresh() {
  if (!currentInventory) return;
  const q = (searchInput.value || "").trim();
  const data = await api(`${invPath("/items")}${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  items = data.items || [];
  nextNumber = data.nextNumber || 1;
  if (data.inventory) {
    currentInventory = { ...currentInventory, ...data.inventory };
    const idx = inventories.findIndex((i) => i.id === currentInventory.id);
    if (idx >= 0) inventories[idx] = currentInventory;
  }
  nextNumberEl.textContent = String(nextNumber);
  $("#list-heading").textContent = currentInventory.name || "Inventory list";
  const total = data.total ?? items.length;
  countEl.textContent = total === 0
    ? "No items yet"
    : q
      ? `${items.length} of ${total} item${total === 1 ? "" : "s"}`
      : `${total} item${total === 1 ? "" : "s"}`;
  emptyState.hidden = !(total === 0 || items.length === 0);
  emptyState.querySelector("[data-empty-default]").hidden = total !== 0;
  emptyState.querySelector("[data-empty-search]").hidden = !(total > 0 && items.length === 0);
  if (readOnly) {
    const p = emptyState.querySelector("[data-empty-default]");
    if (total === 0) p.textContent = "This list has no items yet.";
  } else {
    emptyState.querySelector("[data-empty-default]").textContent =
      "Take a photo of an item. You’ll get the next number, shown big on screen, so you can put the matching sticker on the item. The list keeps the number and the photo.";
  }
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
  if (!file || busy || readOnly) return;
  setBusy(true, "Saving photo…");
  try {
    const { photo } = await compressPhoto(file);
    const body = new FormData();
    body.append("photo", photo, "photo.jpg");
    const data = await api(invPath("/items"), { method: "POST", body });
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
  fillItemFields("capture", item);
  if (!captureDialog.open) captureDialog.showModal();
  captureName.focus({ preventScroll: true });
}

async function persistCaptureFields() {
  if (!currentCaptureId || readOnly) return;
  await api(`${invPath(`/items/${currentCaptureId}`)}`, {
    method: "PATCH",
    body: JSON.stringify(itemPatchFrom("capture"))
  });
}

function scheduleCaptureSave() {
  if (readOnly) return;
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
  fillItemFields("detail", item);
  detailMeta.textContent = item.created_at ? `Added ${formatDate(item.created_at)}` : "";
  if (!detailDialog.open) detailDialog.showModal();
}

async function persistDetailFields() {
  if (!currentDetailId || readOnly) return;
  await api(`${invPath(`/items/${currentDetailId}`)}`, {
    method: "PATCH",
    body: JSON.stringify(itemPatchFrom("detail"))
  });
}

function scheduleDetailSave() {
  if (readOnly) return;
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

function askName({ title, value = "" }) {
  return new Promise((resolve) => {
    const dialog = $("#name-dialog");
    const input = $("#name-dialog-input");
    $("#name-dialog-title").textContent = title;
    input.value = value;
    let settled = false;
    const onSubmit = (e) => {
      e.preventDefault();
      done(input.value.trim());
    };
    const onCancel = () => done(null);
    const onClose = () => done(null);
    function done(val) {
      if (settled) return;
      settled = true;
      $("#name-dialog-form").removeEventListener("submit", onSubmit);
      $("#name-dialog-cancel").removeEventListener("click", onCancel);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      resolve(val);
    }
    $("#name-dialog-form").addEventListener("submit", onSubmit);
    $("#name-dialog-cancel").addEventListener("click", onCancel);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    input.focus();
    input.select();
  });
}

async function deleteCurrentDetail() {
  if (!currentDetailId || readOnly) return;
  const id = currentDetailId;
  const ok = await confirmAction({
    title: `Delete item ${id}?`,
    body: `This cannot be undone. Number ${id} will not be reused in ${currentInventory.name}. The next photo will still get a new number.`,
    okLabel: "Delete item",
    danger: true
  });
  if (!ok) return;
  await api(`${invPath(`/items/${id}`)}`, { method: "DELETE" });
  currentDetailId = null;
  if (detailDialog.open) detailDialog.close();
  await refresh();
  toast(`Item ${id} deleted. That number will not be used again in this list.`);
}

async function replaceDetailPhoto(file) {
  if (!file || !currentDetailId || readOnly) return;
  setBusy(true, "Updating photo…");
  try {
    const { photo } = await compressPhoto(file);
    const body = new FormData();
    body.append("photo", photo, "photo.jpg");
    await api(`${invPath(`/items/${currentDetailId}/photo`)}`, { method: "POST", body });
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
  if (readOnly) return;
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
    title: "Replace this list?",
    body: `This backup has ${count} item${count === 1 ? "" : "s"}. Restoring it will replace everything in “${currentInventory.name}”. Other lists are not changed.`,
    okLabel: "Replace list",
    danger: true
  });
  if (!ok) {
    importInput.value = "";
    return;
  }
  setBusy(true, "Restoring backup…");
  try {
    const result = await api(invPath("/backup"), { method: "POST", body: JSON.stringify(data) });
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
    ? "Each client has their own folders, like Office or House."
    : "Register, then make a folder for each place. Open a folder to take photos. Each folder starts at number 1.";
  $("#auth-error").textContent = "";
}

function folderCard({ title, subtitle, meta, onClick }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "folder-card";
  btn.innerHTML = `
    <span class="folder-icon" aria-hidden="true">📁</span>
    <h2>${escapeHtml(title)}</h2>
    ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ""}
    <p class="meta">${escapeHtml(meta || "")}</p>`;
  btn.addEventListener("click", onClick);
  return btn;
}

async function showAdminClients() {
  viewingClient = null;
  currentInventory = null;
  showView("admin");
  $("#admin-heading").textContent = "Clients";
  $("#admin-crumb").innerHTML = "Clients";
  const data = await api("/api/admin/clients");
  const folders = $("#admin-folders");
  folders.replaceChildren();
  const rows = (data.clients || []).filter((c) => !c.isAdmin);
  $("#admin-empty").hidden = rows.length > 0;
  if (!rows.length) return;
  for (const c of rows) {
    const lists = c.listCount === 1 ? "1 folder" : `${c.listCount} folders`;
    folders.appendChild(folderCard({
      title: c.name,
      subtitle: c.email,
      meta: `${lists} · ${itemsLabel(c.itemCount)}`,
      onClick: () => showAdminClient(c)
    }));
  }
}

async function showAdminClient(client) {
  viewingClient = client;
  currentInventory = null;
  showView("admin");
  $("#admin-heading").textContent = client.name;
  $("#admin-crumb").innerHTML = `<button type="button" id="crumb-clients">Clients</button> / ${escapeHtml(client.name)}`;
  $("#crumb-clients").addEventListener("click", () => showAdminClients());
  const data = await api(`/api/admin/clients/${client.id}`);
  inventories = data.inventories || [];
  const folders = $("#admin-folders");
  folders.replaceChildren();
  $("#admin-empty").hidden = inventories.length > 0;
  for (const inv of inventories) {
    folders.appendChild(folderCard({
      title: inv.name,
      subtitle: client.name,
      meta: itemsLabel(inv.itemCount),
      onClick: () => openAdminList(client, inv)
    }));
  }
}

async function openAdminList(client, inv) {
  viewingClient = client;
  currentInventory = inv;
  setReadOnly(true, `Viewing ${client.name} — ${inv.name} (read only)`);
  searchInput.value = "";
  showView("app");
  await refresh();
}

async function afterLogin(nextUser, lists) {
  user = nextUser;
  inventories = lists || [];
  if (user.isAdmin) {
    setReadOnly(false);
    await showAdminClients();
  } else {
    await showFoldersHome();
  }
}

async function createList() {
  const name = await askName({ title: "New folder" });
  if (!name) return;
  const data = await api("/api/inventories", { method: "POST", body: JSON.stringify({ name }) });
  inventories.push(data.inventory);
  renderUserFolders();
  toast(`Created “${data.inventory.name}”. Open it to start at number 1.`);
}

async function renameList() {
  if (!currentInventory || readOnly) return;
  const name = await askName({ title: "Rename folder", value: currentInventory.name });
  if (!name || name === currentInventory.name) return;
  const data = await api(`/api/inventories/${currentInventory.id}`, {
    method: "PATCH",
    body: JSON.stringify({ name })
  });
  currentInventory = data.inventory;
  const idx = inventories.findIndex((i) => i.id === currentInventory.id);
  if (idx >= 0) inventories[idx] = currentInventory;
  await refresh();
  toast("Folder renamed.");
}

async function deleteList() {
  if (!currentInventory || readOnly) return;
  if (inventories.length <= 1) {
    toast("You need to keep at least one folder. Create another folder first.", { error: true });
    return;
  }
  const ok = await confirmAction({
    title: `Delete “${currentInventory.name}”?`,
    body: `This will delete the folder and all photos in it. This cannot be undone.`,
    okLabel: "Delete folder",
    danger: true
  });
  if (!ok) return;
  const data = await api(`/api/inventories/${currentInventory.id}`, { method: "DELETE" });
  inventories = data.inventories || [];
  currentInventory = null;
  items = [];
  toast("Folder deleted.");
  await showFoldersHome();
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
      await afterLogin(data.user, data.inventories);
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
      await afterLogin(data.user, data.inventories);
    } catch (err) {
      $("#auth-error").textContent = err.message;
    }
  });

  $("#btn-take-photo").addEventListener("click", () => { if (!readOnly) cameraInput.click(); });
  $("#btn-from-gallery").addEventListener("click", () => { if (!readOnly) galleryInput.click(); });
  cameraInput.addEventListener("change", (e) => handlePhotoFile(e.target.files && e.target.files[0]));
  galleryInput.addEventListener("change", (e) => handlePhotoFile(e.target.files && e.target.files[0]));
  searchInput.addEventListener("input", () => refresh());

  $("#btn-new-folder").addEventListener("click", () => createList().catch((err) => toast(err.message, { error: true })));
  $("#btn-back-folders").addEventListener("click", () => backToFolders().catch((err) => toast(err.message, { error: true })));
  $("#btn-rename-list").addEventListener("click", () => renameList().catch((err) => toast(err.message, { error: true })));
  $("#btn-delete-list").addEventListener("click", () => deleteList().catch((err) => toast(err.message, { error: true })));

  $("#btn-menu").addEventListener("click", () => menuDialog.showModal());
  $("#menu-close").addEventListener("click", () => menuDialog.close());
  function startInsuranceDownload(url, label) {
    if (menuDialog.open) menuDialog.close();
    downloadUrl(url);
    toast(label);
  }
  $("#btn-pdf").addEventListener("click", () => {
    if (!currentInventory) return;
    menuDialog.close();
    downloadUrl(invPath("/inventory.pdf"));
    toast("Downloading PDF…");
  });
  $("#btn-export-csv").addEventListener("click", () => {
    if (!currentInventory) return;
    menuDialog.close();
    downloadUrl(invPath("/export.csv"));
  });
  $("#btn-insurance-pdf").addEventListener("click", () => {
    if (!currentInventory) return;
    startInsuranceDownload(invPath("/insurance.pdf"), "Downloading insurance file…");
  });
  $("#btn-insurance-csv").addEventListener("click", () => {
    if (!currentInventory) return;
    startInsuranceDownload(invPath("/insurance.csv"), "Downloading insurance CSV…");
  });
  const allPdf = () => startInsuranceDownload(allInsurancePdfUrl(), "Downloading insurance file…");
  const allCsv = () => startInsuranceDownload(allInsuranceCsvUrl(), "Downloading insurance CSV…");
  $("#btn-insurance-all-pdf").addEventListener("click", allPdf);
  $("#btn-insurance-all-csv").addEventListener("click", allCsv);
  $("#btn-insurance-all-pdf-menu").addEventListener("click", allPdf);
  $("#btn-insurance-all-csv-menu").addEventListener("click", allCsv);
  $("#btn-admin-insurance-pdf").addEventListener("click", allPdf);
  $("#btn-admin-insurance-csv").addEventListener("click", allCsv);
  $("#btn-backup").addEventListener("click", () => {
    if (!currentInventory || readOnly) return;
    menuDialog.close();
    downloadUrl(invPath("/backup.json"));
  });
  $("#btn-import").addEventListener("click", () => { if (!readOnly) { menuDialog.close(); importInput.click(); } });
  importInput.addEventListener("change", (e) => importBackup(e.target.files && e.target.files[0]));
  $("#btn-admin").addEventListener("click", async () => {
    menuDialog.close();
    try { await showAdminClients(); } catch (err) { toast(err.message, { error: true }); }
  });
  $("#btn-open-inventory").addEventListener("click", () => showFoldersHome().catch((err) => toast(err.message, { error: true })));
  $("#btn-logout").addEventListener("click", async () => {
    menuDialog.close();
    await api("/api/logout", { method: "POST" });
    user = null;
    items = [];
    inventories = [];
    currentInventory = null;
    viewingClient = null;
    setReadOnly(false);
    showView("auth");
    showAuth("login");
  });

  captureName.addEventListener("input", scheduleCaptureSave);
  captureNotes.addEventListener("input", scheduleCaptureSave);
  for (const id of ["capture-value", "capture-brand", "capture-serial", "capture-purchase-date"]) {
    const el = document.getElementById(id);
    el.addEventListener("input", scheduleCaptureSave);
    el.addEventListener("change", scheduleCaptureSave);
  }
  $("#btn-take-another").addEventListener("click", async () => {
    await closeCapture();
    cameraInput.click();
  });
  $("#btn-capture-done").addEventListener("click", () => closeCapture());
  captureDialog.addEventListener("close", () => { if (currentCaptureId) closeCapture(); });

  detailName.addEventListener("input", scheduleDetailSave);
  detailNotes.addEventListener("input", scheduleDetailSave);
  for (const id of ["detail-value", "detail-brand", "detail-serial", "detail-purchase-date"]) {
    const el = document.getElementById(id);
    el.addEventListener("input", scheduleDetailSave);
    el.addEventListener("change", scheduleDetailSave);
  }
  $("#btn-detail-close").addEventListener("click", () => closeDetail());
  $("#btn-delete").addEventListener("click", () => deleteCurrentDetail());
  $("#btn-replace-photo").addEventListener("click", () => { if (!readOnly) $("#replace-input").click(); });
  $("#replace-input").addEventListener("change", (e) => replaceDetailPhoto(e.target.files && e.target.files[0]));
  detailDialog.addEventListener("close", () => { if (currentDetailId) closeDetail(); });
}

async function init() {
  bind();
  showAuth("login");
  try {
    const data = await api("/api/me");
    if (data.user) {
      await afterLogin(data.user, data.inventories);
    } else {
      showView("auth");
    }
  } catch {
    showView("auth");
  }
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("./sw.js"); } catch (err) { console.warn(err); }
  }
  window.HGInventory = {
    refresh,
    list: () => items,
    inventories: () => inventories,
    current: () => currentInventory,
    getNextNumber: () => nextNumber,
    user: () => user
  };
}

init();
