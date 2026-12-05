import { PDFDocument, StandardFonts, rgb, PageSizes } from "pdf-lib";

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
    return String(iso);
  }
}

function wrapText(text, font, size, maxWidth) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let line = "";
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(trial, size) <= maxWidth) {
      line = trial;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function embedImage(doc, buffer) {
  if (!buffer || !buffer.length) return null;
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  try {
    return await doc.embedJpg(bytes);
  } catch {
    try {
      return await doc.embedPng(bytes);
    } catch {
      return null;
    }
  }
}

export async function buildInventoryPdf({ clientName, clientEmail, listName, items }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageSize = PageSizes.A4;
  const pageWidth = pageSize[0];
  const pageHeight = pageSize[1];
  const margin = 40;
  const pad = 10;
  const photoMaxW = 150;
  const photoMaxH = 112;
  const textGap = 14;
  const cardGap = 10;
  const footerReserve = 36;
  const red = rgb(0.824, 0.122, 0.149);
  const ink = rgb(0.08, 0.08, 0.09);
  const muted = rgb(0.35, 0.35, 0.38);
  const rule = rgb(0.82, 0.82, 0.84);

  const printed = formatDate(new Date().toISOString());
  const list = Array.isArray(items) ? items : [];

  let page = doc.addPage(pageSize);
  let y = pageHeight - margin;

  const drawHeader = (first) => {
    page.drawRectangle({ x: 0, y: pageHeight - 8, width: pageWidth, height: 8, color: red });
    page.drawText("Hattingh Inventory", {
      x: margin,
      y: pageHeight - 36,
      size: 18,
      font: bold,
      color: ink
    });
    const testLabel = "TEST";
    const tw = bold.widthOfTextAtSize(testLabel, 9);
    page.drawText(testLabel, {
      x: pageWidth - margin - tw,
      y: pageHeight - 34,
      size: 9,
      font: bold,
      color: red
    });
    const subtitle = first
      ? `${clientName || "Client"}${clientEmail ? `  ·  ${clientEmail}` : ""}`
      : `${clientName || "Client"}  ·  continued`;
    page.drawText(subtitle, {
      x: margin,
      y: pageHeight - 54,
      size: 10,
      font,
      color: muted
    });
    const listTitle = listName || "My Inventory";
    page.drawText(listTitle, {
      x: margin,
      y: pageHeight - 70,
      size: 13,
      font: bold,
      color: ink
    });
    const meta = `${list.length} item${list.length === 1 ? "" : "s"}  ·  printed ${printed}`;
    page.drawText(meta, {
      x: margin,
      y: pageHeight - 86,
      size: 9,
      font,
      color: muted
    });
    page.drawLine({
      start: { x: margin, y: pageHeight - 96 },
      end: { x: pageWidth - margin, y: pageHeight - 96 },
      thickness: 1,
      color: red
    });
    y = pageHeight - 114;
  };

  const bottomLimit = () => margin + footerReserve;

  // Start a new page if the whole card will not fit. Cards never split.
  const ensureSpace = (need) => {
    if (y - need < bottomLimit()) {
      page = doc.addPage(pageSize);
      drawHeader(false);
    }
  };

  drawHeader(true);

  if (!list.length) {
    page.drawText("No items in this inventory yet.", {
      x: margin,
      y,
      size: 11,
      font,
      color: muted
    });
  }

  for (const item of list) {
    const img = await embedImage(doc, item.photo || item.thumb);
    let imgW = photoMaxW;
    let imgH = photoMaxH;
    if (img) {
      const drawn = img.scaleToFit(photoMaxW, photoMaxH);
      imgW = drawn.width;
      imgH = drawn.height;
    }

    const textX = margin + pad + imgW + textGap;
    const textW = Math.max(80, pageWidth - margin - pad - textX);
    const name = (item.name && String(item.name).trim()) || `Item ${item.number}`;
    const nameLines = wrapText(name, bold, 12, textW);
    const noteLines = wrapText(item.notes || "", font, 10, textW).slice(0, 8);
    const dateLine = item.created_at || item.createdAt ? `Added ${formatDate(item.created_at || item.createdAt)}` : "";
    const textH =
      nameLines.length * 14 +
      (noteLines.length ? 6 + noteLines.length * 13 : 0) +
      (dateLine ? 16 : 0);
    const innerH = Math.max(imgH, textH);
    const blockH = pad + innerH + pad;

    ensureSpace(blockH);

    const boxTop = y;
    const boxBottom = y - blockH;
    const boxX = margin - 4;
    const boxW = pageWidth - margin * 2 + 8;

    page.drawRectangle({
      x: boxX,
      y: boxBottom,
      width: boxW,
      height: blockH,
      borderColor: rule,
      borderWidth: 0.8,
      color: rgb(1, 1, 1)
    });

    const photoX = margin + pad;
    const photoBottom = boxTop - pad - imgH;

    if (img) {
      page.drawImage(img, {
        x: photoX,
        y: photoBottom,
        width: imgW,
        height: imgH
      });
    } else {
      page.drawRectangle({
        x: photoX,
        y: photoBottom,
        width: imgW,
        height: imgH,
        color: rgb(0.93, 0.93, 0.94)
      });
    }

    // Number badge sits on the top-left of the photo, inside the card.
    const numberLabel = String(item.number);
    const badgeW = Math.max(24, bold.widthOfTextAtSize(numberLabel, 11) + 10);
    const badgeH = 16;
    const badgeX = photoX + 4;
    const badgeY = photoBottom + imgH - badgeH - 4;
    page.drawRectangle({
      x: badgeX,
      y: badgeY,
      width: badgeW,
      height: badgeH,
      color: red
    });
    page.drawText(numberLabel, {
      x: badgeX + 5,
      y: badgeY + 4,
      size: 11,
      font: bold,
      color: rgb(1, 1, 1)
    });

    let ty = boxTop - pad - 12;
    for (const line of nameLines) {
      page.drawText(line, { x: textX, y: ty, size: 12, font: bold, color: ink });
      ty -= 14;
    }
    if (noteLines.length) {
      ty -= 6;
      for (const line of noteLines) {
        page.drawText(line, { x: textX, y: ty, size: 10, font, color: ink });
        ty -= 13;
      }
    }
    if (dateLine) {
      ty -= 3;
      page.drawText(dateLine, { x: textX, y: ty, size: 9, font, color: muted });
    }

    y = boxBottom - cardGap;
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const label = `Page ${i + 1} of ${pages.length}`;
    const w = font.widthOfTextAtSize(label, 8);
    p.drawText(label, {
      x: pageWidth - margin - w,
      y: 22,
      size: 8,
      font,
      color: muted
    });
  });

  doc.setTitle(`Hattingh Inventory — ${listName || "My Inventory"} — ${clientName || "client"}`);
  doc.setAuthor("Hattingh Inventory");
  doc.setCreator("Hattingh Inventory (test)");
  return Buffer.from(await doc.save());
}

