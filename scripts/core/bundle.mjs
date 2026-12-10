/**
 * A library as one file, to carry it from one world (or server) to another: every base, slot and piece with its
 * placements, and the pictures they use. No DOM, no Foundry.
 *
 * A bundle is a ZIP archive (zip.mjs) holding `library.json` and the pictures under `files/`. In `library.json` every
 * picture's path is its name in the archive:
 *
 * ```
 * { format: 'dressing-room-library', version: 1, module: '0.3.0', library: { slots, bases, pieces } }
 * ```
 *
 * Bringing a bundle in adds what the library does not have. What it has already (the same id) is kept as it is, or
 * replaced by the bundle's, as asked.
 */
import { cleanLibrary, slugify } from './library.mjs';

export const BUNDLE_FORMAT = 'dressing-room-library';
export const BUNDLE_VERSION = 1;
export const MANIFEST = 'library.json';
const FILES = 'files/';

/** The picture fields of a piece, and of a base. */
const PIECE_PICTURES = ['src', 'original', 'behind'];
const BASE_PICTURES = ['src', 'original'];

/** A path's file name, split into a safe stem and a lower-case extension (without the dot; may be empty). */
export function splitName(path) {
  let last = String(path ?? '').split(/[?#]/)[0].split('/').pop() ?? '';
  try {
    last = decodeURIComponent(last);
  } catch { /* not encoded */ }
  const dot = last.lastIndexOf('.');
  const ext = dot > 0 ? last.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  return { stem: slugify(dot > 0 ? last.slice(0, dot) : last, 'picture'), ext };
}

/**
 * What goes into a bundle.
 * @param {object} library
 * @param {string|null} [module]  The module's version, for the record.
 * @returns {{manifest: object, files: {src: string, name: string}[]}}  `files`: each picture to put in the archive,
 *   and the name to put it under.
 */
export function packLibrary(library, module = null) {
  const lib = cleanLibrary(library);
  const names = new Map();
  const taken = new Set();
  const nameFor = (src) => {
    if (!src) return null;
    if (names.has(src)) return names.get(src);
    const { stem, ext } = splitName(src);
    let name = `${FILES}${stem}${ext ? `.${ext}` : ''}`;
    for (let n = 2; taken.has(name); n++) name = `${FILES}${stem}-${n}${ext ? `.${ext}` : ''}`;
    taken.add(name);
    names.set(src, name);
    return name;
  };
  for (const base of Object.values(lib.bases)) for (const field of BASE_PICTURES) base[field] = nameFor(base[field]);
  for (const piece of Object.values(lib.pieces)) for (const field of PIECE_PICTURES) piece[field] = nameFor(piece[field]);
  return {
    manifest: { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, module, library: lib },
    files: [...names].map(([src, name]) => ({ src, name }))
  };
}

/**
 * Read a bundle's `library.json`.
 * @param {string} text
 * @returns {object} The library, its pictures named as they are in the archive.
 * @throws When the text is not a bundle's, or is from a later version of the format.
 */
export function readManifest(text) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Error('not a library');
  }
  if (manifest?.format !== BUNDLE_FORMAT || !manifest.library) throw new Error('not a library');
  if (!(Number(manifest.version) <= BUNDLE_VERSION)) throw new Error('newer');
  return cleanLibrary(manifest.library);
}

/**
 * What bringing a bundle's library into another does.
 * @param {object} current   The library as it is.
 * @param {object} incoming  The bundle's (`readManifest`).
 * @param {object} [options]
 * @param {boolean} [options.replace=false]  Where both have a base or a piece of the same id, take the bundle's.
 *   A replaced piece keeps the placements it had on bases the bundle's has none for.
 * @returns {{library: object, added: Counts, replaced: Counts, kept: Counts, pending: Pending[]}}
 *   `library` is the result, but for the pictures of what was taken from the bundle: those are still named as in the
 *   archive, and `pending` lists them, to be put in place and filled in (`settle`).
 *
 * @typedef {{slots: number, bases: number, pieces: number}} Counts
 * @typedef {{kind: 'base'|'piece', id: string, field: string, name: string}} Pending
 */
export function mergeLibrary(current, incoming, { replace = false } = {}) {
  const library = cleanLibrary(current);
  const from = cleanLibrary(incoming);
  const counts = () => ({ slots: 0, bases: 0, pieces: 0 });
  const result = { library, added: counts(), replaced: counts(), kept: counts(), pending: [] };
  for (const slot of from.slots) {
    if (library.slots.some((s) => s.id === slot.id)) result.kept.slots++;
    else {
      library.slots.push({ ...slot });
      result.added.slots++;
    }
  }
  for (const [id, base] of Object.entries(from.bases)) {
    const here = library.bases[id];
    if (here && !replace) {
      result.kept.bases++;
      continue;
    }
    library.bases[id] = { ...base };
    result[here ? 'replaced' : 'added'].bases++;
    for (const field of BASE_PICTURES) if (base[field]) result.pending.push({ kind: 'base', id, field, name: base[field] });
  }
  for (const [id, piece] of Object.entries(from.pieces)) {
    const here = library.pieces[id];
    if (here && !replace) {
      result.kept.pieces++;
      continue;
    }
    library.pieces[id] = { ...piece, fits: { ...(here?.fits ?? {}), ...piece.fits } };
    result[here ? 'replaced' : 'added'].pieces++;
    for (const field of PIECE_PICTURES) if (piece[field]) result.pending.push({ kind: 'piece', id, field, name: piece[field] });
  }
  return result;
}

/**
 * Fill in the pictures of what was taken from a bundle, once they have been put in place.
 * @param {object} library      Changed in place (`mergeLibrary`'s, or a library the same items were merged into).
 * @param {Pending[]} pending
 * @param {Map<string, string>|Record<string, string>} paths  Where each picture now is, by its name in the archive.
 *   A picture that is not there could not be put in place.
 * @returns {string[]} The names of the bases and pieces that were left out because their picture is missing.
 */
export function settle(library, pending, paths) {
  const where = (name) => (paths instanceof Map ? paths.get(name) : paths[name]) ?? null;
  const dropped = [];
  for (const { kind, id, field, name } of pending) {
    const item = (kind === 'base' ? library.bases : library.pieces)[id];
    if (!item) continue;
    const path = where(name);
    if (path) item[field] = path;
    else if (field === 'src') {
      dropped.push(item.name);
      delete (kind === 'base' ? library.bases : library.pieces)[id];
    } else {
      item[field] = null;
      // Without the picture it came from, or the one it is, there is no part sent behind to speak of; nor, for a base,
      // a cleaning to go back on.
      if (kind === 'piece') item.sent = false;
      else item.edge = null;
    }
  }
  return dropped;
}

/**
 * The file name to keep a bundle's picture under: its own name with a mark of its contents, so the same picture
 * brought in twice is one file, and a different picture of the same name does not take another's place.
 * @param {string} name  The picture's name in the archive.
 * @param {number} crc   The CRC-32 of its contents.
 */
export function storedName(name, crc) {
  const { stem, ext } = splitName(name);
  // A mark from an earlier trip is replaced, not added to.
  const plain = stem.replace(/-[0-9a-f]{8}$/, '') || 'picture';
  return `${plain}-${(crc >>> 0).toString(16).padStart(8, '0')}${ext ? `.${ext}` : ''}`;
}
