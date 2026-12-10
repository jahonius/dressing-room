import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyColour, blurPlane, changesPicture, cleanFinish, colourMatrix, distanceTo, figurePairs, finishKey, finishPixels, fullFinish,
  isIdentity, measureMatch, refineEdge, shadowPlan, shrinkPixels
} from '../scripts/core/finish.mjs';

/** A picture of one colour, `w`×`h`, with a solid square of another in it. */
function square(w, h, box, inside = [200, 30, 30, 255], outside = [0, 0, 0, 0]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h ? inside : outside;
      rgba.set(c, (y * w + x) * 4);
    }
  }
  return rgba;
}
const px = (rgba, w, x, y) => [...rgba.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];
const solidCount = (rgba) => {
  let n = 0;
  for (let p = 3; p < rgba.length; p += 4) if (rgba[p] >= 128) n++;
  return n;
};

test('cleanFinish keeps what changes the picture, within bounds, and is null for nothing', () => {
  assert.equal(cleanFinish(null), null);
  assert.equal(cleanFinish({}), null);
  assert.equal(cleanFinish({ spread: 0.9 }), null, 'how far a shadow spreads is nothing without a shadow');
  assert.equal(cleanFinish({ match: { gain: [1, 1, 1], bias: [0, 0, 0] } }), null);
  const f = cleanFinish({ shadow: 2, shrink: 9, rim: 1.4, hue: 500, brightness: -30.4, match: { gain: [1.1, 9, 1], bias: [0, -200, 3] } });
  assert.equal(f.shadow, 1);
  assert.equal(f.spread, 0.5);
  assert.equal(f.shrink, 4);
  assert.equal(f.rim, 1);
  assert.equal(f.hue, 180);
  assert.equal(f.brightness, -30);
  assert.deepEqual(f.match, { gain: [1.1, 2, 1], bias: [0, -80, 3] });
  assert.deepEqual(fullFinish(null), { shadow: 0, spread: 0.5, shrink: 0, soften: 0, rim: 0, brightness: 0, contrast: 0, saturation: 0, warmth: 0, hue: 0, match: null, separate: false });
});

test('finishKey and changesPicture tell the shadow from the picture', () => {
  const shade = cleanFinish({ shadow: 0.4 });
  assert.ok(finishKey(shade));
  assert.equal(finishKey(shade, { picture: true }), '');
  assert.equal(changesPicture(shade), false);
  const both = cleanFinish({ shadow: 0.4, hue: 20 });
  assert.notEqual(finishKey(both), finishKey(cleanFinish({ shadow: 0.4, hue: 21 })));
  assert.equal(changesPicture(both), true);
  assert.equal(finishKey(null), '');
  // Taking out the figure a generator drew the piece on changes its picture, and is a finish of its own.
  const parted = cleanFinish({ separate: 1 });
  assert.equal(parted.separate, true);
  assert.equal(changesPicture(parted), true);
  assert.notEqual(finishKey(parted, { picture: true }), '');
  assert.equal(cleanFinish({ separate: false }), null);
});

test('colourMatrix: nothing for no finish; each setting does what it says', () => {
  assert.ok(isIdentity(colourMatrix(null)));
  assert.ok(isIdentity(colourMatrix(fullFinish(null))));
  const on = (finish, colour) => [...applyColour(Uint8ClampedArray.from([...colour, 255]), colourMatrix(finish)).slice(0, 3)];
  const grey = on({ saturation: -100 }, [200, 50, 100]);
  assert.ok(Math.abs(grey[0] - grey[1]) <= 1 && Math.abs(grey[1] - grey[2]) <= 1, `no colour left: ${grey}`);
  assert.deepEqual(on({ brightness: 100 }, [40, 60, 100]), [80, 120, 200]);
  assert.deepEqual(on({ brightness: -100 }, [0, 0, 0]), [0, 0, 0], 'black line work stays black');
  assert.deepEqual(on({ contrast: 100 }, [128, 100, 160]), [128, 72, 192]);
  const warm = on({ warmth: 100 }, [100, 100, 100]);
  assert.ok(warm[0] > 100 && warm[2] < 100);
  // A half turn of hue takes red towards cyan.
  const turned = on({ hue: 180 }, [200, 40, 40]);
  assert.ok(turned[0] < turned[1] && turned[0] < turned[2], `${turned}`);
  // The measured match comes first: the sliders work on the corrected colours.
  assert.deepEqual(on({ match: { gain: [0.5, 1, 1], bias: [0, 10, 0] }, brightness: 100 }, [100, 100, 100]), [100, 220, 200]);
  // Transparent pixels are left as they are.
  const clear = Uint8ClampedArray.from([10, 20, 30, 0]);
  applyColour(clear, colourMatrix({ brightness: 100 }));
  assert.deepEqual([...clear], [10, 20, 30, 0]);
});

