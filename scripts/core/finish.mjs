/**
 * Finishing a piece so that it sits in the picture instead of on it: its edge, its colours, and the shadow it casts on
 * what is under it. Also the shrinking that turns a large drawing into a small, smooth picture. No DOM.
 *
 * A piece's **finish** (all optional; a piece without one is drawn as it is):
 * ```
 * {
 *   shadow: 0–1        how dark a shadow it casts on what is under it (0: none)
 *   spread: 0–1        how far that shadow reaches (see `shadowPlan`)
 *   shrink: 0–4        pixels of its picture taken off all round its edge
 *   soften: 0–4        pixels over which its edge fades out
 *   rim: 0–3           pixels of its edge given the colour just inside them: the halo of a background it was cut from
 *   brightness, contrast, saturation, warmth: -100–100     hue: -180–180 (degrees)
 *   match: null | {gain: [r, g, b], bias: [r, g, b]}       a measured correction (`measureMatch`), applied first
 *   separate: true     for a piece an image generator drew on a base: take out what is left in its picture of the
 *                      figure it was drawn on (core/edge.mjs `separateFrom`; done when the piece is drawn, with that
 *                      base laid under it)
 * }
 * ```
 * Edge sizes are in pixels of the piece's own picture, where a halo is; the shadow's reach is a share of the base's
 * height, so it looks the same whatever size the picture is drawn at.
 */

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
/** A number rounded to a step, within bounds. */
const stepped = (v, lo, hi, step) => Math.round(clamp(num(v), lo, hi) / step) * step;

export const COLOURS = Object.freeze(['brightness', 'contrast', 'saturation', 'warmth', 'hue']);

/** A complete, valid finish from whatever was stored; null when it would change nothing. */
export function cleanFinish(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const finish = {
    shadow: stepped(raw.shadow, 0, 1, 0.01),
    spread: stepped(num(raw.spread, 0.5), 0, 1, 0.01),
    shrink: stepped(raw.shrink, 0, 4, 0.25),
    soften: stepped(raw.soften, 0, 4, 0.25),
    rim: stepped(raw.rim, 0, 3, 1),
    brightness: stepped(raw.brightness, -100, 100, 1),
    contrast: stepped(raw.contrast, -100, 100, 1),
    saturation: stepped(raw.saturation, -100, 100, 1),
    warmth: stepped(raw.warmth, -100, 100, 1),
    hue: stepped(raw.hue, -180, 180, 1),
    match: cleanMatch(raw.match),
    separate: Boolean(raw.separate)
  };
  return finishKey(finish) ? finish : null;
}

function cleanMatch(raw) {
  const three = (list, lo, hi, fallback) => (Array.isArray(list) && list.length === 3
    ? list.map((v) => Math.round(clamp(num(v, fallback), lo, hi) * 1000) / 1000) : null);
  const gain = three(raw?.gain, 0.5, 2, 1);
  const bias = three(raw?.bias, -80, 80, 0);
  if (!gain || !bias) return null;
  return gain.every((g) => g === 1) && bias.every((b) => b === 0) ? null : { gain, bias };
}

/** The finish with every setting filled in: for a window's sliders. */
export function fullFinish(raw) {
  return cleanFinish(raw) ?? {
    shadow: 0, spread: 0.5, shrink: 0, soften: 0, rim: 0, brightness: 0, contrast: 0, saturation: 0, warmth: 0, hue: 0, match: null,
    separate: false
  };
}

/** Whether a finish changes the piece's own picture (its edge or colours), as against only casting a shadow. */
export function changesPicture(finish) {
  const f = cleanFinish(finish);
  return Boolean(f && (f.shrink || f.soften || f.rim || f.match || f.separate || COLOURS.some((k) => f[k])));
}

/**
 * What of a finish changes the pictures, as a short string ('' when nothing does): for hashing a look, and for
 * telling whether a piece's finished picture can be reused. The shadow is left out with `picture: true`.
 */
export function finishKey(finish, { picture = false } = {}) {
  if (!finish) return '';
  const parts = [];
  if (!picture && finish.shadow > 0) parts.push(`s${finish.shadow},${finish.spread}`);
  for (const k of ['shrink', 'soften', 'rim', ...COLOURS]) if (finish[k]) parts.push(`${k[0]}${k[1]}${finish[k]}`);
  if (finish.match) parts.push(`m${finish.match.gain},${finish.match.bias}`);
  if (finish.separate) parts.push('sep');
  return parts.join(';');
}

/* ---- colour ------------------------------------------------------------------------------------------------------ */

