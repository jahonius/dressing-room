import test from 'node:test';
import assert from 'node:assert/strict';
import { FULL, cleanFit, cleanFrame, coverPosition, defaultFit, defaultTokenFrame, fitBox, fitCorners, fitLike, fitMatrix, framePlan, padFrame, pointInFrame, proportionalHeight, sameCanvas, unionBox } from '../scripts/core/fit.mjs';

const base = { width: 900, height: 1600 };
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const apply = ([a, b, c, d, e, f], x, y) => ({ x: a * x + c * y + e, y: b * x + d * y + f });

test('cleanFit fills in and bounds what is stored', () => {
  assert.deepEqual(cleanFit(null), { ...FULL });
  assert.deepEqual(cleanFit({ x: '0.25', w: -0.5, rot: 270, flip: 1 }), { x: 0.25, y: 0.5, w: 0.5, h: 1, rot: -90, flip: true });
  assert.equal(cleanFit({ w: 0 }).w, 0.001);
  assert.equal(cleanFrame({ x: 0, y: 0, w: 0, h: 1 }), null);
  assert.deepEqual(cleanFrame({ x: 0.1, y: 0.2, w: 0.3, h: 0.4, extra: 1 }), { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
});

test('a layer on the base canvas fills it; another is contained and keeps its proportions', () => {
  assert.equal(sameCanvas({ width: 450, height: 800 }, base), true);
  assert.deepEqual(defaultFit({ width: 450, height: 800 }, base), { ...FULL });
  const wide = defaultFit({ width: 400, height: 200 }, base);
  near(wide.w, 1);
  near(wide.h * base.height, 450);
  const tall = defaultFit({ width: 100, height: 400 }, base);
  near(tall.h, 1);
  near(tall.w * base.width, 400);
  near(proportionalHeight(0.5, { width: 200, height: 100 }, base) * base.height, 225);
});

test('fitLike keeps the scale of a sibling from the same sheet', () => {
  const like = { width: 800, height: 1000 };
  const likeFit = { x: 0.4, y: 0.2, w: 0.4, h: proportionalHeight(0.4, like, base), rot: 0, flip: false };
  const fit = fitLike({ width: 400, height: 300 }, like, likeFit, base);
  near(fit.w, 0.2);
  near(fit.h * base.height, 135);
  assert.equal(fit.x, 0.4);
});

test('fitMatrix maps the layer corners onto fitCorners', () => {
  const layer = { width: 200, height: 100 };
  for (const fit of [FULL, { x: 0.3, y: 0.6, w: 0.5, h: 0.1, rot: 30, flip: false }, { x: 0.5, y: 0.5, w: 0.4, h: 0.2, rot: -75, flip: true }]) {
    const m = fitMatrix(fit, layer, base.width, base.height);
    const corners = fitCorners(fit, base.width, base.height);
    const drawn = [[0, 0], [200, 0], [200, 100], [0, 100]].map(([x, y]) => apply(m, x, y));
    // A mirrored layer swaps its left and right corners.
    const want = fit.flip ? [corners[1], corners[0], corners[3], corners[2]] : corners;
    drawn.forEach((p, i) => { near(p.x, want[i].x, 1e-6); near(p.y, want[i].y, 1e-6); });
  }
});

test('fitBox and unionBox', () => {
  assert.deepEqual(fitBox(FULL, 900, 1600), { x: 0, y: 0, width: 900, height: 1600 });
  const turned = fitBox({ x: 0.5, y: 0.5, w: 0.2, h: 0.5, rot: 90 }, 1000, 1000);
  near(turned.width, 500);
  near(turned.height, 200);
  assert.deepEqual(unionBox([{ x: 0, y: 0, width: 10, height: 10 }, null, { x: -5, y: 5, width: 10, height: 20 }]), { x: -5, y: 0, width: 15, height: 25 });
  assert.equal(unionBox([]), null);
});

test('the default token frame is a pixel square over the top of the figure', () => {
  const bounds = { x: 0.27, y: 0.05, w: 0.44, h: 0.9 };
  const frame = defaultTokenFrame(bounds, base);
  near(frame.w * base.width, frame.h * base.height);
  near(frame.x + frame.w / 2, 0.49);
  assert.ok(frame.y <= bounds.y && frame.y >= 0);
  near(frame.w, 0.44 * 0.9);
  // A squat figure on a wide canvas: the square can't be taller than the figure.
  const wide = { width: 1600, height: 900 };
  const f2 = defaultTokenFrame({ x: 0.1, y: 0.2, w: 0.8, h: 0.5 }, wide);
  near(f2.w * wide.width, f2.h * wide.height);
  assert.ok(f2.h <= 0.5 + 1e-9);
  // No bounds: the top of the canvas.
  const f3 = defaultTokenFrame(null, base);
  near(f3.w * base.width, f3.h * base.height);
  near(f3.y, 0);
});

test('framePlan sizes a picture and never enlarges it', () => {
  const plan = framePlan({ x: 0.25, y: 0.1, w: 0.5, h: 0.25 }, base, 256);
  assert.deepEqual([plan.x, plan.y, plan.width, plan.height], [225, 160, 450, 400]);
  assert.equal(plan.outWidth, 256);
  assert.equal(plan.outHeight, 228);
  assert.equal(framePlan({ x: 0, y: 0, w: 0.1, h: 0.1 }, base, 512).scale, 1);
  const padded = padFrame({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, base, 0.1);
  near(padded.w * base.width, 450 + 160);
  near(padded.h * base.height, 800 + 160);
});

test('coverPosition centres a point of a tall image in a squat box', () => {
  const image = { width: 400, height: 1600 };
  const box = { width: 100, height: 100 };
  // Scaled to 100×400: 300 spare. A face at 10% → centre 40px → top can't go above 0.
  assert.deepEqual(coverPosition({ x: 0.5, y: 0.1 }, image, box), { x: 50, y: 0 });
  // At 50%: centre 200 → offset 150 of 300.
  assert.deepEqual(coverPosition({ x: 0.5, y: 0.5 }, image, box), { x: 50, y: 50 });
  near(coverPosition({ x: 0.5, y: 0.25 }, image, box).y, (50 / 300) * 100);
  assert.deepEqual(coverPosition({ x: 0.5, y: 1 }, image, box), { x: 50, y: 100 });
  assert.deepEqual(pointInFrame({ x: 0.5, y: 0.2 }, { x: 0.25, y: 0.1, w: 0.5, h: 0.4 }), { x: 0.5, y: 0.25 });
  assert.deepEqual(pointInFrame({ x: 2, y: -1 }, { x: 0, y: 0, w: 1, h: 1 }), { x: 1, y: 0 });
});
