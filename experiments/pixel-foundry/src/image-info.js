/**
 * Pure image header / metadata parsing and metadata scrubbing helpers.
 * Supports JPEG, PNG and WebP without browser APIs for validation/preflight.
 */

function u16be(b, i) { return (b[i] << 8) | b[i + 1]; }
function u16le(b, i) { return b[i] | (b[i + 1] << 8); }
function u32be(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
function u32le(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; }
function ascii(b, i, len) {
  let out = '';
  for (let k = 0; k < len && i + k < b.length; k += 1) out += String.fromCharCode(b[i + k]);
  return out;
}

export function detectImageFormat(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { format: 'jpeg', mime: 'image/jpeg' };
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return { format: 'png', mime: 'image/png' };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return { format: 'webp', mime: 'image/webp' };
  return null;
}

function parseExifOrientation(bytes, start, length) {
  // TIFF header starts at `start` after "Exif\0\0".
  if (length < 8) return null;
  const tiff = start + 6;
  if (tiff + 8 > bytes.length) return null;
  const order = ascii(bytes, tiff, 2);
  const le = order === 'II';
  const be = order === 'MM';
  if (!le && !be) return null;
  const r16 = (i) => (le ? u16le(bytes, i) : u16be(bytes, i));
  const r32 = (i) => (le ? u32le(bytes, i) : u32be(bytes, i));
  if (r16(tiff + 2) !== 42) return null;
  const ifd = tiff + r32(tiff + 4);
  if (ifd + 2 > bytes.length) return null;
  const count = r16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > bytes.length) break;
    if (r16(entry) === 0x0112) {
      const val = r16(entry + 8);
      return val >= 1 && val <= 8 ? val : null;
    }
  }
  return null;
}

function parseJpeg(bytes) {
  let i = 2;
  let width = null;
  let height = null;
  let orientation = 1;
  let hasAlpha = false;
  const metadata = new Set();
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) { i += 1; continue; }
    let marker = bytes[i + 1];
    while (marker === 0xff) { i += 1; marker = bytes[i + 1]; }
    i += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > bytes.length) break;
    const len = u16be(bytes, i);
    if (len < 2 || i + len > bytes.length) break;
    const segStart = i + 2;
    const segLen = len - 2;
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (segLen >= 5) {
        height = u16be(bytes, segStart + 1);
        width = u16be(bytes, segStart + 3);
      }
    }
    if (marker === 0xe1) {
      const tag = ascii(bytes, segStart, 6);
      if (tag.startsWith('Exif')) {
        metadata.add('EXIF');
        const o = parseExifOrientation(bytes, segStart, segLen);
        if (o) orientation = o;
      } else if (ascii(bytes, segStart, 28).includes('http://ns.adobe.com/xap/1.0/')) {
        metadata.add('XMP');
      }
    } else if (marker === 0xe2 && ascii(bytes, segStart, 11) === 'ICC_PROFILE') {
      metadata.add('ICC');
    } else if (marker === 0xed || marker === 0xec) {
      metadata.add('IPTC');
    } else if (marker === 0xfe) {
      metadata.add('COM');
    }
    if (marker === 0xda) break; // start of scan
    i += len;
  }
  if (!width || !height) throw new Error('Malformed JPEG: missing frame dimensions.');
  return { format: 'jpeg', mime: 'image/jpeg', width, height, orientation, hasAlpha, metadataKinds: Array.from(metadata) };
}

const PNG_KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB']);

function parsePng(bytes) {
  let i = 8;
  let width = null;
  let height = null;
  let hasAlpha = false;
  const metadata = new Set();
  while (i + 12 <= bytes.length) {
    const len = u32be(bytes, i);
    const type = ascii(bytes, i + 4, 4);
    if (i + 12 + len > bytes.length) throw new Error('Malformed PNG: truncated chunk.');
    if (type === 'IHDR') {
      if (len < 13) throw new Error('Malformed PNG: short IHDR.');
      width = u32be(bytes, i + 8);
      height = u32be(bytes, i + 12);
      const colorType = bytes[i + 17];
      if (colorType === 4 || colorType === 6) hasAlpha = true;
    } else if (type === 'tRNS') {
      hasAlpha = true;
    } else if (type === 'eXIf') metadata.add('EXIF');
    else if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') metadata.add('TEXT');
    else if (type === 'iCCP') metadata.add('ICC');
    else if (type === 'tIME') metadata.add('TIME');
    i += 12 + len;
    if (type === 'IEND') break;
  }
  if (!width || !height) throw new Error('Malformed PNG: missing IHDR dimensions.');
  return { format: 'png', mime: 'image/png', width, height, orientation: 1, hasAlpha, metadataKinds: Array.from(metadata) };
}

