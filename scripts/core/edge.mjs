/**
 * Cleaning a base figure's edge. A figure cut out of a white background keeps a thin band round it where the edge was
 * blended with the white: it shows as a light outline on any backdrop but white. This takes that band out of the
 * picture itself, and can pull the edge in or soften it. No DOM.
 *
 * A base's **edge** settings (all optional; a base without them is its picture as it came):
 * ```
 * {
 *   halo: 0–24         how far in from the edge the background's colour may have bled, in pixels of the picture
 *   colour: [r, g, b]  the background's colour (white unless the figure was cut from another)
 *   shrink: 0–8        pixels taken off all round the edge
 *   soften: 0–4        pixels over which the edge fades out
 * }
 * ```
 *
 * How the halo comes out: a pixel of the band is taken to be the figure's colour just inside the band, mixed with the
 * background's. How much of the figure is in it becomes how solid it is, and its colour is the figure's part alone
 * (as "remove white matte" does in a paint program). The figure's dark line work, being further from the background's
 * colour than the figure is, stays as solid as it was; light colour inside the band goes faint, which is why the band
 * should be no wider than the halo. Where the figure itself is close to the background's colour (a white shirt cut from
 * white paper) nothing can tell the two apart, and the edge is left as it was.
 */
import { blurPlane, distanceTo, refineEdge } from './finish.mjs';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const stepped = (v, lo, hi, step) => Math.round(clamp(num(v), lo, hi) / step) * step;

export const WHITE = Object.freeze([255, 255, 255]);
export const HALO_MAX = 24;
export const SHRINK_MAX = 8;
export const SOFTEN_MAX = 4;

