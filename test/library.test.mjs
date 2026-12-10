import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLibrary, cleanLook, emptyLibrary, fitOn, hashString, isFitted, lookHash, lookLayers, slugify, startingFit, tidyWear, toggleWear, tokenFrameOf, uniqueId, wardrobe } from '../scripts/core/library.mjs';
import { FULL } from '../scripts/core/fit.mjs';

function library() {
  return cleanLibrary({
    slots: [{ id: 'back', name: 'Back', z: -10, multiple: true }, { id: 'clothing', name: 'Clothing', z: 20 }, { id: 'hair', name: 'Hair', z: 40 }, { id: 'accessory', name: 'Accessories', z: 60, multiple: true }],
    bases: { ana: { name: 'Ana', src: 'b/ana.webp', width: 900, height: 1600, bounds: { x: 0.27, y: 0.05, w: 0.44, h: 0.9 } } },
    pieces: {
      robe: { name: 'Robe', slot: 'clothing', src: 'p/robe.webp', width: 500, height: 1400, fits: { ana: { x: 0.5, y: 0.6, w: 0.6, h: 0.7 } } },
      gown: { name: 'Gown', slot: 'clothing', src: 'p/gown.webp', width: 900, height: 1600 },
      braid: { name: 'Braid', slot: 'hair', src: 'p/braid.webp', behind: 'p/braid-back.webp', width: 300, height: 500 },
      ring: { name: 'Ring', slot: 'accessory', src: 'p/ring.webp', width: 50, height: 50 },
      torc: { name: 'Torc', slot: 'accessory', src: 'p/torc.webp', width: 80, height: 60 },
      cloak: { name: 'Cloak', slot: 'back', src: 'p/cloak.webp', width: 900, height: 1600 },
      lost: { name: 'Lost', slot: 'gone', src: 'p/lost.webp' },
      broken: { name: 'No image' }
    }
  });
}

test('slugify and uniqueId', () => {
  assert.equal(slugify('  Daily Noble Braids! '), 'daily-noble-braids');
  assert.equal(slugify('Élan / Çà'), 'elan-ca');
  assert.equal(slugify('???', 'piece'), 'piece');
  assert.equal(uniqueId('Robe', { robe: 1, 'robe-2': 1 }), 'robe-3');
  assert.equal(uniqueId('Robe', new Set()), 'robe');
});

test('cleanLibrary repairs what is stored', () => {
  assert.deepEqual(cleanLibrary(undefined), emptyLibrary());
  const lib = library();
  assert.equal(lib.pieces.broken, undefined);
  assert.equal(lib.pieces.lost.slot, 'back', 'a piece of a missing slot moves to the first slot');
  assert.equal(lib.pieces.braid.behind, 'p/braid-back.webp');
  assert.equal(lib.slots[1].multiple, false);
  const token = lib.bases.ana.token;
  assert.ok(Math.abs(token.w * 900 - token.h * 1600) < 1e-6, 'a base without a token frame gets a square one');
  assert.deepEqual(cleanLibrary(lib), lib, 'cleaning is stable');
});

test('cleanLook', () => {
  assert.equal(cleanLook(null), null);
  assert.equal(cleanLook({ wear: ['robe'] }), null);
  assert.deepEqual(cleanLook({ base: 'ana', wear: ['robe', 'robe', 3], tokenMode: 'weird', tokenFrame: { w: 0 } }),
    { base: 'ana', wear: ['robe'], tokenMode: 'frame', tokenFrame: null });
});

test('one piece per single slot, several per multiple slot', () => {
  const lib = library();
  assert.deepEqual(tidyWear(lib, ['robe', 'ring', 'gown', 'nothing', 'torc', 'ring']), ['ring', 'gown', 'torc']);
  assert.deepEqual(toggleWear(lib, ['robe', 'ring'], 'gown'), ['ring', 'gown']);
  assert.deepEqual(toggleWear(lib, ['robe', 'ring'], 'robe'), ['ring']);
  assert.deepEqual(toggleWear(lib, ['ring'], 'torc'), ['ring', 'torc']);
  assert.deepEqual(toggleWear(lib, ['ring', 'torc'], 'ring'), ['torc']);
});

test('fits: saved, on the base canvas, or by default', () => {
  const lib = library();
  const base = lib.bases.ana;
  assert.equal(isFitted(lib.pieces.robe, base), true);
  assert.equal(isFitted(lib.pieces.gown, base), true, 'drawn on the base canvas');
  assert.equal(isFitted(lib.pieces.braid, base), false);
  assert.deepEqual(fitOn(lib.pieces.gown, base), { ...FULL });
  assert.equal(fitOn(lib.pieces.robe, base).w, 0.6);
  const braid = fitOn(lib.pieces.braid, base);
  assert.ok(Math.abs(braid.w * 900 / (braid.h * 1600) - 300 / 500) < 1e-9, 'contained with its own proportions');
});

