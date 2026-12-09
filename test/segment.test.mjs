import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseSheet, boxGap, clearDust, cutGroup, findCaptions, groupComponents, groupRect, inkGrid, labelComponents, mergeGroups, readingOrder, regroup, splitGroup } from '../scripts/core/segment.mjs';
import { alphaBounds } from '../scripts/core/matte.mjs';

/** A transparent RGBA image with opaque rectangles `[x, y, w, h, grey?]` painted on it. */
function sheet(width, height, rects) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, w, h, grey = 100] of rects) {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const p = (yy * width + xx) * 4;
        data[p] = data[p + 1] = data[p + 2] = grey;
        data[p + 3] = 255;
      }
    }
  }
  return data;
}

/** A caption: `count` letter-sized blocks in a row starting at x,y. */
const caption = (x, y, count, size = 6, gap = 3) => Array.from({ length: count }, (_, i) => [x + i * (size + gap), y, size, size]);

test('inkGrid reduces a large image and keeps thin ink', () => {
  const data = sheet(4000, 1000, [[1000, 500, 1, 1]]);
  const { cells, w, h, factor } = inkGrid(data, 4000, 1000);
  assert.equal(factor, 2);
  assert.equal(w, 2000);
  assert.equal(h, 500);
  assert.equal(cells[250 * w + 500], 1);
  assert.equal(cells.reduce((a, b) => a + b, 0), 1);
});

test('labelComponents joins diagonal neighbours and reports boxes', () => {
  const cells = new Uint8Array([
    1, 0, 0, 0,
    0, 1, 0, 1,
    0, 0, 0, 1
  ]);
  const { labels, components } = labelComponents(cells, 4, 3);
  assert.equal(components.length, 2);
  assert.deepEqual({ ...components[0] }, { id: 1, x0: 0, y0: 0, x1: 1, y1: 1, area: 2 });
  assert.deepEqual({ ...components[1] }, { id: 2, x0: 3, y0: 1, x1: 3, y1: 2, area: 2 });
  assert.equal(labels[5], 1);
  assert.equal(labels[11], 2);
});

test('boxGap is zero for touching boxes and the larger axis gap otherwise', () => {
  const a = { x0: 0, y0: 0, x1: 9, y1: 9 };
  assert.equal(boxGap(a, { x0: 10, y0: 0, x1: 12, y1: 5 }), 0);
  assert.equal(boxGap(a, { x0: 15, y0: 0, x1: 20, y1: 5 }), 5);
  assert.equal(boxGap(a, { x0: 15, y0: 30, x1: 20, y1: 35 }), 20);
});

test('a sheet of four pieces with captions splits into four pieces in reading order', () => {
  const W = 800;
  const H = 600;
  const rects = [
    [100, 40, 150, 180], [500, 60, 120, 150],
    [90, 330, 170, 190], [480, 340, 160, 170],
    // An earring beside piece 3 and a sandal under piece 1: parts of those pieces.
    [70, 420, 8, 14], [150, 228, 30, 10],
    ...caption(110, 250, 14), ...caption(500, 250, 12), ...caption(100, 550, 15), ...caption(490, 550, 13)
  ];
  const data = sheet(W, H, rects);
  const analysis = analyseSheet(data, W, H);
  assert.equal(analysis.factor, 1);
  assert.equal(analysis.captions.size, 14 + 12 + 15 + 13);
  assert.equal(analysis.groups.length, 4);
  const boxes = analysis.groups.map((g) => groupRect(analysis, g));
  assert.deepEqual(boxes[0], { x: 100, y: 40, width: 150, height: 198 });
  assert.deepEqual(boxes[1], { x: 500, y: 60, width: 120, height: 150 });
  assert.deepEqual(boxes[2], { x: 70, y: 330, width: 190, height: 190 });
  assert.deepEqual(boxes[3], { x: 480, y: 340, width: 160, height: 170 });
  assert.equal(analysis.groups[0].components.length, 2);
});

test('with captions kept, a caption close to a piece joins it; a smaller gap keeps parts apart', () => {
  const data = sheet(800, 600, [[100, 40, 150, 180], ...caption(110, 235, 14), [400, 40, 100, 100], [520, 40, 20, 20]]);
  const analysis = analyseSheet(data, 800, 600, { captions: false });
  assert.equal(analysis.captions.size, 0);
  assert.equal(analysis.groups.length, 2);
  assert.equal(analysis.groups[0].components.length, 15);
  regroup(analysis, { gap: 0.005, captions: true });
  assert.equal(analysis.groups.length, 3);
});

