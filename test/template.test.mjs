import test from 'node:test';
import assert from 'node:assert/strict';
import { KEYS, SHAPES, canvasIn, differenceLayer, pickKey, templatePlan } from '../scripts/core/template.mjs';

function blank(width, height) {
  return new Uint8ClampedArray(width * height * 4);
}
function rect(rgba, width, x0, y0, x1, y1, colour) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) rgba.set(colour, (y * width + x) * 4);
}
const alphaAt = (rgba, width, x, y) => rgba[(y * width + x) * 4 + 3];
/** A repeatable stream of small numbers in ±amount. */
function jitter(amount, seed = 1) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return Math.round(((s >>> 16) / 65535 - 0.5) * 2 * amount);
  };
}

test('a canvas in a standard shape needs no padding; any other is centred in the nearest one', () => {
  const plain = templatePlan({ width: 2304, height: 4096 });
  assert.equal(plain.shape, '9:16');
  assert.deepEqual([plain.width, plain.height], [1152, 2048]);
  assert.deepEqual([plain.x, plain.y, plain.w, plain.h], [0, 0, 1152, 2048]);

  // Narrower than 9:16: the nearest shape is still 9:16, and the canvas is padded left and right.
  const narrow = templatePlan({ width: 1000, height: 2100 });
  assert.equal(narrow.shape, '9:16');
  assert.equal(narrow.height, 2048);
  assert.equal(narrow.width, Math.round(2100 * (9 / 16) * (2048 / 2100)));
  assert.ok(narrow.x > 0 && narrow.y === 0);
  assert.ok(Math.abs(narrow.w / narrow.h - 1000 / 2100) < 1e-9, 'the canvas keeps its own shape');
  assert.ok(Math.abs(narrow.x * 2 + narrow.w - narrow.width) < 1e-9, 'centred');

  // Wider than tall, padded above and below.
  const wide = templatePlan({ width: 1500, height: 1000 });
  assert.equal(wide.shape, '3:2');
  assert.deepEqual([wide.x, wide.y], [0, 0]);
  const odd = templatePlan({ width: 1850, height: 1000 });
  assert.equal(odd.shape, '16:9');
  assert.ok(odd.y > 0 && odd.x === 0);
  assert.ok(Math.abs(odd.w / odd.h - 1.85) < 1e-9);

  // A small base is not blown up.
  const small = templatePlan({ width: 300, height: 400 });
  assert.deepEqual([small.width, small.height, small.shape], [300, 400, '3:4']);
  assert.ok(SHAPES.every(([w, h]) => templatePlan({ width: w * 100, height: h * 100 }).shape === `${w}:${h}`));
});

test('the canvas is found again in a picture of any size, and a changed shape is noticed', () => {
  const plan = templatePlan({ width: 1000, height: 2100 });
  const same = canvasIn(plan, { width: plan.width, height: plan.height });
  assert.deepEqual([same.x, same.y, same.width, same.height], [Math.round(plan.x), 0, Math.round(plan.w), 2048]);
  assert.ok(same.sameShape);
  // Half the size.
  const half = canvasIn(plan, { width: plan.width / 2, height: plan.height / 2 });
  assert.ok(Math.abs(half.x - plan.x / 2) <= 1 && Math.abs(half.width - plan.w / 2) <= 1 && half.height === 1024);
  assert.ok(half.sameShape);
  // A generator that drew a square instead.
  assert.equal(canvasIn(plan, { width: 1024, height: 1024 }).sameShape, false);
  // Never past the picture's edge.
  const edge = canvasIn(templatePlan({ width: 900, height: 1600 }), { width: 767, height: 1365 });
  assert.ok(edge.x + edge.width <= 767 && edge.y + edge.height <= 1365);
});

test('the key colour is the one furthest from the figure\'s colours', () => {
  const skin = blank(20, 20);
  rect(skin, 20, 2, 2, 17, 17, [224, 180, 150, 255]);
  // Skin is nearest yellow and magenta; green, blue and cyan are as far from it as each other, and the first wins.
  assert.equal(pickKey(skin, 20, 20).name, 'green');
  // A figure in magenta and green clothes is not put on either, nor on the cyan and blue that are near them.
  const loud = blank(20, 20);
  rect(loud, 20, 0, 0, 19, 9, [250, 10, 240, 255]);
  rect(loud, 20, 0, 10, 19, 19, [10, 240, 20, 255]);
  assert.equal(pickKey(loud, 20, 20).name, 'yellow');
  // Nothing to go by: the first.
  assert.equal(pickKey(blank(4, 4), 4, 4).name, KEYS[0].name);
});