test('layers come in drawing order, with behind-images under the base', () => {
  const lib = library();
  const layers = lookLayers(lib, { base: 'ana', wear: ['ring', 'braid', 'robe', 'cloak', 'torc'] });
  assert.deepEqual(layers.map((l) => `${l.kind}:${l.id}`), ['behind:braid', 'piece:cloak', 'base:ana', 'piece:robe', 'piece:braid', 'piece:ring', 'piece:torc']);
  assert.equal(layers[0].src, 'p/braid-back.webp');
  assert.deepEqual(layers[0].fit, layers[4].fit);
  assert.equal(lookLayers(lib, { base: 'nobody', wear: [] }), null);
  assert.equal(lookLayers(lib, null), null);
});

test('the token frame: the look’s own, the base’s, or none for the whole figure', () => {
  const lib = library();
  assert.deepEqual(tokenFrameOf(lib, cleanLook({ base: 'ana' })), lib.bases.ana.token);
  const own = { x: 0.3, y: 0.1, w: 0.2, h: 0.1125 };
  assert.deepEqual(tokenFrameOf(lib, cleanLook({ base: 'ana', tokenFrame: own })), own);
  assert.equal(tokenFrameOf(lib, cleanLook({ base: 'ana', tokenMode: 'figure', tokenFrame: own })), null);
});

test('lookHash changes with anything that changes the pictures, and only then', () => {
  const lib = library();
  const look = cleanLook({ base: 'ana', wear: ['robe', 'braid'] });
  const hash = lookHash(lib, look, { token: 512 });
  assert.match(hash, /^[0-9a-z]+$/);
  assert.equal(lookHash(library(), cleanLook({ base: 'ana', wear: ['braid', 'robe'] }), { token: 512 }), hash, 'wearing order across slots does not matter');
  assert.notEqual(lookHash(lib, look, { token: 256 }), hash);
  assert.notEqual(lookHash(lib, { ...look, wear: ['robe'] }, { token: 512 }), hash);
  assert.notEqual(lookHash(lib, { ...look, tokenMode: 'figure' }, { token: 512 }), hash);
  const moved = library();
  moved.pieces.robe.fits.ana.x = 0.51;
  assert.notEqual(lookHash(moved, look, { token: 512 }), hash);
  const renamed = library();
  renamed.pieces.robe.name = 'Red robe';
  assert.equal(lookHash(renamed, look, { token: 512 }), hash, 'a name is not part of the picture');
  assert.equal(lookHash(lib, { base: 'nobody', wear: [] }), null);
  assert.equal(hashString('a'), hashString('a'));
  assert.notEqual(hashString('a'), hashString('b'));
});

test('wardrobe lists pieces by slot with whether they fit the base', () => {
  const lib = library();
  const rows = wardrobe(lib, 'ana');
  assert.deepEqual(rows.map((r) => r.slot.id), ['back', 'clothing', 'hair', 'accessory']);
  assert.deepEqual(rows[1].pieces.map((p) => [p.piece.id, p.fitted]), [['gown', true], ['robe', true]]);
  assert.deepEqual(rows[2].pieces.map((p) => [p.piece.id, p.fitted]), [['braid', false]]);
});

test('startingFit: a sibling from the same sheet gives the scale, a slot neighbour the place', () => {
  const lib = cleanLibrary({
    bases: { ana: { src: 'b/ana.webp', width: 900, height: 1600 } },
    pieces: {
      one: { slot: 'hair', src: 'p/1.webp', width: 800, height: 1000, origin: 'hair-sheet', fits: { ana: { x: 0.5, y: 0.15, w: 0.24, h: 0.16875 } } },
      two: { slot: 'hair', src: 'p/2.webp', width: 400, height: 400, origin: 'hair-sheet' },
      other: { slot: 'hair', src: 'p/3.webp', width: 2000, height: 1000, origin: 'another-sheet' },
      hat: { slot: 'accessory', src: 'p/hat.webp', width: 300, height: 300 },
      full: { slot: 'clothing', src: 'p/full.webp', width: 450, height: 800 }
    }
  });
  const base = lib.bases.ana;
  assert.deepEqual(startingFit(lib, lib.pieces.one, base), lib.pieces.one.fits.ana);
  const two = startingFit(lib, lib.pieces.two, base);
  assert.ok(Math.abs(two.w - 0.12) < 1e-9, 'half the pixels, half the width');
  assert.ok(Math.abs(two.w * 900 - two.h * 1600) < 1e-6, 'a square piece stays square');
  assert.equal(two.x, 0.5);
  const other = startingFit(lib, lib.pieces.other, base);
  assert.equal(other.w, 0.24, 'another sheet: the neighbour’s width');
  assert.ok(Math.abs(other.w * 900 / (other.h * 1600) - 2) < 1e-6);
  assert.equal(startingFit(lib, lib.pieces.hat, base).w, 1, 'nothing to go by: as large as fits');
  assert.deepEqual(startingFit(lib, lib.pieces.full, base), { ...FULL });
});

