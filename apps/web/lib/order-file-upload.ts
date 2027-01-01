import { ordersDashboardUi as ui } from "./i18n";

const maxFileBytes = 5 * 1024 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const maxImageEdge = 4096;
const pngReadWindow = 64 * 1024;

async function validateImageForResize(file: File, mimeType: string) {
  const bytes = new Uint8Array(await file.slice(0, 21).arrayBuffer());
  const tag = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (mimeType === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return;
  if (mimeType === "image/webp" && tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP") {
    if (tag(12, 4) === "VP8X" && ((bytes[20] ?? 0) & 0x02)) throw new Error(ui.orderAnimatedImageSizeLimit);
    return;
  }
  if (mimeType === "image/png" && tag(0, 8) === "\x89PNG\r\n\x1a\n") {
    // APNG declares its animation before the first IDAT, regardless of intervening metadata.
    let windowStart = 0;
    let headers = new DataView(bytes.buffer);
    for (let offset = 8; offset + 12 <= file.size;) {
      if (offset + 8 > windowStart + headers.byteLength) {
        windowStart = offset;
        headers = new DataView(await file.slice(offset, offset + pngReadWindow).arrayBuffer());
      }
      const at = offset - windowStart;
      const type = headers.getUint32(at + 4);
      if (type === 0x6163544c) throw new Error(ui.orderAnimatedImageSizeLimit); // acTL
      if (type === 0x49444154) return; // IDAT
      offset += headers.getUint32(at) + 12;
    }
    throw new Error(ui.orderImagePreparationFailed);
  }
  throw new Error(ui.orderImageFormatMismatch);
}

export async function prepareOrderFile(file: File, mimeType: string): Promise<Blob> {
  if (file.size <= maxFileBytes) return file;
  if (!imageTypes.has(mimeType)) throw new Error(ui.orderFileSizeLimit);
  await validateImageForResize(file, mimeType);

  const url = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const context = canvas.getContext("2d");
    if (!context) throw new Error(ui.orderImagePreparationFailed);
    let scale = Math.min(1, maxImageEdge / Math.max(image.naturalWidth, image.naturalHeight));

    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const resized = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, 0.92));
      if (!resized?.size || resized.type !== mimeType) break;
      if (resized.size <= maxFileBytes) return resized;
      scale *= Math.min(0.85, 0.9 * Math.sqrt(maxFileBytes / resized.size));
    }
  } catch {
    throw new Error(ui.orderImagePreparationFailed);
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
  throw new Error(ui.orderImagePreparationFailed);
}
