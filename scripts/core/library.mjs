/**
 * The wardrobe's data: bases, slots and pieces (the world's library), and a character's look. No DOM, no Foundry.
 *
 * ```
 * library = {
 *   version: 1,
 *   slots:  [{ id, name, z, multiple }],                 // z: drawing order; the base is 0, below 0 is behind it
 *   bases:  { [id]: { id, name, src, original, edge, width, height, bounds, token } },
 *   pieces: { [id]: { id, name, slot, src, original, behind, sent, width, height, origin, drawnOn, finish, fits: { [baseId]: fit } } }
 * }
 * look = { base, wear: [pieceId…], tokenMode: 'frame'|'figure', tokenFrame: frame|null }
 * ```
 * `bounds` is the figure's box on the base canvas and `token` the base's usual token frame, both as fractions of the
 * canvas (see fit.mjs). A base's `original` is the picture it had before its edge was cleaned (null when it wasn't),
 * and `edge` how it was (core/edge.mjs). A piece's `behind` is an optional second image drawn under the base with the same fit (the
 * back of a cloak, hair that falls behind the shoulders). Its `origin` names the sheet it was cut from: pieces of one
 * sheet are drawn at one scale, which gives the next of them a good starting fit. Its `original` is the picture it had
 * before parts of it were erased or sent behind the body by hand (null when nothing was): what can be brought back.
 * `sent` says its `behind` image is such a part of that first picture, not an image of its own. `drawnOn` names the
 * base an image generator drew it on, when one did: its first picture then shows that base's figure too, as the
 * generator drew it. `finish` is how its edge, colours and shadow are worked when it is drawn (core/finish.mjs; null:
 * as it is), on every base.
 */
import { cleanEdge } from './edge.mjs';
import { cleanFinish, finishKey } from './finish.mjs';
import { cleanFit, cleanFrame, defaultFit, defaultTokenFrame, fitLike, proportionalHeight, sameCanvas } from './fit.mjs';

export const LIBRARY_VERSION = 1;

/**
 * How looks are drawn: part of every look's hash, so that pictures made the old way are made again. 2: drawn larger
 * and shrunk smoothly, with pieces' finishes (0.5.0).
 */
const RENDERING = 2;

/** How far below everything else a piece's `behind` image is drawn. */
const BEHIND_Z = -1000;

/** The slots a new world starts with. Names are replaced by localised ones when the library is first made. */
export const DEFAULT_SLOTS = Object.freeze([
  { id: 'back', name: 'Behind the body', z: -10, multiple: true },
  { id: 'clothing', name: 'Clothing', z: 20, multiple: false },
  { id: 'hair', name: 'Hair', z: 40, multiple: false },
  { id: 'accessory', name: 'Accessories', z: 60, multiple: true }
]);

export function emptyLibrary(slots = DEFAULT_SLOTS) {
  return { version: LIBRARY_VERSION, slots: slots.map((s) => ({ ...s })), bases: {}, pieces: {} };
}

/** A lower-case, file-safe name: letters, digits and dashes. */
export function slugify(text, fallback = 'item') {
  const slug = String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || fallback;
}

/** An id that isn't in `taken` yet: the slug, or the slug with a number. */
export function uniqueId(name, taken, fallback = 'item') {
  const has = (id) => (taken instanceof Set ? taken.has(id) : Object.hasOwn(taken, id));
  const slug = slugify(name, fallback);
  if (!has(slug)) return slug;
  for (let n = 2; ; n++) if (!has(`${slug}-${n}`)) return `${slug}-${n}`;
}

const size = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);

