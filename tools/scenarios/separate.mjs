/**
 * A piece an image generator drew on a base, worn over clothing: hair drawn on the bare figure, taken out of the
 * generator's picture as the import window takes it, keeps a rim of skin (and of the generator's white) that shows
 * over a robe. "Take out the figure it was drawn on" (the finish's `separate`) takes it out: the hair over the robe
 * then looks as if it had been drawn there, and over the bare figure nothing changes.
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and puts everything it changes back.
 */
const ID = 'dressing-room';
const HAIR = 'rig-locks';
const ROBE = 'rig-red-robe';
const MODULE = `modules/${ID}/scripts`;

export default async function separate({ page, shot, log }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const fitWindow = `#${ID}-fit`;
  const app = (fn, arg) => page.evaluate(([id, source, a]) => {
    const window = foundry.applications.instances.get(`${id}-fit`);
    // eslint-disable-next-line no-new-func
    return new Function('app', 'arg', `return (${source})(app, arg);`)(window, a);
  }, [ID, fn.toString(), arg]);
  const baked = (actorId, old = null) => page.waitForFunction(([id, a, h]) => {
    const actor = game.actors.get(a);
    const b = actor.getFlag(id, 'baked');
    return b && b.hash !== h && actor.img === b.portrait ? b : null;
  }, [ID, actorId, old]).then((handle) => handle.jsonValue());

  // The hair as a generator draws it: on the figure, and on its white background past it; then cut out of that
  // background, and taken out of the figure by the import window's comparison.
  const made = await page.evaluate(async ([id, hairId, robeId, root]) => {
    const api = game.modules.get(id).api;
    const images = await import(`/${root}/images.mjs`);
    const store = await import(`/${root}/store.mjs`);
    const lib = api.getLibrary();
    const baseId = Object.keys(lib.bases)[0];
    const base = lib.bases[baseId];
    const bimg = await images.loadImage(base.src);
    const W = base.width || bimg.naturalWidth;
    const H = base.height || bimg.naturalHeight;
    const b = base.bounds ?? { x: 0.25, y: 0.05, w: 0.5, h: 0.9 };
    // The figure's right shoulder (on the left of the picture), and some room past it.
    const x = Math.round((b.x - 0.04) * W);
    const y = Math.round((b.y + 0.06 * b.h) * H);
    const w = Math.round((b.w * 0.6 + 0.04) * W);
    const h = Math.round(0.3 * b.h * H);
    const canvas = (fn) => {
      const c = images.newCanvas(w, h);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      fn(ctx);
      return { c, ctx, data: () => ctx.getImageData(0, 0, w, h).data };
    };
    const figure = (ctx) => ctx.drawImage(bimg, -x, -y, W, H);
    // Where the figure's outline is on the left, row by row: the lock falls from the side of the head, over the
    // shoulder and down the front, some strands past the arm.
    const template = canvas(figure).data();
    const edgeAt = (fy) => {
      const row = Math.min(h - 1, Math.round(fy * h)) * w;
      for (let xx = 0; xx < w; xx++) if (template[(row + xx) * 4 + 3] >= 200) return xx / w;
      return 0.5;
    };
    const [head, shoulder, chest] = [edgeAt(0.08), edgeAt(0.45), edgeAt(0.95)];
    const curls = [[0.3, 0.7], [0.35, 0.8], [0.25, 0.88]].map(([fx, fy]) => [Math.round((chest + fx) * w), Math.round(fy * h)]);
    window.__rigCurls = curls;
    /** A long lock of dark hair: a thick fall and loose strands, as thick as a generator draws them at this size. */
    const hair = (ctx) => {
      ctx.strokeStyle = '#1d1818';
      ctx.lineCap = 'round';
      const curve = (width, x0, y0, x1, y1, x2, y2) => {
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x0 * w, y0 * h);
        ctx.quadraticCurveTo(x1 * w, y1 * h, x2 * w, y2 * h);
        ctx.stroke();
      };
      curve(w * 0.09, head + 0.08, 0, shoulder + 0.04, 0.45, chest + 0.16, 1.05);
      for (let k = 0; k < 6; k++) curve(5 + (k % 3) * 1.5, head + 0.02 + k * 0.012, 0, shoulder - 0.05 + k * 0.02, 0.45, chest + k * 0.035, 1.05);
      // Curls: rings of hair round a little of the figure, which the import window fills in.
      ctx.lineWidth = 6;
      for (const [cx, cy] of curls) {
        ctx.beginPath();
        ctx.arc(cx, cy, 12, 0, Math.PI * 2);
        ctx.stroke();
      }
    };
    const generated = canvas((ctx) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      figure(ctx);
      hair(ctx);
    });
    // Its white background taken out, as a generator's "transparent" picture has it: what is not quite white stays.
    const gen = generated.data();
    for (let q = 0; q < gen.length; q += 4) if (gen[q] >= 250 && gen[q + 1] >= 250 && gen[q + 2] >= 250) gen[q + 3] = 0;
    const piece = api.core.template.differenceLayer(gen, template, w, h);
    window.__rigPiece = piece;
    // A red robe over the shoulders: the figure's own outline, from the neck down.
    const robe = canvas((ctx) => {
      figure(ctx);
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = '#a32c2c';
      ctx.fillRect(0, h * 0.42, w, h);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillRect(0, 0, w, h * 0.42);
    });
    const save = async (rgba, name) => {
      const { c, ctx } = canvas(() => {});
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
      return images.upload(await images.encode(c, 1), `${store.storageRoot()}/pieces/rig`, name);
    };
    const [first, src] = [await save(gen, `${hairId}-first`), await save(piece, hairId)];
    const robeSrc = await images.upload(await images.encode(robe.c, 1), `${store.storageRoot()}/pieces/rig`, robeId);
    const fit = { x: (x + w / 2) / W, y: (y + h / 2) / H, w: w / W, h: h / H, rot: 0, flip: false };
    // Two slots over the figure, the robe's below the hair's.
    const over = lib.slots.filter((s) => s.z > 0).sort((a, b) => a.z - b.z);
    if (over.length < 2) throw new Error('the library needs two slots over the figure');
    const slotAt = (z) => (z > 30 ? over.at(-1) : over[0]).id;
    await api.updateLibrary((l) => {
      l.pieces[hairId] = { id: hairId, name: '[Rig] Locks', slot: slotAt(40), src, original: first, behind: null, sent: false, width: w, height: h, origin: null, drawnOn: baseId, finish: null, fits: { [baseId]: fit } };
      l.pieces[robeId] = { id: robeId, name: '[Rig] Red robe', slot: slotAt(20), src: robeSrc, original: null, behind: null, sent: false, width: w, height: h, origin: null, finish: null, fits: { [baseId]: fit } };
    });
    // How the hair would look drawn straight onto the robe: what the finished piece should come close to.
    const ideal = canvas((ctx) => {
      figure(ctx);
      ctx.drawImage(robe.c, 0, 0);
      hair(ctx);
    });
    window.__rigIdeal = ideal.data();
    // Where the hair lies over the robe, and a few pixels round it: where a rim would show.
    const zone = new Uint8Array(w * h);
    const robePx = robe.data();
    const hairOnly = canvas(hair).data();
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx;
        if (robePx[i * 4 + 3] < 250) continue;
        let close = false;
        for (let dy = -5; dy <= 5 && !close; dy++) for (let dx = -5; dx <= 5 && !close; dx++) {
          const j = (yy + dy) * w + xx + dx;
          if (yy + dy >= 0 && yy + dy < h && xx + dx >= 0 && xx + dx < w && hairOnly[j * 4 + 3] > 0) close = true;
        }
        zone[i] = close ? 1 : 0;
      }
    }
    window.__rigZone = zone;
    // The middle of it, to look at close up.
    let [sx, sy, sn] = [0, 0, 0];
    for (let i = 0; i < zone.length; i++) if (zone[i]) [sx, sy, sn] = [sx + (i % w), sy + Math.floor(i / w), sn + 1];
    window.__rigMiddle = [sx / Math.max(1, sn), sy / Math.max(1, sn)];
    let inside = 0;
    for (let q = 0; q < piece.length; q += 4) if (piece[q + 3] > 0 && template[q + 3] >= 250) inside++;
    return { baseId, frame: { x: x / W, y: y / H, w: w / W, h: h / H }, size: [w, h], inside, slots: lib.slots.map((t) => `${t.id}:${t.z}`).join(' '), hairSlot: slotAt(40), robeSlot: slotAt(20) };
  }, [ID, HAIR, ROBE, MODULE]);
  log(`a lock of hair drawn on the figure (${made.size.join('×')}; ${made.inside} of its pixels on the figure; slots ${made.slots}: hair in ${made.hairSlot}, robe in ${made.robeSlot})`);

  /** The look drawn in memory, its pixels compared with the hair drawn straight onto the robe, where the hair is. */
  const drawn = (wear, finish) => page.evaluate(async ([id, root, hairId, baseId, frame, size, wearing, f]) => {
    const api = game.modules.get(id).api;
    const compose = await import(`/${root}/compose.mjs`);
    const lib = foundry.utils.deepClone(api.getLibrary());
    lib.pieces[hairId].finish = api.core.finish.cleanFinish(f);
    const layers = api.core.library.lookLayers(lib, { base: baseId, wear: wearing, tokenMode: 'figure', tokenFrame: null });
    const loaded = await compose.loadLayers(layers);
    const base = lib.bases[baseId];
    const c = compose.renderFrame(loaded.layers, loaded.images, { width: base.width, height: base.height }, frame, Math.max(...size));
    const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    const ideal = window.__rigIdeal;
    const zone = window.__rigZone;
    const out = { size: [c.width, c.height], light: 0, error: 0, zone: 0, pixels: d };
    for (let i = 0; i < zone.length; i++) {
      if (!zone[i]) continue;
      const p = i * 4;
      out.zone++;
      // A rim: lighter than the hair drawn straight onto the robe is there.
      const lum = (a) => 0.299 * a[p] + 0.587 * a[p + 1] + 0.114 * a[p + 2];
      if (lum(d) > lum(ideal) + 20) out.light++;
      out.error += (Math.abs(d[p] - ideal[p]) + Math.abs(d[p + 1] - ideal[p + 1]) + Math.abs(d[p + 2] - ideal[p + 2])) / 3;
    }
    out.error /= Math.max(1, out.zone);
    // In the curls' middles, the robe should show.
    out.curls = Math.max(...window.__rigCurls.map(([cx, cy]) => {
      let sum = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const p = ((cy + dy) * c.width + cx + dx) * 4;
        sum += (Math.abs(d[p] - ideal[p]) + Math.abs(d[p + 1] - ideal[p + 1]) + Math.abs(d[p + 2] - ideal[p + 2])) / 3;
      }
      return sum / 25;
    }));
    (window.__rigDrawn ??= []).push(c);
    delete out.pixels;
    return out;
  }, [ID, MODULE, HAIR, made.baseId, made.frame, made.size, wear, finish]);

  const actorId = await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Locks'))) await a.delete();
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    return (await Actor.create({ name: '[Rig] Locks', type })).id;
  });

  try {
    log('over a robe');
    const plain = await drawn([ROBE, HAIR], null);
    check(plain.size[0] === made.size[0] && plain.size[1] === made.size[1], `drawn at the hair's own size (${plain.size.join('×')})`);
    check(plain.light > 200, `as the import window cut it, the hair has a light rim over the robe (${plain.light} light pixels, ${plain.error.toFixed(1)} off on average)`);
    const parted = await drawn([ROBE, HAIR], { separate: true });
    // To look at: the hair drawn onto the robe, as the import window cut it, and with the figure taken out, close up.
    await page.evaluate(([w, h]) => {
      const [as, out] = window.__rigDrawn;
      const ideal = Object.assign(document.createElement('canvas'), { width: w, height: h });
      ideal.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(window.__rigIdeal), w, h), 0, 0);
      const strip = document.createElement('div');
      strip.id = 'rig-compare';
      strip.style.cssText = 'position:fixed;inset:0;z-index:100000;background:#2a2a2a;display:flex;gap:8px;padding:8px;';
      const [mx, my] = window.__rigMiddle;
      const piece = Object.assign(document.createElement('canvas'), { width: w, height: h });
      piece.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(window.__rigPiece), w, h), 0, 0);
      for (const c of [ideal, as, out, piece]) {
        const view = Object.assign(document.createElement('canvas'), { width: 384, height: 512 });
        view.style.cssText = 'width:384px;height:512px;flex:none;';
        const ctx = view.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        // Where the hair lies over the robe, at three times its size.
        ctx.drawImage(c, Math.round(mx - 64), Math.round(my - 85), 128, 171, 0, 0, 384, 512);
        strip.append(view);
      }
      document.body.append(strip);
    }, made.size);
    await shot('94-separate-close');
    await page.evaluate(() => document.getElementById('rig-compare')?.remove());
    check(parted.light < plain.light * 0.15, `taking out the figure, the rim goes (${plain.light} → ${parted.light} light pixels)`);
    check(plain.curls > 40 && parted.curls < 6, `the figure filled in inside the curls goes too (${plain.curls.toFixed(1)} → ${parted.curls.toFixed(1)} off the robe)`);
    check(parted.error < plain.error * 0.5, `and the hair over the robe comes close to hair drawn there (${plain.error.toFixed(1)} → ${parted.error.toFixed(1)} off on average)`);

    log('over the bare figure');
    const bare = await page.evaluate(async ([id, root, hairId, baseId, frame, size]) => {
      const api = game.modules.get(id).api;
      const compose = await import(`/${root}/compose.mjs`);
      const draw = async (f, wear = [hairId]) => {
        const lib = foundry.utils.deepClone(api.getLibrary());
        lib.pieces[hairId].finish = api.core.finish.cleanFinish(f);
        const layers = api.core.library.lookLayers(lib, { base: baseId, wear, tokenMode: 'figure', tokenFrame: null });
        const loaded = await compose.loadLayers(layers);
        const base = lib.bases[baseId];
        const c = compose.renderFrame(loaded.layers, loaded.images, { width: base.width, height: base.height }, frame, Math.max(...size));
        return c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      };
      // Where the figure is: past it, the generator's white round the hair goes too, as it should.
      const [a, b, figure] = [await draw(null), await draw({ separate: true }), await draw(null, [])];
      let sum = 0;
      let big = 0;
      let n = 0;
      for (let p = 0; p < a.length; p += 4) {
        if (figure[p + 3] < 250) continue;
        n++;
        const d = (Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2])) / 3;
        sum += d;
        if (d > 24) big++;
      }
      return { mean: sum / n, big, n };
    }, [ID, MODULE, HAIR, made.baseId, made.frame, made.size]);
    check(bare.mean < 1.5 && bare.big < bare.n * 0.002, `over the figure it was drawn on, the hair looks as it did (${bare.mean.toFixed(2)} off on average; ${bare.big} pixels of ${bare.n} more than a little)`);

    /* ---- the placing window ------------------------------------------------------------------------------------- */
    log('in the placing window');
    await page.evaluate(([id, a, h, r]) => game.modules.get(id).api.setLook(a, { wear: [r, h] }), [ID, actorId, HAIR, ROBE]);
    const before = await baked(actorId);
    await page.evaluate(([id, h, b]) => { game.modules.get(id).api.fit({ pieces: [h], base: b }); }, [ID, HAIR, made.baseId]);
    await page.waitForFunction((id) => foundry.applications.instances.get(`${id}-fit`)?.rendered, ID);
    await page.click(`${fitWindow} [data-action="finish"]`);
    const box = `${fitWindow} [data-finish="separate"]`;
    await page.waitForSelector(box);
    check(true, 'a piece an image generator drew offers to take out the figure it was drawn on');
    await page.click(box);
    await page.waitForFunction((id) => {
      const a = foundry.applications.instances.get(`${id}-fit`);
      const c = a?.element.querySelector('canvas[data-finished]');
      return a?.finishing?.finish.separate === true && c && !c.hidden && c.width > 1;
    }, ID);
    check(true, 'ticked, the piece is shown with it taken out');
    await page.click(`${fitWindow} [data-action="zoomPiece"]`).catch(() => {});
    await page.waitForTimeout(400);
    await shot('95-separate');
    await page.click(`${fitWindow} [data-action="saveFinish"]`);
    await page.waitForFunction(([id, h]) => game.modules.get(id).api.getLibrary().pieces[h].finish?.separate === true, [ID, HAIR]);
    const after = await baked(actorId, before.hash);
    check(after.portrait !== before.portrait, 'saved, the character wearing it is drawn again');
  } finally {
    await page.evaluate(async ([id, h, r]) => {
      await foundry.applications.instances.get(`${id}-fit`)?.close();
      await game.modules.get(id).api.updateLibrary((lib) => {
        delete lib.pieces[h];
        delete lib.pieces[r];
      });
      for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Locks'))) await a.delete();
      delete window.__rigIdeal;
      delete window.__rigZone;
      delete window.__rigMiddle;
      delete window.__rigPiece;
      delete window.__rigCurls;
      delete window.__rigDrawn;
      document.getElementById('rig-compare')?.remove();
    }, [ID, HAIR, ROBE]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
