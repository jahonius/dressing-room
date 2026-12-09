/**
 * The placing window's two tools, driven with the mouse: the pin (a spot of the piece that stays put while the piece
 * is sized, turned and mirrored) and the eraser (rubbing parts of a piece's picture out, bringing them back, saving).
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and puts the piece it works on back as it was.
 */
const ID = 'dressing-room';
const PIECE = 'battle-robes';

export default async function edit({ page, shot, log }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const fitWindow = `#${ID}-fit`;
  /** Read something off the placing window. */
  const app = (fn, arg) => page.evaluate(([id, source, a]) => {
    const window = foundry.applications.instances.get(`${id}-fit`);
    const api = game.modules.get(id).api;
    // eslint-disable-next-line no-new-func
    return new Function('app', 'api', 'arg', `return (${source})(app, api, arg);`)(window, api, a);
  }, [ID, fn.toString(), arg]);
  const fit = () => app((a) => ({ ...a.fit }));
  /** Where a spot of the piece (fractions of its picture) is on the screen. */
  const screen = (u, v) => app((a, api, [pu, pv]) => {
    const rect = a.element.querySelector('[data-stage]').getBoundingClientRect();
    const at = api.core.fit.layerPoint(a.fit, { u: pu, v: pv }, a.base.width, a.base.height);
    return { x: rect.left + at.x * rect.width, y: rect.top + at.y * rect.height };
  }, [u, v]);
  /** Where the pinned spot is on the figure, as fractions of the base canvas. */
  const pinned = () => app((a, api) => (a.pin ? api.core.fit.layerPoint(a.fit, a.pin, a.base.width, a.base.height) : null));
  const samePoint = (a, b) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  /** The middle of one of the piece's handles, which has to be on show there. */
  const handle = async (selector) => {
    const found = await app((a, api, sel) => {
      const el = a.element.querySelector(sel);
      const r = el.getBoundingClientRect();
      const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const top = document.elementFromPoint(at.x, at.y);
      return { ...at, hit: top === el, top: top ? `${top.tagName}.${top.className}` : null };
    }, selector);
    if (!found.hit) throw new Error(`${selector} is not under the pointer at ${found.x},${found.y}: ${found.top}`);
    return found;
  };
  const type = async (field, value) => {
    await page.fill(`${fitWindow} [data-field="${field}"]`, String(value));
    await page.dispatchEvent(`${fitWindow} [data-field="${field}"]`, 'change');
  };
  const piece = () => page.evaluate(([id, p]) => {
    const { src, original, width, height } = game.modules.get(id).api.getLibrary().pieces[p];
    return { src, original, width, height };
  }, [ID, PIECE]);
  const openOn = async (options) => {
    await page.evaluate(([id, o]) => { game.modules.get(id).api.fit(o); }, [ID, options]);
    await page.waitForFunction((id) => {
      const window = foundry.applications.instances.get(`${id}-fit`);
      const stage = window?.rendered && window.element.querySelector('[data-stage]');
      return stage && stage.offsetWidth > 0 && [...stage.querySelectorAll('img')].every((i) => i.complete);
    }, ID);
    await page.waitForTimeout(600);
    // The whole figure in view, so every spot of it can be clicked.
    await page.click(`${fitWindow} [data-action="zoomFit"]`);
    await page.waitForTimeout(300);
  };

  const first = await piece();
  check(first.src && !first.original, 'the piece starts with its first picture');
  const actorId = await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Edit'))) await a.delete();
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    return (await Actor.create({ name: '[Rig] Edit', type })).id;
  });
  await page.evaluate(([id, a, p]) => game.modules.get(id).api.setLook(a, { wear: [p] }), [ID, actorId, PIECE]);
  const bakedFirst = await page.evaluate(([id, a]) => game.actors.get(a).getFlag(id, 'baked'), [ID, actorId]);

  try {
    /* ---- the pin -------------------------------------------------------------------------------------------------- */
    log('the pin');
    await openOn({ pieces: [PIECE] });
    const saved = await fit();
    await page.click(`${fitWindow} [data-action="pin"]`);
    check(await app((a) => a.pinning && a.element.querySelector('[data-viewport]').classList.contains('pinning')), 'the window waits for a click');
    const collar = await screen(0.5, 0.1);
    await page.mouse.click(collar.x, collar.y);
    const pin = await app((a) => a.pin);
    check(pin && Math.abs(pin.u - 0.5) < 0.02 && Math.abs(pin.v - 0.1) < 0.02, `the click pinned that spot (${JSON.stringify(pin)})`);
    check(await app((a) => !a.pinning && !a.element.querySelector('[data-pin]').hidden && !a.element.querySelector('[data-action="unpin"]').hidden), 'the pin shows, and can be removed');
    check(JSON.stringify(await fit()) === JSON.stringify(saved), 'placing the pin moved nothing');
    const held = await pinned();

    await type('w', (saved.w * 150).toFixed(2));
    let now = await fit();
    check(Math.abs(now.w - saved.w * 1.5) < 1e-3 && Math.abs(now.h - saved.h * 1.5) < 1e-3, 'typing a width sizes the piece');
    check(samePoint(await pinned(), held), 'the pinned spot did not move');
    check(now.y > saved.y + 0.01, 'so the piece grew downwards from its collar');

    const middle = await screen(0.5, 0.5);
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(300);
    const wheeled = await fit();
    check(wheeled.w < now.w, 'the wheel sizes the piece');
    check(samePoint(await pinned(), held), 'around the pin');

    await type('rot', 20);
    check((await fit()).rot === 20 && samePoint(await pinned(), held), 'typing a turn turns it around the pin');

    // Back to a size whose corners are all in view.
    await type('w', (saved.w * 100).toFixed(2));
    check(samePoint(await pinned(), held), 'and typing the first width again leaves the pin where it was');
    const corner = await handle('.dr-handle.se');
    const before = await fit();
    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 20, corner.y + 25, { steps: 4 });
    await page.mouse.move(corner.x + 40, corner.y + 50, { steps: 4 });
    await page.mouse.up();
    now = await fit();
    check(now.w > before.w, `dragging a corner sizes the piece (${before.w} to ${now.w})`);
    check(samePoint(await pinned(), held), 'around the pin');

    const turn = await handle('.dr-handle.dr-turn');
    await page.mouse.move(turn.x, turn.y);
    await page.mouse.down();
    await page.mouse.move(turn.x - 60, turn.y + 10, { steps: 6 });
    await page.mouse.up();
    check((await fit()).rot !== now.rot && samePoint(await pinned(), held), 'the turning handle turns it around the pin');

    await page.click(`${fitWindow} [data-action="flip"]`);
    check((await fit()).flip && samePoint(await pinned(), held), 'mirroring keeps the pinned spot where it is');
    await page.click(`${fitWindow} [data-action="zoomPiece"]`);
    await page.waitForTimeout(400);
    await shot('40-pin');
    await page.click(`${fitWindow} [data-action="zoomFit"]`);

    // Dragging the pin moves the pin, not the piece.
    const pinAt = await screen(pin.u, pin.v);
    const target = await screen(0.5, 0.6);
    now = await fit();
    await page.mouse.move(pinAt.x, pinAt.y);
    await page.mouse.down();
    await page.mouse.move((pinAt.x + target.x) / 2, (pinAt.y + target.y) / 2, { steps: 3 });
    await page.mouse.move(target.x, target.y, { steps: 3 });
    await page.mouse.up();
    const moved = await app((a) => a.pin);
    check(Math.abs(moved.v - 0.6) < 0.03 && JSON.stringify(await fit()) === JSON.stringify(now), `dragging the pin moves it to another spot (${JSON.stringify(moved)})`);

    await page.click(`${fitWindow} [data-action="unpin"]`);
    now = await fit();
    await type('w', (now.w * 80).toFixed(2));
    const free = await fit();
    check(!(await app((a) => a.pin)) && Math.abs(free.x - now.x) < 1e-9 && Math.abs(free.y - now.y) < 1e-9, 'without a pin the piece is sized about its middle');
    // None of this was saved.
    await page.evaluate((id) => foundry.applications.instances.get(`${id}-fit`).close(), ID);
    check(JSON.stringify(await page.evaluate(([id, p]) => {
      const lib = game.modules.get(id).api.getLibrary();
      return lib.pieces[p].fits[Object.keys(lib.bases)[0]];
    }, [ID, PIECE])) === JSON.stringify(saved), 'closing the window left the saved placement alone');

    /* ---- the eraser ----------------------------------------------------------------------------------------------- */
    log('the eraser');
    await openOn({ pieces: [PIECE], erase: true });
    await page.waitForFunction((id) => Boolean(foundry.applications.instances.get(`${id}-fit`).paint), ID);
    const shown = await app((a) => ({
      erase: !a.element.querySelector('aside [data-mode="erase"]').hidden,
      place: a.element.querySelector('aside [data-mode="place"]').hidden,
      canvas: Boolean(a.element.querySelector('canvas[data-paint]')),
      picture: a.element.querySelector('img[data-piece]').hidden,
      size: [a.paint.width, a.paint.height, a.paint.size]
    }));
    check(shown.erase && shown.place && shown.canvas && shown.picture, `the eraser is out (${JSON.stringify(shown)})`);
    check(shown.size[0] === first.width && shown.size[1] === first.height, 'working on the picture at its own size');

    // A stretch of the picture that is solid: three spots on a level, well inside the cloth.
    const solid = await app((a) => {
      const { rgba, width, height, size } = a.paint;
      const opaque = (x, y) => {
        for (let dy = -size; dy <= size; dy += size) for (let dx = -size; dx <= size; dx += size) {
          const px = Math.round(x + dx);
          const py = Math.round(y + dy);
          if (px < 0 || py < 0 || px >= width || py >= height || rgba[(py * width + px) * 4 + 3] < 250) return false;
        }
        return true;
      };
      const span = Math.round(width * 0.12);
      for (let y = Math.round(height * 0.3); y < height * 0.8; y += 8) {
        for (let x = Math.round(width * 0.25); x + span < width * 0.75; x += 8) {
          if (opaque(x, y) && opaque(x + span / 2, y) && opaque(x + span, y)) return { x, y, span };
        }
      }
      return null;
    });
    check(solid, `found solid cloth to rub (${JSON.stringify(solid)})`);
    const alphaAt = (x, y) => app((a, api, [px, py]) => a.paint.rgba[(Math.round(py) * a.paint.width + Math.round(px)) * 4 + 3], [x, y]);
    const stroke = async (fromX, toX) => {
      const a = await screen(fromX / first.width, solid.y / first.height);
      const b = await screen(toX / first.width, solid.y / first.height);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
      await page.mouse.move(b.x, b.y, { steps: 3 });
      await page.mouse.up();
      await page.waitForTimeout(200);
    };

    await stroke(solid.x, solid.x + solid.span);
    check(await alphaAt(solid.x, solid.y) === 0 && await alphaAt(solid.x + solid.span, solid.y) === 0, 'a stroke rubbed the cloth out from end to end');
    check(await alphaAt(solid.x + solid.span / 2, solid.y - shown.size[2] * 2) >= 250, 'and left the cloth beside it alone');
    check(await app((a) => a.paint.undo.length) === 1 && !(await app((a) => a.element.querySelector('[data-brush]').hidden)), 'one stroke to undo; the brush shows under the pointer');

    await page.click(`${fitWindow} [data-action="undoStroke"]`);
    check(await alphaAt(solid.x, solid.y) >= 250 && await app((a) => a.paint.undo.length) === 0, 'Undo brought it back');

    await stroke(solid.x, solid.x + solid.span);
    await page.click(`${fitWindow} [data-action="toolRestore"]`);
    await stroke(solid.x + solid.span, solid.x + solid.span);
    check(await alphaAt(solid.x, solid.y) === 0 && await alphaAt(solid.x + solid.span, solid.y) >= 250, 'Bring back painted one end of it in again');
    await page.click(`${fitWindow} [data-action="zoomPiece"]`);
    await page.waitForTimeout(400);
    await shot('41-erase');

    await page.click(`${fitWindow} [data-action="saveErasing"]`);
    await page.waitForFunction(([id, p, old]) => game.modules.get(id).api.getLibrary().pieces[p].src !== old, [ID, PIECE, first.src]);
    await page.waitForFunction((id) => {
      const window = foundry.applications.instances.get(`${id}-fit`);
      return window?.rendered && !window.paint && !window.element.querySelector('canvas[data-paint]');
    }, ID);
    const erased = await piece();
    check(erased.original === first.src && erased.src !== first.src && erased.width === first.width, 'saved as a new file; the first picture is kept');
    check(await app((a, api, src) => a.element.querySelector('img[data-piece]').getAttribute('src') === src && a.element.querySelector('aside [data-mode="erase"]').hidden, erased.src), 'the window is back to placing, showing the new picture');

    /** The alpha of a saved picture at some spots. */
    const fileAlpha = (src, spots) => page.evaluate(async ([s, list]) => {
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = s; });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return { size: [img.naturalWidth, img.naturalHeight], alpha: list.map(([x, y]) => ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data[3]) };
    }, [src, spots]);
    const spots = [[solid.x, solid.y], [solid.x + solid.span, solid.y], [solid.x + solid.span / 2, solid.y - shown.size[2] * 2]];
    const file = await fileAlpha(erased.src, spots);
    check(file.size[0] === first.width && file.size[1] === first.height, 'the saved picture is the same size');
    check(file.alpha[0] === 0 && file.alpha[1] >= 250 && file.alpha[2] >= 250, `the saved picture has the hole, and only the hole (${file.alpha})`);

    // The character wearing it is drawn again.
    await page.waitForFunction(([id, a, h]) => {
      const actor = game.actors.get(a);
      const baked = actor.getFlag(id, 'baked');
      return baked.hash !== h && actor.img === baked.portrait;
    }, [ID, actorId, bakedFirst.hash]);
    check(true, 'the character wearing the piece was redrawn');

    log('bringing it back later');
    await page.evaluate((id) => foundry.applications.instances.get(`${id}-fit`).close(), ID);
    await page.evaluate((id) => { game.modules.get(id).api.library(); }, ID);
    await page.waitForSelector(`#${ID}-library [data-piece="${PIECE}"] [data-action="erasePiece"].active`);
    check(true, 'the library marks the piece as erased');
    await page.click(`#${ID}-library [data-piece="${PIECE}"] [data-action="erasePiece"]`);
    await page.waitForFunction((id) => Boolean(foundry.applications.instances.get(`${id}-fit`)?.paint), ID);
    await page.waitForTimeout(600);
    const again = await app((a, api, [x, y]) => {
      const i = Math.round(y) * a.paint.width + Math.round(x);
      return { baseline: a.paint.baseline, alpha: a.paint.rgba[i * 4 + 3], full: a.paint.full[i], colour: [...a.paint.rgba.slice(i * 4, i * 4 + 3)] };
    }, [solid.x, solid.y]);
    check(again.baseline === first.src && again.alpha === 0 && again.full >= 250, 'the eraser knows what was there');
    check(again.colour.some((c) => c > 0), `and its colour (${again.colour})`);
    await page.click(`${fitWindow} [data-action="restoreAll"]`);
    await page.click(`${fitWindow} [data-action="saveErasing"]`);
    await page.waitForFunction(([id, p, src]) => {
      const pc = game.modules.get(id).api.getLibrary().pieces[p];
      return pc.src === src && !pc.original;
    }, [ID, PIECE, first.src]);
    check(true, 'with everything brought back the piece is its first picture again');
    await page.waitForFunction(([id, a, h]) => {
      const actor = game.actors.get(a);
      const baked = actor.getFlag(id, 'baked');
      return baked.hash === h && actor.img === baked.portrait;
    }, [ID, actorId, bakedFirst.hash]);
    check(true, 'and so is the character');
  } finally {
    await page.evaluate(async ([id, p, src]) => {
      for (const name of ['fit', 'library']) await foundry.applications.instances.get(`${id}-${name}`)?.close();
      await game.modules.get(id).api.updateLibrary((lib) => {
        if (lib.pieces[p]) Object.assign(lib.pieces[p], { src, original: null });
      });
      for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Edit'))) await a.delete();
    }, [ID, PIECE, first.src]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