/** A colour as `#rrggbb`. */
export function hexColour(colour) {
  return `#${(colour ?? WHITE).map((c) => clamp(Math.round(num(c)), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

/** A colour from `#rrggbb` (or `#rgb`) or `[r, g, b]`; null when it is neither. */
export function parseColour(value) {
  if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every((c) => Number.isFinite(Number(c)))) {
    return value.slice(0, 3).map((c) => clamp(Math.round(Number(c)), 0, 255));
  }
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** A complete, valid set of edge settings from whatever was stored; null when they would change nothing. */
export function cleanEdge(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const edge = {
    halo: stepped(raw.halo, 0, HALO_MAX, 1),
    colour: parseColour(raw.colour) ?? [...WHITE],
    shrink: stepped(raw.shrink, 0, SHRINK_MAX, 0.25),
    soften: stepped(raw.soften, 0, SOFTEN_MAX, 0.25)
  };
  return edge.halo || edge.shrink || edge.soften ? edge : null;
}

/** A halo's likely width on a picture this size: a figure cut out by hand or by a tool leaves a band of a few pixels. */
export function defaultHalo(width, height) {
  return clamp(Math.round(Math.max(num(width), num(height)) * 0.0025), 2, HALO_MAX);
}

/** The colour a speck with nothing solid near it is taken to be part of, when the edge gives no better idea: ink. */
const INK = Object.freeze([40, 30, 25]);

/**
 * The part of a picture that has anything in it, with room round it.
 * @returns {{x: number, y: number, width: number, height: number}|null}
 */
function filledBox(rgba, width, height, pad) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, p = y * width * 4 + 3; x < width; x++, p += 4) {
      if (!rgba[p]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const x = Math.max(0, x0 - pad);
  const y = Math.max(0, y0 - pad);
  return { x, y, width: Math.min(width, x1 + pad + 1) - x, height: Math.min(height, y1 + pad + 1) - y };
}

/**
 * Take a background's halo out of the band round a figure, in place.
 * @param {Uint8ClampedArray|Uint8Array} rgba  Straight (not premultiplied) RGBA.
 * @param {number} width
 * @param {number} height
 * @param {{halo?: number, colour?: number[]}} [options]  The band's width in pixels, and the background's colour.
 * @returns {number} How many pixels changed.
 */
export function removeHalo(rgba, width, height, { halo = 0, colour = WHITE } = {}) {
  const band = Math.max(0, num(halo));
  if (!(band > 0)) return 0;
  const box = filledBox(rgba, width, height, 2);
  if (!box) return 0;
  const w = box.width;
  const h = box.height;
  const n = w * h;
  const px = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) px.set(rgba.subarray(((box.y + y) * width + box.x) * 4, ((box.y + y) * width + box.x + w) * 4), y * w * 4);

  // How far each pixel is from the clear outside.
  const clear = new Uint8Array(n);
  for (let i = 0; i < n; i++) clear[i] = px[i * 4 + 3] < 8 ? 1 : 0;
  const depth = distanceTo(clear, w, h).distance;
  // The figure itself: solid, and deeper than the band.
  const inner = new Uint8Array(n);
  for (let i = 0; i < n; i++) inner[i] = depth[i] > band + 0.5 && px[i * 4 + 3] >= 250 ? 1 : 0;
  // Its colours, smoothed over a few pixels (of the figure only), so that each pixel of the band is weighed against
  // the colour of the figure near it and not against one grain of the paint.
  const sums = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    if (!inner[i]) continue;
    sums[0][i] = px[i * 4];
    sums[1][i] = px[i * 4 + 1];
    sums[2][i] = px[i * 4 + 2];
    sums[3][i] = 1;
  }
  for (const plane of sums) blurPlane(plane, w, h, 2);
  const { distance: reach, nearest } = distanceTo(inner, w, h);

  const [W0, W1, W2] = parseColour(colour) ?? WHITE;
  /** How much of each pixel of the band is the figure: 1 where it is all figure. */
  const keep = new Float32Array(n).fill(1);
  const stray = [];
  const mean = [0, 0, 0, 0];
  const weigh = (i, f0, f1, f2) => {
    const v0 = f0 - W0;
    const v1 = f1 - W1;
    const v2 = f2 - W2;
    const vv = v0 * v0 + v1 * v1 + v2 * v2;
    // The figure here is as light as the background: no telling them apart.
    if (vv < 40 * 40) return 1;
    const p = i * 4;
    return clamp(((px[p] - W0) * v0 + (px[p + 1] - W1) * v1 + (px[p + 2] - W2) * v2) / vv, 0, 1);
  };
  for (let i = 0; i < n; i++) {
    if (clear[i] || inner[i] || depth[i] > band + 0.5) continue;
    const q = nearest[i];
    if (q < 0 || reach[i] > band + 3) {
      stray.push(i);
      continue;
    }
    const s = sums[3][q] || 1;
    const f0 = sums[0][q] / s;
    const f1 = sums[1][q] / s;
    const f2 = sums[2][q] / s;
    keep[i] = weigh(i, f0, f1, f2);
    mean[0] += f0;
    mean[1] += f1;
    mean[2] += f2;
    mean[3]++;
  }
  // Specks and slivers with nothing solid near them are weighed against the colour the figure's edge has on the whole.
  const edgeColour = mean[3] ? mean.slice(0, 3).map((v) => v / mean[3]) : INK;
  for (const i of stray) keep[i] = weigh(i, ...edgeColour);

  let changed = 0;
  for (let i = 0; i < n; i++) {
    const t = keep[i];
    if (t >= 1) continue;
    const p = i * 4;
    changed++;
    px[p + 3] = Math.round(px[p + 3] * t);
    if (t > 0.04) {
      // The figure's part of the colour alone.
      px[p] = clamp(Math.round(W0 + (px[p] - W0) / t), 0, 255);
      px[p + 1] = clamp(Math.round(W1 + (px[p + 1] - W1) / t), 0, 255);
      px[p + 2] = clamp(Math.round(W2 + (px[p + 2] - W2) / t), 0, 255);
    }
  }
  for (let y = 0; y < h; y++) rgba.set(px.subarray(y * w * 4, (y + 1) * w * 4), ((box.y + y) * width + box.x) * 4);
  return changed;
}

/**
 * Clean a picture's edge, in place: the halo first, then pulling in and softening.
 * @param {Uint8ClampedArray|Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {object|null} edge  Edge settings (`cleanEdge`).
 * @returns {{changed: number}}  How many pixels the halo's removal changed.
 */
export function cleanPicture(rgba, width, height, edge) {
  const e = cleanEdge(edge);
  if (!e) return { changed: 0 };
  const changed = removeHalo(rgba, width, height, { halo: e.halo, colour: e.colour });
  refineEdge(rgba, width, height, { shrink: e.shrink, soften: e.soften });
  return { changed };
}

/* ---- a piece drawn on a figure ------------------------------------------------------------------------------------ */

/** A pixel this far (0–255, the largest of its channels) from what was under it is surely the piece. */
const SURE = 90;
/** How unlike what was under it the piece must be, for the two to be told apart (as for a halo). */
const TELLABLE = 45;
/** A share of the piece this small is taken for a generator redrawing the figure a little differently. */
const SLACK = 0.08;
/**
 * A pixel this close to what was under it is the figure, however far it is from the piece: the gaps the import window
 * fills in between strands are the figure redrawn (core/template.mjs keeps what differs by more than 40, and by more
 * than 16 beside that).
 */
const LIKE = 24;

