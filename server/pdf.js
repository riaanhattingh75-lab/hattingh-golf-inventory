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

export async function buildInventoryPdf({ clientName, clientEmail, items }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pageSize = PageSizes.A4;
  const pageWidth = pageSize[0];
  const pageHeight = pageSize[1];
  const margin = 40;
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
    const title = "Hattingh Inventory";
    page.drawText(title, {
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
    const meta = `${list.length} item${list.length === 1 ? "" : "s"}  ·  printed ${printed}`;
    page.drawText(meta, {
      x: margin,
      y: pageHeight - 68,
      size: 9,
      font,
      color: muted
    });
    page.drawLine({
      start: { x: margin, y: pageHeight - 78 },
      end: { x: pageWidth - margin, y: pageHeight - 78 },
      thickness: 1,
      color: red
    });
    y = pageHeight - 96;
  };

  const ensureSpace = (need) => {
    if (y - need < margin + 24) {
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
    const photoW = 150;
    const photoH = 112;
    const textX = margin + photoW + 16;
    const textW = pageWidth - margin - textX;
    const name = (item.name && String(item.name).trim()) || `Item ${item.number}`;
    const nameLines = wrapText(name, bold, 12, textW);
    const noteLines = wrapText(item.notes || "", font, 10, textW).slice(0, 6);
    const dateLine = item.created_at || item.createdAt ? `Added ${formatDate(item.created_at || item.createdAt)}` : "";
    const textHeight = 22 + nameLines.length * 14 + noteLines.length * 13 + (dateLine ? 14 : 0);
    const blockH = Math.max(photoH, textHeight) + 16;
    ensureSpace(blockH);

    const boxY = y - blockH + 8;
    page.drawRectangle({
      x: margin - 6,
      y: boxY,
      width: pageWidth - margin * 2 + 12,
      height: blockH,
      borderColor: rule,
      borderWidth: 0.8,
      color: rgb(1, 1, 1)
    });

    const numberLabel = String(item.number);
    const badgeW = Math.max(28, bold.widthOfTextAtSize(numberLabel, 12) + 12);
    page.drawRectangle({
      x: margin,
      y: y - 22,
      width: badgeW,
      height: 18,
      color: red
    });
    page.drawText(numberLabel, {
      x: margin + 6,
      y: y - 17,
      size: 11,
      font: bold,
      color: rgb(1, 1, 1)
    });

    if (img) {
      const drawn = img.scaleToFit(photoW, photoH);
      page.drawImage(img, {
        x: margin,
        y: y - 26 - drawn.height,
        width: drawn.width,
        height: drawn.height
      });
    } else {
      page.drawRectangle({
        x: margin,
        y: y - 26 - photoH,
        width: photoW,
        height: photoH,
        color: rgb(0.93, 0.93, 0.94)
      });
    }

    let ty = y - 14;
    for (const line of nameLines) {
      page.drawText(line, { x: textX, y: ty, size: 12, font: bold, color: ink });
      ty -= 14;
    }
    ty -= 4;
    for (const line of noteLines) {
      page.drawText(line, { x: textX, y: ty, size: 10, font, color: ink });
      ty -= 13;
    }
    if (dateLine) {
      ty -= 2;
      page.drawText(dateLine, { x: textX, y: ty, size: 9, font, color: muted });
    }

    y = boxY - 10;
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

  doc.setTitle(`Hattingh Inventory — ${clientName || "client"}`);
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
