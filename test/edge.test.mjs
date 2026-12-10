import test from 'node:test';
import assert from 'node:assert/strict';
import { WHITE, cleanEdge, cleanPicture, defaultHalo, hexColour, parseColour, removeHalo } from '../scripts/core/edge.mjs';

/**
 * A round figure as one cut from a white page leaves it: skin inside, a dark ink line, and outside that a band of
 * the page's white blended into the ink, solid, as a rough cut keeps it.
 */
function figure({ size = 120, skin = [190, 140, 110], ink = [60, 40, 30], halo = [215, 205, 200], radius = 40, band = 3 } = {}) {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const c = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      let colour = null;
      if (r < radius - band - 3) colour = skin;
      else if (r < radius - band) colour = ink;
      else if (r < radius) colour = halo;
      if (colour) rgba.set([...colour, 255], (y * size + x) * 4);
    }
  }
  return { rgba, size, c, radius, band };
}
const at = (f, x, y) => (y * f.size + x) * 4;
const lum = (rgba, p) => 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
/** Every pixel `from`–`to` out from the middle. */
function ring(f, from, to, fn) {
  for (let y = 0; y < f.size; y++) {
    for (let x = 0; x < f.size; x++) {
      const r = Math.hypot(x + 0.5 - f.c, y + 0.5 - f.c);
      if (r >= from && r < to) fn(at(f, x, y));
    }
  }
}

test('cleanEdge keeps settings within bounds, and is null when they change nothing', () => {
  assert.equal(cleanEdge(null), null);
  assert.equal(cleanEdge({}), null);
  assert.equal(cleanEdge({ halo: 0, colour: '#000000' }), null, 'a colour alone does nothing');
  assert.deepEqual(cleanEdge({ halo: 7.4 }), { halo: 7, colour: [255, 255, 255], shrink: 0, soften: 0 });
  assert.deepEqual(cleanEdge({ halo: 99, shrink: 1.1, soften: -2, colour: '#102030' }), { halo: 24, colour: [16, 32, 48], shrink: 1, soften: 0 });
  assert.deepEqual(cleanEdge({ shrink: 20, colour: [300, -5, 'x'] }), { halo: 0, colour: [255, 255, 255], shrink: 8, soften: 0 });
});

test('colours read and written as #rrggbb', () => {
  assert.deepEqual(parseColour('#fff'), [255, 255, 255]);
  assert.deepEqual(parseColour('0a0B0c'), [10, 11, 12]);
  assert.deepEqual(parseColour([1, 2, 3, 4]), [1, 2, 3]);
  assert.equal(parseColour('white'), null);
  assert.equal(hexColour([255, 128, 0]), '#ff8000');
  assert.equal(hexColour(WHITE), '#ffffff');
});

test('a halo\'s likely width follows the picture\'s size', () => {
  assert.equal(defaultHalo(2304, 4096), 10);
  assert.equal(defaultHalo(300, 400), 2);
  assert.equal(defaultHalo(20000, 20000), 24);
});

test('the white band round a figure goes, and the figure inside stays exactly as it was', () => {
  const f = figure();
  const before = new Uint8ClampedArray(f.rgba);
  const changed = removeHalo(f.rgba, f.size, f.size, { halo: 5 });
  assert.ok(changed > 0);
  // What is left of the band is faint, or dark: no light outline.
  ring(f, f.radius - f.band, f.radius, (p) => {
    const shows = f.rgba[p + 3] / 255;
    assert.ok(shows < 0.5 || lum(f.rgba, p) < 120, `left light and solid: ${[...f.rgba.slice(p, p + 4)]}`);
  });
  // Light, partly, as the ink it was blended from.
  let faint = 0;
  ring(f, f.radius - f.band + 0.5, f.radius - 0.5, (p) => { if (f.rgba[p + 3] > 0 && f.rgba[p + 3] < 255) faint++; });
  assert.ok(faint > 0, 'the band is not simply cut away: what was ink in it stays, faintly');
  // The ink line keeps its colour and stays solid; the skin inside is untouched.
  ring(f, 0, f.radius - f.band - 0.7, (p) => {
    assert.deepEqual([...f.rgba.slice(p, p + 4)], [...before.slice(p, p + 4)]);
  });
  // Outside, nothing appears.
  ring(f, f.radius + 1, f.size, (p) => assert.equal(f.rgba[p + 3], 0));
});

