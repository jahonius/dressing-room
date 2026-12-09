import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bringAllBack, brushStroke, cropSnapshot, fillPatch, ghostInto, joinBoxes, putSnapshot, sameAsSnapshot, snapshot, startWork,
  workState
} from '../scripts/core/paint.mjs';

/** An opaque grey picture. */
function picture(width, height, alpha = 255) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([120, 130, 140, alpha], i * 4);
  return rgba;
}
const start = (width, height, alpha) => startWork(picture(width, height, alpha), width, height);
const frontAt = (work, x, y) => work.front[(y * work.width + x) * 4 + 3];
const behindAt = (work, x, y) => work.behind[(y * work.width + x) * 4 + 3];
/** Paint a rectangle of a picture one colour. */
function paintRect(rgba, width, x0, y0, x1, y1, colour) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) rgba.set(colour, (y * width + x) * 4);
}

test('a stroke erases along its line and nowhere else, with a soft edge', () => {
  const work = start(40, 30);
  const box = brushStroke(work, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4);
  assert.equal(frontAt(work, 20, 15), 0, 'the middle of the stroke is gone');
  assert.equal(frontAt(work, 10, 15), 0, 'so is its start');
  assert.equal(frontAt(work, 20, 5), 255, 'well off the line nothing changed');
  assert.equal(frontAt(work, 2, 15), 255, 'nor beyond its end');
  // The edge: a row whose centre is three quarters of a pixel inside the brush keeps a quarter of its alpha.
  assert.equal(frontAt(work, 20, 11), 64, 'a soft edge');
  assert.equal(frontAt(work, 20, 10), 255, 'and the row beyond it is whole');
  // The box reported is exactly the box of what changed.
  let minX = 99, minY = 99, maxX = -1, maxY = -1;
  for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) {
    if (frontAt(work, x, y) === 255) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  assert.deepEqual(box, { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
  assert.ok(box.width > 20 && box.height >= 8 && box.height <= 10);
  // Colours are untouched, and nothing went behind.
  assert.deepEqual([...work.front.slice(0, 3)], [120, 130, 140]);
  assert.deepEqual(workState(work), { changed: true, behind: false });
});

test('going over a spot again changes nothing more, whatever the tool', () => {
  for (const action of ['erase', 'behind']) {
    const work = start(40, 30);
    brushStroke(work, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4, action);
    const once = snapshot(work);
    assert.equal(brushStroke(work, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4, action), null, action);
    assert.ok(sameAsSnapshot(work, once), action);
  }
  const work = start(40, 30);
  brushStroke(work, { x: 10, y: 15 }, { x: 30, y: 15 }, 6);
  brushStroke(work, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 3, 'restore');
  const once = snapshot(work);
  assert.equal(brushStroke(work, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 3, 'restore'), null);
  assert.ok(sameAsSnapshot(work, once));
});

test('bringing back restores exactly what was there, soft pixels included', () => {
  const first = picture(40, 30);
  // A picture with an edge of its own: one half-transparent column.
  for (let y = 0; y < 30; y++) first[(y * 40 + 20) * 4 + 3] = 100;
  const work = startWork(first, 40, 30);
  brushStroke(work, { x: 20, y: 0 }, { x: 20, y: 30 }, 6);
  assert.equal(frontAt(work, 20, 15), 0);
  brushStroke(work, { x: 20, y: 0 }, { x: 20, y: 30 }, 9, 'restore');
  assert.deepEqual([...work.front], [...first], 'the picture is as it first was');
  assert.deepEqual(workState(work), { changed: false, behind: false });
  // Bringing back never makes a pixel more opaque than it first was.
  brushStroke(work, { x: 20, y: 15 }, { x: 20, y: 15 }, 5, 'restore');
  assert.equal(frontAt(work, 20, 15), 100);
});

test('a dab is a disc, and strokes off the picture are harmless', () => {
  const work = start(20, 20);
  const box = brushStroke(work, { x: 10, y: 10 }, { x: 10, y: 10 }, 3);
  assert.equal(frontAt(work, 10, 10), 0);
  assert.equal(frontAt(work, 10, 5), 255);
  assert.ok(box.width <= 8 && box.height <= 8);
  assert.equal(brushStroke(work, { x: -50, y: -50 }, { x: -40, y: -45 }, 3), null);
  // Half on, half off.
  assert.ok(brushStroke(work, { x: -2, y: 10 }, { x: 3, y: 10 }, 2));
  assert.equal(frontAt(work, 0, 10), 0);
});

test('sending behind moves pixels from the front picture to the one behind, and loses nothing', () => {
  const first = picture(40, 30);
  for (let y = 0; y < 30; y++) first[(y * 40 + 12) * 4 + 3] = 100;
  const work = startWork(first, 40, 30);
  brushStroke(work, { x: 10, y: 15.25 }, { x: 30, y: 15.25 }, 4, 'behind');
  assert.equal(frontAt(work, 20, 15), 0);
  assert.equal(behindAt(work, 20, 15), 255, 'wholly behind in the middle of the stroke');
  assert.equal(behindAt(work, 12, 15), 100, 'a soft pixel is behind as it was, no more');
  assert.equal(frontAt(work, 20, 11) + behindAt(work, 20, 11), 255, 'the edge of the stroke is shared between the two');
  assert.ok(behindAt(work, 20, 11) > 0 && frontAt(work, 20, 11) > 0);
  assert.equal(behindAt(work, 20, 5), 0, 'away from the stroke nothing is behind');
  for (let i = 0; i < work.full.length; i++) assert.equal(work.front[i * 4 + 3] + work.behind[i * 4 + 3], work.full[i]);
  assert.deepEqual([...work.behind.slice(0, 3)], [120, 130, 140], 'the picture behind has the same colours');
  assert.deepEqual(workState(work), { changed: true, behind: true });

  // Erasing takes from both; what was erased does not come back by being sent behind.
  brushStroke(work, { x: 20, y: 0 }, { x: 20, y: 30 }, 2);
  assert.equal(frontAt(work, 20, 15) + behindAt(work, 20, 15), 0);
  assert.equal(frontAt(work, 20, 3), 0);
  brushStroke(work, { x: 20, y: 3 }, { x: 20, y: 3 }, 2, 'behind');
  assert.equal(behindAt(work, 20, 3), 0, 'erased stays erased');
  // Bringing back puts it in front, from behind and from nothing alike.
  brushStroke(work, { x: 0, y: 15 }, { x: 40, y: 15 }, 40, 'restore');
  assert.deepEqual(workState(work), { changed: false, behind: false });
  assert.deepEqual([...work.front], [...first]);
});

test('erasing a pixel shared between front and behind takes from both in proportion', () => {
  const work = start(3, 1);
  work.front[7] = 155;
  work.behind[7] = 100;
  // A dab whose edge runs through the middle of the pixel covers half of it.
  brushStroke(work, { x: 2, y: 0.5 }, { x: 2, y: 0.5 }, 0.5);
  const left = frontAt(work, 1, 0) + behindAt(work, 1, 0);
  assert.ok(left > 110 && left < 140, `about half is left (${left})`);
  assert.ok(Math.abs(frontAt(work, 1, 0) / left - 155 / 255) < 0.02);
});

test('startWork takes colours from the first picture and transparency from the later ones', () => {
  const first = picture(5, 1);
  const front = new Uint8ClampedArray(first);
  front.set([0, 0, 0, 0], 4);          // erased earlier: its colour was lost with it
  front.set([119, 131, 139, 255], 8);  // re-encoded: the colour drifted
  front[15] = 255;
  first[15] = 90;                      // an edge pixel the encoder made a little more opaque: never beyond the first
  front.set([0, 0, 0, 0], 16);         // sent behind earlier
  const behind = new Uint8ClampedArray(20);
  behind.set([121, 129, 141, 255], 16);
  behind[11] = 80;                     // behind as well as wholly in front: there is no room for it
  const work = startWork(first, 5, 1, { front, behind });
  assert.deepEqual([...work.front.slice(4, 8)], [120, 130, 140, 0], 'still erased, and its colour is known again');
  assert.deepEqual([...work.front.slice(8, 12)], [120, 130, 140, 255], 'the first colours, not the drifted ones');
  assert.equal(work.behind[11], 0);
  assert.equal(work.front[15], 90);
  assert.deepEqual([...work.behind.slice(16, 20)], [120, 130, 140, 255], 'what is behind, in the first colours');
  assert.equal(work.front[19], 0);
  assert.deepEqual([...work.full], [255, 255, 255, 90, 255]);
  // Bringing the erased pixel back gives the first picture's pixel.
  brushStroke(work, { x: 1.5, y: 0.5 }, { x: 1.5, y: 0.5 }, 0.5, 'restore');
  assert.deepEqual([...work.front.slice(4, 8)], [120, 130, 140, 255]);
  // With no later pictures, everything is in front.
  assert.deepEqual(workState(startWork(first, 5, 1)), { changed: false, behind: false });
});

test('a patch of one colour goes at a click: all of it, and nothing of the colours beside it', () => {
  // A red garment with a skin-coloured neck in it, bounded by a dark line; a second skin patch elsewhere.
  const width = 40;
  const height = 30;
  const first = picture(width, height);
  paintRect(first, width, 0, 0, 39, 29, [150, 30, 40, 255]);
  paintRect(first, width, 9, 4, 21, 16, [30, 20, 20, 255]);
  paintRect(first, width, 10, 5, 20, 15, [224, 180, 150, 255]);
  paintRect(first, width, 30, 20, 35, 25, [224, 180, 150, 255]);
  // Shading on the neck, within the tolerance; and on its rim one pixel that is four parts neck to one part line.
  paintRect(first, width, 10, 12, 20, 15, [210, 168, 140, 255]);
  first.set([185, 148, 124, 255], (10 * width + 9) * 4);
  const work = startWork(first, width, height);
  const box = fillPatch(work, { x: 15.4, y: 8.7 }, 28);
  assert.deepEqual(box, { x: 9, y: 5, width: 12, height: 11 });
  for (let y = 5; y <= 15; y++) for (let x = 10; x <= 20; x++) assert.equal(frontAt(work, x, y), 0, `${x},${y}`);
  assert.equal(frontAt(work, 9, 5), 255, 'the line around it stays');
  assert.equal(frontAt(work, 5, 5), 255, 'so does the garment');
  assert.equal(frontAt(work, 32, 22), 255, 'and the same colour somewhere it cannot be reached from');
  const rim = frontAt(work, 9, 10);
  assert.ok(rim > 0 && rim < 255, `the blended pixel on the rim goes in part (${rim})`);

  // A tighter tolerance stops at the shading.
  const tight = startWork(first, width, height);
  fillPatch(tight, { x: 15, y: 8 }, 6);
  assert.equal(frontAt(tight, 15, 8), 0);
  assert.equal(frontAt(tight, 15, 13), 255);

  // The same click can send the patch behind, or bring it back.
  assert.equal(fillPatch(work, { x: 15, y: 8 }, 28), null, 'a second click changes nothing');
  fillPatch(work, { x: 15, y: 8 }, 28, 'restore');
  assert.deepEqual(workState(work), { changed: false, behind: false });
  fillPatch(work, { x: 15, y: 8 }, 28, 'behind');
  assert.equal(behindAt(work, 15, 13), 255);
  assert.equal(frontAt(work, 15, 13), 0);
  assert.deepEqual(workState(work), { changed: true, behind: true });

  // Off the picture, or on a hole in it, a click does nothing.
  assert.equal(fillPatch(work, { x: -3, y: 4 }, 28), null);
  assert.equal(fillPatch(work, { x: 400, y: 4 }, 28), null);
  const holed = picture(10, 10);
  holed[(5 * 10 + 5) * 4 + 3] = 0;
  assert.equal(fillPatch(startWork(holed, 10, 10), { x: 5.5, y: 5.5 }, 28), null);
});

test('a patch does not leak through transparent pixels', () => {
  // Two grey islands with a gap of nothing between them.
  const first = picture(21, 5);
  for (let y = 0; y < 5; y++) first[(y * 21 + 10) * 4 + 3] = 0;
  const work = startWork(first, 21, 5);
  assert.deepEqual(fillPatch(work, { x: 3, y: 2 }, 10), { x: 0, y: 0, width: 10, height: 5 });
  assert.equal(frontAt(work, 15, 2), 255);
});

test('snapshots undo a change, whole or by the box that changed', () => {
  const work = start(30, 20);
  const begun = snapshot(work);
  assert.ok(sameAsSnapshot(work, begun));
  const before = snapshot(work);
  const box = joinBoxes(brushStroke(work, { x: 5, y: 5 }, { x: 5, y: 5 }, 3), brushStroke(work, { x: 20, y: 12 }, { x: 22, y: 12 }, 2, 'behind'));
  assert.ok(!sameAsSnapshot(work, begun));
  const undo = cropSnapshot(before, box);
  assert.ok(undo.front.length < begun.front.length, 'only the box is kept');
  assert.deepEqual([undo.x, undo.y, undo.width, undo.height], [box.x, box.y, box.width, box.height]);
  putSnapshot(work, undo);
  assert.ok(sameAsSnapshot(work, begun), 'the cropped snapshot puts everything back');
  // A snapshot of a box, taken directly.
  const part = snapshot(work, { x: 2, y: 2, width: 8, height: 8 });
  brushStroke(work, { x: 5, y: 5 }, { x: 5, y: 5 }, 3);
  putSnapshot(work, part);
  assert.ok(sameAsSnapshot(work, begun));
  // And everything back at once.
  brushStroke(work, { x: 5, y: 5 }, { x: 25, y: 15 }, 3, 'behind');
  brushStroke(work, { x: 5, y: 15 }, { x: 25, y: 5 }, 3);
  bringAllBack(work);
  assert.ok(sameAsSnapshot(work, begun));
  assert.deepEqual(joinBoxes(null, null), null);
  assert.deepEqual(joinBoxes({ x: 1, y: 2, width: 3, height: 4 }, null), { x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(joinBoxes({ x: 1, y: 2, width: 3, height: 4 }, { x: 10, y: 0, width: 2, height: 3 }), { x: 1, y: 0, width: 11, height: 6 });
});

test('the ghost shows what is no longer in front, tinted by where it went', () => {
  const work = start(6, 1);
  brushStroke(work, { x: 1.5, y: 0.5 }, { x: 1.5, y: 0.5 }, 0.5);
  brushStroke(work, { x: 4.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 0.5, 'behind');
  const out = new Uint8ClampedArray(24);
  ghostInto(work, out);
  assert.equal(out[3], 0, 'nothing where the picture is whole');
  assert.ok(out[7] > 100, 'erased shows');
  assert.ok(out[4] > out[6], 'in red');
  assert.ok(out[19] > 100, 'behind shows');
  assert.ok(out[18] > out[16], 'in blue');
  // Only the box asked for is written.
  const part = new Uint8ClampedArray(24);
  ghostInto(work, part, { x: 4, y: 0, width: 1, height: 1 });
  assert.equal(part[7], 0);
  assert.ok(part[19] > 100);
});