/** The affine colour transform that does nothing: rows of `[r, g, b, offset]`, on values 0–255. */
const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

/** `a` after `b`: the transform that does `b`, then `a`. */
function after(a, b) {
  const out = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c];
    out[r * 4 + 3] = a[r * 4] * b[3] + a[r * 4 + 1] * b[7] + a[r * 4 + 2] * b[11] + a[r * 4 + 3];
  }
  return out;
}

/**
 * The colour transform a finish makes: its measured match first, then hue, saturation, warmth, brightness and
 * contrast. Hue and saturation are the CSS filter functions' (Filter Effects, `hue-rotate` and `saturate`).
 * @returns {number[]} Rows of `[r, g, b, offset]`, on values 0–255.
 */
export function colourMatrix(finish) {
  const f = finish ?? {};
  let m = [...IDENTITY];
  if (f.match) {
    const { gain, bias } = f.match;
    m = [gain[0], 0, 0, bias[0], 0, gain[1], 0, bias[1], 0, 0, gain[2], bias[2]];
  }
  if (f.hue) {
    const a = (f.hue * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    m = after([
      0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928, 0,
      0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283, 0,
      0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072, 0
    ], m);
  }
  if (f.saturation) {
    const s = 1 + f.saturation / 100;
    m = after([
      0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0,
      0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0,
      0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0
    ], m);
  }
  if (f.warmth) {
    const t = f.warmth / 100;
    m = after([1 + 0.12 * t, 0, 0, 0, 0, 1 + 0.02 * t, 0, 0, 0, 0, 1 - 0.12 * t, 0], m);
  }
  if (f.brightness) {
    // A multiple, not an addition: line work stays black.
    const k = 2 ** (f.brightness / 100);
    m = after([k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0], m);
  }
  if (f.contrast) {
    const k = 2 ** (f.contrast / 100);
    const o = 128 * (1 - k);
    m = after([k, 0, 0, o, 0, k, 0, o, 0, 0, k, o], m);
  }
  return m;
}

/** Whether a colour transform does nothing. */
export function isIdentity(m) {
  return m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-6);
}

/** Apply a colour transform to RGBA pixels, in place. Alpha is left as it is. */
export function applyColour(rgba, m) {
  if (isIdentity(m)) return rgba;
  for (let p = 0; p < rgba.length; p += 4) {
    if (!rgba[p + 3]) continue;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    rgba[p] = m[0] * r + m[1] * g + m[2] * b + m[3];
    rgba[p + 1] = m[4] * r + m[5] * g + m[6] * b + m[7];
    rgba[p + 2] = m[8] * r + m[9] * g + m[10] * b + m[11];
  }
  return rgba;
}

/**
 * The correction that brings one rendering of a figure's colours to another's: per channel, `target ≈ gain·source +
 * bias`, fitted by least squares, then again without the fifth of the pixels that fit worst (where the two drawings
 * differ in what they show, not in colour).
 * @param {Uint8Array|number[]} source  RGB triples (or RGBA, with `stride: 4`): the figure as an image model drew it.
 * @param {Uint8Array|number[]} target  The same pixels of the real base.
 * @param {{stride?: number}} [options]
 * @returns {{gain: number[], bias: number[], samples: number, before: number, after: number}|null}  `before` and
 *   `after`: the mean difference (0–255) without and with the correction. Null with too few pixels to go by.
 */
export function measureMatch(source, target, { stride = 3 } = {}) {
  const n = Math.floor(Math.min(source.length, target.length) / stride);
  if (n < 200) return null;
  const gain = [1, 1, 1];
  const bias = [0, 0, 0];
  const fit = (c, keep) => {
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (keep && !keep[i]) continue;
      const x = source[i * stride + c];
      const y = target[i * stride + c];
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      k++;
    }
    const varX = sxx - (sx * sx) / k;
    // A channel with no spread to go by (a flat colour) can only be shifted.
    const g = varX > k * 4 ? clamp((sxy - (sx * sy) / k) / varX, 0.5, 2) : 1;
    gain[c] = g;
    bias[c] = clamp((sy - g * sx) / k, -80, 80);
  };
  const error = (useFit) => {
    const e = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let c = 0; c < 3; c++) {
        const x = source[i * stride + c];
        sum += Math.abs((useFit ? gain[c] * x + bias[c] : x) - target[i * stride + c]);
      }
      e[i] = sum / 3;
    }
    return e;
  };
  for (let c = 0; c < 3; c++) fit(c, null);
  const first = error(true);
  const cut = Float32Array.from(first).sort()[Math.floor(n * 0.8)];
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) keep[i] = first[i] <= cut ? 1 : 0;
  for (let c = 0; c < 3; c++) fit(c, keep);
  const mean = (e) => e.reduce((s, v) => s + v, 0) / n;
  return {
    gain: gain.map((g) => Math.round(g * 1000) / 1000),
    bias: bias.map((b) => Math.round(b * 1000) / 1000),
    samples: n,
    before: mean(error(false)),
    after: mean(error(true))
  };
}

