/**
 * Finding the separate drawings on a sheet (four hair styles on one image, say), with no DOM: everything here works on
 * plain typed arrays, so it runs the same in the browser and under `node --test`.
 *
 * The sheet is analysed on a reduced grid (one cell per `factor`×`factor` block of pixels): a cell is "ink" when any
 * pixel in it is more opaque than the threshold. Connected cells form components, captions are recognised as rows of
 * small components, and what is left is grouped by distance into pieces.
 */

/** The longest side of the analysis grid, in cells. */
export const ANALYSIS_SIDE = 2048;

/**
 * Reduce an RGBA image to an ink grid.
 * @param {Uint8ClampedArray|Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {{threshold?: number, maxSide?: number}} [options]
 * @returns {{cells: Uint8Array, w: number, h: number, factor: number}}
 */
export function inkGrid(rgba, width, height, { threshold = 16, maxSide = ANALYSIS_SIDE } = {}) {
  const factor = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const w = Math.ceil(width / factor);
  const h = Math.ceil(height / factor);
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / factor) * w;
    let p = y * width * 4 + 3;
    for (let x = 0; x < width; x++, p += 4) {
      if (rgba[p] > threshold) cells[row + Math.floor(x / factor)] = 1;
    }
  }
  return { cells, w, h, factor };
}

/**
 * Label the 8-connected components of an ink grid.
 * @returns {{labels: Int32Array, components: Component[]}} `labels[i]` is 0 for an empty cell, else a component's id.
 *
 * @typedef {object} Component
 * @property {number} id
 * @property {number} x0  Leftmost cell.
 * @property {number} y0  Topmost cell.
 * @property {number} x1  Rightmost cell (inclusive).
 * @property {number} y1  Bottom cell (inclusive).
 * @property {number} area  Ink cells.
 */
export function labelComponents(cells, w, h) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const components = [];
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || labels[start]) continue;
    const id = components.length + 1;
    const c = { id, x0: w, y0: h, x1: -1, y1: -1, area: 0 };
    let top = 0;
    stack[top++] = start;
    labels[start] = id;
    while (top) {
      const i = stack[--top];
      const x = i % w;
      const y = (i - x) / w;
      c.area++;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const n = ny * w + nx;
          if (cells[n] && !labels[n]) {
            labels[n] = id;
            stack[top++] = n;
          }
        }
      }
    }
    components.push(c);
  }
  return { labels, components };
}

/** The gap between two boxes: 0 when they touch or overlap, else the larger of the two axis separations. */
export function boxGap(a, b) {
  const dx = Math.max(0, a.x0 - b.x1 - 1, b.x0 - a.x1 - 1);
  const dy = Math.max(0, a.y0 - b.y1 - 1, b.y0 - a.y1 - 1);
  return Math.max(dx, dy);
}

/**
 * Recognise captions: rows of small components (letters or words) that sit side by side. A sheet's pieces are far
 * bigger than its lettering, so a row of several small, similar-height components that is much wider than tall is text.
 * @param {Component[]} components
 * @param {{w: number, h: number}} grid
 * @param {{maxHeight?: number, minCount?: number, minAspect?: number}} [options]
 *   `maxHeight`: the tallest a letter can be, as a fraction of the grid's shorter side.
 * @returns {Set<number>} The ids of the components that are lettering.
 */