test('a piece keeps the picture it had before erasing, and only when it differs', () => {
  const lib = cleanLibrary({
    bases: { b: { src: 'b.webp', width: 100, height: 200 } },
    pieces: {
      erased: { name: 'Erased', slot: 'hair', src: 'pieces/erased-2.webp', original: 'pieces/erased-1.webp' },
      plain: { name: 'Plain', slot: 'hair', src: 'pieces/plain.webp' },
      same: { name: 'Same', slot: 'hair', src: 'pieces/same.webp', original: 'pieces/same.webp' },
      odd: { name: 'Odd', slot: 'hair', src: 'pieces/odd.webp', original: 7 }
    }
  });
  assert.equal(lib.pieces.erased.original, 'pieces/erased-1.webp');
  assert.equal(lib.pieces.plain.original, null);
  assert.equal(lib.pieces.same.original, null);
  assert.equal(lib.pieces.odd.original, null);
  // The look is drawn from the erased picture.
  const layers = lookLayers(lib, { base: 'b', wear: ['erased'], tokenMode: 'frame', tokenFrame: null });
  assert.ok(layers.some((l) => l.src === 'pieces/erased-2.webp'));
  assert.ok(!layers.some((l) => l.src === 'pieces/erased-1.webp'));
});

test('a part sent behind the body is marked as such only when the piece has both pictures it comes from', () => {
  const lib = cleanLibrary({
    bases: { b: { src: 'b.webp', width: 100, height: 200 } },
    pieces: {
      parted: { name: 'Parted', slot: 'hair', src: 'p-2.webp', original: 'p-1.webp', behind: 'p-behind-2.webp', sent: true },
      own: { name: 'Own', slot: 'hair', src: 'o.webp', behind: 'o-behind.webp' },
      claimed: { name: 'Claimed', slot: 'hair', src: 'c.webp', behind: 'c-behind.webp', sent: true },
      cleared: { name: 'Cleared', slot: 'hair', src: 'd-2.webp', original: 'd-1.webp', sent: true }
    }
  });
  assert.equal(lib.pieces.parted.sent, true);
  assert.equal(lib.pieces.own.sent, false);
  assert.equal(lib.pieces.claimed.sent, false, 'with no first picture, the image behind is the piece\'s own');
  assert.equal(lib.pieces.cleared.sent, false, 'and with no image behind there is nothing sent');
  // Either way the image behind is drawn under the body, and a change of it is a change of the look.
  const look = { base: 'b', wear: ['parted'], tokenMode: 'frame', tokenFrame: null };
  const layers = lookLayers(lib, look);
  assert.deepEqual(layers.map((l) => l.kind), ['behind', 'base', 'piece']);
  const before = lookHash(lib, look);
  lib.pieces.parted.behind = 'p-behind-3.webp';
  assert.notEqual(lookHash(lib, look), before);
});

test('a piece keeps its finish and the base it was drawn on; its layers carry the finish', () => {
  const lib = cleanLibrary({
    bases: { ana: { name: 'Ana', src: 'b/ana.webp', width: 900, height: 1600 } },
    pieces: {
      robe: { name: 'Robe', slot: 'clothing', src: 'p/robe.webp', behind: 'p/robe-back.webp', width: 900, height: 1600, drawnOn: 'ana', finish: { shadow: 0.4, hue: 12, bogus: 3 } },
      cape: { name: 'Cape', slot: 'clothing', src: 'p/cape.webp', finish: { spread: 1 }, drawnOn: 7 }
    }
  });
  assert.equal(lib.pieces.robe.drawnOn, 'ana');
  assert.equal(lib.pieces.robe.finish.shadow, 0.4);
  assert.equal(lib.pieces.robe.finish.hue, 12);
  assert.equal('bogus' in lib.pieces.robe.finish, false);
  assert.equal(lib.pieces.cape.finish, null, 'a finish that changes nothing is none');
  assert.equal(lib.pieces.cape.drawnOn, null);
  const layers = lookLayers(lib, { base: 'ana', wear: ['robe'] });
  assert.equal(layers.find((l) => l.kind === 'base').finish, null);
  assert.equal(layers.find((l) => l.kind === 'piece').finish.hue, 12);
  assert.equal(layers.find((l) => l.kind === 'behind').finish.hue, 12);
});