/** A complete, valid library from whatever was stored (a missing or damaged setting gives an empty one). */
export function cleanLibrary(raw) {
  const lib = emptyLibrary([]);
  const seen = new Set();
  for (const s of Array.isArray(raw?.slots) ? raw.slots : []) {
    if (!s || typeof s.id !== 'string' || !s.id || seen.has(s.id)) continue;
    seen.add(s.id);
    lib.slots.push({ id: s.id, name: String(s.name ?? s.id), z: Number.isFinite(Number(s.z)) ? Number(s.z) : 10, multiple: Boolean(s.multiple) });
  }
  if (!lib.slots.length) lib.slots = DEFAULT_SLOTS.map((s) => ({ ...s }));
  for (const [id, b] of Object.entries(raw?.bases ?? {})) {
    if (!b || typeof b.src !== 'string' || !b.src) continue;
    const original = typeof b.original === 'string' && b.original && b.original !== b.src ? b.original : null;
    const base = {
      id,
      name: String(b.name ?? id),
      src: b.src,
      original,
      // How the edge of its picture was cleaned (core/edge.mjs): only while the picture it was cleaned from is kept.
      edge: original ? cleanEdge(b.edge) : null,
      width: size(b.width),
      height: size(b.height),
      bounds: cleanFrame(b.bounds),
      token: null
    };
    base.token = cleanFrame(b.token) ?? (base.width && base.height ? defaultTokenFrame(base.bounds, base) : null);
    lib.bases[id] = base;
  }
  for (const [id, p] of Object.entries(raw?.pieces ?? {})) {
    if (!p || typeof p.src !== 'string' || !p.src) continue;
    const fits = {};
    for (const [baseId, fit] of Object.entries(p.fits ?? {})) if (fit) fits[baseId] = cleanFit(fit);
    const original = typeof p.original === 'string' && p.original && p.original !== p.src ? p.original : null;
    const behind = typeof p.behind === 'string' && p.behind ? p.behind : null;
    lib.pieces[id] = {
      id,
      name: String(p.name ?? id),
      slot: lib.slots.some((s) => s.id === p.slot) ? p.slot : lib.slots[0].id,
      src: p.src,
      original,
      behind,
      sent: Boolean(p.sent) && Boolean(original) && Boolean(behind),
      width: size(p.width),
      height: size(p.height),
      origin: typeof p.origin === 'string' && p.origin ? p.origin : null,
      drawnOn: typeof p.drawnOn === 'string' && p.drawnOn ? p.drawnOn : null,
      finish: cleanFinish(p.finish),
      fits
    };
  }
  return lib;
}

/** A valid look from whatever was stored on a character; null when there is none. */
export function cleanLook(raw) {
  if (!raw || typeof raw.base !== 'string' || !raw.base) return null;
  return {
    base: raw.base,
    wear: Array.isArray(raw.wear) ? [...new Set(raw.wear.filter((id) => typeof id === 'string' && id))] : [],
    tokenMode: raw.tokenMode === 'figure' ? 'figure' : 'frame',
    tokenFrame: cleanFrame(raw.tokenFrame)
  };
}

/** The slot of a piece, or undefined. */
export function slotOf(library, pieceId) {
  const piece = library.pieces[pieceId];
  return piece ? library.slots.find((s) => s.id === piece.slot) : undefined;
}

/** Drop what the library no longer has, and keep one piece (the last put on) in a slot that takes only one. */
export function tidyWear(library, wear) {
  const out = [];
  for (const id of wear ?? []) {
    const slot = slotOf(library, id);
    if (!slot || out.includes(id)) continue;
    if (!slot.multiple) {
      for (let i = out.length - 1; i >= 0; i--) if (library.pieces[out[i]].slot === slot.id) out.splice(i, 1);
    }
    out.push(id);
  }
  return out;
}

/**
 * Put a piece on or take it off: a slot that takes one piece swaps, one that takes several toggles.
 * @returns {string[]} The new list of worn pieces.
 */
export function toggleWear(library, wear, pieceId) {
  const current = tidyWear(library, wear);
  if (current.includes(pieceId)) return current.filter((id) => id !== pieceId);
  return tidyWear(library, [...current, pieceId]);
}

/** Whether a piece has been placed on a base (or needs no placing: it was drawn on the base's canvas). */
export function isFitted(piece, base) {
  return Boolean(piece.fits?.[base.id]) || sameCanvas(piece, base);
}

/** A piece's fit on a base: the one saved, or where it goes by default. */
export function fitOn(piece, base) {
  return piece.fits?.[base.id] ? cleanFit(piece.fits[base.id]) : defaultFit(piece, base);
}

/**
 * Where to start placing a piece on a base: where it already is; over the canvas when it was drawn on it; at the
 * scale of a placed piece from the same sheet; in the place of another piece of its slot; or as large as fits.
 */
export function startingFit(library, piece, base) {
  if (piece.fits?.[base.id]) return cleanFit(piece.fits[base.id]);
  if (sameCanvas(piece, base) || !piece.width || !piece.height) return defaultFit(piece, base);
  const placed = Object.values(library.pieces).filter((p) => p.id !== piece.id && p.fits?.[base.id] && p.width && p.height && !sameCanvas(p, base));
  const sibling = placed.find((p) => piece.origin && p.origin === piece.origin && p.slot === piece.slot)
    ?? placed.find((p) => piece.origin && p.origin === piece.origin);
  if (sibling) return fitLike(piece, sibling, sibling.fits[base.id], base);
  const neighbour = placed.find((p) => p.slot === piece.slot);
  if (neighbour) {
    const f = cleanFit(neighbour.fits[base.id]);
    return { x: f.x, y: f.y, w: f.w, h: proportionalHeight(f.w, piece, base), rot: f.rot, flip: f.flip };
  }
  return defaultFit(piece, base);
}

