import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, unzip, zip } from '../scripts/core/zip.mjs';
import { BUNDLE_FORMAT, MANIFEST, mergeLibrary, packLibrary, readManifest, settle, splitName, storedName } from '../scripts/core/bundle.mjs';
import { cleanLibrary } from '../scripts/core/library.mjs';

const text = (s) => new TextEncoder().encode(s);
/** Bytes that do not compress: a picture's, near enough. */
function noise(n, seed = 1) {
  const out = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

test('crc32 is the standard one', () => {
  assert.equal(crc32(text('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('an archive reads back as it was written, stored or deflated', async () => {
  const entries = [
    { name: 'library.json', data: text(JSON.stringify({ a: 'x'.repeat(4000), b: [1, 2, 3] })) },
    { name: 'files/robe.webp', data: noise(5000) },
    { name: 'files/naïve name – ü.png', data: noise(300, 7) },
    { name: 'files/empty.txt', data: new Uint8Array(0) }
  ];
  for (const compress of [true, false]) {
    const packed = await zip(entries, { compress, date: new Date(2026, 11, 9, 10, 30, 0) });
    const back = await unzip(packed);
    assert.deepEqual(back.map((f) => f.name), entries.map((e) => e.name));
    back.forEach((f, i) => assert.deepEqual([...f.data], [...entries[i].data], f.name));
    // The JSON was worth deflating, the picture was not.
    const stored = entries.reduce((n, e) => n + e.data.length, 0);
    if (compress) assert.ok(packed.length < stored, 'smaller than its contents');
    else assert.ok(packed.length > stored);
  }
});

test('an archive is read from wherever its bytes sit, and damage is noticed', async () => {
  const packed = await zip([{ name: 'a.txt', data: text('hello hello hello hello hello hello hello hello hello hello hello hello') }, { name: 'b.bin', data: noise(200) }]);
  // A view into a larger buffer.
  const padded = new Uint8Array(packed.length + 40);
  padded.set(packed, 17);
  const back = await unzip(padded.subarray(17, 17 + packed.length));
  assert.equal(new TextDecoder().decode(back[0].data).slice(0, 5), 'hello');
  await assert.rejects(unzip(text('this is not an archive, it is a sentence')), /Not a ZIP/);
  // Flip a byte of the stored picture: its checksum no longer matches.
  const broken = new Uint8Array(packed);
  const at = broken.length - 22 - (46 + 5) - (46 + 5) - 10;
  broken[at] ^= 0xff;
  await assert.rejects(unzip(broken), /damaged/);
});

const library = () => cleanLibrary({
  slots: [{ id: 'clothing', name: 'Clothing', z: 20 }, { id: 'hair', name: 'Hair', z: 40 }],
  bases: { figure: { name: 'Figure', src: 'worlds/a/dressing-room/bases/figure.webp', width: 100, height: 200 } },
  pieces: {
    robe: { name: 'Robe', slot: 'clothing', src: 'worlds/a/dressing-room/pieces/clothing/robe-abc123.webp', original: 'worlds/a/dressing-room/pieces/clothing/robe.webp',
      behind: 'worlds/a/dressing-room/pieces/clothing/robe-behind-abc123.webp', sent: true, width: 50, height: 80, fits: { figure: { x: 0.5, y: 0.6, w: 0.5, h: 0.4 } } },
    braid: { name: 'Braid', slot: 'hair', src: 'art/My Hair/Braid%20One.PNG', width: 20, height: 30 },
    twin: { name: 'Twin', slot: 'hair', src: 'other/braid-one.png', width: 20, height: 30 }
  }
});

test('packing names every picture once, and leaves the library otherwise as it was', () => {
  const lib = library();
  const { manifest, files } = packLibrary(lib, '0.3.0');
  assert.equal(manifest.format, BUNDLE_FORMAT);
  assert.equal(manifest.module, '0.3.0');
  assert.equal(files.length, 6);
  assert.equal(new Set(files.map((f) => f.name)).size, 6, 'no two pictures share a name');
  assert.ok(files.every((f) => f.name.startsWith('files/')));
  const packed = manifest.library;
  assert.equal(packed.bases.figure.src, 'files/figure.webp');
  assert.equal(packed.pieces.robe.src, 'files/robe-abc123.webp');
  assert.equal(packed.pieces.robe.original, 'files/robe.webp');
  assert.equal(packed.pieces.robe.behind, 'files/robe-behind-abc123.webp');
  assert.equal(packed.pieces.robe.sent, true);
  // Two files that would get the same name get different ones.
  assert.equal(packed.pieces.braid.src, 'files/braid-one.png');
  assert.equal(packed.pieces.twin.src, 'files/braid-one-2.png');
  assert.deepEqual(packed.pieces.robe.fits, lib.pieces.robe.fits);
  assert.deepEqual(packed.slots, lib.slots);
  // The library given was not changed.
  assert.equal(lib.bases.figure.src, 'worlds/a/dressing-room/bases/figure.webp');
  // It survives the trip through JSON.
  assert.deepEqual(readManifest(JSON.stringify(manifest)), packed);
});

test('a manifest that is not one is refused', () => {
  assert.throws(() => readManifest('{'), /not a library/);
  assert.throws(() => readManifest('{"format":"something-else","library":{}}'), /not a library/);
  assert.throws(() => readManifest(JSON.stringify({ format: BUNDLE_FORMAT, version: 99, library: {} })), /newer/);
  assert.equal(MANIFEST, 'library.json');
});

test('bringing a bundle into an empty library gives the library it was made from', () => {
  const lib = library();
  const { manifest, files } = packLibrary(lib);
  const incoming = readManifest(JSON.stringify(manifest));
  const merged = mergeLibrary(cleanLibrary({ slots: [{ id: 'hair', name: 'Hair of my own', z: 45 }] }), incoming);
  assert.deepEqual(merged.added, { slots: 1, bases: 1, pieces: 3 });
  assert.deepEqual(merged.kept, { slots: 1, bases: 0, pieces: 0 });
  assert.equal(merged.pending.length, 6);
  // Every picture is put where the importing world keeps its own.
  const paths = new Map(files.map((f) => [f.name, `worlds/b/dressing-room/${f.name.slice(6)}`]));
  assert.deepEqual(settle(merged.library, merged.pending, paths), []);
  const out = merged.library;
  assert.equal(out.bases.figure.src, 'worlds/b/dressing-room/figure.webp');
  assert.equal(out.pieces.robe.behind, 'worlds/b/dressing-room/robe-behind-abc123.webp');
  assert.equal(out.pieces.robe.sent, true);
  assert.deepEqual(out.pieces.robe.fits, lib.pieces.robe.fits);
  assert.equal(out.slots.find((s) => s.id === 'hair').name, 'Hair of my own', 'a slot that was there keeps its settings');
  assert.ok(out.slots.some((s) => s.id === 'clothing'));
  assert.deepEqual(cleanLibrary(out), out, 'the result is a valid library');
});

test('what is there already is kept, or replaced when asked', () => {
  const mine = library();
  mine.pieces.robe.fits.figure = { x: 0.1, y: 0.1, w: 0.2, h: 0.2, rot: 0, flip: false };
  mine.pieces.robe.fits.other = { x: 0.3, y: 0.3, w: 0.3, h: 0.3, rot: 0, flip: false };
  delete mine.pieces.twin;
  const incoming = readManifest(JSON.stringify(packLibrary(library()).manifest));

  const kept = mergeLibrary(mine, incoming);
  assert.deepEqual(kept.added, { slots: 0, bases: 0, pieces: 1 });
  assert.deepEqual(kept.kept, { slots: 2, bases: 1, pieces: 2 });
  assert.deepEqual(kept.replaced, { slots: 0, bases: 0, pieces: 0 });
  assert.equal(kept.library.pieces.robe.fits.figure.x, 0.1, 'mine is untouched');
  assert.equal(kept.library.pieces.robe.src, mine.pieces.robe.src);
  assert.deepEqual(kept.pending.map((p) => p.id), ['twin'], 'only the new piece needs a picture');

  const replaced = mergeLibrary(mine, incoming, { replace: true });
  assert.deepEqual(replaced.added, { slots: 0, bases: 0, pieces: 1 });
  assert.deepEqual(replaced.replaced, { slots: 0, bases: 1, pieces: 2 });
  assert.equal(replaced.library.pieces.robe.fits.figure.x, 0.5, 'the bundle\'s placement');
  assert.equal(replaced.library.pieces.robe.fits.other.x, 0.3, 'and the one it has nothing to say about is kept');
  assert.equal(replaced.library.pieces.robe.src, 'files/robe-abc123.webp');
  assert.equal(mine.pieces.robe.fits.figure.x, 0.1, 'the library given was not changed');
});

test('a piece whose picture did not arrive is left out; one that lost a lesser picture goes without it', () => {
  const incoming = readManifest(JSON.stringify(packLibrary(library()).manifest));
  const merged = mergeLibrary(cleanLibrary(null), incoming);
  const paths = { 'files/figure.webp': 'b/figure.webp', 'files/robe-abc123.webp': 'b/robe.webp', 'files/robe.webp': 'b/robe-first.webp', 'files/braid-one-2.png': 'b/twin.png' };
  const dropped = settle(merged.library, merged.pending, paths);
  assert.deepEqual(dropped, ['Braid']);
  assert.ok(!merged.library.pieces.braid);
  assert.equal(merged.library.pieces.robe.behind, null);
  assert.equal(merged.library.pieces.robe.sent, false);
  assert.equal(merged.library.pieces.robe.original, 'b/robe-first.webp');
  assert.deepEqual(cleanLibrary(merged.library), merged.library);
});

test('file names are made safe, and marked with their contents', () => {
  assert.deepEqual(splitName('art/My Hair/Braid%20One.PNG?v=3'), { stem: 'braid-one', ext: 'png' });
  assert.deepEqual(splitName('https://example.com/a/b/Übung.webp#x'), { stem: 'ubung', ext: 'webp' });
  assert.deepEqual(splitName('noext'), { stem: 'noext', ext: '' });
  assert.deepEqual(splitName('../../etc/passwd'), { stem: 'passwd', ext: '' });
  assert.deepEqual(splitName(''), { stem: 'picture', ext: '' });
  assert.equal(storedName('files/robe.webp', 0xcbf43926), 'robe-cbf43926.webp');
  assert.equal(storedName('files/robe-cbf43926.webp', 0x12), 'robe-00000012.webp', 'an earlier mark is replaced');
  assert.equal(storedName('files/robe-behind-abc123.webp', 1), 'robe-behind-abc123-00000001.webp', 'only a mark is taken for one');
  // A bundle made, packed, unpacked and read: the whole trip.
  return (async () => {
    const { manifest, files } = packLibrary(library(), '0.3.0');
    const packed = await zip([{ name: MANIFEST, data: text(JSON.stringify(manifest)) }, ...files.map((f, i) => ({ name: f.name, data: noise(100 + i, i + 1) }))]);
    const entries = await unzip(packed);
    const lib = readManifest(new TextDecoder().decode(entries.find((e) => e.name === MANIFEST).data));
    assert.equal(Object.keys(lib.pieces).length, 3);
    for (const p of mergeLibrary(cleanLibrary(null), lib).pending) assert.ok(entries.some((e) => e.name === p.name), p.name);
  })();
});

test('a base\'s original picture travels with it, and its cleaning is dropped if that picture does not', () => {
  const lib = library();
  Object.assign(lib.bases.figure, { src: 'worlds/a/dressing-room/bases/figure-edge-x1.webp', original: 'worlds/a/dressing-room/bases/figure.webp', edge: { halo: 8, colour: [255, 255, 255], shrink: 0, soften: 0 } });
  const { manifest, files } = packLibrary(lib);
  assert.equal(manifest.library.bases.figure.original, 'files/figure.webp');
  assert.equal(manifest.library.bases.figure.src, 'files/figure-edge-x1.webp');
  const incoming = readManifest(JSON.stringify(manifest));
  const merged = mergeLibrary(cleanLibrary({}), incoming);
  assert.ok(merged.pending.some((p) => p.kind === 'base' && p.field === 'original'));
  const all = new Map(files.map((f) => [f.name, `worlds/b/${f.name.slice(6)}`]));
  const whole = structuredClone(merged.library);
  settle(whole, merged.pending, all);
  assert.equal(whole.bases.figure.original, 'worlds/b/figure.webp');
  assert.equal(whole.bases.figure.edge.halo, 8);
  // Without the original picture there is nothing to go back to.
  const some = new Map([...all].filter(([name]) => name !== 'files/figure.webp'));
  const part = structuredClone(merged.library);
  settle(part, merged.pending, some);
  assert.equal(part.bases.figure.src, 'worlds/b/figure-edge-x1.webp');
  assert.equal(part.bases.figure.original, null);
  assert.equal(part.bases.figure.edge, null);
});