test('lookHash follows a piece\'s finish', () => {
  const make = (finish) => cleanLibrary({
    bases: { ana: { name: 'Ana', src: 'b/ana.webp', width: 900, height: 1600 } },
    pieces: { robe: { name: 'Robe', slot: 'clothing', src: 'p/robe.webp', width: 900, height: 1600, finish } }
  });
  const look = cleanLook({ base: 'ana', wear: ['robe'] });
  const plain = lookHash(make(null), look);
  assert.equal(lookHash(make({}), look), plain);
  assert.equal(lookHash(make({ spread: 0.9 }), look), plain, 'a spread without a shadow draws nothing');
  const shaded = lookHash(make({ shadow: 0.3 }), look);
  assert.notEqual(shaded, plain);
  assert.notEqual(lookHash(make({ shadow: 0.3, spread: 0.9 }), look), shaded);
  assert.notEqual(lookHash(make({ brightness: 5 }), look), plain);
  assert.notEqual(lookHash(make({ shrink: 1 }), look), plain);
});

test('a base keeps the picture its edge was cleaned from, and how', () => {
  const lib = cleanLibrary({
    bases: {
      cleaned: { name: 'Cleaned', src: 'b/cleaned-edge.webp', original: 'b/cleaned.webp', edge: { halo: 9, colour: '#ffffff' }, width: 10, height: 20 },
      same: { name: 'Same', src: 'b/same.webp', original: 'b/same.webp', edge: { halo: 9 }, width: 10, height: 20 },
      plain: { name: 'Plain', src: 'b/plain.webp', width: 10, height: 20 }
    }
  });
  assert.equal(lib.bases.cleaned.original, 'b/cleaned.webp');
  assert.deepEqual(lib.bases.cleaned.edge, { halo: 9, colour: [255, 255, 255], shrink: 0, soften: 0 });
  assert.equal(lib.bases.same.original, null, 'an original that is the picture itself is none');
  assert.equal(lib.bases.same.edge, null, 'and without one there is no cleaning to speak of');
  assert.equal(lib.bases.plain.original, null);
  assert.equal(lib.bases.plain.edge, null);
  // A cleaned picture is a new file: every look on the base is drawn again.
  const look = { base: 'cleaned', wear: [], tokenMode: 'frame', tokenFrame: null };
  const before = lookHash(lib, look, {});
  lib.bases.cleaned.src = 'b/cleaned-edge-2.webp';
  assert.notEqual(lookHash(lib, look, {}), before);
});

test('a piece that takes out the figure it was drawn on has that figure under it, as the generator had it', () => {
  const lib = cleanLibrary({
    slots: [{ id: 'hair', name: 'Hair', z: 40 }],
    bases: {
      figure: { name: 'Figure', src: 'b/figure-edge.webp', original: 'b/figure.webp', edge: { halo: 9 }, width: 100, height: 200 },
      other: { name: 'Other', src: 'b/other.webp', width: 100, height: 200 }
    },
    pieces: {
      locks: { name: 'Locks', slot: 'hair', src: 'p/locks.webp', original: 'p/locks-whole.webp', drawnOn: 'figure', width: 60, height: 80,
        finish: { separate: true }, fits: { figure: { x: 0.5, y: 0.3, w: 0.6, h: 0.4 }, other: { x: 0.52, y: 0.31, w: 0.6, h: 0.4 } } },
      plain: { name: 'Plain', slot: 'hair', src: 'p/plain.webp', width: 60, height: 80, finish: { separate: true }, fits: { figure: { x: 0.5, y: 0.3, w: 0.6, h: 0.4 } } }
    }
  });
  const on = (base, wear) => lookLayers(lib, { base, wear, tokenMode: 'frame', tokenFrame: null }).find((l) => l.kind === 'piece');
  // Worn on another base, the figure under it is still the one it was drawn on, where it sat there.
  const locks = on('other', ['locks']);
  assert.equal(locks.under.src, 'b/figure.webp', 'the picture before its edge was cleaned: the one the generator had');
  assert.equal(locks.under.fit.x, 0.5);
  assert.equal(on('figure', ['plain']).under, undefined, 'no generator drew it: nothing to take out');
  // The look is drawn again when that changes.
  const look = { base: 'other', wear: ['locks'], tokenMode: 'frame', tokenFrame: null };
  const before = lookHash(lib, look, {});
  lib.pieces.locks.fits.figure.x = 0.45;
  assert.notEqual(lookHash(lib, look, {}), before);
  lib.pieces.locks.finish = null;
  assert.equal(on('other', ['locks']).under, undefined);
});