/** A figure (a skin-coloured body with darker shorts), and the same wearing a red robe that reaches past its sides. */
function scene({ noise = 0, shift = 0 } = {}) {
  const width = 80;
  const height = 120;
  const template = blank(width, height);
  rect(template, width, 30, 10, 49, 109, [224, 180, 150, 255]);
  rect(template, width, 30, 60, 49, 75, [240, 235, 220, 255]);
  const generated = blank(width, height);
  // The figure as the generator redrew it: a pixel or so off, and never quite the same colours.
  const j = jitter(noise);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = x - shift;
      if (sx < 0 || sx >= width) continue;
      const p = (y * width + sx) * 4;
      if (!template[p + 3]) continue;
      generated.set([template[p] + j(), template[p + 1] + j(), template[p + 2] + j(), 255], (y * width + x) * 4);
    }
  }
  // The robe: over the torso and hips, wider than the body.
  const robe = { x0: 22, y0: 30, x1: 57, y1: 90 };
  for (let y = robe.y0; y <= robe.y1; y++) for (let x = robe.x0; x <= robe.x1; x++) generated.set([150 + j(), 30 + j(), 40 + j(), 255], (y * width + x) * 4);
  return { width, height, template, generated, robe };
}

/** How much of the robe was found, and how much of what was found is robe. */
function score(layer, { width, height, robe }) {
  let hit = 0;
  let found = 0;
  let area = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= robe.x0 && x <= robe.x1 && y >= robe.y0 && y <= robe.y1;
      const on = alphaAt(layer, width, x, y) >= 128;
      if (inside) area++;
      if (on) found++;
      if (on && inside) hit++;
    }
  }
  return { recall: hit / area, precision: found ? hit / found : 0 };
}

test('what a generator added is what differs from the template', () => {
  const s = scene();
  const layer = differenceLayer(s.generated, s.template, s.width, s.height);
  const { recall, precision } = score(layer, s);
  assert.ok(recall > 0.99, `the whole robe (${recall})`);
  assert.ok(precision > 0.93, `and little else (${precision})`);
  assert.equal(alphaAt(layer, s.width, 40, 20), 0, 'the chest above it is not part of it');
  assert.equal(alphaAt(layer, s.width, 40, 100), 0, 'nor the legs below');
  assert.equal(alphaAt(layer, s.width, 25, 50), 255, 'the part beside the body is');
  // The layer has the generated picture's colours.
  const p = (50 * s.width + 40) * 4;
  assert.deepEqual([...layer.slice(p, p + 3)], [150, 30, 40]);
});

test('a figure redrawn a little differently is still the figure', () => {
  // Noise in every colour, and the whole figure a pixel to the right.
  const s = scene({ noise: 12, shift: 1 });
  const layer = differenceLayer(s.generated, s.template, s.width, s.height);
  const { recall, precision } = score(layer, s);
  assert.ok(recall > 0.99, `the whole robe (${recall})`);
  assert.ok(precision > 0.93, `and little else (${precision})`);
  assert.equal(alphaAt(layer, s.width, 40, 20), 0);
  // The sliver of body that now pokes out past the template's edge is too thin to keep.
  assert.equal(alphaAt(layer, s.width, 50, 15), 0, 'no outline of the shifted body');
  // With no slack and no cleaning, the redrawn body would all count as added.
  const strict = differenceLayer(s.generated, s.template, s.width, s.height, { tolerance: 2, clean: 0, specks: 0 });
  assert.ok(score(strict, s).precision < 0.9);
});

test('holes are filled and specks dropped', () => {
  const s = scene();
  // A patch of the robe that happens to be skin-coloured, over skin: no different from the template there.
  rect(s.generated, s.width, 38, 40, 40, 42, [224, 180, 150, 255]);
  // And a stray dot on the leg.
  rect(s.generated, s.width, 40, 100, 40, 100, [20, 20, 200, 255]);
  const layer = differenceLayer(s.generated, s.template, s.width, s.height, { specks: 0.002 });
  assert.equal(alphaAt(layer, s.width, 39, 41), 255, 'the hole is part of the robe');
  assert.equal(alphaAt(layer, s.width, 40, 100), 0, 'the dot is gone');
  // A picture with nothing added gives nothing.
  const none = differenceLayer(s.template, s.template, s.width, s.height);
  assert.ok(none.every((v, i) => i % 4 !== 3 || v === 0));
});

test('a part of the addition that is nearly the figure\'s colour is kept when it joins the rest', () => {
  const s = scene({ noise: 6 });
  const nearlySkin = [199, 155, 125, 255];
  // A strap hanging from the robe down the leg, and a patch of the same colour on the chest, apart from the robe.
  rect(s.generated, s.width, 36, 91, 43, 104, nearlySkin);
  rect(s.generated, s.width, 34, 14, 44, 20, nearlySkin);
  const layer = differenceLayer(s.generated, s.template, s.width, s.height);
  assert.equal(alphaAt(layer, s.width, 40, 98), 255, 'the strap belongs to the robe');
  assert.equal(alphaAt(layer, s.width, 39, 17), 0, 'the patch on its own is the figure, redrawn a little off');
  assert.equal(alphaAt(layer, s.width, 48, 98), 0, 'and the leg beside the strap is not taken along');
  // Without the allowance, only what is plainly different counts.
  const plain = differenceLayer(s.generated, s.template, s.width, s.height, { reach: 1 });
  assert.equal(alphaAt(plain, s.width, 40, 98), 0);
  assert.equal(alphaAt(plain, s.width, 40, 50), 255);
});