/**
 * The pixels to measure an image model's colours by: where its picture of a piece shows the figure (solid in its
 * first picture, clear in the piece as it is now) and the real base is solid too, away from every edge, where the two
 * drawings may not line up.
 * @param {Uint8ClampedArray} first   The model's whole picture (RGBA).
 * @param {Uint8ClampedArray} now     The piece as it is now, the same size.
 * @param {Uint8ClampedArray} figure  The real base, drawn under the piece's picture at the same size.
 * @param {number} width
 * @param {number} height
 * @param {{margin?: number, limit?: number}} [options]  How far from an edge (pixels), and the most pairs to take.
 * @returns {{source: Uint8Array, target: Uint8Array}}  RGB triples: the model's colours, and the base's.
 */
export function figurePairs(first, now, figure, width, height, { margin = 3, limit = 300000 } = {}) {
  const solid = (rgba, x, y) => x >= 0 && y >= 0 && x < width && y < height && rgba[(y * width + x) * 4 + 3] >= 250;
  const clear = (x, y) => x < 0 || y < 0 || x >= width || y >= height || now[(y * width + x) * 4 + 3] < 10;
  const fits = (x, y) => solid(first, x, y) && solid(figure, x, y) && clear(x, y);
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / limit)));
  const source = [];
  const target = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (!fits(x, y) || !fits(x - margin, y) || !fits(x + margin, y) || !fits(x, y - margin) || !fits(x, y + margin)) continue;
      const p = (y * width + x) * 4;
      source.push(first[p], first[p + 1], first[p + 2]);
      target.push(figure[p], figure[p + 1], figure[p + 2]);
    }
  }
  return { source: Uint8Array.from(source), target: Uint8Array.from(target) };
}

/* ---- the edge ---------------------------------------------------------------------------------------------------- */

const FAR = 1e20;

/** One line of the distance transform (Felzenszwalb & Huttenlocher): squared distances `f` in, `d` and `arg` out. */
function line(f, n, d, arg, v, z) {
  let k = -1;
  for (let q = 0; q < n; q++) {
    if (f[q] >= FAR) continue;
    if (k < 0) {
      k = 0;
      v[0] = q;
      z[0] = -Infinity;
      z[1] = Infinity;
      continue;
    }
    let s;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s > z[k]) break;
      k--;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  if (k < 0) {
    d.fill(FAR, 0, n);
    arg.fill(-1, 0, n);
    return;
  }
  let j = 0;
  for (let q = 0; q < n; q++) {
    while (z[j + 1] < q) j++;
    const p = v[j];
    d[q] = (q - p) * (q - p) + f[p];
    arg[q] = p;
  }
}

/**
 * How far each pixel is from the nearest pixel of a set, and which that is.
 * @param {Uint8Array} set  1 for the set's pixels.
 * @param {number} width
 * @param {number} height
 * @returns {{distance: Float32Array, nearest: Int32Array}}  Euclidean distances in pixels (`Infinity` with an empty
 *   set), and the nearest set pixel's index (-1 with an empty set).
 */
export function distanceTo(set, width, height) {
  const n = Math.max(width, height);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const arg = new Int32Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const colD = new Float32Array(width * height);
  const colRow = new Int32Array(width * height);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = set[y * width + x] ? 0 : FAR;
    line(f, height, d, arg, v, z);
    for (let y = 0; y < height; y++) {
      colD[y * width + x] = d[y];
      colRow[y * width + x] = arg[y];
    }
  }
  const distance = new Float32Array(width * height);
  const nearest = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) f[x] = colD[row + x];
    line(f, width, d, arg, v, z);
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (arg[x] < 0 || d[x] >= FAR) {
        distance[i] = Infinity;
        nearest[i] = -1;
      } else {
        distance[i] = Math.sqrt(d[x]);
        nearest[i] = colRow[row + arg[x]] * width + arg[x];
      }
    }
  }
  return { distance, nearest };
}

/**
 * Blur a plane of values (alpha), in place: three passes of a running box in each direction, which come close to a
 * Gaussian blur of the given spread.
 * @param {Float32Array} plane
 * @param {number} width
 * @param {number} height
 * @param {number} sigma  The spread, in pixels.
 */
