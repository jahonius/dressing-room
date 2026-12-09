/**
 * Working with an image generator by hand: a **template** picture of a base figure to give it, and finding what it
 * added in the picture it gives back. No DOM.
 *
 * The template shows the figure on a flat colour, in one of the shapes generators draw in. The generator is asked to
 * draw the same picture with one thing added (a cloak, a hair style). What it sends back is the figure wearing the
 * addition; taking out everything that is the same as the template leaves the addition alone, already in its place on
 * the base's canvas.
 */

/**
 * The shapes (width : height) image generators draw in. Every one is a shape Gemini can be asked for
 * (core/gemini.mjs `ASPECTS`), so a template can be sent to it as it is.
 */
export const SHAPES = Object.freeze([[1, 1], [4, 5], [3, 4], [2, 3], [9, 16], [1, 4], [1, 8], [5, 4], [4, 3], [3, 2], [16, 9], [21, 9], [4, 1], [8, 1]]);

/** Flat colours a figure can be put on, to be told from it afterwards. */
export const KEYS = Object.freeze([
  { name: 'magenta', colour: [255, 0, 255] },
  { name: 'green', colour: [0, 255, 0] },
  { name: 'blue', colour: [0, 0, 255] },
  { name: 'cyan', colour: [0, 255, 255] },
  { name: 'yellow', colour: [255, 255, 0] }
]);

/**
 * The template picture for a base: its size, and where the base's canvas sits in it. The picture has the standard
 * shape nearest the canvas' own, so a generator has no reason to change it; the canvas is centred, with the flat
 * colour filling what is left over.
 * @param {{width: number, height: number}} base
 * @param {number} [maxSide]  The template's longer side, at most.
 * @returns {{width: number, height: number, x: number, y: number, w: number, h: number, shape: string}}  In pixels of
 *   the template; `shape` as "9:16".
 */
export function templatePlan(base, maxSide = 2048) {
  const aspect = base.width / base.height;
  let best = null;
  for (const [sw, sh] of SHAPES) {
    const r = sw / sh;
    // How much of a picture of this shape the canvas fills.
    const fill = Math.min(aspect / r, r / aspect);
    if (!best || fill > best.fill + 1e-9) best = { r, fill, shape: `${sw}:${sh}` };
  }
  // The smallest picture of that shape that holds the canvas at its own size; then no larger than `maxSide`.
  const full = best.r >= aspect ? { width: base.height * best.r, height: base.height } : { width: base.width, height: base.width / best.r };
  const scale = Math.min(1, maxSide / Math.max(full.width, full.height));
  const width = Math.max(1, Math.round(full.width * scale));
  const height = Math.max(1, Math.round(full.height * scale));
  const w = Math.min(width, base.width * scale);
  const h = Math.min(height, base.height * scale);
  return { width, height, x: (width - w) / 2, y: (height - h) / 2, w, h, shape: best.shape };
}

/**
 * Where the base's canvas is in a picture a generator made from the template: the same part of it, whatever size the
 * picture came back at.
 * @param {{width: number, height: number, x: number, y: number, w: number, h: number}} plan  `templatePlan`'s.
 * @param {{width: number, height: number}} picture
 * @returns {{x: number, y: number, width: number, height: number, sameShape: boolean}}  In whole pixels of the picture;
 *   `sameShape`: the picture has the template's shape (within 3%), as asked.
 */
export function canvasIn(plan, picture) {
  const sx = picture.width / plan.width;
  const sy = picture.height / plan.height;
  const x = Math.round(plan.x * sx);
  const y = Math.round(plan.y * sy);
  return {
    x,
    y,
    width: Math.max(1, Math.min(picture.width - x, Math.round(plan.w * sx))),
    height: Math.max(1, Math.min(picture.height - y, Math.round(plan.h * sy))),
    sameShape: Math.abs(sx / sy - 1) < 0.03
  };
}

/**
 * The flat colour to put a figure on: of `KEYS`, the one furthest from every colour the figure has.
 * @param {Uint8ClampedArray} rgba  The figure, cut out.
 * @returns {{name: string, colour: [number, number, number]}}
 */