export function findCaptions(components, { w, h }, { maxHeight = 0.03, minCount = 4, minAspect = 6 } = {}) {
  const limit = Math.max(3, Math.min(w, h) * maxHeight);
  const small = components.filter((c) => c.y1 - c.y0 + 1 <= limit && c.x1 - c.x0 + 1 <= limit * 6);
  small.sort((a, b) => a.x0 - b.x0);
  const rows = [];
  for (const c of small) {
    const ch = c.y1 - c.y0 + 1;
    let placed = false;
    for (const row of rows) {
      const rh = row.y1 - row.y0 + 1;
      const overlap = Math.min(c.y1, row.y1) - Math.max(c.y0, row.y0) + 1;
      // On the row's line, and no further along it than a wide word space.
      if (overlap >= Math.min(ch, rh) * 0.4 && c.x0 - row.x1 <= Math.max(rh, ch) * 2.5) {
        row.members.push(c);
        row.x1 = Math.max(row.x1, c.x1);
        row.y0 = Math.min(row.y0, c.y0);
        row.y1 = Math.max(row.y1, c.y1);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push({ members: [c], x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1 });
  }
  const text = new Set();
  for (const row of rows) {
    const rh = row.y1 - row.y0 + 1;
    const rw = row.x1 - row.x0 + 1;
    if (row.members.length >= minCount && rh <= limit * 1.5 && rw / rh >= minAspect) {
      for (const c of row.members) text.add(c.id);
    }
  }
  return text;
}

/**
 * Group components into pieces: two components belong together when their boxes are no further apart than `gap`
 * cells (a sandal under a dress, an earring beside a braid).
 * @param {Component[]} components
 * @param {{gap?: number, exclude?: Set<number>, minArea?: number}} [options]
 *   `minArea`: groups with less ink than this are dust and dropped.
 * @returns {Group[]} Largest first reading order: top-to-bottom rows, left-to-right.
 *
 * @typedef {object} Group
 * @property {number[]} components  Component ids.
 * @property {number} x0
 * @property {number} y0
 * @property {number} x1
 * @property {number} y1
 * @property {number} area
 */
export function groupComponents(components, { gap = 0, exclude = new Set(), minArea = 0 } = {}) {
  const groups = components.filter((c) => !exclude.has(c.id))
    .map((c) => ({ components: [c.id], x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, area: c.area }));
  // Merging grows a box, which can bring new neighbours within reach: repeat until nothing merges.
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < groups.length; i++) {
      for (let j = groups.length - 1; j > i; j--) {
        if (boxGap(groups[i], groups[j]) > gap) continue;
        const a = groups[i];
        const b = groups[j];
        a.components.push(...b.components);
        a.x0 = Math.min(a.x0, b.x0);
        a.y0 = Math.min(a.y0, b.y0);
        a.x1 = Math.max(a.x1, b.x1);
        a.y1 = Math.max(a.y1, b.y1);
        a.area += b.area;
        groups.splice(j, 1);
        merged = true;
      }
    }
  }
  return readingOrder(groups.filter((g) => g.area >= minArea));
}

/** Sort boxes the way a page is read: by rows (boxes whose vertical spans overlap), then left to right. */
export function readingOrder(boxes) {
  const rows = [];
  for (const box of [...boxes].sort((a, b) => a.y0 - b.y0)) {
    const row = rows.find((r) => Math.min(box.y1, r.y1) - Math.max(box.y0, r.y0) > 0.5 * Math.min(box.y1 - box.y0, r.y1 - r.y0));
    if (row) {
      row.boxes.push(box);
      row.y1 = Math.max(row.y1, box.y1);
    } else rows.push({ y0: box.y0, y1: box.y1, boxes: [box] });
  }
  return rows.flatMap((r) => r.boxes.sort((a, b) => a.x0 - b.x0));
}

/**
 * Analyse a sheet: its ink grid, components, captions and the suggested pieces.
 * @param {Uint8ClampedArray|Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {{threshold?: number, gap?: number, captions?: boolean, maxSide?: number}} [options]
 *   `gap`: how far apart two parts of one piece may be, as a fraction of the sheet's longer side.
 * @returns {SheetAnalysis}
 *
 * @typedef {object} SheetAnalysis
 * @property {number} width
 * @property {number} height
 * @property {number} factor  Pixels per cell.
 * @property {number} w  Grid width in cells.
 * @property {number} h
 * @property {Int32Array} labels
 * @property {Component[]} components
 * @property {Set<number>} captions
 * @property {Group[]} groups
 */
export function analyseSheet(rgba, width, height, { threshold = 16, gap = 0.03, captions = true, maxSide = ANALYSIS_SIDE } = {}) {
  const { cells, w, h, factor } = inkGrid(rgba, width, height, { threshold, maxSide });
  const { labels, components } = labelComponents(cells, w, h);
  const analysis = { width, height, factor, w, h, labels, components, captions: new Set(), groups: [] };
  return regroup(analysis, { gap, captions });
}

/** Redo the grouping of an analysis with another gap, or with captions kept. Returns the same object, updated. */
export function regroup(analysis, { gap = 0.03, captions = true } = {}) {
  const { w, h, components } = analysis;
  analysis.captions = captions ? findCaptions(components, { w, h }) : new Set();
  analysis.groups = groupComponents(components, {
    gap: Math.round(Math.max(w, h) * gap),
    exclude: analysis.captions,
    minArea: dustArea(analysis)
  });
  return analysis;
}