test('distanceTo finds the nearest pixel of a set', () => {
  const w = 7;
  const h = 6;
  const set = new Uint8Array(w * h);
  set[1 * w + 1] = 1;
  set[5 * w + 6] = 1;
  const { distance, nearest } = distanceTo(set, w, h);
  assert.equal(distance[1 * w + 1], 0);
  assert.equal(distance[5 * w + 4], 2);
  assert.equal(nearest[5 * w + 4], 5 * w + 6);
  assert.ok(Math.abs(distance[4 * w + 4] - Math.hypot(2, 1)) < 1e-6);
  assert.equal(nearest[0], 1 * w + 1);
  const none = distanceTo(new Uint8Array(4), 2, 2);
  assert.equal(none.distance[0], Infinity);
  assert.equal(none.nearest[3], -1);
});

test('blurPlane spreads a point and leaves an even plane as it is', () => {
  const w = 21;
  const plane = new Float32Array(w * w);
  plane[10 * w + 10] = 100;
  blurPlane(plane, w, w, 2);
  const sum = plane.reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `nothing lost: ${sum}`);
  assert.ok(plane[10 * w + 10] < 10 && plane[10 * w + 12] > 1);
  const even = new Float32Array(25).fill(7);
  blurPlane(even, 5, 5, 3);
  assert.ok(even.every((v) => Math.abs(v - 7) < 1e-4));
});

test('refineEdge pulls an edge in, softens it, and gives its rim the colour inside', () => {
  const w = 20;
  const box = { x: 5, y: 5, w: 10, h: 10 };
  const shrunk = refineEdge(square(w, w, box), w, w, { shrink: 1 });
  assert.equal(solidCount(shrunk), 8 * 8, 'one pixel off each side');
  assert.equal(px(shrunk, w, 5, 10)[3], 0);
  assert.equal(px(shrunk, w, 6, 10)[3], 255);

  const soft = refineEdge(square(w, w, box), w, w, { soften: 2 });
  const edge = px(soft, w, 5, 10);
  const out = px(soft, w, 4, 10);
  assert.ok(edge[3] > 100 && edge[3] < 250, `the edge fades: ${edge}`);
  assert.ok(out[3] > 0 && out[3] < edge[3], `and reaches just past it: ${out}`);
  assert.deepEqual(out.slice(0, 3), [200, 30, 30], 'in the colour of what is next to it, not of the clear background');
  assert.equal(px(soft, w, 10, 10)[3], 255, 'the middle stays solid');

  // A red square with a white rim, cut out of a white background.
  const haloed = square(w, w, box, [255, 255, 255, 255]);
  for (let y = 6; y < 14; y++) for (let x = 6; x < 14; x++) haloed.set([200, 30, 30, 255], (y * w + x) * 4);
  refineEdge(haloed, w, w, { rim: 1 });
  assert.deepEqual(px(haloed, w, 5, 9), [200, 30, 30, 255]);
  assert.deepEqual(px(haloed, w, 0, 0), [0, 0, 0, 0], 'the background is not touched');

  const empty = new Uint8ClampedArray(16);
  assert.deepEqual([...refineEdge(empty, 2, 2, { shrink: 2, soften: 2, rim: 2 })], [...new Uint8ClampedArray(16)]);
});

test('finishPixels does the edge, then the colours', () => {
  const w = 12;
  const rgba = square(w, w, { x: 2, y: 2, w: 8, h: 8 }, [100, 100, 100, 255]);
  finishPixels(rgba, w, w, { shrink: 1, brightness: 100 });
  assert.equal(solidCount(rgba), 6 * 6);
  assert.deepEqual(px(rgba, w, 5, 5), [200, 200, 200, 255]);
  const same = square(w, w, { x: 2, y: 2, w: 8, h: 8 });
  assert.deepEqual([...finishPixels(same.slice(), w, w, null)], [...same]);
});

