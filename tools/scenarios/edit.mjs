/**
 * The placing window's two tools, driven with the mouse: the pin (a spot of the piece that stays put while the piece
 * is sized, turned and mirrored) and the eraser (rubbing parts of a piece's picture out, sending parts behind the body,
 * a whole patch of one colour at a click, bringing them back, saving).
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and puts the piece it works on back as it was.
 */
const ID = 'dressing-room';
const PIECE = 'battle-robes';
/** A second piece, to give an image of its own behind the body. */
const OTHER = 'daily-ritual-garb';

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
    const { src, original, behind, sent, width, height } = game.modules.get(id).api.getLibrary().pieces[p];
    return { src, original, behind, sent, width, height };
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
  check(first.src && !first.original && !first.behind, 'the piece starts with its first picture, and nothing behind');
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
      erase: !a.element.querySelector('aside div[data-mode="erase"]').hidden,
      place: a.element.querySelector('aside div[data-mode="place"]').hidden,
      canvas: Boolean(a.element.querySelector('canvas[data-paint="front"]')),
      picture: a.element.querySelector('img[data-piece]').hidden,
      size: [a.paint.width, a.paint.height, a.paint.size]
    }));
    check(shown.erase && shown.place && shown.canvas && shown.picture, `the eraser is out (${JSON.stringify(shown)})`);
    check(shown.size[0] === first.width && shown.size[1] === first.height, 'working on the picture at its own size');
    const brush = shown.size[2];

    /** A stretch of the picture that is solid: three spots on a level, well inside the cloth, at or below `from`. */
    const findSolid = (from) => app((a, api, fromY) => {
      const { work, width, height, size } = a.paint;
      const opaque = (x, y) => {
        for (let dy = -size; dy <= size; dy += size) for (let dx = -size; dx <= size; dx += size) {
          const px = Math.round(x + dx);
          const py = Math.round(y + dy);
          if (px < 0 || py < 0 || px >= width || py >= height || work.front[(py * width + px) * 4 + 3] < 250) return false;
        }
        return true;
      };
      const span = Math.round(width * 0.12);
      for (let y = Math.round(fromY); y < height * 0.85; y += 8) {
        for (let x = Math.round(width * 0.25); x + span < width * 0.75; x += 8) {
          if (opaque(x, y) && opaque(x + span / 2, y) && opaque(x + span, y)) return { x, y, span };
        }
      }
      return null;
    }, from);
    const solid = await findSolid(first.height * 0.3);
    check(solid, `found solid cloth to rub (${JSON.stringify(solid)})`);
    const lower = await findSolid(solid.y + brush * 4);
    const third = lower && await findSolid(lower.y + brush * 4);
    check(lower && third, `and two more stretches below it (${JSON.stringify([lower, third])})`);
    /** The alpha of the working picture in front (or the one behind the body) at a spot. */
    const alphaAt = (x, y, which = 'front') => app((a, api, [px, py, w]) => a.paint.work[w][(Math.round(py) * a.paint.width + Math.round(px)) * 4 + 3], [x, y, which]);
    /** How many pixels are no longer wholly in front. */
    const gone = () => app((a) => {
      const { front, full } = a.paint.work;
      let n = 0;
      for (let i = 0; i < full.length; i++) if (front[i * 4 + 3] < full[i]) n++;
      return n;
    });
    const steps = () => app((a) => a.paint.undo.length);
    const stroke = async (row, fromX, toX) => {
      const a = await screen(fromX / first.width, row.y / first.height);
      const b = await screen(toX / first.width, row.y / first.height);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
      await page.mouse.move(b.x, b.y, { steps: 3 });
      await page.mouse.up();
      await page.waitForTimeout(200);
    };
    const tool = (name) => page.click(`${fitWindow} [data-tool="${name}"]`);

    await stroke(solid, solid.x, solid.x + solid.span);
    check(await alphaAt(solid.x, solid.y) === 0 && await alphaAt(solid.x + solid.span, solid.y) === 0, 'a stroke rubbed the cloth out from end to end');
    check(await alphaAt(solid.x + solid.span / 2, solid.y - brush * 2) >= 250, 'and left the cloth beside it alone');
    check(await steps() === 1 && !(await app((a) => a.element.querySelector('[data-brush]').hidden)), 'one stroke to undo; the brush shows under the pointer');
    check(await app((a) => { const s = a.paint.undo[0]; return s.front.length < a.paint.width * a.paint.height / 4; }), 'kept as only the part of the picture it changed');

    await page.click(`${fitWindow} [data-action="undoStroke"]`);
    check(await alphaAt(solid.x, solid.y) >= 250 && await steps() === 0, 'Undo brought it back');

    await stroke(solid, solid.x, solid.x + solid.span);
    await tool('restore');
    check(await app((a) => { const g = a.element.querySelector('canvas[data-paint="ghost"]'); return Boolean(g) && g.previousElementSibling === a.paint.front.canvas; }), 'Bring back shows what is gone, over the picture');
    check(await app((a, api, [x, y]) => a.paint.ghost.image.data[(y * a.paint.width + x) * 4 + 3] > 100, [solid.x, solid.y]), 'the erased stroke among it');
    await stroke(solid, solid.x + solid.span, solid.x + solid.span);
    check(await alphaAt(solid.x, solid.y) === 0 && await alphaAt(solid.x + solid.span, solid.y) >= 250, 'Bring back painted one end of it in again');

    log('sending behind the body');
    await tool('behind');
    check(await app((a) => !a.element.querySelector('canvas[data-paint="ghost"]') && !a.paint.ghost), 'the ghost goes with the tool');
    await stroke(lower, lower.x, lower.x + lower.span);
    const mid = lower.x + lower.span / 2;
    check(await alphaAt(mid, lower.y) === 0 && await alphaAt(mid, lower.y, 'behind') === 255, 'a stroke sent the cloth behind: out of the picture in front, into the one behind');
    check(await alphaAt(solid.x, solid.y, 'behind') === 0, 'what was erased is not behind');
    check(await app((a) => {
      const behind = a.element.querySelector('canvas[data-paint="behind"]');
      return Boolean(behind) && behind.nextElementSibling === a.element.querySelector('.dr-base') && behind.style.width === a.paint.front.canvas.style.width;
    }), 'the part behind is drawn under the figure, placed like the piece');

    log('a whole patch at a click');
    await page.click(`${fitWindow} [data-how="patch"]`);
    await tool('erase');
    check(await app((a) => a.paint.patch && a.element.querySelector('[data-how-row="brush"]').hidden && !a.element.querySelector('[data-how-row="patch"]').hidden
      && a.element.querySelector('[data-box]').classList.contains('patch')), 'Whole patch swaps the brush size for Tolerance');
    const untouched = await gone();
    const stepsBefore = await steps();
    const spot = await screen((third.x + third.span / 2) / first.width, third.y / first.height);
    await page.mouse.click(spot.x, spot.y);
    await page.waitForTimeout(200);
    const taken = await gone();
    check(taken > untouched && await alphaAt(third.x + third.span / 2, third.y) === 0, `a click took a patch (${taken - untouched} pixels)`);
    check(await steps() === stepsBefore + 1 && await app((a) => Boolean(a.paint.lastPatch)), 'as one step');
    check(await app((a) => a.element.querySelector('[data-brush]').hidden), 'with no brush ring');
    const setTolerance = (value) => page.$eval(`${fitWindow} [name="tolerance"]`, (el, v) => {
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await setTolerance(70);
    const wide = await gone();
    check(wide >= taken && await steps() === stepsBefore + 1 && await app((a) => a.paint.tolerance) === 70, `a wider Tolerance takes the same patch again, larger (${wide - untouched})`);
    await setTolerance(3);
    const narrow = await gone();
    check(narrow <= taken && narrow > untouched && await steps() === stepsBefore + 1, `and a tighter one, smaller (${narrow - untouched})`);
    check(wide > narrow, 'the two differ');
    await page.click(`${fitWindow} [data-action="undoStroke"]`);
    check(await gone() === untouched && await steps() === stepsBefore, 'Undo takes the patch back');
    await page.click(`${fitWindow} [data-how="brush"]`);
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
    check(erased.behind && erased.sent && erased.behind !== erased.src, 'and the part behind as a file of its own');
    check(await app((a, api, [src, behind]) => a.element.querySelector('img[data-piece]').getAttribute('src') === src
      && a.element.querySelector('img[data-behind]')?.getAttribute('src') === behind && !a.element.querySelector('img[data-behind]').hidden
      && a.element.querySelector('aside div[data-mode="erase"]').hidden, [erased.src, erased.behind]), 'the window is back to placing, showing the new pictures');
    await page.waitForTimeout(500);
    await shot('42-sent-behind');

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
    // The erased end of the first stroke, its other end, cloth nothing touched, and the middle of what went behind.
    const spots = [[solid.x, solid.y], [solid.x + solid.span, solid.y], [solid.x + solid.span / 2, solid.y - brush * 2], [mid, lower.y]];
    const file = await fileAlpha(erased.src, spots);
    check(file.size[0] === first.width && file.size[1] === first.height, 'the saved picture is the same size');
    check(file.alpha[0] === 0 && file.alpha[1] >= 250 && file.alpha[2] >= 250 && file.alpha[3] === 0, `the picture in front has the two holes, and only those (${file.alpha})`);
    const back = await fileAlpha(erased.behind, spots);
    check(back.size[0] === first.width && back.alpha[0] === 0 && back.alpha[1] === 0 && back.alpha[2] === 0 && back.alpha[3] >= 250, `the picture behind has what was sent there, and only that (${back.alpha})`);

    // The character wearing it is drawn again, with the part behind under the body.
    await page.waitForFunction(([id, a, h]) => {
      const actor = game.actors.get(a);
      const baked = actor.getFlag(id, 'baked');
      return baked.hash !== h && actor.img === baked.portrait;
    }, [ID, actorId, bakedFirst.hash]);
    check(true, 'the character wearing the piece was redrawn');
    const drawn = await page.evaluate(([id, a]) => {
      const api = game.modules.get(id).api;
      return api.core.library.lookLayers(api.getLibrary(), game.actors.get(a).getFlag(id, 'look')).map((l) => [l.kind, l.src]);
    }, [ID, actorId]);
    check(drawn.length === 3 && drawn[0][0] === 'behind' && drawn[0][1] === erased.behind && drawn[1][0] === 'base' && drawn[2][1] === erased.src, 'from the part behind, the figure, and the picture in front');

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
      const { front, full } = a.paint.work;
      return { baseline: a.paint.baseline, alpha: front[i * 4 + 3], full: full[i], colour: [...front.slice(i * 4, i * 4 + 3)] };
    }, [solid.x, solid.y]);
    check(again.baseline === first.src && again.alpha === 0 && again.full >= 250, 'the eraser knows what was there');
    check(again.colour.some((c) => c > 0), `and its colour (${again.colour})`);
    check(await alphaAt(mid, lower.y) === 0 && await alphaAt(mid, lower.y, 'behind') === 255, 'and what is behind the body');
    check(await app((a) => a.element.querySelector('img[data-behind]').hidden && Boolean(a.element.querySelector('canvas[data-paint="behind"]'))), 'which it shows on its own working picture');
    await page.click(`${fitWindow} [data-action="restoreAll"]`);
    check(await gone() === 0 && await alphaAt(mid, lower.y, 'behind') === 0, 'Bring everything back empties the picture behind too');
    await page.click(`${fitWindow} [data-action="saveErasing"]`);
    await page.waitForFunction(([id, p, src]) => {
      const pc = game.modules.get(id).api.getLibrary().pieces[p];
      return pc.src === src && !pc.original && !pc.behind && !pc.sent;
    }, [ID, PIECE, first.src]);
    check(true, 'with everything brought back the piece is its first picture again, with nothing behind');
    await page.waitForFunction(([id, a, h]) => {
      const actor = game.actors.get(a);
      const baked = actor.getFlag(id, 'baked');
      return baked.hash === h && actor.img === baked.portrait;
    }, [ID, actorId, bakedFirst.hash]);
    check(true, 'and so is the character');

    log('a piece with an image of its own behind the body');
    await page.evaluate((id) => foundry.applications.instances.get(`${id}-fit`)?.close(), ID);
    await page.evaluate(([id, p]) => game.modules.get(id).api.updateLibrary((lib) => { lib.pieces[p].behind = lib.pieces[p].src; }), [ID, OTHER]);
    await openOn({ pieces: [OTHER], erase: true });
    await page.waitForFunction((id) => Boolean(foundry.applications.instances.get(`${id}-fit`).paint), ID);
    const own = await app((a) => ({
      behind: a.paint.behind,
      disabled: a.element.querySelector('[data-tool="behind"]').disabled,
      image: !a.element.querySelector('img[data-behind]').hidden,
      note: a.element.querySelector('[data-tool-note]').textContent
    }));
    check(own.behind === null && own.disabled && own.image, 'Send behind is off, and the piece\'s own image stays on show');
    check(own.note.includes(await page.evaluate(() => game.i18n.localize('DRESSINGROOM.Erase.OwnBehind'))), 'with a word on why');
    await page.click(`${fitWindow} [data-action="cancelErasing"]`);
    check(await app((a) => !a.paint && !a.element.querySelector('canvas[data-paint]') && !a.element.querySelector('img[data-piece]').hidden), 'Cancel puts the eraser away');
  } finally {
    await page.evaluate(async ([id, p, src, other]) => {
      for (const name of ['fit', 'library']) await foundry.applications.instances.get(`${id}-${name}`)?.close();
      await game.modules.get(id).api.updateLibrary((lib) => {
        if (lib.pieces[p]) Object.assign(lib.pieces[p], { src, original: null, behind: null, sent: false });
        if (lib.pieces[other]) Object.assign(lib.pieces[other], { behind: null, sent: false });
      });
      for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Edit'))) await a.delete();
    }, [ID, PIECE, first.src, OTHER]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