export function blurPlane(plane, width, height, sigma) {
  if (!(sigma > 0.2)) return plane;
  // Three boxes of radius r spread a point by sigma² = r(r+1) each… summed: 3·r(r+1)/3 = r(r+1).
  const r = Math.max(1, Math.round((Math.sqrt(1 + 4 * sigma * sigma) - 1) / 2));
  const tmp = new Float32Array(Math.max(width, height));
  const span = 2 * r + 1;
  // `count` lines of `length` values, the first of each `next` apart and its values `step` apart.
  const pass = (count, next, length, step) => {
    for (let line = 0, start = 0; line < count; line++, start += next) {
      for (let i = 0, p = start; i < length; i++, p += step) tmp[i] = plane[p];
      let sum = 0;
      // The edges are taken to go on as they are.
      for (let i = -r; i <= r; i++) sum += tmp[i < 0 ? 0 : i >= length ? length - 1 : i];
      const last = length - 1;
      for (let i = 0, p = start; i < length; i++, p += step) {
        plane[p] = sum / span;
        const add = i + r + 1;
        const drop = i - r;
        sum += tmp[add > last ? last : add] - tmp[drop < 0 ? 0 : drop];
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(height, width, width, 1);
    pass(width, 1, height, width);
  }
  return plane;
}

/**
 * Work on a piece's edge, in place: give its rim the colour just inside it, pull it in, and soften it.
 * @param {Uint8ClampedArray} rgba
 * @param {number} width
 * @param {number} height
 * @param {{shrink?: number, soften?: number, rim?: number}} edge  In pixels of this picture.
 */
export function refineEdge(rgba, width, height, { shrink = 0, soften = 0, rim = 0 } = {}) {
  if (!(shrink > 0) && !(soften > 0) && !(rim > 0)) return rgba;
  // Only the part of the picture that has anything in it, and room round it for what softening spreads.
  let box = null;
  {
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
    if (x1 < 0) return rgba;
    const pad = Math.ceil(soften * 3) + 2;
    const x = Math.max(0, x0 - pad);
    const y = Math.max(0, y0 - pad);
    box = { x, y, width: Math.min(width, x1 + pad + 1) - x, height: Math.min(height, y1 + pad + 1) - y };
  }
  const w = box.width;
  const h = box.height;
  const n = w * h;
  // The region, on its own: pixel i is at i·4.
  const px = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) px.set(rgba.subarray(((box.y + y) * width + box.x) * 4, ((box.y + y) * width + box.x + w) * 4), y * w * 4);
  const outside = () => {
    const set = new Uint8Array(n);
    for (let i = 0; i < n; i++) set[i] = px[i * 4 + 3] < 128 ? 1 : 0;
    return distanceTo(set, w, h).distance;
  };

  // How far each pixel is inside the edge: the rim does not change it, so pulling in can go by the same.
  const out = rim > 0 || shrink > 0 ? outside() : null;
  if (rim > 0) {
    const solid = new Uint8Array(n);
    for (let i = 0; i < n; i++) solid[i] = px[i * 4 + 3] >= 250 && out[i] > rim ? 1 : 0;
    const { distance, nearest } = distanceTo(solid, w, h);
    for (let i = 0; i < n; i++) {
      // Only the rim; and only where there is something solid near enough to take a colour from (not a strand of hair
      // thinner than the rim).
      if (solid[i] || !px[i * 4 + 3] || nearest[i] < 0 || distance[i] > rim + 3) continue;
      const p = i * 4;
      const q = nearest[i] * 4;
      px[p] = px[q];
      px[p + 1] = px[q + 1];
      px[p + 2] = px[q + 2];
    }
  }

  if (shrink > 0) {
    for (let i = 0; i < n; i++) {
      const p = i * 4 + 3;
      if (px[p]) px[p] = Math.round(px[p] * clamp(out[i] - shrink, 0, 1));
    }
  }

  if (soften > 0) {
    // What was clear and becomes faintly solid needs a colour: that of the nearest solid pixel.
    const set = new Uint8Array(n);
    const plane = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = px[i * 4 + 3];
      set[i] = a >= 128 ? 1 : 0;
      plane[i] = a;
    }
    const { nearest } = distanceTo(set, w, h);
    blurPlane(plane, w, h, soften / 2);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const a = Math.round(Math.min(plane[i], 255));
      if (!px[p + 3] && a && nearest[i] >= 0) {
        const q = nearest[i] * 4;
        px[p] = px[q];
        px[p + 1] = px[q + 1];
        px[p + 2] = px[q + 2];
      }
      px[p + 3] = a;
    }
  }
  for (let y = 0; y < h; y++) rgba.set(px.subarray(y * w * 4, (y + 1) * w * 4), ((box.y + y) * width + box.x) * 4);
  return rgba;
}