export function pickKey(rgba, width, height) {
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 40000)));
  let best = null;
  for (const key of KEYS) {
    const [r, g, b] = key.colour;
    // How near the figure's colours come to this one: the distance all but a hundredth of them keep.
    const near = new Uint32Array(256);
    let count = 0;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const p = (y * width + x) * 4;
        if (rgba[p + 3] < 128) continue;
        near[Math.max(Math.abs(rgba[p] - r), Math.abs(rgba[p + 1] - g), Math.abs(rgba[p + 2] - b))]++;
        count++;
      }
    }
    let clear = 255;
    for (let d = 0, seen = 0; d < 256; d++) {
      seen += near[d];
      if (seen * 100 > count) {
        clear = d;
        break;
      }
    }
    if (!best || clear > best.clear) best = { key, clear };
  }
  return best.key;
}

/** One pass of a 3×3 minimum (`erode`) or maximum over a mask of 0s and 1s. */
function morph(mask, width, height, erode) {
  const out = new Uint8Array(mask.length);
  const miss = erode ? 0 : 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = erode ? 1 : 0;
      for (let dy = -1; dy <= 1 && v !== miss; dy++) {
        const ny = y + dy;
        // Beyond the picture there is nothing.
        if (ny < 0 || ny >= height) {
          if (erode) v = 0;
          continue;
        }
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const m = nx < 0 || nx >= width ? 0 : mask[ny * width + nx];
          if (m === miss) {
            v = miss;
            break;
          }
        }
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/**
 * Set to `to` every connected patch of `from` in a mask that is smaller than `minArea` pixels; a patch that touches
 * the picture's edge is left alone when `enclosed`.
 */
function clearSmall(mask, width, height, from, to, minArea, enclosed) {
  const n = width * height;
  const seen = new Uint8Array(n);
  const queue = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (seen[start] || mask[start] !== from) continue;
    let tail = 0;
    let edge = false;
    queue[tail++] = start;
    seen[start] = 1;
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const x = i % width;
      if (x === 0 || x === width - 1 || i < width || i >= n - width) edge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= n || seen[j] || mask[j] !== from) continue;
        seen[j] = 1;
        queue[tail++] = j;
      }
    }
    if (tail >= minArea || (enclosed && edge)) continue;
    for (let k = 0; k < tail; k++) mask[queue[k]] = to;
  }
}

/** Grow `mask` through `through`: every pixel of `through` joined to one of `mask` (by an edge) is set in `mask`. */
function spread(mask, through, width, height) {
  const n = width * height;
  const queue = new Int32Array(n);
  let tail = 0;
  for (let i = 0; i < n; i++) if (mask[i]) queue[tail++] = i;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j < 0 || j >= n || mask[j] || !through[j]) continue;
      mask[j] = 1;
      queue[tail++] = j;
    }
  }
}

/**
 * What a generator added: its picture with everything that is the same as the template taken out.
 *
 * A spot counts as added when it differs from the template by more than `tolerance`, and so does what joins such a
 * spot while differing by more than `tolerance × reach`: an addition is seldom unlike the figure everywhere (a
 * leather strap over skin), but the part of it that is not is joined to a part that is.
 * @param {Uint8ClampedArray} generated  RGBA of the picture it made, cut out of its background already.
 * @param {Uint8ClampedArray} template   RGBA of what it was given, cut out too (the figure on nothing), the same size.
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @param {number} [options.tolerance=40]  How far (0–255, per channel) a pixel may be from the template's and still
 *   count as the same. Generators redraw the figure a little differently every time; this is the slack for that.
 * @param {number} [options.reach=0.4]     The share of `tolerance` that is enough next to what was added (1: no such
 *   allowance).
 * @param {number} [options.clean=2]       Lines and specks thinner than about twice this many pixels are dropped: the
 *   outlines left where the redrawn figure is a pixel off.
 * @param {number} [options.specks=0.0004] Patches smaller than this share of the picture are dropped, and holes
 *   smaller than it are filled.
 * @returns {Uint8ClampedArray} RGBA: the generated picture's colours, transparent wherever nothing was added.
 */
