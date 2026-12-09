import test from 'node:test';
import assert from 'node:assert/strict';
import { alphaBounds, borderColour, hasTransparency, removeBackground } from '../scripts/core/matte.mjs';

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