export function stamp() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Johannesburg",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date()).replace(/-/g, "");
}

export function safeFilename(name) {
  return String(name || "client")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "client";
}

function formatDay(iso) {
  if (!iso) return "";
  const value = /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? `${iso}T00:00:00` : iso;
  try {
    return new Intl.DateTimeFormat("en-ZA", {
      timeZone: "Africa/Johannesburg",
      day: "numeric",
      month: "short",
      year: "numeric"
    }).format(new Date(value));
  } catch {
    return String(iso);
  }
}

function formatRandPdf(cents) {
  if (cents == null || cents === "") return "—";
  const n = Number(cents);
  if (!Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(Math.round(n));
  const whole = String(Math.floor(abs / 100));
  const frac = String(abs % 100).padStart(2, "0");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}R ${grouped}.${frac}`;
}

function listTotal(items) {
  let cents = 0;
  let valued = 0;
  for (const it of items || []) {
    if (it.value_cents != null && it.value_cents !== "") {
      cents += Number(it.value_cents);
      valued += 1;
    }
  }
  return { cents, valued, count: (items || []).length };
}

/**
 * Insurance inventory PDF for the policyholder. Mentions King Price in plain
 * text only — not an official insurer form, and no insurer logo.
 */
export async function buildInsurancePdf({ clientName, clientEmail, lists, scopeLabel }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageSize = PageSizes.A4;
  const pageWidth = pageSize[0];
  const pageHeight = pageSize[1];
  const margin = 40;
  const pad = 10;
  const photoMaxW = 132;
  const photoMaxH = 100;
  const textGap = 14;
  const cardGap = 10;
  const footerReserve = 36;
  const red = rgb(0.824, 0.122, 0.149);
  const ink = rgb(0.08, 0.08, 0.09);
  const muted = rgb(0.35, 0.35, 0.38);
  const rule = rgb(0.82, 0.82, 0.84);
  const band = rgb(0.97, 0.97, 0.98);

  const printed = formatDate(new Date().toISOString());
  const folders = Array.isArray(lists) ? lists : [];
  const allItems = folders.flatMap((folder) => folder.items || []);
  const grand = listTotal(allItems);
  const manyFolders = folders.length > 1;
  const titleScope = scopeLabel || (manyFolders ? "All folders" : (folders[0]?.name || "Inventory"));

  let page = doc.addPage(pageSize);
  let y = pageHeight - margin;
  let pageHasHeader = false;

  const drawFooter = (p, i, total) => {
    const label = `Page ${i + 1} of ${total}`;
    const w = font.widthOfTextAtSize(label, 8);
    p.drawText(label, { x: pageWidth - margin - w, y: 22, size: 8, font, color: muted });
    p.drawText("Not an official King Price form", {
      x: margin,
      y: 22,
      size: 8,
      font,
      color: muted
    });
  };

  const drawHeader = (first) => {
    page.drawRectangle({ x: 0, y: pageHeight - 8, width: pageWidth, height: 8, color: red });
    page.drawText("Hattingh Inventory", {
      x: margin, y: pageHeight - 34, size: 16, font: bold, color: ink
    });
    page.drawText("Insurance file", {
      x: margin, y: pageHeight - 52, size: 13, font: bold, color: ink
    });
    page.drawText("Prepared for King Price Insurance", {
      x: margin, y: pageHeight - 68, size: 10, font: bold, color: red
    });
    const who = `Policyholder: ${clientName || "Client"}${clientEmail ? `  ·  ${clientEmail}` : ""}`;
    page.drawText(who, { x: margin, y: pageHeight - 86, size: 10, font, color: ink });
    page.drawText(`Folder: ${first ? titleScope : `${titleScope}  ·  continued`}`, {
      x: margin, y: pageHeight - 102, size: 10, font, color: ink
    });
    page.drawText(`Generated ${printed}`, {
      x: margin, y: pageHeight - 116, size: 9, font, color: muted
    });
    const disclaimer = "This is not an official King Price form. It is a personal inventory of items and replacement values provided by the policyholder.";
    const discLines = wrapText(disclaimer, font, 8, pageWidth - margin * 2);
    let dy = pageHeight - 132;
    for (const line of discLines) {
      page.drawText(line, { x: margin, y: dy, size: 8, font, color: muted });
      dy -= 11;
    }
    page.drawLine({
      start: { x: margin, y: dy - 4 },
      end: { x: pageWidth - margin, y: dy - 4 },
      thickness: 1,
      color: red
    });
    y = dy - 18;
    pageHasHeader = true;
  };

  const bottomLimit = () => margin + footerReserve;
  const newPage = () => {
    page = doc.addPage(pageSize);
    pageHasHeader = false;
    drawHeader(false);
  };
  const ensureSpace = (need) => {
    if (!pageHasHeader) drawHeader(true);
    if (y - need < bottomLimit()) newPage();
  };

  drawHeader(true);

  if (!allItems.length) {
    page.drawText("No items have been added to this inventory yet.", {
      x: margin, y, size: 11, font, color: muted
    });
  }

  const drawDetailLines = (lines, startY, textX, textW) => {
    let ty = startY;
    for (const { text, size, useBold, color } of lines) {
      const wrapped = wrapText(text, useBold ? bold : font, size, textW);
      for (const line of wrapped.slice(0, 4)) {
        page.drawText(line, { x: textX, y: ty, size, font: useBold ? bold : font, color });
        ty -= size + 3;
      }
    }
    return ty;
  };

  const drawItemCard = async (item) => {
    const img = await embedImage(doc, item.photo || item.thumb);
    let imgW = photoMaxW;
    let imgH = photoMaxH;
    if (img) {
      const drawn = img.scaleToFit(photoMaxW, photoMaxH);
      imgW = drawn.width;
      imgH = drawn.height;
    }
    const textX = margin + pad + imgW + textGap;
    const textW = Math.max(80, pageWidth - margin - pad - textX);
    const name = (item.name && String(item.name).trim()) || `Item ${item.number}`;
    const lines = [
      { text: name, size: 12, useBold: true, color: ink }
    ];
    if (item.notes) lines.push({ text: String(item.notes), size: 9, useBold: false, color: ink });
    if (item.brand) lines.push({ text: `Brand / make: ${item.brand}`, size: 9, useBold: false, color: ink });
    if (item.serial_number) lines.push({ text: `Serial number: ${item.serial_number}`, size: 9, useBold: false, color: ink });
    if (item.purchase_date) lines.push({ text: `Purchase date: ${formatDay(item.purchase_date)}`, size: 9, useBold: false, color: muted });
    const valueLabel = item.value_cents == null || item.value_cents === "" ? "Value: not given" : `Value: ${formatRandPdf(item.value_cents)}`;
    lines.push({ text: valueLabel, size: 11, useBold: true, color: ink });

    let textH = 0;
    for (const row of lines) {
      const wrapped = wrapText(row.text, row.useBold ? bold : font, row.size, textW);
      textH += Math.min(wrapped.length, 4) * (row.size + 3);
    }
    const innerH = Math.max(imgH, textH);
    const blockH = pad + innerH + pad;
    ensureSpace(blockH);

    const boxTop = y;
    const boxBottom = y - blockH;
    const boxX = margin - 4;
    const boxW = pageWidth - margin * 2 + 8;
    page.drawRectangle({
      x: boxX, y: boxBottom, width: boxW, height: blockH,
      borderColor: rule, borderWidth: 0.8, color: rgb(1, 1, 1)
    });

    const photoX = margin + pad;
    const photoBottom = boxTop - pad - imgH;
    if (img) {
      page.drawImage(img, { x: photoX, y: photoBottom, width: imgW, height: imgH });
    } else {
      page.drawRectangle({ x: photoX, y: photoBottom, width: imgW, height: imgH, color: rgb(0.93, 0.93, 0.94) });
    }
    const numberLabel = String(item.number);
    const badgeW = Math.max(24, bold.widthOfTextAtSize(numberLabel, 11) + 10);
    const badgeH = 16;
    const badgeX = photoX + 4;
    const badgeY = photoBottom + imgH - badgeH - 4;
    page.drawRectangle({ x: badgeX, y: badgeY, width: badgeW, height: badgeH, color: red });
    page.drawText(numberLabel, { x: badgeX + 5, y: badgeY + 4, size: 11, font: bold, color: rgb(1, 1, 1) });

    drawDetailLines(lines, boxTop - pad - 12, textX, textW);
    y = boxBottom - cardGap;
  };

  const drawTotalBox = (label, total, extra) => {
    const h = extra ? 48 : 36;
    ensureSpace(h + 6);
    page.drawRectangle({
      x: margin - 4,
      y: y - h,
      width: pageWidth - margin * 2 + 8,
      height: h,
      color: band,
      borderColor: red,
      borderWidth: 1
    });
    page.drawText(label, { x: margin + 8, y: y - 16, size: 10, font: bold, color: ink });
    const amount = formatRandPdf(total.cents);
    const aw = bold.widthOfTextAtSize(amount, 13);
    page.drawText(amount, {
      x: pageWidth - margin - 8 - aw,
      y: y - 18,
      size: 13,
      font: bold,
      color: ink
    });
    if (extra) {
      page.drawText(extra, { x: margin + 8, y: y - 34, size: 8, font, color: muted });
    }
    y -= h + 14;
  };

  for (const folder of folders) {
    const items = folder.items || [];
    if (manyFolders) {
      const heading = `Folder: ${folder.name || "Inventory"}`;
      ensureSpace(28);
      page.drawText(heading, { x: margin, y, size: 12, font: bold, color: ink });
      y -= 18;
    }
    if (!items.length && manyFolders) {
      page.drawText("No items in this folder.", { x: margin, y, size: 10, font, color: muted });
      y -= 16;
    }
    for (const item of items) {
      await drawItemCard(item);
    }
    if (manyFolders) {
      const sub = listTotal(items);
      const extra = sub.valued === sub.count
        ? (sub.count === 1 ? "1 item" : `${sub.count} items`)
        : `${sub.valued} of ${sub.count} items have a value. Items without a value are listed but not included in the total.`;
      drawTotalBox(`Subtotal — ${folder.name || "Folder"}`, sub, extra);
    }
  }

  if (allItems.length) {
    const extra = grand.valued === grand.count
      ? `${grand.count} item${grand.count === 1 ? "" : "s"}`
      : `${grand.valued} of ${grand.count} items have a value. Items without a value are listed but not included in the total.`;
    if (!grand.valued) {
      drawTotalBox("Grand total", grand, "No replacement values have been entered yet. Add a value on each item to include it in the total.");
    } else {
      drawTotalBox("Grand total", grand, extra);
    }
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => drawFooter(p, i, pages.length));

  const who = clientName || "client";
  doc.setTitle(`Insurance file — ${titleScope} — ${who}`);
  doc.setAuthor(who);
  doc.setCreator("Hattingh Inventory");
  doc.setSubject("Personal insurance inventory prepared for King Price Insurance. Not an official King Price form.");
  return Buffer.from(await doc.save());
}

export function insuranceFilename(client, scope, ext) {
  return `hattingh-insurance-${safeFilename(scope)}-${safeFilename(client?.name)}-${stamp()}.${ext}`;
}
