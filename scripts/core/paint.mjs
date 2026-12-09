/**
 * Working on a piece's picture by hand: erasing parts of it, sending parts of it behind the body, and bringing
 * either back. No DOM.
 *
 * Only transparency is ever changed. Each pixel of the first picture is shared out between two pictures of the same
 * colours: the one drawn in **front** of the body, and the one drawn **behind** it. What is in neither is erased. The
 * two shares never add up to more than the pixel's alpha in the first picture, so nothing can be made more opaque
 * than it was, and every tool is safe to go over a spot with twice: the second pass changes nothing.
 *
 * @typedef {object} Work
 * @property {number} width
 * @property {number} height
 * @property {Uint8ClampedArray} front   RGBA: the first picture's colours; the alpha is what is drawn in front.
 * @property {Uint8ClampedArray} behind  RGBA: the same colours; the alpha is what is drawn behind the body.
 * @property {Uint8Array} full           Each pixel's alpha in the first picture.
 *
 * @typedef {'erase'|'behind'|'restore'} Action  Erase; send behind the body; bring back to the front.
 * @typedef {{x: number, y: number, width: number, height: number}} Box  In pixels of the picture.
 */

export const ACTIONS = Object.freeze(['erase', 'behind', 'restore']);

/**
 * The pixels to work on, from a picture as it first was and (after earlier work) as its two halves are now. Colours
 * are always the first picture's, so saving the work again and again never passes them through the encoder twice,
 * and what was erased can be brought back with the colour it had.
 * @param {Uint8ClampedArray} first  RGBA of the picture before any work.
 * @param {number} width
 * @param {number} height
 * @param {object} [now]
 * @param {Uint8ClampedArray|null} [now.front]   RGBA of the picture drawn in front as it is, the same size.
 * @param {Uint8ClampedArray|null} [now.behind]  RGBA of the part that was sent behind the body, the same size.
 * @returns {Work}
 */
export function startWork(first, width, height, { front = null, behind = null } = {}) {
  const work = { width, height, front: new Uint8ClampedArray(first), behind: new Uint8ClampedArray(first), full: new Uint8Array(width * height) };
  for (let i = 0, p = 3; i < work.full.length; i++, p += 4) {
    const f = first[p];
    const a = front ? Math.min(f, front[p]) : f;
    work.full[i] = f;
    work.front[p] = a;
    work.behind[p] = behind ? Math.min(f - a, behind[p]) : 0;
  }
  return work;
}

/** Do one thing to one pixel, as far as `cover` (0–1) says. Returns whether anything changed. */
function apply(work, i, cover, action) {
  const f = work.full[i];
  if (!f) return false;
  const p = i * 4 + 3;
  const a = work.front[p];
  const b = work.behind[p];
  let na = a;
  let nb = b;
  if (action === 'restore') {
    // To the front, whether it was erased or behind.
    na = Math.max(a, Math.round(f * cover));
    nb = Math.min(b, f - na);
  } else if (action === 'behind') {
    // What is there goes behind; what was erased stays erased.
    const t = a + b;
    nb = Math.max(b, Math.round(t * cover));
    na = t - nb;
  } else {
    const t = a + b;
    const keep = Math.min(t, Math.round(f * (1 - cover)));
    if (keep < t) {
      na = Math.round((a * keep) / t);
      nb = keep - na;
    }
  }
  if (na === a && nb === b) return false;
  work.front[p] = na;
  work.behind[p] = nb;
  return true;
}

/**
 * One stroke of the brush: the line from `a` to `b`, `radius` pixels to each side, with a one-pixel soft edge.
 * @param {Work} work  Changed in place (alpha only).
 * @param {{x: number, y: number}} a  One end, in pixels of the picture.
 * @param {{x: number, y: number}} b  The other end (the same point for a dab).
 * @param {number} radius
 * @param {Action} [action]
 * @returns {Box|null} The box of pixels that changed, or null.
 */
