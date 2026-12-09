/**
 * Reading and writing ZIP archives: enough of the format to pack a library's files into one file and read it back,
 * and for the result to open in any other ZIP tool. No DOM.
 *
 * Entries are stored as they are (pictures are compressed already) or deflated, when the platform can
 * (CompressionStream) and it makes them smaller. Reading takes both. No ZIP64: an archive stays under 4 GB and
 * 65 535 entries.
 */

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 of some bytes, as an unsigned number. */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function through(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/** Files that are compressed already: deflating them again gains nothing. */
const PACKED = /\.(webp|png|jpe?g|gif|avif|webm|mp4|ogg|mp3|zip)$/i;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** Names are UTF-8. */
const FLAGS = 0x0800;

/**
 * Pack files into a ZIP archive.
 * @param {{name: string, data: Uint8Array}[]} entries  Names use forward slashes.
 * @param {object} [options]
 * @param {boolean} [options.compress=true]  Deflate what it makes smaller (where the platform can).
 * @param {Date} [options.date]              The date written on every entry.
 * @returns {Promise<Uint8Array>}
 */
export async function zip(entries, { compress = true, date = new Date() } = {}) {
  if (entries.length > 0xfffe) throw new Error('Too many files for one archive.');
  const encoder = new TextEncoder();
  const stamp = {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
  const canDeflate = compress && typeof CompressionStream === 'function';
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    let body = data;
    let method = 0;
    if (canDeflate && data.length > 64 && !PACKED.test(entry.name)) {
      const packed = await through(data, new CompressionStream('deflate-raw'));
      if (packed.length < data.length) {
        body = packed;
        method = 8;
      }
    }
    const crc = crc32(data);
    // What the local header and the directory's entry for a file have in common.
    const common = (view, at) => {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, FLAGS, true);
      view.setUint16(at + 4, method, true);
      view.setUint16(at + 6, stamp.time, true);
      view.setUint16(at + 8, stamp.date, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, body.length, true);
      view.setUint32(at + 18, data.length, true);
      view.setUint16(at + 22, name.length, true);
    };
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, LOCAL, true);
    common(lv, 4);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, CENTRAL, true);
    cv.setUint16(4, 20, true);
    common(cv, 6);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    directory.push(central);
    parts.push(local, body);
    offset += local.length + body.length;
    if (offset > 0xfffffffe) throw new Error('Too much for one archive (4 GB).');
  }
  const size = directory.reduce((n, d) => n + d.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, END, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + size + end.length);
  let at = 0;
  for (const part of [...parts, ...directory, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * Read the files out of a ZIP archive. Folders are left out; a file that fails its checksum, or is packed in a way
 * this cannot read, throws.
 * @param {Uint8Array} bytes
 * @returns {Promise<{name: string, data: Uint8Array}[]>}
 */
export async function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is the last thing in the file, before at most 64 KB of comment.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('Not a ZIP archive.');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const files = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== CENTRAL) throw new Error('The archive is damaged.');
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extra + comment;
    if (name.endsWith('/')) continue;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== LOCAL) throw new Error(`The archive is damaged (${name}).`);
    // The local header has name and extra lengths of its own.
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const body = bytes.subarray(start, start + packed);
    if (body.length !== packed) throw new Error(`The archive is cut short (${name}).`);
    let data;
    if (method === 0) data = body.slice();
    else if (method === 8 && typeof DecompressionStream === 'function') data = await through(body, new DecompressionStream('deflate-raw'));
    else throw new Error(`Cannot read ${name}: it is packed in a way this does not know.`);
    if (data.length !== size || crc32(data) !== crc) throw new Error(`${name} is damaged.`);
    files.push({ name, data });
  }
  return files;
}