/**
 * Take out of a piece what is left in it of the figure it was drawn on, in place. An image generator draws a piece
 * (hair, say) on the figure; what is kept of its picture holds, round the piece's edge and in the gaps between its
 * strands, pixels of the figure's skin, or of the generator's white background. Drawn over the same figure they do not
 * show; over clothing they make a light rim. As the figure under every pixel is known, each pixel near the piece is
 * taken as the piece's own colour (that of the piece close by) mixed with what was under it, and only the piece's part
 * is kept; a pixel all but the same as what was under it goes however far it is from the piece. Where the piece is as
 * dark or as light as what was under it, nothing can tell them apart and the pixel is left as it was; so is everything
 * deep inside the piece.
 * @param {Uint8ClampedArray|Uint8Array} rgba  The piece's picture, straight RGBA.
 * @param {Uint8ClampedArray|Uint8Array} under What was under each of its pixels: the figure laid under the picture, the
 *   same size (transparent where there was no figure).
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @param {number[]} [options.matte]  The colour the generator drew on where there was no figure (white).
 * @param {{gain: number[], bias: number[]}|null} [options.match]  The piece's colour correction (finish.mjs
 *   `measureMatch`), which maps the generator's colours to the figure's: the figure is compared in the generator's.
 * @param {number} [options.reach=6]  How far from the piece's own pixels to look, in pixels of the picture.
 * @returns {number} How many pixels changed.
 */
export function separateFrom(rgba, under, width, height, { matte = WHITE, match = null, reach = 6 } = {}) {
  const n = width * height;
  const [M0, M1, M2] = parseColour(matte) ?? WHITE;
  const gain = match?.gain ?? [1, 1, 1];
  const bias = match?.bias ?? [0, 0, 0];
  // What was under each pixel, as the generator drew it: the figure where there was one, over the matte.
  const back = new Float32Array(n * 3);
  const m = [M0, M1, M2];
  for (let i = 0; i < n; i++) {
    const q = i * 4;
    const a = under[q + 3] / 255;
    for (let c = 0; c < 3; c++) back[i * 3 + c] = ((under[q + c] * a + m[c] * (1 - a)) - bias[c]) / (gain[c] || 1);
  }
  // A generator draws the figure a pixel off here and there: of what was under a pixel and its neighbours, the one
  // most like it.
  const near = new Int32Array(n);
  const like = new Uint8Array(n);
  const sure = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      if (!rgba[p + 3]) continue;
      let best = i;
      let bestD = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          const d = Math.max(Math.abs(rgba[p] - back[j * 3]), Math.abs(rgba[p + 1] - back[j * 3 + 1]), Math.abs(rgba[p + 2] - back[j * 3 + 2]));
          if (d < bestD) {
            bestD = d;
            best = j;
          }
        }
      }
      near[i] = best;
      like[i] = bestD <= LIKE ? 1 : 0;
      sure[i] = rgba[p + 3] >= 250 && bestD > SURE ? 1 : 0;
    }
  }
  // The piece's own colour near each pixel: that of its sure pixels, smoothed.
  const sums = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    if (!sure[i]) continue;
    for (let c = 0; c < 3; c++) sums[c][i] = rgba[i * 4 + c];
    sums[3][i] = 1;
  }
  for (const plane of sums) blurPlane(plane, width, height, 1.5);
  const { distance, nearest } = distanceTo(sure, width, height);

  let changed = 0;
  const limit = Math.max(1.5, reach);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (!rgba[p + 3] || nearest[i] < 0 || (distance[i] > limit && !like[i])) continue;
    const k = nearest[i];
    const s = sums[3][k] || 1;
    const b = near[i] * 3;
    const v0 = sums[0][k] / s - back[b];
    const v1 = sums[1][k] / s - back[b + 1];
    const v2 = sums[2][k] / s - back[b + 2];
    const vv = v0 * v0 + v1 * v1 + v2 * v2;
    if (vv < TELLABLE * TELLABLE * 3) continue;
    const u0 = rgba[p] - back[b];
    const u1 = rgba[p + 1] - back[b + 1];
    const u2 = rgba[p + 2] - back[b + 2];
    const t = clamp(((u0 * v0 + u1 * v1 + u2 * v2) / vv - SLACK) / (1 - SLACK), 0, 1);
    if (t >= 1) continue;
    changed++;
    rgba[p + 3] = Math.round(rgba[p + 3] * t);
    if (t > 0.04) {
      // The piece's part of the colour alone.
      rgba[p] = clamp(Math.round(back[b] + u0 / t), 0, 255);
      rgba[p + 1] = clamp(Math.round(back[b + 1] + u1 / t), 0, 255);
      rgba[p + 2] = clamp(Math.round(back[b + 2] + u2 / t), 0, 255);
    }
  }
  return changed;
}
