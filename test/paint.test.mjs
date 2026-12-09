import test from 'node:test';
import assert from 'node:assert/strict';
import { brushStroke, copyAlpha, isErased, setAlpha, startErasing } from '../scripts/core/paint.mjs';

/** An opaque grey picture. */
function picture(width, height, alpha = 255) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([120, 130, 140, alpha], i * 4);
  return rgba;
}
const alphaAt = (rgba, width, x, y) => rgba[(y * width + x) * 4 + 3];

test('a stroke erases along its line and nowhere else, with a soft edge', () => {
  const { rgba, full } = startErasing(picture(40, 30));
  const box = brushStroke(rgba, full, 40, 30, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4);
  assert.equal(alphaAt(rgba, 40, 20, 15), 0, 'the middle of the stroke is gone');
  assert.equal(alphaAt(rgba, 40, 10, 15), 0, 'so is its start');
  assert.equal(alphaAt(rgba, 40, 20, 5), 255, 'well off the line nothing changed');
  assert.equal(alphaAt(rgba, 40, 2, 15), 255, 'nor beyond its end');
  // The edge: a row whose centre is three quarters of a pixel inside the brush keeps a quarter of its alpha.
  assert.equal(alphaAt(rgba, 40, 20, 11), 64, 'a soft edge');
  assert.equal(alphaAt(rgba, 40, 20, 10), 255, 'and the row beyond it is whole');
  // The box reported is exactly the box of what changed.
  let minX = 99, minY = 99, maxX = -1, maxY = -1;
  for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) {
    if (alphaAt(rgba, 40, x, y) === 255) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  assert.deepEqual(box, { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
  assert.ok(box.width > 20 && box.height >= 8 && box.height <= 10);
  // Colours are untouched.
  assert.deepEqual([...rgba.slice(0, 3)], [120, 130, 140]);
  assert.ok(isErased(rgba, full));
});

test('going over a spot again changes nothing more', () => {
  const { rgba, full } = startErasing(picture(40, 30));
  brushStroke(rgba, full, 40, 30, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4);
  const once = copyAlpha(rgba);
  assert.equal(brushStroke(rgba, full, 40, 30, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4), null);
  assert.deepEqual(copyAlpha(rgba), once);
});

test('bringing back restores exactly what was there, soft pixels included', () => {
  const first = picture(40, 30);
  // A picture with an edge of its own: one half-transparent column.
  for (let y = 0; y < 30; y++) first[(y * 40 + 20) * 4 + 3] = 100;
  const { rgba, full } = startErasing(first);
  brushStroke(rgba, full, 40, 30, { x: 20, y: 0 }, { x: 20, y: 30 }, 6);
  assert.equal(alphaAt(rgba, 40, 20, 15), 0);
  brushStroke(rgba, full, 40, 30, { x: 20, y: 0 }, { x: 20, y: 30 }, 9, true);
  assert.deepEqual([...rgba], [...first], 'the picture is as it first was');
  assert.ok(!isErased(rgba, full));
  // Bringing back never makes a pixel more opaque than it first was.
  brushStroke(rgba, full, 40, 30, { x: 20, y: 15 }, { x: 20, y: 15 }, 5, true);
  assert.equal(alphaAt(rgba, 40, 20, 15), 100);
});

test('a dab is a disc, and strokes off the picture are harmless', () => {
  const { rgba, full } = startErasing(picture(20, 20));
  const box = brushStroke(rgba, full, 20, 20, { x: 10, y: 10 }, { x: 10, y: 10 }, 3);
  assert.equal(alphaAt(rgba, 20, 10, 10), 0);
  assert.equal(alphaAt(rgba, 20, 10, 5), 255);
  assert.ok(box.width <= 8 && box.height <= 8);
  assert.equal(brushStroke(rgba, full, 20, 20, { x: -50, y: -50 }, { x: -40, y: -45 }, 3), null);
  // Half on, half off.
  assert.ok(brushStroke(rgba, full, 20, 20, { x: -2, y: 10 }, { x: 3, y: 10 }, 2));
  assert.equal(alphaAt(rgba, 20, 0, 10), 0);
});

test('startErasing takes colours from the first picture and transparency from the later one', () => {
  const first = picture(4, 1);
  const now = new Uint8ClampedArray(first);
  now.set([0, 0, 0, 0], 4);          // erased earlier: its colour was lost with it
  now.set([119, 131, 139, 255], 8);  // re-encoded: the colour drifted
  now[15] = 255;
  first[15] = 90;                    // an edge pixel the encoder made a little more opaque: never beyond the first
  const { rgba, full } = startErasing(first, now);
  assert.deepEqual([...rgba.slice(4, 8)], [120, 130, 140, 0], 'still erased, and its colour is known again');
  assert.deepEqual([...rgba.slice(8, 12)], [120, 130, 140, 255], 'the first colours, not the drifted ones');
  assert.equal(rgba[15], 90);
  assert.deepEqual([...full], [255, 255, 255, 90]);
  // Bringing the erased pixel back gives the first picture's pixel.
  brushStroke(rgba, full, 4, 1, { x: 1.5, y: 0.5 }, { x: 1.5, y: 0.5 }, 0.5, true);
  assert.deepEqual([...rgba.slice(4, 8)], [120, 130, 140, 255]);
});

test('copyAlpha and setAlpha undo a stroke', () => {
  const { rgba, full } = startErasing(picture(10, 10));
  const before = copyAlpha(rgba);
  brushStroke(rgba, full, 10, 10, { x: 5, y: 5 }, { x: 5, y: 5 }, 3);
  assert.ok(isErased(rgba, full));
  setAlpha(rgba, before);
  assert.ok(!isErased(rgba, full));
  brushStroke(rgba, full, 10, 10, { x: 5, y: 5 }, { x: 5, y: 5 }, 3);
  setAlpha(rgba, full);
  assert.ok(!isErased(rgba, full), 'and `full` brings everything back');
});