function parseWebp(bytes) {
  let width = null;
  let height = null;
  let hasAlpha = false;
  const metadata = new Set();
  let i = 12;
  while (i + 8 <= bytes.length) {
    const type = ascii(bytes, i, 4);
    const size = u32le(bytes, i + 4);
    const data = i + 8;
    if (data + size > bytes.length) throw new Error('Malformed WebP: truncated chunk.');
    if (type === 'VP8X' && size >= 10) {
      const flags = bytes[data];
      hasAlpha = Boolean(flags & 0x10);
      width = 1 + (bytes[data + 4] | (bytes[data + 5] << 8) | (bytes[data + 6] << 16));
      height = 1 + (bytes[data + 7] | (bytes[data + 8] << 8) | (bytes[data + 9] << 16));
    } else if (type === 'VP8 ' && size >= 10) {
      if (!width && bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
        width = u16le(bytes, data + 6) & 0x3fff;
        height = u16le(bytes, data + 8) & 0x3fff;
      }
    } else if (type === 'VP8L' && size >= 5) {
      if (!width && bytes[data] === 0x2f) {
        const bits = u32le(bytes, data + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >> 14) & 0x3fff) + 1;
        if ((bits >> 28) & 1) hasAlpha = true;
      }
    } else if (type === 'ALPH') {
      hasAlpha = true;
    } else if (type === 'EXIF') metadata.add('EXIF');
    else if (type === 'XMP ') metadata.add('XMP');
    else if (type === 'ICCP') metadata.add('ICC');
    i = data + size + (size % 2);
  }
  if (!width || !height) throw new Error('Malformed WebP: missing dimensions.');
  return { format: 'webp', mime: 'image/webp', width, height, orientation: 1, hasAlpha, metadataKinds: Array.from(metadata) };
}

export function parseImageInfo(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const detected = detectImageFormat(bytes);
  if (!detected) throw new Error('Unsupported or malformed image (expected JPEG, PNG or WebP).');
  const info = detected.format === 'jpeg' ? parseJpeg(bytes) : detected.format === 'png' ? parsePng(bytes) : parseWebp(bytes);
  if (info.width <= 0 || info.height <= 0) throw new Error('Malformed image: invalid dimensions.');
  return info;
}

function concatChunks(chunks) {
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

export function stripJpegMetadata(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const chunks = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) { chunks.push(bytes.subarray(i)); break; }
    let marker = bytes[i + 1];
    let start = i;
    while (marker === 0xff) { i += 1; marker = bytes[i + 1]; }
    i += 2;
    if (marker === 0xd9) { chunks.push(bytes.subarray(start)); break; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) { chunks.push(bytes.subarray(start, i)); continue; }
    if (i + 2 > bytes.length) { chunks.push(bytes.subarray(start)); break; }
    const len = u16be(bytes, i);
    if (len < 2 || i + len > bytes.length) { chunks.push(bytes.subarray(start)); break; }
    const segEnd = i + len;
    const stripSegment =
      (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe ||
      (marker === 0xe0 && ascii(bytes, i + 2, 5) === 'JFXX');
    if (!stripSegment) chunks.push(bytes.subarray(start, segEnd));
    if (marker === 0xda) {
      chunks.push(bytes.subarray(segEnd));
      break;
    }
    i = segEnd;
  }
  return concatChunks(chunks);
}

export function stripPngMetadata(bytes) {
  if (ascii(bytes, 1, 3) !== 'PNG') return bytes;
  const chunks = [bytes.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= bytes.length) {
    const len = u32be(bytes, i);
    const type = ascii(bytes, i + 4, 4);
    const end = i + 12 + len;
    if (end > bytes.length) break;
    if (PNG_KEEP_CHUNKS.has(type)) chunks.push(bytes.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return concatChunks(chunks);
}

export function stripWebpMetadata(bytes) {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return bytes;
  const chunks = [];
  let i = 12;
  while (i + 8 <= bytes.length) {
    const type = ascii(bytes, i, 4);
    const size = u32le(bytes, i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > bytes.length) break;
    if (!['EXIF', 'XMP ', 'ICCP'].includes(type)) chunks.push(bytes.subarray(i, end));
    i = end;
  }
  const body = concatChunks(chunks);
  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 4), 0);
  const riffSize = 4 + body.length;
  header[4] = riffSize & 0xff; header[5] = (riffSize >>> 8) & 0xff; header[6] = (riffSize >>> 16) & 0xff; header[7] = (riffSize >>> 24) & 0xff;
  header.set(bytes.subarray(8, 12), 8);
  return concatChunks([header, body]);
}

export function stripMetadataBytes(bytes, mime) {
  if (mime === 'image/jpeg') return stripJpegMetadata(bytes);
  if (mime === 'image/png') return stripPngMetadata(bytes);
  if (mime === 'image/webp') return stripWebpMetadata(bytes);
  return bytes;
}

export function listMetadataKinds(bytes) {
  try {
    return parseImageInfo(bytes).metadataKinds;
  } catch {
    return [];
  }
}

export function imageFormatFromMime(mime) {
  if (mime === 'image/jpeg') return 'jpeg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return null;
}