export function differenceLayer(generated, template, width, height, { tolerance = 40, reach = 0.4, clean = 2, specks = 0.0004 } = {}) {
  const n = width * height;
  const near = Math.min(tolerance, tolerance * Math.max(0, reach));
  // `mask`: unlike the template for certain. `maybe`: unlike it enough to belong to something that is.
  let mask = new Uint8Array(n);
  let maybe = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      if (generated[p + 3] <= 24) continue;
      // Where the template has no figure, whatever is there now was added.
      if (template[p + 3] < 200) {
        mask[i] = 1;
        maybe[i] = 1;
        continue;
      }
      // The same as the template here, or a pixel to either side (a figure redrawn a pixel off is still the figure)?
      let nearest = 255;
      for (let dy = -1; dy <= 1 && nearest > near; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = (ny * width + nx) * 4;
          if (template[q + 3] < 200) continue;
          const d = Math.max(Math.abs(generated[p] - template[q]), Math.abs(generated[p + 1] - template[q + 1]), Math.abs(generated[p + 2] - template[q + 2]));
          if (d < nearest) nearest = d;
        }
      }
      if (nearest > tolerance) mask[i] = 1;
      if (nearest > near) maybe[i] = 1;
    }
  }
  // Thin lines and specks go: wear the masks down, then grow what is left back.
  const passes = Math.max(0, Math.round(clean));
  const open = (m) => {
    for (let k = 0; k < passes; k++) m = morph(m, width, height, true);
    for (let k = 0; k < passes; k++) m = morph(m, width, height, false);
    return m;
  };
  mask = open(mask);
  const small = Math.max(4, Math.round(n * specks));
  clearSmall(mask, width, height, 1, 0, small, false);
  if (near < tolerance) spread(mask, open(maybe), width, height);
  // Holes: where the addition happens to be the colour of what it covers.
  clearSmall(mask, width, height, 0, 1, small, true);
  // A pixel more all round, then a soft edge: over the figure the extra pixel is the figure's own colour anyway, and
  // at the addition's outer edge the cut-out's own soft edge is kept whole.
  mask = morph(mask, width, height, false);
  mask = morph(mask, width, height, false);
  const out = new Uint8ClampedArray(generated);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx >= 0 && nx < width) sum += mask[ny * width + nx];
        }
      }
      const p = (y * width + x) * 4 + 3;
      out[p] = Math.round((generated[p] * sum) / 9);
    }
  }
  return out;
}

/**
 * A picture seen through a mask: what of it lies where the mask is solid. For a piece that was cut out of a picture
 * by other means (an image model asked to isolate it): the mask says where the piece is, and the colours stay the
 * picture's own.
 * @param {Uint8ClampedArray} picture  RGBA.
 * @param {Uint8ClampedArray} mask     RGBA of the same size; only its alpha counts.
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @param {number} [options.floor=16]  Mask alpha below this is nothing: the haze an image model leaves in what it
 *   calls transparent.
 * @returns {{layer: Uint8ClampedArray, kept: number, astray: number}}  `kept`: how many of the picture's solid pixels
 *   stay. `astray`: the share (0–1) of the mask's solid pixels that lie where the picture has nothing: a mask that
 *   does not line up with the picture has many.
 */
export function maskLayer(picture, mask, width, height, { floor = 16 } = {}) {
  const layer = new Uint8ClampedArray(picture);
  let kept = 0;
  let solid = 0;
  let astray = 0;
  for (let p = 3; p < width * height * 4; p += 4) {
    const m = mask[p] < floor ? 0 : mask[p];
    if (m >= 128) {
      solid++;
      if (picture[p] < 16) astray++;
    }
    layer[p] = Math.round((picture[p] * m) / 255);
    if (layer[p] >= 128) kept++;
  }
  return { layer, kept, astray: solid ? astray / solid : 0 };
}