/** A group's box in image pixels: `{x, y, width, height}`. */
export function groupRect(analysis, group) {
  const f = analysis.factor;
  const x = group.x0 * f;
  const y = group.y0 * f;
  return { x, y, width: Math.min(analysis.width, (group.x1 + 1) * f) - x, height: Math.min(analysis.height, (group.y1 + 1) * f) - y };
}

/**
 * Cut one piece out of the sheet: its box, with the ink of every other component cleared, trimmed to what is left.
 * @param {Uint8ClampedArray|Uint8Array} rgba  The whole sheet.
 * @param {SheetAnalysis} analysis
 * @param {Group} group
 * @param {{threshold?: number}} [options]  Alpha at or below this counts as empty when trimming.
 * @returns {{data: Uint8ClampedArray, width: number, height: number, x: number, y: number}|null}
 *   The cut-out and where its top-left corner was on the sheet; null when nothing is left.
 */
export function cutGroup(rgba, analysis, group, { threshold = 8 } = {}) {
  const { width, factor, w, labels } = analysis;
  const rect = groupRect(analysis, group);
  const mine = new Set(group.components);
  let x0 = rect.width;
  let y0 = rect.height;
  let x1 = -1;
  let y1 = -1;
  const keep = new Uint8Array(rect.width * rect.height);
  for (let y = 0; y < rect.height; y++) {
    const sy = rect.y + y;
    const cellRow = Math.floor(sy / factor) * w;
    for (let x = 0; x < rect.width; x++) {
      const sx = rect.x + x;
      const label = labels[cellRow + Math.floor(sx / factor)];
      // Another piece's ink inside this box (a neighbour's stray lock of hair): leave it out.
      if (label && !mine.has(label)) continue;
      const a = rgba[(sy * width + sx) * 4 + 3];
      if (!a) continue;
      keep[y * rect.width + x] = 1;
      if (a > threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const outW = x1 - x0 + 1;
  const outH = y1 - y0 + 1;
  const data = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      if (!keep[(y + y0) * rect.width + x + x0]) continue;
      const s = ((rect.y + y + y0) * width + rect.x + x + x0) * 4;
      const d = (y * outW + x) * 4;
      data[d] = rgba[s];
      data[d + 1] = rgba[s + 1];
      data[d + 2] = rgba[s + 2];
      data[d + 3] = rgba[s + 3];
    }
  }
  return { data, width: outW, height: outH, x: rect.x + x0, y: rect.y + y0 };
}

/** The least ink (in cells) a component needs to be more than dust: a square 0.5% of the grid's longer side. */
export function dustArea(analysis) {
  return Math.max(4, Math.round((Math.max(analysis.w, analysis.h) * 0.005) ** 2));
}

/**
 * Clear the dust from an image, in place: every component with less ink than `minArea` cells (specks of paper grain
 * left by a background removal). For an image that is kept whole, a base figure say.
 * @returns {number} How many components were cleared.
 */
export function clearDust(rgba, analysis, minArea = dustArea(analysis)) {
  const { width, height, factor, w, labels, components } = analysis;
  const dust = new Set(components.filter((c) => c.area < minArea).map((c) => c.id));
  if (!dust.size) return 0;
  for (let y = 0; y < height; y++) {
    const cellRow = Math.floor(y / factor) * w;
    for (let x = 0; x < width; x++) {
      if (dust.has(labels[cellRow + Math.floor(x / factor)])) rgba[(y * width + x) * 4 + 3] = 0;
    }
  }
  return dust.size;
}

/** Split a group back into one group per component (dust left out), in reading order. */
export function splitGroup(analysis, group, { minArea = 4 } = {}) {
  const byId = new Map(analysis.components.map((c) => [c.id, c]));
  return readingOrder(group.components.map((id) => byId.get(id)).filter((c) => c && c.area >= minArea)
    .map((c) => ({ components: [c.id], x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, area: c.area })));
}

/** Merge groups into one. */
export function mergeGroups(groups) {
  return groups.reduce((a, b) => ({
    components: [...a.components, ...b.components],
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
    area: a.area + b.area
  }));
}
