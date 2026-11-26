import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { execSync } from "node:child_process";

const root = dirname(fileURLToPath(import.meta.url)).replace(/\/tests$/, "");
const screenshots = "/workspace";
const fixtures = join(root, "tests/fixtures");
const chrome = process.env.CHROME || "/usr/bin/google-chrome";
const PORT = 8767;
const tmp = mkdtempSync(join(tmpdir(), "hg-inv-"));
const dbPath = join(tmp, "inventory.sqlite");
mkdirSync(join(tmp, "downloads"));

const ADMIN_EMAIL = "admin@test.local";
const ADMIN_PASSWORD = "test-admin-pass-e2e";

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn("node", ["server/index.js"], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(PORT),
        HOST: "127.0.0.1",
        JWT_SECRET: "test-jwt-secret-please-only-e2e-32chars",
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        DATABASE_PATH: dbPath,
        NODE_ENV: "test"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let ready = false;
    const onData = (buf) => {
      const s = buf.toString();
      if (s.includes("listening") && !ready) {
        ready = true;
        resolve(child);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (b) => {
      onData(b);
      process.stderr.write(b);
    });
    child.on("exit", (code) => {
      if (!ready) reject(new Error("server exited " + code));
    });
    setTimeout(() => {
      if (!ready) reject(new Error("server start timeout"));
    }, 15000);
  });
}

