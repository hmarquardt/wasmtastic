/**
 * Pure binary utilities for safe flattened redaction exports:
 * - minimal image-only PDF writer (no text layer, fonts, Info metadata or XMP)
 * - JPEG/PNG metadata scrubbers.
 * Browser/Node compatible (Uint8Array / TextEncoder only).
 */

function u16be(b, i) { return (b[i] << 8) | b[i + 1]; }
function u16le(b, i) { return b[i] | (b[i + 1] << 8); }
function u32be(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
function u32le(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; }
function ascii(b, i, len) {
  let s = '';
  for (let k = 0; k < len && i + k < b.length; k += 1) s += String.fromCharCode(b[i + k]);
  return s;
}
function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

/** Remove EXIF/XMP/ICC/COM and other APPn metadata from a JPEG byte stream. */
export function stripJpegMetadata(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const chunks = [b.subarray(0, 2)];
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) { chunks.push(b.subarray(i)); break; }
    let marker = b[i + 1];
    const start = i;
    while (marker === 0xff) { i += 1; marker = b[i + 1]; }
    i += 2;
    if (marker === 0xd9) { chunks.push(b.subarray(start)); break; }
    if (i + 2 > b.length) { chunks.push(b.subarray(start)); break; }
    const len = u16be(b, i);
    if (len < 2 || i + len > b.length) { chunks.push(b.subarray(start)); break; }
    const end = i + len;
    const isJfif = marker === 0xe0 && ascii(b, i + 2, 5) === 'JFIF\0';
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe || (marker === 0xe0 && !isJfif);
    if (!drop) chunks.push(b.subarray(start, end));
    if (marker === 0xda) { chunks.push(b.subarray(end)); break; }
    i = end;
  }
  return concat(chunks);
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB']);
/** Remove PNG metadata chunks (eXIf, tEXt, iTXt, zTXt, tIME, pHYs, etc.). */
export function stripPngMetadata(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!(b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)) return b;
  const chunks = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32be(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) break;
    if (PNG_KEEP.has(type)) chunks.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return concat(chunks);
}

function enc(str) { return new TextEncoder().encode(str); }

/**
 * Build a flattened, raster-only PDF from JPEG page images.
 * pages: [{ jpeg: Uint8Array, width: number, height: number }]
 * Each page is a single full-page DCTDecode image XObject. No fonts, text
 * operators, annotations, JavaScript, attachments, Info dictionary or XMP.
 */