test('a figure as light as the background is left as it was: nothing can tell them apart', () => {
  const f = figure({ skin: [245, 243, 238], ink: [240, 238, 232], halo: [250, 250, 250] });
  const before = new Uint8ClampedArray(f.rgba);
  assert.equal(removeHalo(f.rgba, f.size, f.size, { halo: 5 }), 0);
  assert.deepEqual(f.rgba, before);
});

test('a dark background\'s halo, when the figure was cut from that', () => {
  const f = figure({ skin: [200, 170, 140], ink: [200, 170, 140], halo: [70, 60, 50] });
  removeHalo(f.rgba, f.size, f.size, { halo: 5, colour: [0, 0, 0] });
  ring(f, f.radius - f.band + 0.5, f.radius, (p) => {
    assert.ok(f.rgba[p + 3] < 255 * 0.5, `the dark band is mostly taken out: ${[...f.rgba.slice(p, p + 4)]}`);
    if (f.rgba[p + 3] > 20) assert.ok(lum(f.rgba, p) > 140, 'and what is left has the figure\'s colour');
  });
  // As white, it would be taken as part of the figure: dark against a white page is ink.
  const g = figure({ skin: [200, 170, 140], ink: [200, 170, 140], halo: [70, 60, 50] });
  removeHalo(g.rgba, g.size, g.size, { halo: 5 });
  ring(g, g.radius - g.band + 0.5, g.radius - 0.5, (p) => assert.equal(g.rgba[p + 3], 255));
});

test('a light speck with nothing near it goes; a dark one stays', () => {
  const f = figure();
  const speck = (x, y, colour) => { for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) f.rgba.set([...colour, 255], at(f, x + dx, y + dy)); };
  speck(5, 5, [205, 205, 200]);
  speck(110, 5, [45, 35, 30]);
  removeHalo(f.rgba, f.size, f.size, { halo: 5 });
  assert.ok(f.rgba[at(f, 5, 5) + 3] < 255 * 0.4, `light speck: alpha ${f.rgba[at(f, 5, 5) + 3]}`);
  assert.equal(f.rgba[at(f, 110, 5) + 3], 255, 'a dark speck is line work');
});

test('no halo width, no change; an empty picture, no work', () => {
  const f = figure();
  const before = new Uint8ClampedArray(f.rgba);
  assert.equal(removeHalo(f.rgba, f.size, f.size, { halo: 0 }), 0);
  assert.deepEqual(f.rgba, before);
  const empty = new Uint8ClampedArray(40 * 40 * 4);
  assert.equal(removeHalo(empty, 40, 40, { halo: 5 }), 0);
});

test('cleanPicture takes the halo out, then pulls the edge in', () => {
  const plain = figure();
  const halo = new Uint8ClampedArray(plain.rgba);
  cleanPicture(halo, plain.size, plain.size, { halo: 5 });
  const pulled = new Uint8ClampedArray(plain.rgba);
  const { changed } = cleanPicture(pulled, plain.size, plain.size, { halo: 5, shrink: 2 });
  assert.ok(changed > 0);
  const total = (rgba) => rgba.reduce((sum, v, i) => (i % 4 === 3 ? sum + v : sum), 0);
  assert.ok(total(pulled) < total(halo), 'pulling in takes more away');
  assert.deepEqual(cleanPicture(new Uint8ClampedArray(plain.rgba), plain.size, plain.size, null), { changed: 0 });
});
