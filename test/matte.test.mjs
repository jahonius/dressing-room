import test from 'node:test';
import assert from 'node:assert/strict';
import { alphaBounds, borderColour, despill, hasTransparency, removeBackground } from '../scripts/core/matte.mjs';

/** An opaque image of one colour with rectangles `[x, y, w, h, [r, g, b]]` painted on it. */
function picture(width, height, bg, rects) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...bg, 255], i * 4);
  for (const [x, y, w, h, colour] of rects) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) data.set([...colour, 255], (yy * width + xx) * 4);
  }
  return data;
}
const alphaAt = (data, width, x, y) => data[(y * width + x) * 4 + 3];

test('borderColour is the median of the border', () => {
  const data = picture(40, 30, [240, 242, 236], [[0, 0, 5, 1, [0, 0, 0]], [10, 10, 10, 10, [90, 20, 20]]]);
  assert.deepEqual(borderColour(data, 40, 30), [240, 242, 236]);
});

test('removeBackground clears the paper and keeps the figure', () => {
  const W = 60;
  const H = 60;
  const data = picture(W, H, [244, 245, 240], [[20, 10, 20, 40, [150, 90, 60]]]);
  // Paper grain: a few pixels a little off the paper's colour.
  data.set([238, 240, 233, 255], (5 * W + 5) * 4);
  const { colour, removed } = removeBackground(data, W, H, { tolerance: 20 });
  assert.deepEqual(colour, [244, 245, 240]);
  assert.equal(removed, W * H - 20 * 40);
  assert.deepEqual(alphaBounds(data, W, H), { x: 20, y: 10, width: 20, height: 40 });
  assert.equal(alphaAt(data, W, 30, 30), 255);
  assert.equal(alphaAt(data, W, 5, 5), 0);
});

test('a light patch inside the figure survives; an enclosed pocket goes only when asked or seeded', () => {
  const W = 80;
  const H = 80;
  const make = () => picture(W, H, [244, 245, 240], [
    [20, 10, 40, 60, [150, 90, 60]],
    [30, 20, 20, 20, [244, 245, 240]],  // a pocket of paper inside the outline: 400 px
    [45, 50, 3, 3, [244, 245, 240]]     // a highlight: 9 px
  ]);
  let data = make();
  removeBackground(data, W, H, { tolerance: 20 });
  assert.equal(alphaAt(data, W, 40, 30), 255);

  data = make();
  removeBackground(data, W, H, { tolerance: 20, pockets: 0.01 });
  assert.equal(alphaAt(data, W, 40, 30), 0, 'the pocket is cleared');
  assert.equal(alphaAt(data, W, 46, 51), 255, 'the highlight is kept');

  data = make();
  removeBackground(data, W, H, { tolerance: 20, seeds: [{ x: 46, y: 51 }] });
  assert.equal(alphaAt(data, W, 46, 51), 0, 'a seeded patch is cleared');
  assert.equal(alphaAt(data, W, 40, 30), 255);
});

test('the cut edge is softened and its colour cleaned', () => {
  const W = 40;
  const H = 40;
  const bg = [240, 240, 240];
  // A dark block with a one-pixel rim that is a blend of block and paper.
  const data = picture(W, H, bg, [[9, 9, 22, 22, [200, 200, 200]], [10, 10, 20, 20, [40, 40, 40]]]);
  removeBackground(data, W, H, { tolerance: 20, soft: 1.5 });
  const rim = (20 * W + 9) * 4;
  assert.ok(data[rim + 3] > 0 && data[rim + 3] < 255, `rim alpha ${data[rim + 3]} is partial`);
  assert.ok(data[rim] < 200, 'the rim is darker once the paper is taken out of it');
  assert.equal(alphaAt(data, W, 20, 20), 255);
});

