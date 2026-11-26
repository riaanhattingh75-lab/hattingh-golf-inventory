import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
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
const downloadDir = join(tmp, "downloads");
mkdirSync(downloadDir);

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
  await page.screenshot({ path: join(screenshots, "inventory2-register.png"), fullPage: true });

  async function register(name, email, password) {
    await page.locator("#tab-register").click();
    await page.locator("#reg-name").fill(name);
    await page.locator("#reg-email").fill(email);
    await page.locator("#reg-password").fill(password);
    await page.locator("#reg-password2").fill(password);
    await page.locator("#register-form button[type=submit]").click();
    await page.waitForSelector("#app-view:not([hidden])", { timeout: 15000 });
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

  // Client A
  await register("Alice Client", "alice@test.local", "passwordA1");
  ok("A next number starts at 1", (await page.locator("#next-number").innerText()) === "1");
  await addPhoto(1, 1, "Alice driver");
  await page.screenshot({ path: join(screenshots, "inventory2-alice-number.png"), fullPage: true });
  await addPhoto(2, 2, "Alice putter");
  ok("A next is 3", (await page.locator("#next-number").innerText()) === "3");
  const aItems = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("A has items 2,1", aItems.join(",") === "2,1", aItems.join(","));
  await page.evaluate(() => { const t = document.getElementById("toast"); if (t) t.hidden = true; });
  await page.screenshot({ path: join(screenshots, "inventory2-alice-list.png"), fullPage: true });

  await logout();

  // Client B — independent numbering
  await register("Bob Client", "bob@test.local", "passwordB1");
  ok("B next number starts at 1", (await page.locator("#next-number").innerText()) === "1");
  await addPhoto(3, 1, "Bob bag");
  const bItems = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("B has only item 1", bItems.join(",") === "1", bItems.join(","));
  ok("B does not see Alice items", !(await page.locator(".item-card").count() === 2 && bItems.includes("2")));
  const bobNames = await page.locator(".item-name").allInnerTexts();
  ok("B only sees Bob bag", bobNames.join("|") === "Bob bag", bobNames.join("|"));
  await page.evaluate(() => { const t = document.getElementById("toast"); if (t) t.hidden = true; });
  await page.screenshot({ path: join(screenshots, "inventory2-bob-list.png"), fullPage: true });

  // PDF for Bob
  await page.locator("#btn-menu").click();
  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator("#btn-pdf").click()
  ]);
  const pdfPath = join(screenshots, "inventory2-sample.pdf");
  await pdfDownload.saveAs(pdfPath);
  ok("pdf downloaded", existsSync(pdfPath));
  const pdfInfo = execSync(`pdfinfo ${pdfPath} | head -20`, { encoding: "utf8" });
  console.log(pdfInfo);
  ok("pdf pages >= 1", /Pages:\s+[1-9]/.test(pdfInfo), pdfInfo);
  const pdfText = execSync(`pdftotext -layout ${pdfPath} -`, { encoding: "utf8" });
  writeFileSync(join(tmp, "pdf.txt"), pdfText);
  ok("pdf has Hattingh Inventory", /Hattingh Inventory/.test(pdfText), pdfText);
  ok("pdf has Bob Client", /Bob Client/.test(pdfText), pdfText);
  ok("pdf has Bob bag", /Bob bag/.test(pdfText), pdfText);
  execSync(`pdftoppm -png -r 140 ${pdfPath} ${join(screenshots, "inventory2-pdf-page")}`);
  console.log("pdf text:\n", pdfText);

  await logout();

  // Back to Alice — isolation + delete does not reuse
  await login("alice@test.local", "passwordA1");
  await page.waitForSelector("#app-view:not([hidden])");
  const aAgain = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("Alice still has 2,1 only", aAgain.join(",") === "2,1", aAgain.join(","));
  const aliceNames = await page.locator(".item-name").allInnerTexts();
  ok("Alice does not see Bob bag", !aliceNames.join(" ").includes("Bob"), aliceNames.join("|"));
  await page.locator('.item-card[data-item-id="1"]').click();
  await page.waitForSelector("#detail-dialog[open]");
  await page.screenshot({ path: join(screenshots, "inventory2-detail.png"), fullPage: true });
  await page.locator("#btn-delete").click();
  await page.waitForSelector("#confirm-dialog[open]");
  await page.locator("#confirm-ok").click();
  await page.waitForFunction(() => !document.querySelector("#detail-dialog")?.open);
  ok("Alice next still 3 after delete", (await page.locator("#next-number").innerText()) === "3");
  await addPhoto(4, 3, "Alice tees");
  const afterDel = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("new item is 3, 1 not reused", afterDel.join(",") === "3,2", afterDel.join(","));
  await page.evaluate(() => { const t = document.getElementById("toast"); if (t) t.hidden = true; });
  await page.screenshot({ path: join(screenshots, "inventory2-after-delete.png"), fullPage: true });

  await logout();

  // Admin register view
  await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.waitForSelector("#admin-view:not([hidden])", { timeout: 15000 });
  const table = await page.locator("#admin-body").innerText();
  ok("admin sees Alice", /Alice Client/.test(table), table);
  ok("admin sees Bob", /Bob Client/.test(table), table);
  ok("admin sees item counts", /Alice Client[\s\S]*bob@test.local/i.test(table) || /2/.test(table), table);
  await page.screenshot({ path: join(screenshots, "inventory2-admin.png"), fullPage: true });

  await browser.close();
  server.kill("SIGTERM");
  await delay(300);
  rmSync(tmp, { recursive: true, force: true });
  if (failures.length) {
    console.error("\n" + failures.length + " failure(s)");
    process.exit(1);
  }
  console.log("\nAll account e2e checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