export function buildFlattenedPdf(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('Flattened PDF requires at least one page.');
  const objects = []; // {id, body: Uint8Array or array of chunks}
  const addObj = (body) => { objects.push(body); return objects.length; };

  // Reserve object numbers:
  // 1 Catalog, 2 Pages, then for each page: Page, Image, Contents
  const catalogId = 1;
  const pagesId = 2;
  const pageEntries = [];
  const pageIds = [];
  for (let p = 0; p < pages.length; p += 1) {
    pageIds.push(objects.length + 3); // page obj id (objects pushed in order after catalog/pages)
    // We'll push placeholder sequential ids by computing exact order below.
  }
  // Easier: build in deterministic order: Catalog(1), Pages(2), then per page: Page(3+3p), Image(4+3p), Contents(5+3p)
  let nextId = 3;
  const pageMeta = [];
  for (let p = 0; p < pages.length; p += 1) {
    const page = pages[p];
    if (!page || !page.jpeg || !page.jpeg.length) throw new Error(`Page ${p + 1} missing JPEG data.`);
    const w = Math.max(1, Math.round(page.width || 1000));
    const h = Math.max(1, Math.round(page.height || 1400));
    // Page box scaled to 612pt wide keeping aspect ratio (viewers scale image to MediaBox).
    const pdfW = 612;
    const pdfH = Math.max(1, (pdfW * h) / w);
    pageMeta.push({ pageId: nextId, imageId: nextId + 1, contentId: nextId + 2, w, h, pdfW, pdfH, jpeg: page.jpeg });
    nextId += 3;
  }
  // Object 1: Catalog
  const obj1 = enc('<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pageMeta.map((p) => `${p.pageId} 0 R`).join(' ');
  const obj2 = enc(`<< /Type /Pages /Kids [${kids}] /Count ${pageMeta.length} >>`);
  objects.push(obj1, obj2);
  // Push per-page objects in exact id order (3,4,5 per page)
  for (const p of pageMeta) {
    const content = `q\n${p.pdfW.toFixed(2)} 0 0 ${p.pdfH.toFixed(2)} 0 0 cm\n/Im${p.imageId} Do\nQ\n`;
    const contentBytes = enc(content);
    const pageBody = enc(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.pdfW.toFixed(2)} ${p.pdfH.toFixed(2)}] /Resources << /XObject << /Im${p.imageId} ${p.imageId} 0 R >> >> /Contents ${p.contentId} 0 R >>`);
    const imgHeader = enc(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
    const imgFooter = enc('\nendstream');
    const imgBody = [imgHeader, p.jpeg, imgFooter];
    const contentBody = [enc(`<< /Length ${contentBytes.length} >>\nstream\n`), contentBytes, enc('\nendstream')];
    objects.push(pageBody, imgBody, contentBody);
  }

  const parts = [enc('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  let offset = parts[0].length;
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(offset);
    const id = i + 1;
    const head = enc(`${id} 0 obj\n`);
    const body = Array.isArray(objects[i]) ? objects[i] : [objects[i]];
    const tail = enc('\nendobj\n');
    parts.push(head, ...body, tail);
    offset += head.length + body.reduce((a, c) => a + c.length, 0) + tail.length;
  }
  const xrefStart = offset;
  const xrefRows = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objects.length; i += 1) xrefRows.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  parts.push(enc(xrefRows.join('') + trailer));
  return concat(parts);
}

export function bytesToBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * Verify a flattened PDF produced by buildFlattenedPdf: inspect object
 * dictionaries and non-image streams (skipping opaque JPEG bytes) for text
 * operators, fonts, annotations, metadata or JavaScript.
 */
export function verifyFlattenedPdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const full = ascii(b, 0, b.length);
  let scan = '';
  let pos = 0;
  let guard = 0;
  while (guard < 4000) {
    guard += 1;
    const s = full.indexOf('stream\n', pos);
    if (s < 0) { scan += full.slice(pos); break; }
    scan += full.slice(pos, s);
    const objStart = full.lastIndexOf('obj', s);
    const dict = full.slice(Math.max(0, objStart), s);
    const end = full.indexOf('endstream', s);
    if (!/\/Subtype\s*\/Image/.test(dict) && end >= 0) scan += full.slice(s + 7, end);
    pos = end >= 0 ? end + 9 : full.length;
  }
  const imageRequests = (scan.match(/\/Subtype\s*\/Image\b/g) || []).length;
  const pages = (scan.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  const images = (scan.match(/\/Subtype\s*\/Image\b/g) || []).length;
  const noTextOperators = !(/\bBT\b/.test(scan) && /\bET\b/.test(scan)) && !/\bTj\b|\bTJ\b/.test(scan);
  return {
    pages,
    images,
    imageRequests,
    noFonts: !/\/Font\b|\/BaseFont\b/.test(scan),
    noTextOperators,
    noAnnotations: !/\/Annots\b/.test(scan),
    noInfo: !/\/Info\b/.test(scan),
    noMetadata: !/\/Metadata\b/.test(scan),
    noXmp: !/xpacket|<x:xmpmeta/i.test(scan),
    noJavaScript: !/\/JavaScript\b|\/JS\b/.test(scan),
    noEmbeddedFiles: !/\/EmbeddedFiles\b|\/Filespec\b/.test(scan),
    imageOnlyPages: images >= pages && pages > 0 && noTextOperators,
  };
}
