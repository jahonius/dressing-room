import test from 'node:test';
import assert from 'node:assert/strict';
import { FULL, cleanFit, cleanFrame, coverPosition, defaultFit, defaultTokenFrame, enlargement, fitBox, fitCorners, fitLike, fitMatrix, fitWithPointAt, framePlan, invertMatrix, layerPoint, padFrame, pointInFrame, pointOnLayer, proportionalHeight, sameCanvas, unionBox } from '../scripts/core/fit.mjs';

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

test('layerPoint agrees with the matrix that draws the layer, mirrored and turned', () => {
  const layer = { width: 300, height: 500 };
  for (const fit of [{ x: 0.4, y: 0.3, w: 0.5, h: 0.6, rot: 0, flip: false }, { x: 0.55, y: 0.45, w: 0.3, h: 0.7, rot: 25, flip: true }, { x: 0.5, y: 0.5, w: 1.2, h: 0.4, rot: -110, flip: false }]) {
    const [a, b, c, d, e, f] = fitMatrix(fit, layer, 1000, 2000);
    for (const point of [{ u: 0, v: 0 }, { u: 1, v: 0 }, { u: 0.3, v: 0.8 }, { u: 0.5, v: 0.5 }]) {
      const px = point.u * layer.width;
      const py = point.v * layer.height;
      const at = layerPoint(fit, point, 1000, 2000);
      near(at.x * 1000, a * px + c * py + e, 1e-6);
      near(at.y * 2000, b * px + d * py + f, 1e-6);
      // And back again.
      const back = pointOnLayer(fit, at, 1000, 2000);
      near(back.u, point.u, 1e-9);
      near(back.v, point.v, 1e-9);
    }
  }
  // The centre of the layer is the fit's own centre.
  assert.deepEqual(layerPoint({ x: 0.3, y: 0.7, w: 0.2, h: 0.2, rot: 40, flip: true }, { u: 0.5, v: 0.5 }, 800, 600), { x: 0.3, y: 0.7 });
});

test('fitWithPointAt holds a pinned point still through sizing, turning and mirroring', () => {
  const W = 1000;
  const H = 2000;
  const start = { x: 0.5, y: 0.4, w: 0.4, h: 0.5, rot: 10, flip: false };
  const pin = { u: 0.5, v: 0.1 };   // a collar, near the top
  const held = layerPoint(start, pin, W, H);
  for (const change of [{ w: 0.6, h: 0.75 }, { w: 0.2 }, { rot: -35 }, { flip: true }, { w: 0.9, h: 0.3, rot: 170, flip: true }]) {
    const next = fitWithPointAt({ ...start, ...change }, pin, held, W, H);
    const now = layerPoint(next, pin, W, H);
    near(now.x, held.x, 1e-12);
    near(now.y, held.y, 1e-12);
    // Only the position was touched.
    for (const k of ['w', 'h', 'rot', 'flip']) assert.equal(next[k], cleanFit({ ...start, ...change })[k]);
  }
  // Growing a piece pinned near its top pushes its centre down, not up.
  const grown = fitWithPointAt({ ...start, rot: 0, w: 0.8, h: 1 }, pin, layerPoint({ ...start, rot: 0 }, pin, W, H), W, H);
  assert.ok(grown.y > start.y);
  // With the pin in the very middle, nothing moves.
  const middle = fitWithPointAt({ ...start, w: 0.9, rot: 77 }, { u: 0.5, v: 0.5 }, { x: start.x, y: start.y }, W, H);
  near(middle.x, start.x, 1e-12);
  near(middle.y, start.y, 1e-12);
});

test('invertMatrix undoes a placement', () => {
  const m = fitMatrix({ x: 0.4, y: 0.6, w: 0.3, h: 0.5, rot: 25, flip: true }, { width: 300, height: 700 }, 900, 1600);
  const inv = invertMatrix(m);
  const apply = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];
  const [x, y] = apply(m, 120, 333);
  const [u, v] = apply(inv, x, y);
  assert.ok(Math.abs(u - 120) < 1e-6 && Math.abs(v - 333) < 1e-6);
  assert.equal(invertMatrix([0, 0, 0, 0, 1, 1]), null);
});

test('enlargement: how much a piece is stretched past its own picture in the portrait and the token', () => {
  const base = { width: 1000, height: 2000, bounds: { x: 0, y: 0, w: 1, h: 1 }, token: { x: 0.3, y: 0, w: 0.4, h: 0.2 } };
  // Drawn at the base's own scale: the portrait (2000 px tall, shown at 1000) halves it; the token (400 px, shown at 400) keeps it.
  const own = enlargement({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, { width: 500, height: 1000 }, base, { portrait: 1000, token: 400 });
  assert.ok(Math.abs(own.portrait - 1000 / (2000 * 1.04)) < 1e-6, JSON.stringify(own));
  assert.ok(Math.abs(own.token - 1) < 1e-6);
  // A small picture stretched over the same place: twice as soft.
  const small = enlargement({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, { width: 250, height: 500 }, base, { portrait: 1000, token: 400 });
  assert.ok(Math.abs(small.token - 2) < 1e-6);
  assert.equal(enlargement({}, { width: 0, height: 10 }, base, { portrait: 1, token: 1 }), null);
});