async function main() {
  const server = await startServer();
  const failures = [];
  const ok = (name, cond, detail = "") => {
    if (cond) console.log("PASS", name);
    else {
      console.error("FAIL", name, detail);
      failures.push(`${name}: ${detail}`);
    }
  };

  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; SM-A245F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
  });
  const page = await context.newPage();
  const base = `http://127.0.0.1:${PORT}/`;

  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForSelector("#auth-view:not([hidden])");

  async function hideToast() {
    await page.evaluate(() => { const t = document.getElementById("toast"); if (t) t.hidden = true; });
  }

  async function register(name, email, password) {
    await page.locator("#tab-register").click();
    await page.locator("#reg-name").fill(name);
    await page.locator("#reg-email").fill(email);
    await page.locator("#reg-password").fill(password);
    await page.locator("#reg-password2").fill(password);
    await page.locator("#register-form button[type=submit]").click();
    await page.waitForSelector("#folders-view:not([hidden])", { timeout: 15000 });
  }

  async function login(email, password) {
    await page.locator("#tab-login").click();
    await page.locator("#login-email").fill(email);
    await page.locator("#login-password").fill(password);
    await page.locator("#login-form button[type=submit]").click();
  }

  async function logout() {
    await page.locator("#btn-menu").click();
    await page.locator("#btn-logout").click();
    await page.waitForSelector("#auth-view:not([hidden])");
  }

  async function openFolder(name) {
    await page.locator("#user-folders .folder-card", { hasText: name }).click();
    await page.waitForSelector("#app-view:not([hidden])");
    await page.waitForFunction((n) => document.querySelector("#list-heading")?.textContent.trim() === n, name);
  }

  async function backToFolders() {
    await page.locator("#btn-back-folders").click();
    await page.waitForSelector("#folders-view:not([hidden])");
  }

  async function createFolder(name) {
    await page.locator("#btn-new-folder").click();
    await page.waitForSelector("#name-dialog[open]");
    await page.locator("#name-dialog-input").fill(name);
    await page.locator("#name-dialog-ok").click();
    await page.waitForFunction(() => !document.querySelector("#name-dialog")?.open);
    await page.waitForFunction((n) => {
      const text = document.querySelector("#user-folders")?.innerText || "";
      return text.includes(n);
    }, name);
  }

  async function addPhoto(fileN, expectedNumber, name) {
    await page.locator("#camera-input").setInputFiles(join(fixtures, `item-${fileN}.jpg`));
    await page.waitForSelector("#capture-dialog[open]", { timeout: 20000 });
    const shown = (await page.locator("#capture-number").innerText()).trim();
    ok(`capture shows ${expectedNumber}`, shown === String(expectedNumber), `got ${shown}`);
    if (name) {
      await page.locator("#capture-name").fill(name);
      await delay(500);
    }
    await page.locator("#btn-capture-done").click();
    await page.waitForFunction(() => !document.querySelector("#capture-dialog")?.open);
  }

  // Alice: folder home first, no photos until a folder is opened
  await register("Alice Client", "alice@test.local", "passwordA1");
  ok("Alice lands on folders home", await page.locator("#folders-view").isVisible());
  ok("item grid is not on the first page", await page.locator("#app-view").isHidden());
  ok("no item photos on folders home", (await page.locator("#folders-view img, #user-folders .item-card").count()) === 0);
  const homeText = await page.locator("#user-folders").innerText();
  ok("default folder is My Inventory", /My Inventory/.test(homeText), homeText);
  ok("New folder button is visible", await page.locator("#btn-new-folder").isVisible());

  await openFolder("My Inventory");
  ok("opened folder heading is My Inventory", (await page.locator("#list-heading").innerText()).trim() === "My Inventory");
  ok("opened folder next starts at 1", (await page.locator("#next-number").innerText()) === "1");
  ok("Back to folders is visible", await page.locator("#btn-back-folders").isVisible());
  await addPhoto(1, 1, "Alice desk");
  await hideToast();
  await page.screenshot({ path: join(screenshots, "inventory4-opened-folder.png"), fullPage: true });

  await backToFolders();
  await page.waitForFunction(() => /My Inventory[\s\S]*1 item/.test(document.querySelector("#user-folders")?.innerText || ""));
  ok("back returns to folders home", await page.locator("#folders-view").isVisible());
  ok("photos hidden again after back", await page.locator("#app-view").isHidden());
  const afterOne = await page.locator("#user-folders").innerText();
  ok("My Inventory shows 1 item", /My Inventory[\s\S]*1 item/.test(afterOne), afterOne);
  ok("still no photos on folder home", (await page.locator("#folders-view img").count()) === 0);

  await createFolder("Office");
  ok("still on folders home after creating Office", await page.locator("#folders-view").isVisible());
  await openFolder("Office");
  ok("Office next starts at 1", (await page.locator("#next-number").innerText()) === "1");
  await addPhoto(2, 1, "Office chair");
  await addPhoto(3, 2, "Office lamp");
  ok("Office next is 3", (await page.locator("#next-number").innerText()) === "3");

  // Delete lamp (number 2) — number not reused
  await page.locator(".item-card").filter({ hasText: "Office lamp" }).click();
  await page.waitForSelector("#detail-dialog[open]");
  await page.locator("#btn-delete").click();
  await page.waitForSelector("#confirm-dialog[open]");
  await page.locator("#confirm-ok").click();
  await page.waitForFunction(() => !document.querySelector("#detail-dialog")?.open);
  ok("Office next still 3 after delete", (await page.locator("#next-number").innerText()) === "3");
  await addPhoto(4, 3, "Office shelf");
  const afterDel = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("Office new item is 3, 2 not reused", afterDel.join(",") === "3,1", afterDel.join(","));

  await backToFolders();
  await hideToast();
  const foldersShot = await page.locator("#user-folders").innerText();
  ok("home shows My Inventory and Office", /My Inventory/.test(foldersShot) && /Office/.test(foldersShot), foldersShot);
  await page.screenshot({ path: join(screenshots, "inventory4-folders-home.png"), fullPage: true });

  // Rename default folder to House from inside the folder
  await openFolder("My Inventory");
  await page.locator("#btn-rename-list").click();
  await page.waitForSelector("#name-dialog[open]");
  await page.locator("#name-dialog-input").fill("House");
  await page.locator("#name-dialog-ok").click();
  await page.waitForFunction(() => document.querySelector("#list-heading")?.textContent.trim() === "House");
  await backToFolders();
  await page.waitForFunction(() => {
    const text = document.querySelector("#user-folders")?.innerText || "";
    return /House/.test(text) && /Office/.test(text) && !/My Inventory/.test(text);
  });
  const renamed = await page.locator("#user-folders").innerText();
  ok("home has House and Office", /House/.test(renamed) && /Office/.test(renamed) && !/My Inventory/.test(renamed), renamed);

  const aliceState = await page.evaluate(() => {
    const lists = window.HGInventory.inventories();
    return {
      lists: lists.map((l) => ({ id: l.id, name: l.name, itemCount: l.itemCount })),
      userId: window.HGInventory.user()?.id
    };
  });
  const aliceOfficeId = aliceState.lists.find((l) => l.name === "Office")?.id;
  const aliceHouseId = aliceState.lists.find((l) => l.name === "House")?.id;
  ok("captured Alice list ids", Boolean(aliceOfficeId && aliceHouseId), JSON.stringify(aliceState.lists));

  // My Inventory items stayed in House
  await openFolder("House");
  const homeItems = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  const homeNames = await page.locator(".item-name").allInnerTexts();
  ok("House still has only item 1", homeItems.join(",") === "1", homeItems.join(","));
  ok("House still has Alice desk", homeNames.join("|") === "Alice desk", homeNames.join("|"));
  ok("House next still 2", (await page.locator("#next-number").innerText()) === "2");
  await backToFolders();

  await logout();

  // Bob: Shop + Garage
  await register("Bob Client", "bob@test.local", "passwordB1");
  ok("Bob lands on folders home", await page.locator("#folders-view").isVisible());
  await openFolder("My Inventory");
  await page.locator("#btn-rename-list").click();
  await page.waitForSelector("#name-dialog[open]");
  await page.locator("#name-dialog-input").fill("Shop");
  await page.locator("#name-dialog-ok").click();
  await page.waitForFunction(() => document.querySelector("#list-heading")?.textContent.trim() === "Shop");
  ok("Shop next starts at 1", (await page.locator("#next-number").innerText()) === "1");
  await addPhoto(1, 1, "Bob wrench");
  await backToFolders();
  await createFolder("Garage");
  await openFolder("Garage");
  ok("Garage next starts at 1", (await page.locator("#next-number").innerText()) === "1");
  await addPhoto(2, 1, "Bob bike");
  const bobGarageNames = await page.locator(".item-name").allInnerTexts();
  ok("Garage only has Bob bike", bobGarageNames.join("|") === "Bob bike", bobGarageNames.join("|"));
  await backToFolders();
  await openFolder("Shop");
  const bobShopNames = await page.locator(".item-name").allInnerTexts();
  ok("Shop only has Bob wrench", bobShopNames.join("|") === "Bob wrench", bobShopNames.join("|"));
  ok("Bob does not see Alice items", !bobShopNames.join(" ").includes("Alice") && !bobShopNames.join(" ").includes("Office"));

  const isolation = await page.evaluate(async (ids) => {
    const results = {};
    const paths = [
      ["officeItems", `/api/inventories/${ids.office}/items`],
      ["officePhoto", `/api/inventories/${ids.office}/items/1/photo`],
      ["houseThumb", `/api/inventories/${ids.house}/items/1/thumb`]
    ];
    for (const [key, path] of paths) {
      const res = await fetch(path, { credentials: "same-origin" });
      results[key] = res.status;
    }
    return results;
  }, { office: aliceOfficeId, house: aliceHouseId });
  ok("Bob cannot list Alice Office items", isolation.officeItems === 404, JSON.stringify(isolation));
  ok("Bob cannot open Alice Office photo", isolation.officePhoto === 404, JSON.stringify(isolation));
  ok("Bob cannot open Alice House thumb", isolation.houseThumb === 404, JSON.stringify(isolation));

  await page.locator("#btn-menu").click();
  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator("#btn-pdf").click()
  ]);
  const pdfPath = join(screenshots, "inventory4-sample.pdf");
  await pdfDownload.saveAs(pdfPath);
  ok("pdf downloaded", existsSync(pdfPath));
  const pdfInfo = execSync(`pdfinfo ${pdfPath}`, { encoding: "utf8" });
  console.log(pdfInfo);
  const pdfText = execSync(`pdftotext -layout ${pdfPath} -`, { encoding: "utf8" });
  writeFileSync(join(tmp, "pdf.txt"), pdfText);
  ok("pdf has list name Shop", /Shop/.test(pdfText) && /Bob Client/.test(pdfText) && /Bob wrench/.test(pdfText), pdfText);
  ok("pdf does not include Alice desk", !/Alice desk/.test(pdfText), pdfText);
  execSync(`pdftoppm -png -r 140 ${pdfPath} ${join(screenshots, "inventory4-pdf-page")}`);

  await logout();

  // Admin flow: clients (no photos) -> client's folders (no photos) -> list items
  await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.waitForSelector("#admin-view:not([hidden])", { timeout: 15000 });
  ok("admin first page has no item photos", (await page.locator("#admin-view img, #app-view:not([hidden]) .item-card").count()) === 0);
  const folderText = await page.locator("#admin-folders").innerText();
  ok("admin folder sees Alice", /Alice Client/.test(folderText), folderText);
  ok("admin folder sees Bob", /Bob Client/.test(folderText), folderText);
  ok("admin folder shows folders for Alice", /2 folders/.test(folderText), folderText);
  await hideToast();
  await page.screenshot({ path: join(screenshots, "inventory4-admin-flow.png"), fullPage: true });

  await page.locator(".folder-card", { hasText: "Alice Client" }).click();
  await page.waitForFunction(() => {
    const heading = document.querySelector("#admin-heading")?.textContent.trim();
    const folders = document.querySelector("#admin-folders")?.innerText || "";
    return heading === "Alice Client" && /House/.test(folders) && /Office/.test(folders);
  });
  ok("admin client page has no photos", (await page.locator("#admin-view img").count()) === 0);
  await page.screenshot({ path: join(screenshots, "inventory4-admin-lists.png"), fullPage: true });

  await page.locator(".folder-card", { hasText: "Office" }).click();
  await page.waitForSelector("#app-view:not([hidden])");
  await page.waitForSelector("#readonly-banner:not([hidden])");
  await page.waitForFunction(() => {
    const names = [...document.querySelectorAll(".item-name")].map((el) => el.textContent);
    return names.includes("Office chair") || names.includes("Office shelf");
  });
  const banner = (await page.locator("#readonly-banner").innerText()).trim();
  ok("admin read-only banner mentions Alice and Office", /Alice Client/.test(banner) && /Office/.test(banner), banner);
  ok("admin cannot take photos", await page.locator("#capture-bar").isHidden());
  const adminOfficeNames = await page.locator(".item-name").allInnerTexts();
  ok("admin sees Office chair and shelf", adminOfficeNames.includes("Office chair") && adminOfficeNames.includes("Office shelf"), adminOfficeNames.join("|"));
  ok("admin does not see Alice desk in Office", !adminOfficeNames.includes("Alice desk"), adminOfficeNames.join("|"));

  await page.locator("#btn-back-folders").click();
  await page.waitForSelector("#admin-view:not([hidden])");
  await page.waitForFunction(() => document.querySelector("#admin-heading")?.textContent.trim() === "Alice Client");
  const backFolders = await page.locator("#admin-folders").innerText();
  ok("admin back returns to Alice folders", /House/.test(backFolders) && /Office/.test(backFolders), backFolders);
  ok("admin back page has no photos", (await page.locator("#admin-view img").count()) === 0);

  await browser.close();
  server.kill("SIGTERM");
  await delay(300);
  rmSync(tmp, { recursive: true, force: true });
  if (failures.length) {
    console.error("\n" + failures.length + " failure(s)");
    process.exit(1);
  }
  console.log("\nAll folder-home e2e checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
