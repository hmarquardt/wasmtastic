/** Minimal dependency-free ZIP writer (STORE method) for batch exports. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const day = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, day };
}

function le16(view, offset, value) { view.setUint16(offset, value & 0xffff, true); }
function le32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }

export function createZip(entries, { date = new Date() } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('ZIP requires at least one file.');
  const encoder = new TextEncoder();
  const { time, day } = dosDateTime(date);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = String(entry.name || 'file').replace(/^[\\/]+/, '');
    const nameBytes = encoder.encode(name);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(data);
    if (entry.data.byteLength > 0xffffffff || data.length > 0xffffffff) throw new Error('ZIP entry too large for ZIP32.');
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    le32(lv, 0, 0x04034b50);
    le16(lv, 4, 20);
    le16(lv, 6, 0x0800);
    le16(lv, 8, 0);
    le16(lv, 10, time);
    le16(lv, 12, day);
    le32(lv, 14, crc);
    le32(lv, 18, data.length);
    le32(lv, 22, data.length);
    le16(lv, 26, nameBytes.length);
    le16(lv, 28, 0);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    le32(cv, 0, 0x02014b50);
    le16(cv, 4, 20);
    le16(cv, 6, 20);
    le16(cv, 8, 0x0800);
    le16(cv, 10, 0);
    le16(cv, 12, time);
    le16(cv, 14, day);
    le32(cv, 16, crc);
    le32(cv, 20, data.length);
    le32(cv, 24, data.length);
    le16(cv, 28, nameBytes.length);
    le16(cv, 30, 0);
    le16(cv, 32, 0);
    le16(cv, 34, 0);
    le16(cv, 36, 0);
    le32(cv, 38, 0);
    le32(cv, 42, offset);
    central.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centralParts.reduce((a, c) => a + c.length, 0);
  if (offset > 0xffffffff || centralSize > 0xffffffff) throw new Error('ZIP too large for ZIP32.');
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  le32(ev, 0, 0x06054b50);
  le16(ev, 4, 0);
  le16(ev, 6, 0);
  le16(ev, 8, entries.length);
  le16(ev, 10, entries.length);
  le32(ev, 12, centralSize);
  le32(ev, 16, offset);
  le16(ev, 20, 0);
  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) { out.set(part, pos); pos += part.length; }
  return out;
}
