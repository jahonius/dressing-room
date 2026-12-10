/**
 * Finishing pieces and drawing looks: the larger-then-shrunk drawing, the placing window's Finish (shadow, edge and
 * colours shown as they are changed, saved, and drawn into the characters' pictures), the dressing room's picture,
 * the warning for a piece stretched past its picture, and matching an image generator's colours to the base.
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and puts everything it changes back.
 */
const ID = 'dressing-room';
const PIECE = 'battle-robes';
const MATCH = 'rig-match';
const MODULE = `modules/${ID}/scripts`;

export default async function finish({ page, shot, log }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const fitWindow = `#${ID}-fit`;
  /** Read something off the placing window. */
  const app = (fn, arg) => page.evaluate(([id, source, a]) => {
    const window = foundry.applications.instances.get(`${id}-fit`);
    // eslint-disable-next-line no-new-func
    return new Function('app', 'arg', `return (${source})(app, arg);`)(window, a);
  }, [ID, fn.toString(), arg]);
  const slide = (key, value) => app((a, [k, v]) => {
    const input = a.element.querySelector(`[data-finish="${k}"]`);
    input.value = String(v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, [key, value]);
  const openOn = async (options) => {
    await page.evaluate(([id, o]) => { game.modules.get(id).api.fit(o); }, [ID, options]);
    await page.waitForFunction((id) => {
      const window = foundry.applications.instances.get(`${id}-fit`);
      const stage = window?.rendered && window.element.querySelector('[data-stage]');
      return stage && stage.offsetWidth > 0 && [...stage.querySelectorAll('img')].every((i) => i.complete);
    }, ID);
    await page.waitForTimeout(600);
    await page.click(`${fitWindow} [data-action="zoomFit"]`);
    await page.waitForTimeout(300);
  };
  /** A character's pictures, once they are drawn and differ from `old`. */
  const baked = (actorId, old = null) => page.waitForFunction(([id, a, h]) => {
    const actor = game.actors.get(a);
    const b = actor.getFlag(id, 'baked');
    return b && b.hash !== h && actor.img === b.portrait ? b : null;
  }, [ID, actorId, old]).then((handle) => handle.jsonValue());
  /**
   * A look drawn in memory twice, with the piece finished two ways, compared as `compare` does: exact, where the
   * pictures saved as WebP carry its compression's noise (a pixel or two lighter or darker beside a change).
   */
  const drawnTwice = (actorId, one, two) => page.evaluate(async ([id, a, p, f1, f2, root]) => {
    const api = game.modules.get(id).api;
    const compose = await import(`/${root}/compose.mjs`);
    const look = game.actors.get(a).getFlag(id, 'look');
    const sizes = { portrait: game.settings.get(id, 'portraitSize'), token: game.settings.get(id, 'tokenSize') };
    const draw = async (finish) => {
      const lib = foundry.utils.deepClone(api.getLibrary());
      lib.pieces[p].finish = api.core.finish.cleanFinish(finish);
      const c = (await compose.renderLook(lib, look, sizes)).portrait;
      return c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    };
    const [x, y] = [await draw(f1), await draw(f2)];
    const out = { darker: 0, lighter: 0, alphaMax: 0, alphaMoved: 0, solid: 0 };
    for (let q = 0; q < x.length; q += 4) {
      const da = Math.abs(x[q + 3] - y[q + 3]);
      out.alphaMax = Math.max(out.alphaMax, da);
      if (da > 4) out.alphaMoved++;
      if (x[q + 3] > 128) out.solid++;
      const d = y[q] + y[q + 1] + y[q + 2] - (x[q] + x[q + 1] + x[q + 2]);
      if (d < -3) out.darker++;
      if (d > 3) out.lighter++;
    }
    return out;
  }, [ID, actorId, PIECE, one, two, MODULE]);
  const setFinish = (finish) => page.evaluate(([id, p, f]) => game.modules.get(id).api.updateLibrary((lib) => { lib.pieces[p].finish = f; }), [ID, PIECE, finish]);
  /**
   * Two pictures of the same size, compared pixel by pixel (sums of R+G+B): how many got darker or lighter, how far
   * any pixel's alpha moved, and the average colour of what changed, before and after.
   */
  const compare = (a, b) => page.evaluate(async ([srcA, srcB]) => {
    const read = async (src) => {
      const bitmap = await createImageBitmap(await (await fetch(src, { cache: 'reload' })).blob());
      const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      return { w: bitmap.width, h: bitmap.height, d: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
    };
    const [x, y] = await Promise.all([read(srcA), read(srcB)]);
    if (x.w !== y.w || x.h !== y.h) return { same: false, size: [x.w, x.h, y.w, y.h] };
    const out = { same: true, darker: 0, lighter: 0, alphaUp: 0, alphaDown: 0, alphaMax: 0, changed: 0, before: [0, 0, 0], after: [0, 0, 0] };
    for (let p = 0; p < x.d.length; p += 4) {
      const da = y.d[p + 3] - x.d[p + 3];
      out.alphaMax = Math.max(out.alphaMax, Math.abs(da));
      if (da > 3) out.alphaUp++;
      if (da < -3) out.alphaDown++;
      if (x.d[p + 3] < 200 || y.d[p + 3] < 200) continue;
      const diff = y.d[p] + y.d[p + 1] + y.d[p + 2] - (x.d[p] + x.d[p + 1] + x.d[p + 2]);
      if (diff < -12) out.darker++;
      if (diff > 12) out.lighter++;
      if (Math.abs(y.d[p] - x.d[p]) + Math.abs(y.d[p + 1] - x.d[p + 1]) + Math.abs(y.d[p + 2] - x.d[p + 2]) > 30) {
        out.changed++;
        for (let c = 0; c < 3; c++) {
          out.before[c] += x.d[p + c];
          out.after[c] += y.d[p + c];
        }
      }
    }
    if (out.changed) for (const k of ['before', 'after']) out[k] = out[k].map((v) => Math.round(v / out.changed));
    return out;
  }, [a, b]);

  const actorId = await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Finish'))) await a.delete();
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    return (await Actor.create({ name: '[Rig] Finish', type })).id;
  });
  const startFinish = await page.evaluate(([id, p]) => game.modules.get(id).api.getLibrary().pieces[p].finish, [ID, PIECE]);
  if (startFinish) await setFinish(null);
  await page.evaluate(([id, a, p]) => game.modules.get(id).api.setLook(a, { wear: [p] }), [ID, actorId, PIECE]);
  const plain = await baked(actorId);

  try {
    /* ---- drawing ------------------------------------------------------------------------------------------------- */
    log('drawing larger, then shrinking');
    const drawn = await page.evaluate(async ([id, a, root]) => {
      const api = game.modules.get(id).api;
      const compose = await import(`/${root}/compose.mjs`);
      const actor = game.actors.get(a);
      const library = api.getLibrary();
      const look = actor.getFlag(id, 'look');
      const layers = api.core.library.lookLayers(library, look);
      const { images } = await compose.loadLayers(layers);
      const base = library.bases[look.base];
      const figure = api.core.fit.padFrame(compose.figureFrame(layers, images, base), base, 0.02);
      const plan = api.core.fit.framePlan(figure, base, game.settings.get(id, 'portraitSize'));
      // The same look drawn the old way: straight at its size.
      const straight = Object.assign(document.createElement('canvas'), { width: plan.outWidth, height: plan.outHeight });
      const ctx = straight.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      layers.forEach((l, i) => {
        ctx.setTransform(plan.scale, 0, 0, plan.scale, -plan.x * plan.scale, -plan.y * plan.scale);
        ctx.transform(...api.core.fit.fitMatrix(l.fit, { width: images[i].naturalWidth, height: images[i].naturalHeight }, base.width, base.height));
        ctx.drawImage(images[i], 0, 0);
      });
      const bitmap = await createImageBitmap(await (await fetch(actor.img, { cache: 'reload' })).blob());
      const file = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
      const fctx = file.getContext('2d', { willReadFrequently: true });
      fctx.drawImage(bitmap, 0, 0);
      if (file.width !== straight.width || file.height !== straight.height) return { size: [file.width, file.height, straight.width, straight.height] };
      const x = ctx.getImageData(0, 0, straight.width, straight.height).data;
      const y = fctx.getImageData(0, 0, file.width, file.height).data;
      let sum = 0;
      for (let p = 0; p < x.length; p++) sum += Math.abs(x[p] - y[p]);
      return { size: null, mean: sum / x.length, scale: plan.scale };
    }, [ID, actorId, MODULE]);
    check(!drawn.size, drawn.size ? `the portrait is the size it was (${drawn.size})` : 'the portrait is the size it was');
    check(drawn.mean < 4, `and the same picture as one drawn straight at its size, within a little (${drawn.mean.toFixed(2)} of 255 on average, at ${drawn.scale.toFixed(3)} of the base)`);

    /* ---- the finish, in the window --------------------------------------------------------------------------------- */
    log('the finish, in the placing window');
    await openOn({ pieces: [PIECE] });
    await page.click(`${fitWindow} [data-action="finish"]`);
    check(await app((a) => Boolean(a.finishing)
      && !a.element.querySelector('.dr-mode[data-mode="finish"]').hidden && a.element.querySelector('.dr-mode[data-mode="place"]').hidden
      && !a.element.querySelector('.dr-footer-set[data-mode="finish"]').hidden), 'Finish shows its sliders and buttons in place of the placing ones');
    check(await app((a) => a.element.querySelector('canvas.dr-shade').hidden), 'no shadow yet');
    check(await app((a) => !a.element.querySelector('[data-action="matchBase"]')), 'no matching for a piece no image generator drew');

    await slide('shadow', 0.7);
    await page.waitForTimeout(500);
    const shade = await app((a) => {
      const c = a.element.querySelector('canvas.dr-shade');
      const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      // The figure, drawn the same size: the shadow falls on it and nowhere else.
      const f = Object.assign(document.createElement('canvas'), { width: c.width, height: c.height });
      const fctx = f.getContext('2d', { willReadFrequently: true });
      fctx.imageSmoothingQuality = 'high';
      fctx.drawImage(a.element.querySelector('img.dr-base'), 0, 0, c.width, c.height);
      const fig = fctx.getImageData(0, 0, c.width, c.height).data;
      // Clear of the figure: nothing of it in this pixel or any next to it (the edge itself is shared).
      const clear = (i) => {
        const x = i % c.width;
        const y = Math.floor(i / c.width);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < c.width && ny < c.height && fig[(ny * c.width + nx) * 4 + 3]) return false;
          }
        }
        return true;
      };
      let dark = 0;
      let stray = 0;
      let edge = 0;
      for (let i = 0; i < d.length / 4; i++) {
        if (d[i * 4 + 3] <= 8) continue;
        dark++;
        if (clear(i)) stray++;
        else if (!fig[i * 4 + 3]) edge++;
      }
      return { hidden: c.hidden, dark, stray, edge, says: a.element.querySelector('[data-value="shadow"]').textContent };
    });
    check(!shade.hidden && shade.dark > 300, `a shadow is drawn as the slider moves (${shade.dark} pixels)`);
    check(shade.stray === 0, `on the figure only, not on the clear background (${shade.stray} clear of it, ${shade.edge} on its very edge)`);
    check(shade.says === '70%', `the slider says how strong (${shade.says})`);

    const own = await app((a) => {
      const img = a.element.querySelector('img[data-piece]');
      const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const sum = [0, 0, 0];
      let solid = 0;
      for (let p = 0; p < d.length; p += 4) {
        if (d[p + 3] < 250) continue;
        solid++;
        for (let k = 0; k < 3; k++) sum[k] += d[p + k];
      }
      return { mean: sum.map((v) => v / solid), solid: solid / (c.width * c.height) };
    });
    await slide('hue', 180);
    await slide('shrink', 2);
    await page.waitForFunction((id) => {
      const a = foundry.applications.instances.get(`${id}-fit`);
      return a.element.querySelector('img[data-piece]').hidden && !a.element.querySelector('canvas[data-finished]').hidden;
    }, ID);
    await page.waitForTimeout(400);
    const worked = await app((a) => {
      const c = a.element.querySelector('canvas[data-finished]');
      const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      const sum = [0, 0, 0];
      let solid = 0;
      for (let p = 0; p < d.length; p += 4) {
        if (d[p + 3] < 250) continue;
        solid++;
        for (let k = 0; k < 3; k++) sum[k] += d[p + k];
      }
      return { mean: sum.map((v) => v / solid), solid: solid / (c.width * c.height), follows: c.style.cssText === a.element.querySelector('img[data-piece]').style.cssText };
    });
    check(worked.follows, 'the finished picture sits where the piece does');
    check(worked.mean[0] < own.mean[0] - 10 && worked.mean[2] > own.mean[2], `turning the hue half round takes the red robes to blue-green (${own.mean.map(Math.round)} → ${worked.mean.map(Math.round)})`);
    check(worked.solid < own.solid, `pulling the edge in leaves less of it (${(own.solid * 100).toFixed(2)}% → ${(worked.solid * 100).toFixed(2)}%)`);
    await shot('80-finish');

    await page.click(`${fitWindow} [data-action="cancelFinish"]`);
    await page.waitForTimeout(300);
    check(await app((a) => !a.finishing && !a.element.querySelector('img[data-piece]').hidden && a.element.querySelector('canvas[data-finished]').hidden
      && a.element.querySelector('canvas.dr-shade').hidden && !a.element.querySelector('.dr-mode[data-mode="place"]').hidden), 'Cancel puts it all back as it was');
    check(await page.evaluate(([id, p]) => game.modules.get(id).api.getLibrary().pieces[p].finish === null, [ID, PIECE]), 'with nothing saved');

    /* ---- saved, and drawn ------------------------------------------------------------------------------------------ */
    log('a shadow, saved and drawn');
    await page.click(`${fitWindow} [data-action="finish"]`);
    await slide('shadow', 0.8);
    await page.click(`${fitWindow} [data-action="saveFinish"]`);
    await page.waitForFunction(([id, p]) => game.modules.get(id).api.getLibrary().pieces[p].finish?.shadow === 0.8, [ID, PIECE]);
    const after = await page.waitForFunction((id) => {
      const a = foundry.applications.instances.get(`${id}-fit`);
      return !a.finishing && !a.element.querySelector('canvas.dr-shade').hidden;
    }, ID, { timeout: 10000 }).then(() => true, () => false);
    check(after, 'saved; the placing window goes on showing the shadow');
    const shaded = await baked(actorId, plain.hash);
    let diff = await compare(plain.portrait, shaded.portrait);
    check(diff.same, 'the character was drawn again, at the same size');
    check(diff.darker > 500 && diff.darker > diff.lighter * 2, `darker where the shadow falls (${diff.darker} pixels darker; ${diff.lighter} lighter, the WebP file's noise)`);
    check(diff.alphaMax <= 4, `the shadow adds nothing past the figure (alpha moved at most ${diff.alphaMax})`);
    const exact = await drawnTwice(actorId, null, { shadow: 0.8 });
    check(exact.darker > 500 && exact.lighter === 0 && exact.alphaMax === 0, `drawn in memory, it only darkens, black line work included, and changes no outline (${exact.darker} darker, ${exact.lighter} lighter)`);
    await page.evaluate((id) => foundry.applications.instances.get(`${id}-fit`)?.close(), ID);

    log('colours and edge, drawn');
    await setFinish({ hue: 180 });
    const turned = await baked(actorId, shaded.hash);
    diff = await compare(plain.portrait, turned.portrait);
    check(diff.same, 'the character was drawn again, at the same size');
    // A finished piece is drawn from a canvas, a plain one from its image, and the browser resizes the two a little
    // differently along a soft edge: by a few levels of 255, on a thin line, which is all a new colour may change.
    const recoloured = await drawnTwice(actorId, null, { hue: 180 });
    check(recoloured.alphaMax <= 24 && recoloured.alphaMoved < recoloured.solid * 0.02, `a new colour keeps the outline (alpha moved at most ${recoloured.alphaMax}, on ${recoloured.alphaMoved} edge pixels of ${recoloured.solid})`);
    check(diff.changed > 500 && diff.after[0] < diff.before[0] - 10 && diff.after[2] > diff.before[2], `and turns what was red towards blue-green (${diff.before} → ${diff.after}, ${diff.changed} pixels)`);
    await setFinish({ shrink: 3 });
    const pulled = await baked(actorId, turned.hash);
    diff = await compare(plain.portrait, pulled.portrait);
    check(diff.same && diff.alphaUp === 0, 'pulling the edge in never adds to the figure');
    check(diff.changed + diff.alphaDown > 100, `and takes some of the piece's edge away (${diff.changed} pixels changed, ${diff.alphaDown} more transparent)`);

    /* ---- the dressing room ------------------------------------------------------------------------------------------ */
    log('the dressing room');
    await page.evaluate(([id, a]) => game.modules.get(id).api.open(game.actors.get(a)), [ID, actorId]);
    const room = `[id^="${ID}-Actor"]`;
    await page.waitForSelector(`${room} canvas.dr-look`);
    await page.waitForFunction((sel) => {
      const c = document.querySelector(`${sel} canvas.dr-look`);
      return c && c.width > 50;
    }, room);
    const preview = await page.evaluate((sel) => {
      const c = document.querySelector(`${sel} canvas.dr-look`);
      const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      let solid = 0;
      for (let p = 3; p < d.length; p += 4) if (d[p] >= 128) solid++;
      const stage = c.parentElement.getBoundingClientRect();
      return { solid, w: c.width, h: c.height, fills: Math.abs(c.getBoundingClientRect().width - stage.width) < 1, imgs: c.parentElement.querySelectorAll('img').length };
    }, room);
    check(preview.solid > 1000 && preview.fills, `the look is drawn on one picture that fills the stage (${preview.w}×${preview.h})`);
    check(preview.imgs === 0, 'in place of a picture for each layer');
    await shot('81-room');
    await page.evaluate((sel) => document.querySelector(sel)?.querySelector('[data-action="close"]')?.click(), room);

    /* ---- stretched too far ------------------------------------------------------------------------------------------ */
    log('a piece stretched past its picture');
    await openOn({ pieces: [PIECE] });
    const w0 = await app((a) => a.fit.w);
    await page.fill(`${fitWindow} [data-field="w"]`, String((w0 * 500).toFixed(2)));
    await page.dispatchEvent(`${fitWindow} [data-field="w"]`, 'change');
    const soft = await app((a) => {
      const note = a.element.querySelector('[data-soft-note]');
      return { hidden: note.hidden, text: note.textContent };
    });
    check(!soft.hidden && /\d/.test(soft.text), `five times the size: it says the piece will look soft (${soft.text})`);
    await page.evaluate((id) => foundry.applications.instances.get(`${id}-fit`)?.close(), ID);

    /* ---- matching an image generator's colours ---------------------------------------------------------------------- */
    log("matching an image generator's colours");
    // A piece as a generator would leave it: its first picture shows the figure and the robes it drew, with every
    // colour shifted (red ×0.85 + 20, blue ×0.9 + 10); its picture now is the robes alone, as drawn.
    await page.evaluate(async ([id, p, m, root]) => {
      const api = game.modules.get(id).api;
      const images = await import(`/${root}/images.mjs`);
      const store = await import(`/${root}/store.mjs`);
      const lib = api.getLibrary();
      const robe = lib.pieces[p];
      const baseId = Object.keys(robe.fits)[0];
      const base = lib.bases[baseId];
      const [bimg, rimg] = await Promise.all([images.loadImage(base.src), images.loadImage(robe.src)]);
      const fit = api.core.fit.cleanFit(robe.fits[baseId]);
      const b = api.core.fit.fitBox(fit, base.width, base.height);
      const x = Math.max(0, Math.floor(b.x - 40));
      const y = Math.max(0, Math.floor(b.y - 40));
      const w = Math.min(base.width, Math.ceil(b.x + b.width + 40)) - x;
      const h = Math.min(base.height, Math.ceil(b.y + b.height + 40)) - y;
      const draw = (figure) => {
        const c = images.newCanvas(w, h);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.translate(-x, -y);
        if (figure) ctx.drawImage(bimg, 0, 0, base.width, base.height);
        ctx.transform(...api.core.fit.fitMatrix(fit, { width: rimg.naturalWidth, height: rimg.naturalHeight }, base.width, base.height));
        ctx.drawImage(rimg, 0, 0);
        const data = ctx.getImageData(0, 0, w, h);
        for (let q = 0; q < data.data.length; q += 4) {
          data.data[q] = data.data[q] * 0.85 + 20;
          data.data[q + 2] = data.data[q + 2] * 0.9 + 10;
        }
        ctx.putImageData(data, 0, 0);
        return c;
      };
      const folder = `${store.storageRoot()}/pieces/rig`;
      const first = await images.upload(await images.encode(draw(true), 1), folder, `${m}-first`);
      const src = await images.upload(await images.encode(draw(false), 1), folder, m);
      await api.updateLibrary((l) => {
        l.pieces[m] = {
          id: m, name: '[Rig] Match', slot: robe.slot, src, original: first, behind: null, sent: false, width: w, height: h, origin: null, drawnOn: baseId,
          fits: { [baseId]: { x: (x + w / 2) / base.width, y: (y + h / 2) / base.height, w: w / base.width, h: h / base.height, rot: 0, flip: false } }
        };
      });
    }, [ID, PIECE, MATCH, MODULE]);
    await openOn({ pieces: [MATCH] });
    await page.click(`${fitWindow} [data-action="finish"]`);
    check(await app((a) => Boolean(a.element.querySelector('[data-action="matchBase"]'))), 'a piece an image generator drew can be matched to the base');
    await page.click(`${fitWindow} [data-action="matchBase"]`);
    await page.waitForFunction((id) => {
      const a = foundry.applications.instances.get(`${id}-fit`);
      return a.finishing && !a.finishing.measuring && a.finishing.note;
    }, ID);
    const matched = await app((a) => ({ match: a.finishing.finish.match, note: a.finishing.note, shown: !a.element.querySelector('canvas[data-finished]').hidden }));
    const near = (v, want, by) => Math.abs(v - want) <= by;
    check(Boolean(matched.match), `it measures a correction (${matched.note})`);
    const { gain, bias } = matched.match;
    check(near(gain[0], 1 / 0.85, 0.05) && near(bias[0], -20 / 0.85, 6), `red undoes ×0.85 + 20 (×${gain[0]} ${bias[0]})`);
    check(near(gain[1], 1, 0.05) && near(bias[1], 0, 6), `green is left as it was (×${gain[1]} ${bias[1]})`);
    check(near(gain[2], 1 / 0.9, 0.05) && near(bias[2], -10 / 0.9, 6), `blue undoes ×0.9 + 10 (×${gain[2]} ${bias[2]})`);
    check(matched.shown, 'and the corrected piece is shown');
    await shot('82-match');
    await page.click(`${fitWindow} [data-action="resetColours"]`);
    check(await app((a) => a.finishing.finish.match === null && !a.element.querySelector('[data-match-note]').textContent), 'Reset the colours takes the correction off');
    await page.click(`${fitWindow} [data-action="cancelFinish"]`);
  } finally {
    await page.evaluate(async ([id, p, m, f]) => {
      await foundry.applications.instances.get(`${id}-fit`)?.close();
      for (const app of foundry.applications.instances.values()) if (app.id?.startsWith(`${id}-Actor`)) await app.close();
      await game.modules.get(id).api.updateLibrary((lib) => {
        if (lib.pieces[p]) lib.pieces[p].finish = f;
        delete lib.pieces[m];
      });
      for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Finish'))) await a.delete();
    }, [ID, PIECE, MATCH, startFinish]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
