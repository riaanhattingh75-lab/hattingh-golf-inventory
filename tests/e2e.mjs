import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const screenshots = "/workspace";
const fixtures = join(root, "tests/fixtures");
const chrome = process.env.CHROME || "/usr/bin/google-chrome";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
};

function startServer(port = 8766) {
  const server = createServer((req, res) => {
    let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (urlPath.endsWith("/")) urlPath += "index.html";
    const file = join(root, urlPath);
    if (!file.startsWith(root) || !existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream" });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; SM-A245F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  });
  const page = await context.newPage();
  const failures = [];
  const ok = (name, cond, detail = "") => {
    if (cond) console.log("PASS", name);
    else {
      console.error("FAIL", name, detail);
      failures.push(`${name}: ${detail}`);
    }
  };

  await page.goto("http://127.0.0.1:8766/", { waitUntil: "networkidle" });
  await page.waitForSelector("#btn-take-photo");
  await page.screenshot({ path: join(screenshots, "inventory-home-empty.png"), fullPage: true });
  ok("empty next number is 1", (await page.locator("#next-number").innerText()) === "1");


  async function hideToast() {
    await page.evaluate(() => { const t = document.getElementById("toast"); if (t) t.hidden = true; });
  }

  async function addPhoto(n) {
    await page.locator("#camera-input").setInputFiles(join(fixtures, `item-${n}.jpg`));
    await page.waitForSelector("#capture-dialog[open]", { timeout: 15000 });
    const shown = (await page.locator("#capture-number").innerText()).trim();
    ok(`capture shows number ${n}`, shown === String(n), `got ${shown}`);
    if (n === 1) {
      await page.screenshot({ path: join(screenshots, "inventory-number-1.png"), fullPage: true });
    }
    await page.locator("#capture-name").fill(n === 1 ? "Driver" : n === 2 ? "Putter" : n === 3 ? "Golf bag" : "Tees");
    await page.waitForTimeout(500);
    await page.locator("#btn-capture-done").click();
    await page.waitForSelector("#capture-dialog[open]", { state: "detached", timeout: 10000 }).catch(async () => {
      await page.waitForFunction(() => !document.querySelector("#capture-dialog")?.open);
    });
  }

  await addPhoto(1);
  await addPhoto(2);
  await addPhoto(3);

  await page.waitForTimeout(400);
  const cards = page.locator(".item-card");
  ok("three items in the list", (await cards.count()) === 3, `count=${await cards.count()}`);
  const ids = await cards.evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("newest first 3,2,1", ids.join(",") === "3,2,1", `got ${ids.join(",")}`);
  ok("next number is 4", (await page.locator("#next-number").innerText()) === "4");
  await hideToast();
  await page.screenshot({ path: join(screenshots, "inventory-list.png"), fullPage: true });

  // Open item 2 and delete it
  await page.locator('.item-card[data-item-id="2"]').click();
  await page.waitForSelector("#detail-dialog[open]");
  await page.screenshot({ path: join(screenshots, "inventory-detail.png"), fullPage: true });
  await page.locator("#btn-delete").click();
  await page.waitForSelector("#confirm-dialog[open]");
  await page.locator("#confirm-ok").click();
  await page.waitForFunction(() => !document.querySelector("#detail-dialog")?.open);
  const afterDelete = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("item 2 removed", afterDelete.join(",") === "3,1", `got ${afterDelete.join(",")}`);
  ok("next number still 4 after delete", (await page.locator("#next-number").innerText()) === "4");
  await page.screenshot({ path: join(screenshots, "inventory-after-delete.png"), fullPage: true });

  // Next photo must be 4, not a reused 2
  await addPhoto(4);
  const afterAdd = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("new item is 4, 2 not reused", afterAdd.join(",") === "4,3,1", `got ${afterAdd.join(",")}`);
  ok("next number is 5", (await page.locator("#next-number").innerText()) === "5");

  // Search
  await page.locator("#search").fill("bag");
  await page.waitForTimeout(200);
  const searched = await page.locator(".item-card").evaluateAll((els) => els.map((el) => el.dataset.itemId));
  ok("search finds golf bag (3)", searched.join(",") === "3", `got ${searched.join(",")}`);
  await hideToast();
  await page.screenshot({ path: join(screenshots, "inventory-search.png"), fullPage: true });
  await page.locator("#search").fill("");
  await page.waitForTimeout(200);

  // CSV export
  const downloadDir = "/tmp/hg-inventory-e2e";
  mkdirSync(downloadDir, { recursive: true });
  await page.locator("#btn-menu").click();
  const [csvDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.locator("#btn-export-csv").click(),
  ]);
  const csvPath = join(downloadDir, await csvDownload.suggestedFilename());
  await csvDownload.saveAs(csvPath);
  const csv = readFileSync(csvPath, "utf8");
  writeFileSync(join(downloadDir, "export.csv"), csv);
  ok("csv has header", /number,name,notes,date/.test(csv));
  ok("csv has item 1 Driver", /(?:^|\n|\r)1,Driver,/.test(csv));
  ok("csv has item 3 Golf bag", /(?:^|\n|\r)3,Golf bag,/.test(csv));
  ok("csv has item 4 Tees", /(?:^|\n|\r)4,Tees,/.test(csv));
  ok("csv does not reuse 2", !/(?:^|\n|\r)2,/.test(csv), csv);

  // Backup export
  await page.locator("#btn-menu").click();
  const [bakDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.locator("#btn-backup").click(),
  ]);
  const bakPath = join(downloadDir, await bakDownload.suggestedFilename());
  await bakDownload.saveAs(bakPath);
  const backup = JSON.parse(readFileSync(bakPath, "utf8"));
  ok("backup nextNumber is 5", backup.nextNumber === 5, `got ${backup.nextNumber}`);
  ok("backup has 3 items", backup.items.length === 3, `got ${backup.items.length}`);
  ok("backup items are 1,3,4", backup.items.map((i) => i.id).sort().join(",") === "1,3,4", JSON.stringify(backup.items.map((i) => i.id)));
  ok("backup includes photos", backup.items.every((i) => typeof i.photo === "string" && i.photo.startsWith("data:image/jpeg")));

  await browser.close();
  server.close();
  if (failures.length) {
    console.error("\n" + failures.length + " failure(s)");
    process.exit(1);
  }
  console.log("\nAll e2e checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
