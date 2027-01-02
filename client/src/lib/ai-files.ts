import { IMAGE_LIMIT, PAGE_LIMIT, TEXT_LIMIT } from "@shared/ai-import";

export const acceptFiles = ".csv,.tsv,.txt,.json,.xml,.md,.xlsx,.docx,.pdf,image/jpeg,image/png,image/webp";
export type Source = { images: string[]; sheets: { name: string; text: string }[] };
const pixels = 2200;

function canvasFor(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx || !canvas.width || !canvas.height) throw new Error("Cannot render this document.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

function imageData(canvas: HTMLCanvasElement) {
  const data = canvas.toDataURL("image/jpeg", 0.88);
  canvas.width = canvas.height = 0;
  if (!data.startsWith("data:image/jpeg;")) throw new Error("Cannot convert this page to an image.");
  return data;
}

async function photo(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, pixels / Math.max(bitmap.width, bitmap.height));
    const { canvas, ctx } = canvasFor(bitmap.width * scale, bitmap.height * scale);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return imageData(canvas);
  } finally {
    bitmap.close();
  }
}

async function pdf(file: File) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer(), maxImageSize: 40000000 });
  const images: string[] = [];
  try {
    const doc = await task.promise;
    if (doc.numPages > PAGE_LIMIT) throw new Error("Split the PDF into files of up to " + PAGE_LIMIT + " pages.");
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: pixels / Math.max(base.width, base.height) });
      const { canvas } = canvasFor(viewport.width, viewport.height);
      await page.render({ canvas, viewport }).promise;
      images.push(imageData(canvas));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return images;
}

function tableCell(value: Date | string | number | boolean | null) {
  if (!(value instanceof Date)) return String(value ?? "").replace(/[\r\n\t]/g, " ");
  const iso = value.toISOString();
  if (value.getUTCFullYear() < 1905) return iso.slice(11, 16);
  return iso.slice(0, 10) + (iso.slice(11, 16) === "00:00" ? "" : " " + iso.slice(11, 16));
}

async function office(file: File, word: boolean) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const buffer = new Uint8Array(await file.arrayBuffer());
  let size = 0;
  // Bound decompressed data before handing the document to a parser.
  const parts = unzipSync(buffer, { filter: f => {
    size += f.originalSize;
    if (size > 16000000) throw new Error("Document too large. Export a smaller section.");
    return word && f.name === "word/document.xml";
  } });
  if (word) {
    if (!parts["word/document.xml"]) throw new Error("Missing Word document.");
    const xml = strFromU8(parts["word/document.xml"]);
    if (/<!DOCTYPE/i.test(xml)) throw new Error("Unsupported Word document.");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const text = Array.from(doc.getElementsByTagNameNS("*", "p"), p => {
      const paragraph = Array.from(p.getElementsByTagNameNS("*", "t"), t => t.textContent).join("");
      return paragraph + (p.parentElement?.nextElementSibling?.localName === "tc" ? "\t" : "\n");
    }).join("");
    return [{ name: file.name, text }];
  }
  const { default: read } = await import("read-excel-file/universal-single-thread");
  const sheets = await read(buffer);
  return sheets.map(({ sheet, data }) => ({
    name: sheet, text: data.map(row => row.map(tableCell).join("\t")).join("\n"),
  })).filter(s => s.text.trim());
}

export async function readSource(file: File): Promise<Source> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (file.size > 16 * 1024 * 1024) throw new Error("Choose a file smaller than 16 MB.");
  let images: string[] = [];
  let sheets: Source["sheets"] = [];
  if (ext === "pdf" || file.type === "application/pdf") images = await pdf(file);
  else if (["jpg", "jpeg", "png", "webp"].includes(ext) || /^image\/(jpeg|png|webp)$/.test(file.type)) {
    images = [await photo(file)];
  } else if (ext === "xlsx" || ext === "docx") sheets = await office(file, ext === "docx");
  else if (["csv", "tsv", "txt", "json", "xml", "md"].includes(ext) || file.type.startsWith("text/")) {
    if (file.size > TEXT_LIMIT * 4) throw new Error("Split your text into smaller parts.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : "utf-8";
    let text = new TextDecoder(encoding).decode(bytes);
    if (text.includes("\uFFFD")) text = new TextDecoder("windows-1252").decode(bytes);
    if (text.includes("\0")) throw new Error("Unsupported text format. Try pasting the rows instead.");
    sheets = [{ name: file.name, text }];
  } else throw new Error("Unsupported file. Try a screenshot, PDF or pasted table.");
  if (!images.length && !sheets.some(s => s.text.trim())) throw new Error("No content found. Try a screenshot instead.");
  if (images.reduce((n, image) => n + image.length, 0) > IMAGE_LIMIT) throw new Error("Split the scan into smaller parts.");
  return { images, sheets };
}