test('findCaptions leaves a pair of small parts alone', () => {
  const data = sheet(800, 600, [[100, 40, 150, 180], [120, 240, 12, 10], [200, 240, 12, 10]]);
  const { cells, w, h } = inkGrid(data, 800, 600);
  const { components } = labelComponents(cells, w, h);
  assert.equal(findCaptions(components, { w, h }).size, 0);
});

test('dust is dropped from the groups and can be cleared from the image', () => {
  const data = sheet(800, 600, [[100, 40, 150, 180], [700, 500, 2, 2]]);
  const analysis = analyseSheet(data, 800, 600);
  assert.equal(analysis.components.length, 2);
  assert.equal(analysis.groups.length, 1);
  assert.equal(clearDust(data, analysis), 1);
  assert.deepEqual(alphaBounds(data, 800, 600), { x: 100, y: 40, width: 150, height: 180 });
});

test('cutGroup trims to the piece and leaves a neighbour out of its box', () => {
  // An L-shaped piece whose box contains a separate block (another piece's ink).
  const data = sheet(300, 300, [[20, 20, 20, 200, 10], [20, 200, 200, 20, 10], [150, 60, 40, 40, 200]]);
  const analysis = analyseSheet(data, 300, 300, { gap: 0 });
  // Boxes that overlap are taken for one piece; splitting gives the two drawings.
  assert.equal(analysis.groups.length, 1);
  const parts = splitGroup(analysis, analysis.groups[0]);
  assert.equal(parts.length, 2);
  const big = parts.find((g) => g.area > 5000);
  const cut = cutGroup(data, analysis, big);
  assert.deepEqual([cut.x, cut.y, cut.width, cut.height], [20, 20, 200, 200]);
  // Where the neighbour was: transparent in the cut-out.
  const p = ((70 - 20) * cut.width + (160 - 20)) * 4;
  assert.equal(cut.data[p + 3], 0);
  // The piece's own ink is copied.
  assert.equal(cut.data[3], 255);
  assert.equal(cut.data[0], 10);
});

test('cutGroup works on a reduced grid and returns null for nothing', () => {
  const data = sheet(4000, 3000, [[1000, 1000, 301, 200]]);
  const analysis = analyseSheet(data, 4000, 3000);
  assert.equal(analysis.factor, 2);
  const cut = cutGroup(data, analysis, analysis.groups[0]);
  assert.deepEqual([cut.x, cut.y, cut.width, cut.height], [1000, 1000, 301, 200]);
  const empty = new Uint8ClampedArray(4000 * 3000 * 4);
  assert.equal(cutGroup(empty, analysis, analysis.groups[0]), null);
});

test('splitGroup and mergeGroups undo each other', () => {
  const data = sheet(800, 600, [[100, 40, 150, 180], [150, 228, 30, 10]]);
  const analysis = analyseSheet(data, 800, 600);
  const [group] = analysis.groups;
  const parts = splitGroup(analysis, group);
  assert.equal(parts.length, 2);
  const again = mergeGroups(parts);
  assert.deepEqual([again.x0, again.y0, again.x1, again.y1, again.area], [group.x0, group.y0, group.x1, group.y1, group.area]);
});

test('readingOrder reads rows left to right', () => {
  const boxes = [{ n: 4, x0: 50, y0: 55, x1: 60, y1: 90 }, { n: 1, x0: 0, y0: 5, x1: 10, y1: 40 }, { n: 3, x0: 0, y0: 50, x1: 10, y1: 95 }, { n: 2, x0: 50, y0: 0, x1: 60, y1: 45 }];
  assert.deepEqual(readingOrder(boxes).map((b) => b.n), [1, 2, 3, 4]);
});

test('groupComponents merges transitively', () => {
  const c = (id, x0, x1) => ({ id, x0, y0: 0, x1, y1: 9, area: 50 });
  const groups = groupComponents([c(1, 0, 9), c(2, 14, 20), c(3, 25, 30), c(4, 100, 110)], { gap: 5 });
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].components.sort(), [1, 2, 3]);
});
