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
const PORT = 8768;
const tmp = mkdtempSync(join(tmpdir(), "hg-ins-"));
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
    await page.waitForFunction((n) => (document.querySelector("#user-folders")?.innerText || "").includes(n), name);
  }

  async function addPhoto(fileN, name) {
    await page.locator("#camera-input").setInputFiles(join(fixtures, `item-${fileN}.jpg`));
    await page.waitForSelector("#capture-dialog[open]", { timeout: 20000 });
    if (name) {
      await page.locator("#capture-name").fill(name);
      await delay(500);
    }
    await page.locator("#btn-capture-done").click();
    await page.waitForFunction(() => !document.querySelector("#capture-dialog")?.open);
  }

  await register("Sam Policyholder", "sam@test.local", "passwordS1");
  ok("insurance button on folders home", await page.locator("#btn-insurance-all-pdf").isVisible());
  await hideToast();
  await page.screenshot({ path: join(screenshots, "inventory5-export-button.png"), fullPage: true });

  await openFolder("My Inventory");
  await addPhoto(1, "Lounge TV");
  await page.locator(".item-card").first().click();
  await page.waitForSelector("#detail-dialog[open]");
  ok("value field is on the item screen", await page.locator("#detail-value").isVisible());
  await page.locator("#detail-value").fill("12500");
  await page.locator("#detail-brand").fill("Samsung");
  await page.locator("#detail-serial").fill("SN-TV-001");
  await page.locator("#detail-purchase-date").fill("2023-04-18");
  await delay(800);
  await hideToast();
  await page.screenshot({ path: join(screenshots, "inventory5-item-value.png"), fullPage: true });
  await page.locator("#btn-detail-close").click();
  await page.waitForFunction(() => !document.querySelector("#detail-dialog")?.open);

  await addPhoto(2, "Old lamp");
  // second item left without a value
  const blank = await page.evaluate(() => {
    const items = window.HGInventory.list();
    const lamp = items.find((it) => (it.name || "").includes("lamp") || (it.name || "").includes("Lamp"));
    return lamp ? { name: lamp.name, value: lamp.value, value_cents: lamp.value_cents } : null;
  });
  ok("item without a value stays blank", blank && blank.value == null && (blank.value_cents == null), JSON.stringify(blank));

  await backToFolders();
  await createFolder("Office");
  await openFolder("Office");
  await addPhoto(3, "Office chair");
  await page.locator(".item-card").first().click();
  await page.waitForSelector("#detail-dialog[open]");
  await page.locator("#detail-value").fill("2500.50");
  await page.locator("#detail-brand").fill("Unknown");
  await delay(800);
  await page.locator("#btn-detail-close").click();
  await page.waitForFunction(() => !document.querySelector("#detail-dialog")?.open);

  // This-folder insurance PDF from Office
  await page.locator("#btn-menu").click();
  await page.waitForSelector("#menu-dialog[open]");
  ok("this-folder insurance button in menu", await page.locator("#btn-insurance-pdf").isVisible());
  const [officePdf] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator("#btn-insurance-pdf").click()
  ]);
  const officePath = join(tmp, "office.pdf");
  await officePdf.saveAs(officePath);
  const officeText = execSync(`pdftotext -layout ${officePath} -`, { encoding: "utf8" });
  ok("office PDF mentions King Price", /Prepared for King Price Insurance/.test(officeText), officeText);
  ok("office PDF is not an official form", /not an official King Price form/i.test(officeText), officeText);
  ok("office PDF has policyholder", /Sam Policyholder/.test(officeText), officeText);
  ok("office PDF has chair and value", /Office chair/.test(officeText) && /R 2,500\.50/.test(officeText), officeText);
  ok("office PDF has no lounge TV", !/Lounge TV/.test(officeText), officeText);
  ok("office PDF has no logo claim", !/logo/i.test(officeText));

  await backToFolders();
  const [allPdf] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator("#btn-insurance-all-pdf").click()
  ]);
  const allPath = join(screenshots, "inventory5-king-price.pdf");
  await allPdf.saveAs(allPath);
  ok("all-folders pdf saved", existsSync(allPath));
  const allText = execSync(`pdftotext -layout ${allPath} -`, { encoding: "utf8" });
  writeFileSync(join(tmp, "insurance.txt"), allText);
  console.log("all-folders pdf text:\n", allText);
  ok("all PDF has both folders", /My Inventory/.test(allText) && /Office/.test(allText), allText);
  ok("all PDF has Lounge TV details", /Lounge TV/.test(allText) && /Samsung/.test(allText) && /SN-TV-001/.test(allText), allText);
  ok("all PDF has TV value", /R 12,500\.00/.test(allText), allText);
  ok("all PDF lists the lamp without inventing a value", /Old lamp/.test(allText) && /not given/i.test(allText), allText);
  ok("all PDF has subtotals and grand total", /Subtotal/.test(allText) && /Grand total/.test(allText) && /R 15,000\.50/.test(allText), allText);
  ok("disclaimer present", /not an official King Price form/i.test(allText), allText);
  execSync(`pdftoppm -png -r 140 -f 1 -l 1 ${allPath} ${join(screenshots, "inventory5-pdf-page")}`);

  const [csvDl] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator("#btn-insurance-all-csv").click()
  ]);
  const csvPath = join(screenshots, "inventory5-king-price.csv");
  await csvDl.saveAs(csvPath);
  const csv = execSync(`cat ${csvPath}`, { encoding: "utf8" });
  writeFileSync(join(tmp, "insurance.csv"), csv);
  ok("csv has value column and TV amount", /value_zar/.test(csv) && /12500.00/.test(csv), csv);
  ok("csv lamp value is blank", /Old lamp,,/.test(csv) || /Old lamp,Unknown,/.test(csv) || /Old lamp,[^,]*,[^,]*,,/.test(csv), csv);
  ok("csv has grand total 15000.50", /Grand total,.*,15000.50/.test(csv.replace(/\r/g, "")), csv);

  // Existing items should still be readable after migration — already true for this fresh DB.
  // Isolation: a second user cannot download Sam's insurance file
  await page.locator("#btn-menu").click();
  await page.locator("#btn-logout").click();
  await page.waitForSelector("#auth-view:not([hidden])");
  await register("Other Person", "other@test.local", "passwordO1");
  const denied = await page.evaluate(async () => {
    const res = await fetch("/api/insurance.pdf?clientId=1", { credentials: "same-origin" });
    return res.status;
  });
  ok("other user cannot fetch another client's insurance file", denied === 403 || denied === 404, String(denied));

  await browser.close();
  server.kill("SIGTERM");
  await delay(300);
  rmSync(tmp, { recursive: true, force: true });
  if (failures.length) {
    console.error("\n" + failures.length + " failure(s)");
    process.exit(1);
  }
  console.log("\nAll insurance e2e checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
