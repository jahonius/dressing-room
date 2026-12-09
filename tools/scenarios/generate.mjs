/**
 * A piece by way of an image generator, with the generator played by this script: the template window makes a
 * template of the base, a picture is made from it the way a generator would (the same figure, a little off in every
 * colour and saved as a JPEG, at another size, wearing something new), and the import window has to find what was
 * added and put it in its place.
 *
 * The "something new" is a piece the library already has, drawn where it is placed: so what the import window finds
 * can be checked against what was put in.
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and takes out what it adds.
 */
import fs from 'node:fs';
import path from 'node:path';

const ID = 'dressing-room';
const WORN = 'battle-robes';
const WHAT = 'a set of battle robes in dark red';

export default async function generate({ page, shot, shots, log, dataDir }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const lib = () => page.evaluate((id) => game.modules.get(id).api.getLibrary(), ID);
  const windowOf = (name) => `#${ID}-${name}`;
  const saved = path.join(dataDir, 'generate-template.png');
  const before = await lib();
  const baseId = Object.keys(before.bases)[0];
  const base = before.bases[baseId];
  check(base && before.pieces[WORN]?.fits[baseId], 'a base, and a placed piece to play the new one');
  const made = [];

  try {
    log('the template');
    await page.evaluate((id) => { game.modules.get(id).api.library(); }, ID);
    await page.click(`${windowOf('library')} [data-base="${baseId}"] [data-action="template"]`);
    await page.waitForFunction((id) => {
      const app = foundry.applications.instances.get(`${id}-generator`);
      return app?.rendered && app.drawn && app.element.querySelector('[data-template]')?.width > 1;
    }, ID);
    const template = await page.evaluate((id) => {
      const app = foundry.applications.instances.get(`${id}-generator`);
      const view = app.element.querySelector('[data-template]');
      const ctx = view.getContext('2d');
      const at = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
      const lib = game.modules.get(id).api.getLibrary();
      const b = lib.bases[app.baseId];
      const mid = { x: Math.round((b.bounds.x + b.bounds.w / 2) * view.width), y: Math.round((b.bounds.y + b.bounds.h * 0.3) * view.height) };
      return { size: [view.width, view.height], plan: app.drawn.plan, key: app.drawn.key, picked: app.drawn.picked, corner: at(2, 2), figure: at(mid.x, mid.y), prompt: app.element.querySelector('[name="prompt"]').value };
    }, ID);
    const plan = template.plan;
    check(template.size[0] === plan.width && template.size[1] === plan.height && Math.max(...template.size) <= 2048, `the template is drawn at ${template.size.join('×')} (${plan.shape})`);
    check(Math.abs(plan.w / plan.h - base.width / base.height) < 0.002, 'with the base\'s canvas in it, in its own proportions');
    check(template.key.name === template.picked && template.corner.slice(0, 3).every((c, i) => c === template.key.colour[i]), `on a flat ${template.key.name} background`);
    check(template.figure[3] === 255 && template.figure.slice(0, 3).some((c, i) => Math.abs(c - template.key.colour[i]) > 60), 'with the figure on it');

    await page.fill(`${windowOf('generator')} [name="what"]`, WHAT);
    const prompt = await page.inputValue(`${windowOf('generator')} [name="prompt"]`);
    check(prompt.includes(WHAT) && prompt.includes(template.key.name) && prompt.includes(plan.shape) && /#[0-9A-F]{6}/.test(prompt), 'the request says what to add, on which colour, in which shape');
    check(!template.prompt.includes(WHAT), 'and follows the description as it is typed');
    await shot('60-template');

    const [download] = await Promise.all([page.waitForEvent('download'), page.click(`${windowOf('generator')} [data-action="saveTemplate"]`)]);
    await download.saveAs(saved);
    const png = fs.readFileSync(saved);
    check(download.suggestedFilename() === 'template-figure.png' && png.subarray(1, 4).toString() === 'PNG'
      && png.readUInt32BE(16) === plan.width && png.readUInt32BE(20) === plan.height, `the template saves as ${download.suggestedFilename()}, a PNG of that size`);

    await page.selectOption(`${windowOf('generator')} [name="key"]`, 'blue');
    await page.waitForFunction((id) => foundry.applications.instances.get(`${id}-generator`).drawn?.key.name === 'blue', ID);
    check((await page.inputValue(`${windowOf('generator')} [name="prompt"]`)).includes('blue') && (await page.inputValue(`${windowOf('generator')} [name="what"]`)) === WHAT, 'another background can be chosen, and the description stays');
    await page.selectOption(`${windowOf('generator')} [name="key"]`, '');
    await page.waitForFunction(([id, name]) => foundry.applications.instances.get(`${id}-generator`).drawn?.key.name === name, [ID, template.key.name]);

    log('the generator\'s picture');
    // Half the template's size, every colour a little off, saved as a JPEG: and the figure wearing the piece.
    const picture = await page.evaluate(async ([id, pieceId]) => {
      const api = game.modules.get(id).api;
      const app = foundry.applications.instances.get(`${id}-generator`);
      const { canvas: template, plan } = app.drawn;
      const library = api.getLibrary();
      const base = library.bases[app.baseId];
      const piece = library.pieces[pieceId];
      const scale = 0.5;
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = piece.src; });
      const canvas = (under) => {
        const c = document.createElement('canvas');
        c.width = Math.round(template.width * scale);
        c.height = Math.round(template.height * scale);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        if (under) ctx.drawImage(under, 0, 0, c.width, c.height);
        // The piece, where it is placed on the base's canvas, which is where the plan says in the template.
        const k = (plan.w / base.width) * scale;
        ctx.setTransform(k, 0, 0, k, plan.x * scale, plan.y * scale);
        ctx.transform(...api.core.fit.fitMatrix(piece.fits[base.id], { width: img.naturalWidth, height: img.naturalHeight }, base.width, base.height));
        ctx.drawImage(img, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        return { c, ctx };
      };
      const { c, ctx } = canvas(template);
      const data = ctx.getImageData(0, 0, c.width, c.height);
      let s = 7;
      for (let i = 0; i < data.data.length; i++) {
        if (i % 4 === 3) continue;
        s = (Math.imul(s, 1103515245) + 12345) >>> 0;
        data.data[i] += Math.round(((s >>> 16) / 65535 - 0.5) * 2 * 8);
      }
      ctx.putImageData(data, 0, 0);
      // The piece alone: what the import window ought to find.
      const alone = canvas(null);
      window.drTruth = alone.ctx.getImageData(0, 0, c.width, c.height).data;
      const blob = await new Promise((resolve) => { c.toBlob(resolve, 'image/jpeg', 0.9); });
      const input = app.element.querySelector('[data-generated]');
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'from the generator.jpg', { type: 'image/jpeg' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { width: c.width, height: c.height, bytes: blob.size };
    }, [ID, WORN]);
    log(`  (a ${picture.width}×${picture.height} JPEG of ${Math.round(picture.bytes / 1024)} kB)`);

    await page.waitForFunction((id) => {
      const app = foundry.applications.instances.get(`${id}-import`);
      return app?.rendered && app.working && !app.busy && app.template && app.element.querySelector('[name="diffTolerance"]');
    }, ID);
    const found = await page.evaluate((id) => {
      const app = foundry.applications.instances.get(`${id}-import`);
      const { data, width, height } = app.working;
      const truth = window.drTruth;
      const n = width * height;
      // The piece that was put in, and the same with a few pixels' grace all round: the import window keeps a
      // narrow rim of the figure round what was added, on purpose.
      const is = new Uint8Array(n);
      for (let i = 0; i < n; i++) is[i] = truth[i * 4 + 3] >= 128 ? 1 : 0;
      const GRACE = 4;
      const rows = new Uint8Array(n);
      const near = new Uint8Array(n);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          for (let d = -GRACE; d <= GRACE && !rows[y * width + x]; d++) if (x + d >= 0 && x + d < width && is[y * width + x + d]) rows[y * width + x] = 1;
        }
      }
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          for (let d = -GRACE; d <= GRACE && !near[y * width + x]; d++) if (y + d >= 0 && y + d < height && rows[(y + d) * width + x]) near[y * width + x] = 1;
        }
      }
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d');
      const map = ctx.createImageData(width, height);
      let piece = 0;
      let missing = 0;
      let stray = 0;
      let rim = 0;
      for (let i = 0; i < n; i++) {
        const kept = data[i * 4 + 3] >= 128;
        if (is[i]) piece++;
        if (is[i] && !kept) missing++;
        if (kept && !is[i]) (near[i] ? rim++ : stray++);
        // Grey: found and right. Blue: missed. Orange: the rim. Red: kept in error.
        const colour = is[i] ? (kept ? [150, 150, 150] : [40, 80, 255]) : kept ? (near[i] ? [255, 170, 0] : [255, 0, 0]) : [255, 255, 255];
        map.data.set([...colour, 255], i * 4);
      }
      ctx.putImageData(map, 0, 0);
      const box = { x0: width, y0: height, x1: 0, y1: 0 };
      for (let i = 0; i < n; i++) {
        if (!is[i]) continue;
        box.x0 = Math.min(box.x0, i % width);
        box.x1 = Math.max(box.x1, (i % width) + 1);
        box.y0 = Math.min(box.y0, Math.floor(i / width));
        box.y1 = Math.max(box.y1, Math.floor(i / width) + 1);
      }
      return {
        box: [box.x0 / width, box.y0 / height, box.x1 / width, box.y1 / height],
        as: app.as, name: app.name, slot: app.slot, label: app.label, remove: app.background.remove, size: [width, height], where: app.template.where,
        missing: missing / piece, stray: stray / n, rim: rim / n, map: c.toDataURL('image/png'),
        warned: Boolean(app.element.querySelector('.dr-warn')), canImport: !app.element.querySelector('[data-action="import"]').disabled
      };
    }, ID);
    fs.writeFileSync(path.join(shots, '61-added-check.png'), Buffer.from(found.map.split(',')[1], 'base64'));
    check(found.as === 'added' && found.label === 'from the generator' && found.name === WHAT.charAt(0).toUpperCase() + WHAT.slice(1), `the import window opens on it, named after the description (${found.name})`);
    check(found.remove && found.where.x === 0 && found.where.y === 0 && found.where.sameShape && found.size[0] === picture.width && found.size[1] === picture.height && !found.warned,
      'takes the background off, and finds the base\'s canvas in it');
    log(`  (of the piece ${(found.missing * 100).toFixed(2)}% missed; of the picture ${(found.rim * 100).toFixed(2)}% kept as a rim and ${(found.stray * 100).toFixed(2)}% kept in error)`);
    check(found.missing < 0.03 && found.stray < 0.003, 'what it keeps is the piece that was added, and no more than a rim of the figure');
    await shot('61-added');

    // The two sliders work the picture over again.
    const kept = () => page.evaluate((id) => {
      const { data } = foundry.applications.instances.get(`${id}-import`).working;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] >= 128) n++;
      return n;
    }, ID);
    const normal = await kept();
    const slide = async (name, value) => {
      await page.$eval(`${windowOf('import')} [name="${name}"]`, (el, v) => {
        el.value = String(v);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
      await page.waitForFunction(([id, n, v]) => {
        const app = foundry.applications.instances.get(`${id}-import`);
        return app.rendered && Number(app.element.querySelector(`[name="${n}"]`)?.value) === v && !app.busy;
      }, [ID, name, value]);
    };
    await slide('diffTolerance', 4);
    await slide('diffClean', 0);
    const strict = await kept();
    check(strict > normal * 1.03, `with no slack for the redrawn figure, parts of the figure count as added (${strict} pixels against ${normal})`);
    await slide('diffTolerance', 40);
    await slide('diffClean', 2);
    check(await kept() === normal, 'and the first settings bring the first result back');

    log('importing it');
    await page.click(`${windowOf('import')} [data-action="import"]`);
    await page.waitForFunction(([id, n]) => Object.keys(game.modules.get(id).api.getLibrary().pieces).length === n, [ID, Object.keys(before.pieces).length + 1]);
    const after = await lib();
    const id = Object.keys(after.pieces).find((p) => !before.pieces[p]);
    made.push(id);
    const piece = after.pieces[id];
    const fit = piece.fits[baseId];
    check(piece.name === found.name && piece.slot === found.slot && Object.keys(piece.fits).length === 1 && fit, `a piece was added (${id}), placed on the base it was made for`);
    // Where its picture's solid part comes to lie on the base's canvas, against where the piece was drawn.
    const lies = await page.evaluate(async ([i, pieceId, b]) => {
      const api = game.modules.get(i).api;
      const p = api.getLibrary().pieces[pieceId];
      const read = async (src) => {
        const img = new Image();
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = src; });
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      };
      const now = await read(p.src);
      const first = await read(p.original);
      const solid = (image) => {
        let count = 0;
        for (let k = 3; k < image.data.length; k += 4) if (image.data[k] >= 128) count++;
        return count;
      };
      const box = api.core.matte.alphaBounds(now.data, now.width, now.height);
      const f = p.fits[b];
      const left = f.x - f.w / 2;
      const top = f.y - f.h / 2;
      return {
        size: [now.width, now.height], first: [first.width, first.height], solid: solid(now), whole: solid(first),
        box: [left + (box.x / now.width) * f.w, top + (box.y / now.height) * f.h, left + ((box.x + box.width) / now.width) * f.w, top + ((box.y + box.height) / now.height) * f.h]
      };
    }, [ID, id, baseId]);
    check(fit.rot === 0 && !fit.flip && lies.box.every((v, k) => Math.abs(v - found.box[k]) < 0.012),
      `where the generator drew it (${lies.box.map((v) => v.toFixed(3))} against ${found.box.map((v) => v.toFixed(3))})`);
    check(piece.width === lies.size[0] && piece.height === lies.size[1] && piece.width < picture.width && piece.height < picture.height, `cut down to the piece and a margin (${lies.size.join('×')})`);
    check(piece.original && piece.original !== piece.src && same(lies.first, lies.size), 'with the same part of the generator\'s whole picture kept as its first picture');
    check(lies.whole > lies.solid * 1.02, `which has the figure in it as well (${lies.whole} solid pixels against the piece's ${lies.solid})`);
    await page.waitForFunction(([id, p]) => {
      const app = foundry.applications.instances.get(`${id}-fit`);
      return app?.rendered && app.piece?.id === p && [...app.element.querySelectorAll('[data-stage] img')].every((i) => i.complete);
    }, [ID, id]);
    check(await page.evaluate(([i, b]) => foundry.applications.instances.get(`${i}-fit`).baseId === b, [ID, baseId]), 'and the placing window opens on it, to see how it sits');
    await page.waitForTimeout(600);
    await shot('62-added-placed');
    // What the comparison took out with the figure can be painted back in: say, a strap that was the colour of skin.
    await page.click(`${windowOf('fit')} [data-action="erase"]`);
    await page.waitForFunction((i) => foundry.applications.instances.get(`${i}-fit`).paint, ID);
    const back = await page.evaluate(([i]) => {
      const app = foundry.applications.instances.get(`${i}-fit`);
      const { paint } = app;
      const core = game.modules.get(i).api.core.paint;
      const count = () => {
        let c = 0;
        for (let k = 3; k < paint.work.front.length; k += 4) if (paint.work.front[k] >= 128) c++;
        return c;
      };
      const before = count();
      // A dab in the middle of the picture's top edge row of the figure: wherever the figure is and the piece is not.
      let spot = -1;
      for (let k = 0; k < paint.work.full.length && spot < 0; k++) if (paint.work.full[k] === 255 && paint.work.front[k * 4 + 3] === 0) spot = k;
      const at = { x: spot % paint.width, y: Math.floor(spot / paint.width) };
      const box = core.brushStroke(paint.work, at, at, 6, 'restore');
      return { before, after: count(), spot, box: Boolean(box), state: core.workState(paint.work) };
    }, [ID]);
    check(back.spot >= 0 && back.box && back.after > back.before && back.state.changed, `and the eraser's Bring back has the rest of that picture to paint from (${back.after - back.before} pixels with one dab)`);
    await page.click(`${windowOf('fit')} [data-action="cancelErasing"]`);
    await page.waitForFunction((i) => !foundry.applications.instances.get(`${i}-fit`).paint, ID);
    await page.evaluate((i) => foundry.applications.instances.get(`${i}-fit`).close(), ID);

    log('a picture of another shape, and one from this computer');
    await page.evaluate(async ([id, b]) => {
      const c = document.createElement('canvas');
      c.width = 600;
      c.height = 600;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#00ff00';
      ctx.fillRect(0, 0, 600, 600);
      ctx.fillStyle = '#802020';
      ctx.fillRect(200, 150, 200, 300);
      const blob = await new Promise((resolve) => { c.toBlob(resolve, 'image/png'); });
      game.modules.get(id).api.import({ as: 'added', base: b, file: new File([blob], 'square.png', { type: 'image/png' }) });
    }, [ID, baseId]);
    await page.waitForFunction((id) => {
      const app = foundry.applications.instances.get(`${id}-import`);
      return app?.rendered && app.working && !app.busy && app.label === 'square';
    }, ID);
    const odd = await page.evaluate(() => game.i18n.localize('DRESSINGROOM.Import.OddShape'));
    check(await page.evaluate(([id, text]) => foundry.applications.instances.get(`${id}-import`).element.querySelector('.dr-warn')?.textContent.includes(text), [ID, odd]), 'a picture that is not the template\'s shape is flagged');
    await page.selectOption(`${windowOf('import')} [name="as"]`, 'piece');
    await page.waitForFunction((id) => {
      const app = foundry.applications.instances.get(`${id}-import`);
      return app.as === 'piece' && !app.template && app.working.width === 600 && !app.element.querySelector('[name="diffTolerance"]');
    }, ID);
    check(true, 'and can be imported as a plain piece instead');
    await page.setInputFiles(`${windowOf('import')} [data-local]`, saved);
    await page.waitForFunction(([id, w]) => {
      const app = foundry.applications.instances.get(`${id}-import`);
      return app.rendered && !app.busy && app.label === 'generate-template' && app.working?.width === w;
    }, [ID, plan.width]);
    check(await page.evaluate((id) => foundry.applications.instances.get(`${id}-import`).element.querySelector('.dr-file')?.textContent === 'generate-template', ID), 'the import window takes a picture straight from this computer');
    check(same(Object.keys(await lib()).sort(), Object.keys(after).sort()) && Object.keys((await lib()).pieces).length === Object.keys(after.pieces).length, 'without adding anything until asked');
  } finally {
    fs.rmSync(saved, { force: true });
    await page.evaluate(async ([id, ids]) => {
      for (const name of ['fit', 'import', 'generator', 'library']) await foundry.applications.instances.get(`${id}-${name}`)?.close();
      await game.modules.get(id).api.updateLibrary((library) => {
        for (const p of ids) delete library.pieces[p];
      });
      delete window.drTruth;
    }, [ID, made]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
