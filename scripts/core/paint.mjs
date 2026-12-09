/**
 * Erasing parts of a picture by hand, and bringing them back. No DOM.
 *
 * Only transparency is ever changed. The picture being worked on keeps the colours it started with, and a second
 * array remembers how opaque each pixel was before any erasing: erasing lowers a pixel's alpha towards nothing,
 * bringing back raises it towards that first value, and neither can overshoot, so going over a spot twice changes
 * nothing more.
 */

/**
 * The pixels to work on, from a picture as it first was and as it is now (after earlier erasing): the first one's
 * colours, and the lesser of the two transparencies. Colours are taken from the first picture so that saving an
 * erased picture again and again never passes them through the encoder twice.
 * @param {Uint8ClampedArray} first  RGBA of the picture before any erasing.
 * @param {Uint8ClampedArray|null} now  RGBA of the picture as it is, the same size; null when nothing was erased yet.
 * @returns {{rgba: Uint8ClampedArray, full: Uint8Array}} The working pixels, and each pixel's alpha before erasing.
 */
export function startErasing(first, now = null) {
  const rgba = new Uint8ClampedArray(first);
  const full = new Uint8Array(first.length / 4);
  for (let i = 0, p = 3; i < full.length; i++, p += 4) {
    full[i] = first[p];
    if (now && now[p] < rgba[p]) rgba[p] = now[p];
  }
  return { rgba, full };
}

/**
 * One stroke of the brush: the line from `a` to `b`, `radius` pixels to each side, with a one-pixel soft edge.
 * @param {Uint8ClampedArray} rgba  The picture, changed in place (alpha only).
 * @param {Uint8Array} full         Each pixel's alpha before any erasing (`startErasing`).
 * @param {number} width
 * @param {number} height
 * @param {{x: number, y: number}} a  One end, in pixels of the picture.
 * @param {{x: number, y: number}} b  The other end (the same point for a dab).
 * @param {number} radius
 * @param {boolean} [restore]  Bring back instead of erasing.
 * @returns {{x: number, y: number, width: number, height: number}|null} The box of pixels that changed, or null.
 */
export function brushStroke(rgba, full, width, height, a, b, radius, restore = false) {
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
      if (!cover) continue;
      const i = y * width + x;
      const p = i * 4 + 3;
      const was = rgba[p];
      const to = restore ? Math.max(was, Math.round(full[i] * cover)) : Math.min(was, Math.round(full[i] * (1 - cover)));
      if (to === was) continue;
      rgba[p] = to;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** A copy of a picture's alpha, to go back to (`setAlpha`). */
export function copyAlpha(rgba) {
  const alpha = new Uint8Array(rgba.length / 4);
  for (let i = 0, p = 3; i < alpha.length; i++, p += 4) alpha[i] = rgba[p];
  return alpha;
}

/** Give a picture the alpha of a copy made earlier, or of `full` to bring everything back. */
export function setAlpha(rgba, alpha) {
  for (let i = 0, p = 3; i < alpha.length; i++, p += 4) rgba[p] = alpha[i];
}

/** Whether anything is erased: some pixel is more transparent than it first was. */
export function isErased(rgba, full) {
  for (let i = 0, p = 3; i < full.length; i++, p += 4) if (rgba[p] < full[i]) return true;
  return false;
}
