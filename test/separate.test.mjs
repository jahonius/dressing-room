import test from 'node:test';
import assert from 'node:assert/strict';
import { separateFrom } from '../scripts/core/edge.mjs';

const SKIN = [200, 160, 130];
const HAIR = [30, 25, 25];
const W = 80;
const H = 60;
const mix = (a, b, t) => a.map((v, c) => Math.round(v * t + b[c] * (1 - t)));

/**
 * A figure (skin, on the left two thirds of the canvas; nothing on the right) and a lock of hair drawn across it by a
 * generator, as the import window keeps it: the hair, its soft edge blended with what it lay on, and two pixels more
 * of what it lay on all round (skin over the figure, the generator's white past it).
 */
function scene() {
  const under = new Uint8ClampedArray(W * H * 4);
  const piece = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const onFigure = x < 54;
      if (onFigure) under.set([...SKIN, 255], p);
      const ground = onFigure ? SKIN : [255, 255, 255];
      // The lock: rows 20–39; a soft edge of two pixels each side; two pixels of what it lay on outside that.
      const d = Math.min(y - 20, 39 - y);
      if (d >= 0) piece.set([...HAIR, 255], p);
      else if (d >= -2) piece.set([...mix(HAIR, ground, (3 + d) / 3), 255], p);
      else if (d >= -4) piece.set([...ground, 255], p);
    }
  }
  return { under, piece };
}
const at = (x, y) => (y * W + x) * 4;
const lum = (rgba, p) => 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];

test('what is left of the figure round a piece is taken out; the piece itself is not touched', () => {
  const { under, piece } = scene();
  const before = new Uint8ClampedArray(piece);
  const changed = separateFrom(piece, under, W, H);
  assert.ok(changed > 0);
  for (const x of [10, 30, 70]) {
    // The margin of skin (or of the generator's white) goes.
    for (const y of [16, 17, 42, 43]) assert.ok(piece[at(x, y) + 3] <= 10, `margin at ${x},${y}: alpha ${piece[at(x, y) + 3]}`);
    // The soft edge keeps part of its pixel, in the hair's colour, not a light one.
    for (const y of [18, 19, 40, 41]) {
      const p = at(x, y);
      assert.ok(piece[p + 3] > 20 && piece[p + 3] < 255, `edge at ${x},${y}: alpha ${piece[p + 3]}`);
      assert.ok(lum(piece, p) < 60, `edge at ${x},${y} is the hair's colour: ${[...piece.slice(p, p + 3)]}`);
    }
    // The hair itself is as it was.
    for (const y of [20, 25, 30, 39]) assert.deepEqual([...piece.slice(at(x, y), at(x, y) + 4)], [...before.slice(at(x, y), at(x, y) + 4)]);
  }
});

test('a piece as light as what it lay on is left as it was', () => {
  const { under, piece } = scene();
  // Beige cloth on the skin, instead of dark hair.
  for (let p = 0; p < piece.length; p += 4) if (piece[p + 3]) piece.set([...SKIN.map((v) => v + 10), 255], p);
  const before = new Uint8ClampedArray(piece);
  separateFrom(piece, under, W, H);
  // On the figure nothing can be told apart; past it, over white, it is far from white and stays too.
  assert.deepEqual(piece, before);
});

test('the figure as the generator drew it: its colour correction is undone first', () => {
  const { under, piece } = scene();
  // The generator drew everything a little redder: the correction says red × 0.9.
  for (let p = 0; p < piece.length; p += 4) if (piece[p + 3]) piece[p] = Math.min(255, Math.round(piece[p] / 0.9));
  separateFrom(piece, under, W, H, { match: { gain: [0.9, 1, 1], bias: [0, 0, 0] } });
  for (const y of [16, 17, 42, 43]) assert.ok(piece[at(30, y) + 3] <= 10, `margin at 30,${y}: alpha ${piece[at(30, y) + 3]}`);
});

test('a gap between strands, filled in by the import window, goes however wide it is', () => {
  const { under, piece } = scene();
  // A second lock, rows 46–55 over the figure, and the skin between the two (rows 40–45) kept whole: further from
  // either lock than the margins, in the middle.
  for (let y = 36; y < 56; y++) {
    for (let x = 0; x < 54; x++) {
      const p = at(x, y);
      if (y >= 46) piece.set([...HAIR, 255], p);
      else if (y >= 40) piece.set([...SKIN.map((v, c) => v + (c ? -6 : 8)), 255], p);
    }
  }
  separateFrom(piece, under, W, H, { reach: 2 });
  for (const y of [40, 42, 43, 45]) assert.ok(piece[at(30, y) + 3] <= 10, `gap at 30,${y}: alpha ${piece[at(30, y) + 3]}`);
  for (const y of [30, 50]) assert.equal(piece[at(30, y) + 3], 255);
});