/**
 * Finish a piece's picture, in place: its edge (sizes in pixels of the picture as it was drawn, times `scale` when it
 * has been shrunk since), then its colours.
 */
export function finishPixels(rgba, width, height, finish, { scale = 1 } = {}) {
  const f = cleanFinish(finish);
  if (!f) return rgba;
  refineEdge(rgba, width, height, { shrink: f.shrink * scale, soften: f.soften * scale, rim: f.rim ? Math.max(1, Math.round(f.rim * scale)) : 0 });
  applyColour(rgba, colourMatrix(f));
  return rgba;
}

/* ---- the shadow -------------------------------------------------------------------------------------------------- */

/**
 * The colour a full-strength shadow multiplies by: a warm black, as the shadows in painted skin and cloth are. Being a
 * multiple, it only ever darkens.
 */
export const SHADOW_COLOUR = Object.freeze([22, 12, 8]);

/**
 * The shadow a piece casts, in pixels of the picture being drawn.
 * @param {object} finish
 * @param {number} baseHeight  The base's height, in pixels of the picture being drawn.
 * @returns {{sigma: number, dx: number, dy: number, opacity: number}|null}  How far it spreads, where it falls (light
 *   from above), and how dark it is. Null when there is none.
 */
export function shadowPlan(finish, baseHeight) {
  const f = cleanFinish(finish);
  if (!f?.shadow) return null;
  const sigma = baseHeight * (0.0015 + 0.0105 * f.spread);
  return { sigma, dx: 0, dy: sigma * 0.6, opacity: f.shadow };
}

/* ---- shrinking --------------------------------------------------------------------------------------------------- */

/** For each pixel of the smaller picture, which pixels of the larger one fall in it and how much of each. */
function coverage(from, to) {
  const f = from / to;
  const plan = [];
  for (let i = 0; i < to; i++) {
    const a = i * f;
    const b = (i + 1) * f;
    const start = Math.floor(a);
    const end = Math.min(from, Math.ceil(b));
    const weights = new Float32Array(end - start);
    for (let j = start; j < end; j++) weights[j - start] = (Math.min(b, j + 1) - Math.max(a, j)) / f;
    plan.push({ start, weights });
  }
  return plan;
}

/**
 * Shrink a picture by averaging all the pixels that fall in each new one (with colours weighted by how solid they
 * are, so a transparent background lends nothing to an edge). Smooth at any ratio, where a browser's own scaling can
 * leave jagged or grainy edges when it shrinks a picture a long way.
 * @param {Uint8ClampedArray} rgba
 * @param {number} width
 * @param {number} height
 * @param {number} toWidth   No larger than `width`.
 * @param {number} toHeight  No larger than `height`.
 * @returns {Uint8ClampedArray}
 */
export function shrinkPixels(rgba, width, height, toWidth, toHeight) {
  const tw = Math.max(1, Math.min(width, Math.round(toWidth)));
  const th = Math.max(1, Math.min(height, Math.round(toHeight)));
  // Across: premultiplied, into floats.
  const across = new Float32Array(tw * height * 4);
  const cols = coverage(width, tw);
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < tw; x++) {
      const { start, weights } = cols[x];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < weights.length; k++) {
        const p = row + (start + k) * 4;
        const wa = weights[k] * rgba[p + 3];
        r += rgba[p] * wa;
        g += rgba[p + 1] * wa;
        b += rgba[p + 2] * wa;
        a += wa;
      }
      const o = (y * tw + x) * 4;
      across[o] = r;
      across[o + 1] = g;
      across[o + 2] = b;
      across[o + 3] = a;
    }
  }
  // Down, and back to plain colours.
  const out = new Uint8ClampedArray(tw * th * 4);
  const rows = coverage(height, th);
  for (let y = 0; y < th; y++) {
    const { start, weights } = rows[y];
    for (let x = 0; x < tw; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < weights.length; k++) {
        const p = ((start + k) * tw + x) * 4;
        const wk = weights[k];
        r += across[p] * wk;
        g += across[p + 1] * wk;
        b += across[p + 2] * wk;
        a += across[p + 3] * wk;
      }
      const o = (y * tw + x) * 4;
      if (a > 0) {
        out[o] = r / a;
        out[o + 1] = g / a;
        out[o + 2] = b / a;
      }
      out[o + 3] = a;
    }
  }
  return out;
}
