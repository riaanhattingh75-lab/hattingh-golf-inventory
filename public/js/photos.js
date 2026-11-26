const MAX_PHOTO = 1280;
const MAX_THUMB = 320;
const JPEG_QUALITY = 0.82;
const THUMB_QUALITY = 0.72;

async function loadBitmap(source) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(source, { imageOrientation: "from-image" });
    } catch {
      try {
        return await createImageBitmap(source);
      } catch {
        /* fall through to HTMLImageElement */
      }
    }
  }
  return await new Promise((resolve, reject) => {
    const url = source instanceof Blob ? URL.createObjectURL(source) : source;
    const img = new Image();
    img.onload = () => {
      if (source instanceof Blob) URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      if (source instanceof Blob) URL.revokeObjectURL(url);
      reject(new Error("This photo could not be read. Try the camera, or a JPEG or PNG file."));
    };
    img.src = url;
  });
}

function drawToBlob(bitmap, maxSize, quality) {
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not compress the photo."))),
      "image/jpeg",
      quality
    );
  });
}

export async function compressPhoto(file) {
  const bitmap = await loadBitmap(file);
  try {
    const [photo, thumb] = await Promise.all([
      drawToBlob(bitmap, MAX_PHOTO, JPEG_QUALITY),
      drawToBlob(bitmap, MAX_THUMB, THUMB_QUALITY)
    ]);
    return { photo, thumb, width: bitmap.width, height: bitmap.height };
  } finally {
    if (bitmap && typeof bitmap.close === "function") bitmap.close();
  }
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("Could not read the photo."));
    reader.readAsDataURL(blob);
  });
}

export function dataUrlToBlob(dataUrl) {
  if (dataUrl instanceof Blob) return Promise.resolve(dataUrl);
  if (!dataUrl || typeof dataUrl !== "string") return Promise.resolve(null);
  if (!dataUrl.startsWith("data:")) return Promise.resolve(null);
  return fetch(dataUrl).then((res) => res.blob());
}

export function objectUrl(blob) {
  if (!blob) return "";
  if (typeof blob === "string") return blob;
  return URL.createObjectURL(blob);
}

export function revokeUrl(url) {
  if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
}
