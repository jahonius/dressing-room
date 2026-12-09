/**
 * Cutting a figure out of a flat background (a scan on paper, a grey studio backdrop), and measuring what is left.
 * No DOM: plain typed arrays in, plain typed arrays out.
 */

/** The largest difference between two colours' channels. */
function distance(data, p, r, g, b) {
  const dr = Math.abs(data[p] - r);
  const dg = Math.abs(data[p + 1] - g);
  const db = Math.abs(data[p + 2] - b);
  return dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
}

/**
 * The background colour of an image: the median of its border pixels, per channel.
 * @returns {[number, number, number]|null}  Null when the border is (mostly) transparent: the image is already cut
 *   out, and has no background colour to speak of.
 */
export function borderColour(rgba, width, height) {
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let n = 0;
  let clear = 0;
  const add = (x, y) => {
    const p = (y * width + x) * 4;
    if (rgba[p + 3] < 128) {
      clear++;
      return;
    }
    hist[0][rgba[p]]++;
    hist[1][rgba[p + 1]]++;
    hist[2][rgba[p + 2]]++;
    n++;
  };
  for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { add(0, y); add(width - 1, y); }
  if (clear >= n) return null;
  return hist.map((h) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += h[v];
      if (seen * 2 >= n) return v;
    }
    return 255;
  });
}

/**
 * Remove a flat background, in place: everything of the background's colour that can be reached from the image's
 * border (and from any extra seed points: the gap between an arm and the body, say) becomes transparent. The pixels
 * along the cut are given a partial alpha and have the background's colour taken out of them, so no pale fringe is
 * left around the figure.
 *
 * @param {Uint8ClampedArray} rgba   Changed in place.
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @param {number} [options.tolerance=24]  How far (0–255, per channel) a pixel may be from the background colour and
 *   still count as background.
 * @param {number} [options.soft=1.5]      The width of the soft edge, as a multiple of the tolerance.
 * @param {[number, number, number]} [options.colour]  The background colour; the border's median when omitted.
 * @param {{x: number, y: number}[]} [options.seeds]   Extra points to flood from, in pixels.
 * @param {boolean} [options.border=true]  Flood from the image's border.
 * @param {number} [options.pockets=0]     Also clear enclosed patches of the background colour that cover at least
 *   this fraction of the image (0.0002 is a good start); 0 leaves enclosed patches alone.
 * @returns {{colour: [number, number, number]|null, removed: number}}  The colour used (null when the image was
 *   already cut out and nothing was seeded) and how many pixels were cleared.
 */
export function removeBackground(rgba, width, height, { tolerance = 24, soft = 1.5, colour, seeds = [], border = true, pockets = 0 } = {}) {
  const n = width * height;
  // An image that is already cut out has no border colour: go by the colour under the first seed, if there is one.
  colour ??= borderColour(rgba, width, height);
  if (!colour) {
    const s = seeds.find((p) => p.x >= 0 && p.y >= 0 && p.x < width && p.y < height);
    const p = s ? (Math.round(s.y) * width + Math.round(s.x)) * 4 : -1;
    if (p < 0 || rgba[p + 3] === 0) return { colour: null, removed: 0 };
    colour = [rgba[p], rgba[p + 1], rgba[p + 2]];
  }
  const [r, g, b] = colour;
  const bg = new Uint8Array(n);
  const stack = new Int32Array(n);
  let top = 0;
  let removed = 0;
  const tryPush = (i) => {
    if (bg[i]) return;
    const p = i * 4;
    // Already-transparent pixels are background too (an image that was partly cut out).
    if (rgba[p + 3] !== 0 && distance(rgba, p, r, g, b) > tolerance) return;
    bg[i] = 1;
    stack[top++] = i;
  };
  if (border) {
    for (let x = 0; x < width; x++) { tryPush(x); tryPush((height - 1) * width + x); }
    for (let y = 0; y < height; y++) { tryPush(y * width); tryPush(y * width + width - 1); }
  }
  for (const s of seeds) {
    const x = Math.round(s.x);
    const y = Math.round(s.y);
    if (x >= 0 && y >= 0 && x < width && y < height) tryPush(y * width + x);
  }
  const flood = () => {
    while (top) {
      const i = stack[--top];
      removed++;
      const x = i % width;
      if (x > 0) tryPush(i - 1);
      if (x < width - 1) tryPush(i + 1);
      if (i >= width) tryPush(i - width);
      if (i < n - width) tryPush(i + width);
    }
  };
  flood();

  // Pockets: background the border flood could not reach (between an arm and the hip). A patch of the background's
  // colour that is big enough is taken for one; smaller patches are more likely highlights in the drawing.
  if (pockets) {
    const minPocket = Math.max(16, Math.round(n * pockets));
    const seen = new Uint8Array(n);
    const region = new Int32Array(n);
    for (let start = 0; start < n; start++) {
      if (bg[start] || seen[start] || rgba[start * 4 + 3] === 0 || distance(rgba, start * 4, r, g, b) > tolerance) continue;
      let size = 0;
      let head = 0;
      region[size++] = start;
      seen[start] = 1;
      while (head < size) {
        const i = region[head++];
        const x = i % width;
        for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
          if (j < 0 || j >= n || seen[j] || bg[j] || distance(rgba, j * 4, r, g, b) > tolerance) continue;
          seen[j] = 1;
          region[size++] = j;
        }
      }
      if (size < minPocket) continue;
      for (let k = 0; k < size; k++) bg[region[k]] = 1;
      removed += size;
    }
  }

  // The cut edge: figure pixels within two pixels of the background that are still close to its colour are a blend of
  // the two. Work out how much is figure (alpha) and what the figure's own colour was.
  const edge = tolerance * Math.max(1, soft);
  const near = (i) => {
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -2; dy <= 2; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        if (bg[ny * width + nx]) return true;
      }
    }
    return false;
  };
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (bg[i]) {
      rgba[p + 3] = 0;
      continue;
    }
    if (rgba[p + 3] === 0) continue;
    const d = distance(rgba, p, r, g, b);
    if (d >= tolerance + edge || !near(i)) continue;
    const a = Math.max(0.05, Math.min(1, d / (tolerance + edge)));
    rgba[p] = Math.max(0, Math.min(255, Math.round((rgba[p] - (1 - a) * r) / a)));
    rgba[p + 1] = Math.max(0, Math.min(255, Math.round((rgba[p + 1] - (1 - a) * g) / a)));
    rgba[p + 2] = Math.max(0, Math.min(255, Math.round((rgba[p + 2] - (1 - a) * b) / a)));
    rgba[p + 3] = Math.round(rgba[p + 3] * a);
  }
  return { colour: [r, g, b], removed };
}

/**
 * The box around everything more opaque than `threshold`.
 * @returns {{x: number, y: number, width: number, height: number}|null}  Null when the image is empty.
 */
export function alphaBounds(rgba, width, height, threshold = 8) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    let p = y * width * 4 + 3;
    for (let x = 0; x < width; x++, p += 4) {
      if (rgba[p] <= threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** Whether an image has any transparency worth the name (more than a stray pixel). */
export function hasTransparency(rgba, width, height) {
  let clear = 0;
  const need = Math.max(16, width * height * 0.001);
  for (let p = 3; p < rgba.length; p += 4) {
    if (rgba[p] < 250 && ++clear >= need) return true;
  }
  return false;
}