/**
 * The images that make up a look, in drawing order (first is furthest back).
 * @returns {Layer[]|null} Null when the look's base isn't in the library.
 *
 * @typedef {object} Layer
 * @property {'base'|'piece'|'behind'} kind
 * @property {string} id      The base's or piece's id.
 * @property {string} src
 * @property {number} width   The image's size in pixels (0 when not recorded).
 * @property {number} height
 * @property {number} z
 * @property {object} fit
 * @property {object|null} finish  The piece's finish (core/finish.mjs); null for the base.
 * @property {{src: string, fit: object, width: number, height: number}} [under]  For a piece whose finish takes out
 *   the figure an image generator drew it on: that base's picture as the generator had it, and where the piece sits on
 *   it.
 */
export function lookLayers(library, look) {
  const base = library.bases[look?.base];
  if (!base) return null;
  const layers = [{ kind: 'base', id: base.id, src: base.src, width: base.width, height: base.height, z: 0, fit: cleanFit(null), finish: null, order: -1 }];
  tidyWear(library, look.wear).forEach((id, order) => {
    const piece = library.pieces[id];
    const slot = slotOf(library, id);
    const fit = fitOn(piece, base);
    const finish = cleanFinish(piece.finish);
    const under = finish?.separate ? drawnUnder(library, piece) : null;
    const extra = under ? { under } : {};
    layers.push({ kind: 'piece', id, src: piece.src, width: piece.width, height: piece.height, z: slot.z, fit, finish, order, ...extra });
    if (piece.behind) layers.push({ kind: 'behind', id, src: piece.behind, width: piece.width, height: piece.height, z: BEHIND_Z + slot.z, fit, finish, order, ...extra });
  });
  layers.sort((a, b) => a.z - b.z || a.order - b.order);
  return layers.map(({ order, ...layer }) => layer);
}

/**
 * The figure an image generator drew a piece on, laid under it: the base's picture as it was before its edge was
 * cleaned (what the generator was given), and the piece's place on it. Null for a piece no generator drew, or one whose
 * base is gone.
 */
export function drawnUnder(library, piece) {
  const base = library.bases[piece?.drawnOn];
  const fit = piece?.fits?.[piece.drawnOn];
  if (!base || !fit) return null;
  return { src: base.original ?? base.src, fit: cleanFit(fit), width: base.width, height: base.height };
}

/** The frame a look's token shows: the look's own, else the base's. Null when the token shows the whole figure. */
export function tokenFrameOf(library, look) {
  if (look.tokenMode === 'figure') return null;
  const base = library.bases[look.base];
  return cleanFrame(look.tokenFrame) ?? base?.token ?? (base ? defaultTokenFrame(base.bounds, base) : null);
}

/** A short, stable hash of a string (cyrb53), in base 36. */
export function hashString(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const round = (v) => Math.round(v * 1e5) / 1e5;

/**
 * Everything a look's pictures depend on, hashed: the same hash means the pictures already made are still right.
 * @param {object} library
 * @param {object} look
 * @param {object} output  The picture settings (sizes, quality): anything that changes the files.
 * @returns {string|null} Null when the look can't be drawn (its base is gone).
 */
export function lookHash(library, look, output = {}) {
  const layers = lookLayers(library, look);
  if (!layers) return null;
  const frame = tokenFrameOf(library, look);
  const base = library.bases[look.base];
  return hashString(JSON.stringify({
    v: LIBRARY_VERSION,
    r: RENDERING,
    size: [base.width, base.height],
    layers: layers.map((l) => [l.src, l.z, round(l.fit.x), round(l.fit.y), round(l.fit.w), round(l.fit.h), round(l.fit.rot), l.fit.flip ? 1 : 0,
      // The part of a piece behind the body casts no shadow: only its picture counts.
      finishKey(l.finish, { picture: l.kind === 'behind' }),
      ...(l.under ? [l.under.src, round(l.under.fit.x), round(l.under.fit.y), round(l.under.fit.w), round(l.under.fit.h), round(l.under.fit.rot), l.under.fit.flip ? 1 : 0] : [])]),
    token: frame ? [round(frame.x), round(frame.y), round(frame.w), round(frame.h)] : look.tokenMode,
    output
  }));
}

/** Which pieces of a library a base can wear without placing: listed per slot, with whether each is fitted. */
export function wardrobe(library, baseId) {
  const base = library.bases[baseId];
  return library.slots.map((slot) => ({
    slot,
    pieces: Object.values(library.pieces).filter((p) => p.slot === slot.id)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .map((piece) => ({ piece, fitted: base ? isFitted(piece, base) : false }))
  }));
}