test('an image that is already cut out keeps its transparency', () => {
  const W = 30;
  const H = 30;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) data.set([10, 10, 10, 255], (y * W + x) * 4);
  assert.equal(hasTransparency(data, W, H), true);
  assert.equal(borderColour(data, W, H), null);
  assert.deepEqual(removeBackground(data, W, H, { tolerance: 10 }), { colour: null, removed: 0 });
  assert.deepEqual(alphaBounds(data, W, H), { x: 10, y: 10, width: 10, height: 10 });
  // A seed on what is left clears the patch of that colour.
  data.set([200, 0, 0, 255], (12 * W + 12) * 4);
  removeBackground(data, W, H, { tolerance: 10, seeds: [{ x: 15, y: 15 }] });
  assert.equal(alphaAt(data, W, 15, 15), 0);
  assert.ok(alphaAt(data, W, 12, 12) > 0, 'another colour stays');
  assert.equal(hasTransparency(picture(W, H, [1, 2, 3], []), W, H), false);
  assert.equal(alphaBounds(new Uint8ClampedArray(W * H * 4), W, H), null);
});

test('a key colour\'s cast is taken out of the cut edge, and a dark outline is left alone', () => {
  const width = 40;
  const height = 40;
  const key = [0, 0, 255];
  const tan = [200, 170, 130];
  const rgba = new Uint8ClampedArray(width * height * 4);
  const put = (x, y, c) => rgba.set([...c, 255], (y * width + x) * 4);
  const at = (x, y) => [...rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, key);
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) put(x, y, tan);
  // Its left edge is half background, as a drawn edge is; its right edge is an inked outline.
  for (let y = 10; y < 30; y++) {
    put(10, y, tan.map((v, c) => Math.round((v + key[c]) / 2)));
    put(29, y, [60, 30, 20]);
  }
  const { colour } = removeBackground(rgba, width, height);
  assert.deepEqual(colour, key);
  // The plain cut leaves the blended edge solid, and blue.
  assert.equal(at(10, 20)[3], 255);
  assert.ok(at(10, 20)[2] > 180);
  const before = at(20, 20);
  assert.ok(despill(rgba, width, height, colour) > 0);
  const edge = at(10, 20);
  assert.ok(Math.abs(edge[3] - 128) < 16, `half there (${edge[3]})`);
  assert.ok(edge.slice(0, 3).every((v, c) => Math.abs(v - tan[c]) < 12), `and the figure's own colour (${edge})`);
  assert.deepEqual(at(29, 20), [60, 30, 20, 255], 'the outline is as it was');
  assert.deepEqual(at(20, 20), before, 'and so is the inside');
});

test('a background with no hue of its own has no cast to take out', () => {
  const width = 20;
  const height = 20;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([250, 250, 250, 255], i * 4);
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) rgba.set([200, 170, 130, 255], (y * width + x) * 4);
  const { colour } = removeBackground(rgba, width, height);
  const cut = new Uint8ClampedArray(rgba);
  assert.equal(despill(rgba, width, height, colour), 0);
  assert.deepEqual(rgba, cut);
  // A figure no wider than the edge itself is judged by its least tinted pixel.
  const thin = new Uint8ClampedArray(width * height * 4);
  for (let y = 2; y < 18; y++) {
    // A strand of dark green on a green background: its sides are half background.
    thin.set([30, 188, 30, 255], (y * width + 9) * 4);
    thin.set([60, 120, 60, 255], (y * width + 10) * 4);
    thin.set([30, 188, 30, 255], (y * width + 11) * 4);
  }
  assert.ok(despill(thin, width, height, [0, 255, 0]) > 0);
  assert.deepEqual([...thin.slice((10 * width + 10) * 4, (10 * width + 10) * 4 + 4)], [60, 120, 60, 255]);
  const side = [...thin.slice((10 * width + 9) * 4, (10 * width + 9) * 4 + 4)];
  assert.ok(Math.abs(side[3] - 128) < 16 && [60, 120, 60].every((v, c) => Math.abs(side[c] - v) < 12), `the strand's sides are half there, in its own colour (${side})`);
});