export function brushStroke(work, a, b, radius, action = 'erase') {
  const { width, height } = work;
  const r = Math.max(0.5, radius);
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - r - 1));
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - r - 1));
  const x1 = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + r + 1));
  const y1 = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + r + 1));
  if (x1 < x0 || y1 < y0) return null;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y <= y1; y++) {
    const cy = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const cx = x + 0.5;
      // Distance from the pixel's centre to the stroke's line.
      const t = len2 ? Math.max(0, Math.min(1, ((cx - a.x) * vx + (cy - a.y) * vy) / len2)) : 0;
      const dx = cx - (a.x + t * vx);
      const dy = cy - (a.y + t * vy);
      const cover = Math.max(0, Math.min(1, r + 0.5 - Math.sqrt(dx * dx + dy * dy)));
      if (!cover || !apply(work, y * width + x, cover, action)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * A whole patch of one colour at a click: everything of about the colour under `seed` that can be reached from it
 * through the picture (a neck drawn inside a collar, a cloak's lining). The patch's rim, where its colour runs into
 * the next, is taken in part, so no fringe of it is left.
 * @param {Work} work  Changed in place (alpha only).
 * @param {{x: number, y: number}} seed  In pixels of the picture.
 * @param {number} [tolerance]  How far (0–255, per channel) a pixel's colour may be from the one clicked on.
 * @param {Action} [action]
 * @returns {Box|null} The box of pixels that changed; null when nothing did (a click off the picture, too).
 */
export function fillPatch(work, seed, tolerance = 28, action = 'erase') {
  const { width, height, front, full } = work;
  const sx = Math.floor(seed.x);
  const sy = Math.floor(seed.y);
  if (!(sx >= 0 && sy >= 0 && sx < width && sy < height)) return null;
  const start = sy * width + sx;
  if (!full[start]) return null;
  const n = width * height;
  const tol = Math.max(0, tolerance);

  // The colour clicked on: the solid pixels within a pixel of the click, averaged (one pixel alone is noisy).
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = Math.max(0, sy - 1); y <= Math.min(height - 1, sy + 1); y++) {
    for (let x = Math.max(0, sx - 1); x <= Math.min(width - 1, sx + 1); x++) {
      const i = y * width + x;
      if (full[i] < 128 && i !== start) continue;
      r += front[i * 4];
      g += front[i * 4 + 1];
      b += front[i * 4 + 2];
      count++;
    }
  }
  r /= count;
  g /= count;
  b /= count;
  const far = (i) => {
    const p = i * 4;
    return Math.max(Math.abs(front[p] - r), Math.abs(front[p + 1] - g), Math.abs(front[p + 2] - b));
  };

  // Flood from the click through pixels of that colour. `cover` is how much of each pixel is taken, 0–255.
  const cover = new Uint8Array(n);
  const queue = new Int32Array(n);
  let tail = 0;
  const take = (i) => {
    if (cover[i] || !full[i] || far(i) > tol) return;
    cover[i] = 255;
    queue[tail++] = i;
  };
  cover[start] = 255;
  queue[tail++] = start;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % width;
    if (x > 0) take(i - 1);
    if (x < width - 1) take(i + 1);
    if (i >= width) take(i - width);
    if (i < n - width) take(i + width);
  }

  // The rim: pixels beside the patch whose colour is part-way to it are a blend of the patch and what lies beyond.
  const patch = tail;
  if (tol > 0) {
    for (let k = 0; k < patch; k++) {
      const i = queue[k];
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (cover[j] || !full[j]) continue;
          const d = far(j);
          if (d >= tol * 2) continue;
          // Brought back, the rim comes back whole: both of the colours blended in it are there again.
          cover[j] = action === 'restore' ? 255 : Math.max(1, Math.round((255 * (tol * 2 - d)) / tol));
          queue[tail++] = j;
        }
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let k = 0; k < tail; k++) {
    const i = queue[k];
    if (!apply(work, i, cover[i] / 255, action)) continue;
    const x = i % width;
    const y = (i - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** Everything back in front, as the picture first was. */
export function bringAllBack(work) {
  for (let i = 0, p = 3; i < work.full.length; i++, p += 4) {
    work.front[p] = work.full[i];
    work.behind[p] = 0;
  }
}

/** What has been done to the picture: whether any of it is not in front any more, and whether any is behind. */
export function workState(work) {
  let changed = false;
  let behind = false;
  for (let i = 0, p = 3; i < work.full.length; i++, p += 4) {
    if (work.front[p] !== work.full[i]) changed = true;
    if (work.behind[p]) behind = true;
    if (changed && behind) break;
  }
  return { changed, behind };
}

/** The box around two boxes (either may be null). */
export function joinBoxes(a, b) {
  if (!a || !b) return a ?? b ?? null;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/**
 * A copy of the work's transparency (all of it, or one box of it) to go back to with `putSnapshot`.
 * @returns {Box & {front: Uint8Array, behind: Uint8Array}}
 */
export function snapshot(work, box = null) {
  const b = box ?? { x: 0, y: 0, width: work.width, height: work.height };
  const snap = { x: b.x, y: b.y, width: b.width, height: b.height, front: new Uint8Array(b.width * b.height), behind: new Uint8Array(b.width * b.height) };
  for (let y = 0, k = 0; y < b.height; y++) {
    let p = ((b.y + y) * work.width + b.x) * 4 + 3;
    for (let x = 0; x < b.width; x++, k++, p += 4) {
      snap.front[k] = work.front[p];
      snap.behind[k] = work.behind[p];
    }
  }
  return snap;
}

/** The part of a snapshot inside `box` (which lies within it): all that need be kept to undo a change that small. */
export function cropSnapshot(snap, box) {
  const out = { x: box.x, y: box.y, width: box.width, height: box.height, front: new Uint8Array(box.width * box.height), behind: new Uint8Array(box.width * box.height) };
  for (let y = 0; y < box.height; y++) {
    const from = (box.y - snap.y + y) * snap.width + (box.x - snap.x);
    out.front.set(snap.front.subarray(from, from + box.width), y * box.width);
    out.behind.set(snap.behind.subarray(from, from + box.width), y * box.width);
  }
  return out;
}

/** Give the work back the transparency a snapshot holds. */
export function putSnapshot(work, snap) {
  for (let y = 0, k = 0; y < snap.height; y++) {
    let p = ((snap.y + y) * work.width + snap.x) * 4 + 3;
    for (let x = 0; x < snap.width; x++, k++, p += 4) {
      work.front[p] = snap.front[k];
      work.behind[p] = snap.behind[k];
    }
  }
}

/** Whether the work is as it was when a snapshot of all of it was taken. */
export function sameAsSnapshot(work, snap) {
  for (let k = 0, p = 3; k < snap.front.length; k++, p += 4) {
    if (work.front[p] !== snap.front[k] || work.behind[p] !== snap.behind[k]) return false;
  }
  return true;
}

/**
 * A picture of what is no longer in front, to show over the work so it can be found again: what was erased in one
 * tint, what was sent behind the body in another.
 * @param {Work} work
 * @param {Uint8ClampedArray} out  RGBA of the picture's size, written in place.
 * @param {Box|null} [box]         The part to write; all of it when omitted.
 * @param {object} [tints]
 * @param {[number, number, number]} [tints.erased]
 * @param {[number, number, number]} [tints.behind]
 * @param {number} [tints.strength]  How opaque the ghost is, 0–1.
 */
export function ghostInto(work, out, box = null, { erased = [255, 70, 70], behind = [70, 140, 255], strength = 0.6 } = {}) {
  const b = box ?? { x: 0, y: 0, width: work.width, height: work.height };
  for (let y = b.y; y < b.y + b.height; y++) {
    let i = y * work.width + b.x;
    for (let x = 0; x < b.width; x++, i++) {
      const p = i * 4;
      const back = work.behind[p + 3];
      const gone = work.full[i] - work.front[p + 3] - back;
      const total = gone + back;
      if (total <= 0) {
        out[p + 3] = 0;
        continue;
      }
      // Half the picture's own colour, half the tint.
      for (let c = 0; c < 3; c++) out[p + c] = (work.front[p + c] + (gone * erased[c] + back * behind[c]) / total) / 2;
      out[p + 3] = Math.round(total * strength);
    }
  }
}