test('shadowPlan: none without a shadow; its reach follows the size it is drawn at', () => {
  assert.equal(shadowPlan(null, 1000), null);
  assert.equal(shadowPlan({ spread: 1 }, 1000), null);
  const big = shadowPlan({ shadow: 0.5, spread: 0.5 }, 4000);
  const small = shadowPlan({ shadow: 0.5, spread: 0.5 }, 1000);
  assert.ok(Math.abs(big.sigma - small.sigma * 4) < 1e-9);
  assert.ok(big.dy > 0, 'the light comes from above');
  assert.equal(big.opacity, 0.5);
  assert.ok(shadowPlan({ shadow: 0.5, spread: 1 }, 1000).sigma > small.sigma);
});

test('shrinkPixels averages, and a clear background lends nothing to an edge', () => {
  const rgba = Uint8ClampedArray.from([
    255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0,
    255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0
  ]);
  const out = shrinkPixels(rgba, 4, 2, 2, 1);
  assert.deepEqual([...out.slice(0, 4)], [128, 0, 128, 255]);
  assert.deepEqual([...out.slice(4)], [0, 0, 0, 0]);
  // A red pixel next to a clear one: half as solid, still red.
  const edge = shrinkPixels(Uint8ClampedArray.from([200, 0, 0, 255, 0, 0, 0, 0]), 2, 1, 1, 1);
  assert.deepEqual([...edge], [200, 0, 0, 128]);
  // A ratio that is not a whole number: every pixel of the larger picture counts once in all.
  const grey = new Uint8ClampedArray(7 * 3 * 4).fill(90);
  const shrunk = shrinkPixels(grey, 7, 3, 3, 2);
  assert.ok([...shrunk].every((v) => v === 90));
});

test('measureMatch finds how one rendering\'s colours differ from another\'s, past the pixels that differ in what they show', () => {
  const n = 3000;
  const source = new Uint8Array(n * 3);
  const target = new Uint8Array(n * 3);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const x = 20 + rand() * 200;
      source[i * 3 + c] = x;
      target[i * 3 + c] = Math.round([0.9 * x + 12, x - 8, 1.1 * x - 5][c]);
    }
    // One in ten shows something else altogether.
    if (i % 10 === 0) for (let c = 0; c < 3; c++) target[i * 3 + c] = rand() * 255;
  }
  const m = measureMatch(source, target);
  assert.ok(Math.abs(m.gain[0] - 0.9) < 0.03 && Math.abs(m.bias[0] - 12) < 4, JSON.stringify(m));
  assert.ok(Math.abs(m.gain[1] - 1) < 0.03 && Math.abs(m.bias[1] + 8) < 4, JSON.stringify(m));
  assert.ok(Math.abs(m.gain[2] - 1.1) < 0.03 && Math.abs(m.bias[2] + 5) < 4, JSON.stringify(m));
  assert.ok(m.after < m.before, 'the corrected colours are closer');
  assert.equal(m.samples, n);
  assert.equal(measureMatch(new Uint8Array(30), new Uint8Array(30)), null, 'too few to go by');
});

test('figurePairs takes the figure where the model drew it and the piece is not, away from every edge', () => {
  const w = 30;
  // The model's picture: all solid. The piece: a block on the right. The real base: solid but for the bottom rows.
  const first = square(w, w, { x: 0, y: 0, w, h: w }, [100, 110, 120, 255]);
  const now = square(w, w, { x: 20, y: 0, w: 10, h: w });
  const figure = square(w, w, { x: 0, y: 0, w, h: 24 }, [90, 100, 130, 255]);
  const { source, target } = figurePairs(first, now, figure, w, w, { margin: 3, limit: 1e6 });
  // Three pixels clear of every edge: x from 3 to 16 (the piece starts at 20), y from 3 to 20 (the base ends at 24).
  assert.equal(source.length / 3, 14 * 18);
  assert.deepEqual([...source.slice(0, 3)], [100, 110, 120]);
  assert.deepEqual([...target.slice(0, 3)], [90, 100, 130]);
  const few = figurePairs(first, now, figure, w, w, { margin: 3, limit: 100 });
  assert.ok(few.source.length / 3 < 14 * 18, 'a large picture is sampled, not read whole');
});
