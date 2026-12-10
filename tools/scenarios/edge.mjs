/**
 * Cleaning a base's edge: the edge window opened from the library's base card, the halo taken out as the settings are
 * tried (and nothing inside the figure touched), the view's zoom, backdrop and comparison, saving a new picture for
 * the base with the first one kept, every character on it drawn again, and going back to the first picture.
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and puts everything it changes back.
 */
const ID = 'dressing-room';
const PIECE = 'battle-robes';

export default async function edge({ page, shot, log }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const win = `#${ID}-edge`;
  /** Read something off the edge window. */
  const app = (fn, arg) => page.evaluate(([id, source, a]) => {
    const window = foundry.applications.instances.get(`${id}-edge`);
    // eslint-disable-next-line no-new-func
    return new Function('app', 'arg', `return (${source})(app, arg);`)(window, a);
  }, [ID, fn.toString(), arg]);
  /** The window's picture, once it shows these settings (null: the picture as it was). */
  const shown = (edge) => page.waitForFunction(([id, e]) => {
    const a = foundry.applications.instances.get(`${id}-edge`);
    const canvas = a?.element?.querySelector('canvas.dr-edge-picture');
    if (!canvas || !a.source) return false;
    const want = JSON.stringify([a.source.src, e === null ? null : game.modules.get(id).api.core.edge.cleanEdge(e)]);
    return canvas.dataset.shown === want;
  }, [ID, edge]);
  const slide = (key, value) => page.evaluate(([id, k, v]) => {
    const input = foundry.applications.instances.get(`${id}-edge`).element.querySelector(`[data-edge="${k}"]`);
    input.value = String(v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, [ID, key, value]);
  /**
   * The window's picture against the one it works from: light, solid pixels near the edge (a halo) in each, and
   * whether everything deeper in is exactly as it was.
   */
  const measure = (band) => app((a, b) => {
    const s = a.source;
    const canvas = a.element.querySelector('canvas.dr-edge-picture');
    const now = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, s.width, s.height).data;
    const was = s.data;
    const n = s.width * s.height;
    const clear = new Uint8Array(n);
    for (let i = 0; i < n; i++) clear[i] = was[i * 4 + 3] < 8 ? 1 : 0;
    const depth = game.modules.get('dressing-room').api.core.finish.distanceTo(clear, s.width, s.height).distance;
    const light = (d, p) => d[p + 3] > 128 && 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2] > 175;
    const out = { before: 0, after: 0, inside: 0, insideChanged: 0, maxMoved: 0 };
    for (let i = 0; i < n; i++) {
      if (clear[i]) continue;
      const p = i * 4;
      if (depth[i] <= b) {
        if (light(was, p)) out.before++;
        if (light(now, p)) out.after++;
      } else if (depth[i] > b + 1.5) {
        out.inside++;
        // The canvas holds premultiplied colour: a solid pixel comes back exactly.
        const moved = Math.max(Math.abs(now[p] - was[p]), Math.abs(now[p + 1] - was[p + 1]), Math.abs(now[p + 2] - was[p + 2]), Math.abs(now[p + 3] - was[p + 3]));
        if (was[p + 3] === 255 && moved) out.insideChanged++;
        out.maxMoved = Math.max(out.maxMoved, was[p + 3] === 255 ? moved : 0);
      }
    }
    return out;
  }, band);
  const baked = (actorId, old = null) => page.waitForFunction(([id, a, h]) => {
    const actor = game.actors.get(a);
    const b = actor.getFlag(id, 'baked');
    return b && b.hash !== h && actor.img === b.portrait ? b : null;
  }, [ID, actorId, old]).then((handle) => handle.jsonValue());

  const actorId = await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Edge'))) await a.delete();
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    return (await Actor.create({ name: '[Rig] Edge', type })).id;
  });
  await page.evaluate(([id, a, p]) => game.modules.get(id).api.setLook(a, { wear: [p] }), [ID, actorId, PIECE]);
  const plain = await baked(actorId);
  const baseId = await page.evaluate(([id, a]) => game.actors.get(a).getFlag(id, 'look').base, [ID, actorId]);
  const start = await page.evaluate(([id, b]) => {
    const base = game.modules.get(id).api.getLibrary().bases[b];
    return { src: base.src, original: base.original, edge: base.edge };
  }, [ID, baseId]);
  if (start.original) {
    // Left cleaned by an earlier run that stopped: start from the first picture.
    await page.evaluate(([id, b]) => game.modules.get(id).api.updateLibrary((lib) => {
      Object.assign(lib.bases[b], { src: lib.bases[b].original, original: null, edge: null });
    }), [ID, baseId]);
  }

  try {
    /* ---- the window ----------------------------------------------------------------------------------------------- */
    log('the edge window');
    await page.evaluate((id) => game.modules.get(id).api.library(), ID);
    const card = `#${ID}-library [data-base="${baseId}"]`;
    await page.waitForSelector(`${card} [data-action="cleanEdge"]`);
    await page.click(`${card} [data-action="cleanEdge"]`);
    await page.waitForSelector(`${win} canvas.dr-edge-picture`);
    const opened = await app((a) => ({ title: a.title, edge: a.edge, size: [a.source?.width, a.source?.height], src: a.source?.src }));
    check(opened.src === (start.original ?? start.src), `it opens on the base's picture (${opened.size.join('×')})`);
    const halo = opened.edge.halo;
    check(halo === Math.max(2, Math.min(24, Math.round(Math.max(...opened.size) * 0.0025))), `with a halo width to suit its size (${halo} px)`);
    await shown(opened.edge);
    const first = await measure(halo);
    check(first.before > 2000, `the picture has a light band round it (${first.before} light pixels near the edge)`);
    check(first.after < first.before * 0.15, `shown cleaned, most of the band is gone (${first.before} → ${first.after})`);
    check(first.insideChanged === 0 && first.inside > 100000, `and nothing deeper in has changed (${first.inside} pixels checked)`);
    const note = await app((a) => a.element.querySelector('[data-changed]').textContent);
    check(/\d/.test(note), `it says how much changed (${note})`);
    await shot('90-edge');

    log('settings and view');
    await slide('halo', 0);
    await shown({ ...opened.edge, halo: 0 });
    check(/nothing/i.test(await app((a) => a.element.querySelector('[data-changed]').textContent)), 'no width: the picture is as it was, and it says so');
    check(await app((a) => a.element.querySelector('[data-value="halo"]').textContent) !== '', 'the slider says its setting');
    await slide('halo', halo);
    await shown(opened.edge);
    // The view.
    await page.selectOption(`${win} [name="backdrop"]`, 'dark');
    check(await app((a) => getComputedStyle(a.element.querySelector('[data-stage]')).backgroundColor) === 'rgb(29, 29, 29)', 'the backdrop changes');
    const sizes = () => app((a) => {
      const v = a.element.querySelector('[data-viewport]');
      const s = a.element.querySelector('[data-stage]');
      return { stage: [s.offsetWidth, s.offsetHeight], view: [v.clientWidth, v.clientHeight], pixelated: a.element.querySelector('canvas.dr-edge-picture').classList.contains('dr-pixelated') };
    });
    const whole = await sizes();
    check(whole.stage[0] <= whole.view[0] && whole.stage[1] <= whole.view[1], `the whole figure fits the view (${whole.stage.join('×')} in ${whole.view.join('×')})`);
    await page.click(`${win} [data-action="zoomClose"]`);
    const close = await sizes();
    check(close.stage[0] > whole.stage[0] * 2 && close.pixelated, `Close up shows each pixel as two of the screen's, as squares (${close.stage.join('×')})`);
    await page.click(`${win} [data-action="zoomWhole"]`);
    check((await sizes()).stage[1] === whole.stage[1], 'Whole figure goes back');
    // A click on the picture looks closer there.
    const box = await page.locator(`${win} [data-stage]`).boundingBox();
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.55);
    check((await app((a) => a.zoom)) > 0, 'clicking the picture looks closer');
    await page.selectOption(`${win} [name="backdrop"]`, 'blue');
    await page.waitForTimeout(300);
    await shot('91-edge-close');
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    check((await app((a) => a.zoom)) === 0, 'and clicking again shows the whole figure');
    // Hold to compare.
    const compare = await page.locator(`${win} [data-compare]`).boundingBox();
    await page.mouse.move(compare.x + compare.width / 2, compare.y + compare.height / 2);
    await page.mouse.down();
    await shown(null);
    check((await measure(halo)).after === first.before, 'holding Compare shows the picture as it was');
    await page.mouse.up();
    await shown(opened.edge);
    check((await measure(halo)).after === first.after, 'and letting go, cleaned again');

    /* ---- saving ------------------------------------------------------------------------------------------------------ */
    log('saving');
    await page.click(`${win} [data-action="save"]`);
    await page.waitForFunction(([id, b, s]) => game.modules.get(id).api.getLibrary().bases[b].src !== s, [ID, baseId, opened.src]);
    const closed = await page.waitForFunction((id) => !foundry.applications.instances.get(`${id}-edge`), ID, { timeout: 10000 }).then(() => true, () => false);
    const saved = await page.evaluate(([id, b]) => {
      const base = game.modules.get(id).api.getLibrary().bases[b];
      return { src: base.src, original: base.original, edge: base.edge, open: Boolean(foundry.applications.instances.get(`${id}-edge`)) };
    }, [ID, baseId]);
    check(saved.original === opened.src && saved.src.includes('-edge-'), `the base has a new picture, and keeps the one it had (${saved.src.split('/').pop()})`);
    check(saved.edge?.halo === halo, `the settings are kept with it (${JSON.stringify(saved.edge)})`);
    check(closed && !saved.open, 'and the window closes');
    const cleaned = await baked(actorId, plain.hash);
    check(cleaned.portrait !== plain.portrait, 'every character on the base is drawn again');
    // The new picture is the one shown.
    const file = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = `/${src}`;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }, saved.src);
    check(file[0] === opened.size[0] && file[1] === opened.size[1], `at the size the picture was (${file.join('×')}), so pieces stay where they were`);
    await page.waitForFunction((sel) => document.querySelector(sel)?.textContent.includes('edge cleaned'), `${card} .dr-card-foot`);
    check(true, 'the base\'s card says its edge was cleaned');

    log('going back');
    await page.click(`${card} [data-action="cleanEdge"]`);
    await page.waitForSelector(`${win} [data-action="backToOriginal"]`);
    const again = await app((a) => ({ src: a.source.src, halo: a.edge.halo, slider: a.element.querySelector('[data-edge="halo"]').value }));
    check(again.src === opened.src && again.halo === halo && Number(again.slider) === halo, 'opened again, it works from the first picture, with the settings used');
    await page.click(`${win} [data-action="backToOriginal"]`);
    await page.waitForFunction(([id, b, s]) => game.modules.get(id).api.getLibrary().bases[b].src === s, [ID, baseId, opened.src]);
    check(await page.evaluate(([id, b]) => game.modules.get(id).api.getLibrary().bases[b].original === null, [ID, baseId]), 'Back to the original picture gives the base its first picture');
    const back = await baked(actorId, cleaned.hash);
    check(back.hash === plain.hash, 'and the characters are drawn as they were');
  } finally {
    await page.evaluate(async ([id, b, s]) => {
      await foundry.applications.instances.get(`${id}-edge`)?.close();
      await foundry.applications.instances.get(`${id}-library`)?.close();
      await game.modules.get(id).api.updateLibrary((lib) => {
        if (lib.bases[b]) Object.assign(lib.bases[b], s);
      });
      for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Edge'))) await a.delete();
    }, [ID, baseId, start]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
