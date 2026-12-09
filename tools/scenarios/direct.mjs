/**
 * A piece drawn by Gemini from the template window, and cut out by Gemini in the import window: with Gemini played by
 * this script. Every request to Google's address is caught before it leaves the browser and answered here, so no key
 * and no picture goes anywhere; what the module would have sent is checked instead.
 *
 * The picture "Gemini draws" is the base wearing a piece the library already has, on a transparent background, so
 * what the import window makes of it can be checked against what was put in.
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and takes out what it adds.
 */
const ID = 'dressing-room';
const WORN = 'battle-robes';
const WHAT = 'a set of battle robes in dark red';
const KEY = 'rig-key-not-a-real-one';
const GOOGLE = 'https://generativelanguage.googleapis.com/**';

export default async function direct({ page, shot, log }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const lib = () => page.evaluate((id) => game.modules.get(id).api.getLibrary(), ID);
  const windowOf = (name) => `#${ID}-${name}`;
  const app = (name, fn, arg) => page.evaluate(([id, n, f, a]) => new Function('app', 'arg', `return (${f})(app, arg)`)(foundry.applications.instances.get(`${id}-${n}`), a), [ID, name, fn.toString(), arg]);
  const notes = () => page.evaluate(() => [...document.querySelectorAll('#notifications li, #notifications .notification')].map((n) => n.textContent.trim()));
  const clearNotes = () => page.evaluate(() => ui.notifications.clear());
  const before = await lib();
  const baseId = Object.keys(before.bases)[0];
  const base = before.bases[baseId];
  check(base && before.pieces[WORN]?.fits[baseId], 'a base, and a placed piece to play the new one');
  const made = [];

  // The pictures Gemini will answer with: the figure wearing the piece, and the piece alone (in its place, and out
  // of it), each on a transparent background and at a size of its own.
  const fake = await page.evaluate(async ([id, pieceId, b]) => {
    const api = game.modules.get(id).api;
    const library = api.getLibrary();
    const base = library.bases[b];
    const piece = library.pieces[pieceId];
    const plan = api.core.template.templatePlan(base);
    const load = async (src) => {
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = src; });
      return img;
    };
    const figure = await load(base.src);
    const worn = await load(piece.src);
    const draw = (scale, { withFigure, shift = 0, tint = false }) => {
      const c = document.createElement('canvas');
      c.width = Math.round(plan.width * scale);
      c.height = Math.round(plan.height * scale);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      if (withFigure) ctx.drawImage(figure, plan.x * scale, plan.y * scale, plan.w * scale, plan.h * scale);
      const k = (plan.w / base.width) * scale;
      ctx.setTransform(k, 0, 0, k, plan.x * scale + shift * c.width, plan.y * scale);
      ctx.transform(...api.core.fit.fitMatrix(piece.fits[base.id], { width: worn.naturalWidth, height: worn.naturalHeight }, base.width, base.height));
      ctx.drawImage(worn, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height);
      let s = 11;
      for (let i = 0; i < data.data.length; i += 4) {
        if (!data.data[i + 3]) continue;
        for (let ch = 0; ch < 3; ch++) {
          s = (Math.imul(s, 1103515245) + 12345) >>> 0;
          // A redrawn picture is never quite the same; a cut-out's colours are its own (here: plainly wrong).
          data.data[i + ch] = tint ? 255 - data.data[i + ch] : data.data[i + ch] + Math.round(((s >>> 16) / 65535 - 0.5) * 2 * 6);
        }
      }
      ctx.putImageData(data, 0, 0);
      return { c, data };
    };
    const drawn = draw(0.5, { withFigure: true });
    window.drTruth = draw(0.5, { withFigure: false }).data.data;
    const b64 = (canvas) => canvas.toDataURL('image/png').split(',')[1];
    return {
      plan, width: drawn.c.width, height: drawn.c.height, drawn: b64(drawn.c),
      cut: b64(draw(0.375, { withFigure: false, tint: true }).c),
      astray: b64(draw(0.375, { withFigure: false, shift: 0.3, tint: true }).c)
    };
  }, [ID, WORN, baseId]);

  // Gemini, played here.
  const calls = [];
  const held = [];
  let mode = 'none';
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const picture = (data, extra = []) => ({ candidates: [{ content: { parts: [{ text: 'Thinking it over.', thought: true }, { inlineData: { mimeType: 'image/png', data } }, ...extra] }, finishReason: 'STOP' }] });
  await page.route(GOOGLE, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST' } });
    calls.push({ mode, url: request.url(), method: request.method(), headers: request.headers(), body: request.postDataJSON() });
    const json = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (mode === 'badkey') {
      return json(400, [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } }]);
    }
    if (mode === 'refuse') return json(200, { candidates: [{ content: { parts: [{ text: 'I can\'t draw that.' }] }, finishReason: 'IMAGE_SAFETY' }] });
    if (mode === 'slow') return void held.push(route);
    // A sketch from its thinking comes last here: it must not be taken for the picture.
    if (mode === 'draw') return json(200, picture(fake.drawn, [{ inlineData: { mimeType: 'image/png', data: fake.astray }, thought: true }]));
    if (mode === 'cut') return json(200, picture(fake.cut));
    if (mode === 'astray') return json(200, picture(fake.astray));
    return json(500, { error: { code: 500, message: 'the scenario did not expect this request', status: 'INTERNAL' } });
  });

  /** How what the import window keeps compares with the piece that was put in. */
  const compare = () => page.evaluate((id) => {
    const importer = foundry.applications.instances.get(`${id}-import`);
    const { data, width, height } = importer.working;
    const truth = window.drTruth;
    const n = width * height;
    const is = new Uint8Array(n);
    for (let i = 0; i < n; i++) is[i] = truth[i * 4 + 3] >= 128 ? 1 : 0;
    const GRACE = 4;
    const near = new Uint8Array(n);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!is[y * width + x]) continue;
        for (let dy = -GRACE; dy <= GRACE; dy++) {
          for (let dx = -GRACE; dx <= GRACE; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < width && ny < height) near[ny * width + nx] = 1;
          }
        }
      }
    }
    let piece = 0;
    let missing = 0;
    let stray = 0;
    let kept = 0;
    const box = { x0: width, y0: height, x1: 0, y1: 0 };
    for (let i = 0; i < n; i++) {
      const on = data[i * 4 + 3] >= 128;
      if (on) kept++;
      if (is[i]) {
        piece++;
        if (!on) missing++;
        box.x0 = Math.min(box.x0, i % width);
        box.x1 = Math.max(box.x1, (i % width) + 1);
        box.y0 = Math.min(box.y0, Math.floor(i / width));
        box.y1 = Math.max(box.y1, Math.floor(i / width) + 1);
      } else if (on && !near[i]) stray++;
    }
    return { size: [width, height], kept, missing: missing / piece, stray: stray / n, box: [box.x0 / width, box.y0 / height, box.x1 / width, box.y1 / height] };
  }, ID);
  const png = (b64) => {
    const bytes = Buffer.from(b64, 'base64');
    return { png: bytes.subarray(1, 4).toString() === 'PNG', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: bytes[25] === 6 };
  };

  try {
    log('the key');
    await page.evaluate(async (id) => { await game.settings.set(id, 'geminiKey', ''); game.modules.get(id).api.generator({ base: Object.keys(game.modules.get(id).api.getLibrary().bases)[0] }); }, ID);
    await page.waitForFunction((id) => foundry.applications.instances.get(`${id}-generator`)?.rendered && foundry.applications.instances.get(`${id}-generator`).drawn, ID);
    check(await page.isDisabled(`${windowOf('generator')} [data-action="draw"]`) && !(await page.$(`${windowOf('generator')} [data-action="forgetKey"]`)), 'without a key, nothing can be drawn from here');
    await page.fill(`${windowOf('generator')} [name="what"]`, WHAT);
    await page.fill(`${windowOf('generator')} [name="apiKey"]`, KEY);
    await page.dispatchEvent(`${windowOf('generator')} [name="apiKey"]`, 'change');
    await page.waitForFunction((id) => !document.querySelector(`#${id}-generator [data-action="draw"]`)?.disabled, ID);
    const kept = await page.evaluate(([id, key]) => ({
      setting: game.settings.get(id, 'geminiKey'),
      browser: Object.keys(localStorage).some((k) => localStorage.getItem(k)?.includes(key)),
      world: game.settings.storage.get('world').some((s) => JSON.stringify(s.toObject?.() ?? s).includes(key)),
      users: game.users.some((u) => JSON.stringify(u.toObject()).includes(key)),
      shown: document.querySelector(`#${id}-generator [name="apiKey"]`).value,
      inPage: document.querySelector(`#${id}-generator`).outerHTML.includes(key)
    }), [ID, KEY]);
    check(kept.setting === KEY && kept.browser, 'the key is kept in this browser');
    check(!kept.world && !kept.users, 'and not in the world\'s settings, nor on any user');
    check(kept.shown === '' && !kept.inPage && await page.$(`${windowOf('generator')} [data-action="forgetKey"]`), 'it is not shown again, and can be forgotten');
    check((await page.inputValue(`${windowOf('generator')} [name="what"]`)) === WHAT, 'the description stays as the window is redrawn');

    log('a refusal, an answer without a picture, and calling it off');
    await page.fill(`${windowOf('generator')} [name="what"]`, '');
    await page.click(`${windowOf('generator')} [data-action="draw"]`);
    await page.waitForFunction(() => document.querySelectorAll('#notifications li, #notifications .notification').length > 0);
    check(calls.length === 0, 'with nothing described, nothing is sent');
    await clearNotes();
    await page.fill(`${windowOf('generator')} [name="what"]`, WHAT);
    const drawAndWait = async (as, n) => {
      mode = as;
      await page.click(`${windowOf('generator')} [data-action="draw"]`);
      await page.waitForFunction(([id]) => {
        const g = foundry.applications.instances.get(`${id}-generator`);
        return g.rendered && !g.drawing && !g.element.querySelector('.fa-spinner');
      }, [ID]);
      check(calls.length === n, `(request ${n} was made)`);
    };
    await drawAndWait('badkey', 1);
    check((await notes()).some((t) => t.includes('Google did not accept the API key') && t.includes('API key not valid')), 'a key Google refuses is said to be that, in Google\'s words');
    check(!(await page.evaluate((id) => foundry.applications.instances.get(`${id}-import`)?.rendered, ID)), 'and nothing is imported');
    await clearNotes();
    await drawAndWait('refuse', 2);
    check((await notes()).some((t) => t.includes('answered without a picture') && t.includes('I can\'t draw that.')), 'an answer without a picture is passed on with what Gemini said');
    await clearNotes();
    mode = 'slow';
    await page.click(`${windowOf('generator')} [data-action="draw"]`);
    await page.waitForSelector(`${windowOf('generator')} [data-action="cancelDraw"]`);
    check(await page.isDisabled(`${windowOf('generator')} [data-action="draw"]`) && await page.$(`${windowOf('generator')} .fa-spinner`), 'while Gemini draws, the window says so');
    await shot('70-drawing');
    await page.click(`${windowOf('generator')} [data-action="cancelDraw"]`);
    await page.waitForFunction(([id]) => !foundry.applications.instances.get(`${id}-generator`).drawing && !document.querySelector(`#${id}-generator .fa-spinner`), [ID]);
    for (const route of held.splice(0)) await route.abort().catch(() => {});
    check((await notes()).length === 0 && !(await page.isDisabled(`${windowOf('generator')} [data-action="draw"]`)), 'and it can be called off, without a fuss');

    log('drawing');
    await drawAndWait('draw', 4);
    const sent = calls[3];
    check(sent.method === 'POST' && sent.url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent',
      'the request goes to the model\'s address, with no key in it');
    check(sent.headers['x-goog-api-key'] === KEY && sent.headers['content-type'] === 'application/json' && !sent.headers.cookie && !sent.headers.authorization,
      'the key goes in its header, and nothing of the Foundry session goes along');
    const parts = sent.body.contents[0].parts;
    const template = png(parts[1].inline_data.data);
    check(sent.body.contents.length === 1 && parts.length === 2 && parts[0].text.includes(WHAT) && parts[0].text.includes('transparent') && !/magenta|green|blue|cyan|yellow/.test(parts[0].text),
      'it holds the request, for a transparent background');
    check(parts[1].inline_data.mime_type === 'image/png' && template.png && template.alpha && template.width === fake.plan.width && template.height === fake.plan.height,
      `and the figure's picture, on nothing (${template.width}×${template.height})`);
    check(JSON.stringify(sent.body.generationConfig) === JSON.stringify({ responseModalities: ['TEXT', 'IMAGE'], imageConfig: { imageSize: '2K', aspectRatio: fake.plan.shape, background: 'TRANSPARENT' } }),
      `asking for a transparent ${fake.plan.shape} picture`);
    check(!JSON.stringify(sent.body).includes(KEY) && !/"(name|id)":/.test(JSON.stringify(sent.body).replace(parts[1].inline_data.data, '')), 'and nothing else');

    await page.waitForFunction((id) => {
      const importer = foundry.applications.instances.get(`${id}-import`);
      return importer?.rendered && importer.working && !importer.busy && importer.template && importer.element.querySelector('[name="diffTolerance"]');
    }, ID);
    const opened = await app('import', (a) => ({ as: a.as, name: a.name, what: a.what, remove: a.background.remove, size: [a.original.width, a.original.height], shape: a.template.where.sameShape }));
    check(opened.as === 'added' && opened.what === WHAT && opened.name === WHAT.charAt(0).toUpperCase() + WHAT.slice(1) && opened.shape, 'the import window opens on the picture Gemini drew, not on its sketch');
    check(!opened.remove && opened.size[0] === fake.width && opened.size[1] === fake.height, 'which has no background to take off');
    const compared = await compare();
    log(`  (compared with the base: ${(compared.missing * 100).toFixed(2)}% of the piece missed, ${(compared.stray * 100).toFixed(2)}% of the picture kept in error)`);
    check(compared.missing < 0.04 && compared.stray < 0.003, 'comparing with the base finds the piece');
    check(await page.$(`${windowOf('import')} [data-action="cutOut"]`) && (await page.inputValue(`${windowOf('import')} [name="cutWhat"]`)) === WHAT, 'and Gemini can be asked to cut it out instead');
    await shot('71-direct-compared');

    log('cutting out');
    const cutAndWait = async (as, n) => {
      mode = as;
      await page.click(`${windowOf('import')} [data-action="cutOut"]`);
      await page.waitForFunction(([id]) => {
        const importer = foundry.applications.instances.get(`${id}-import`);
        return importer.rendered && !importer.cutting && !importer.busy && !importer.element.querySelector('.fa-spinner');
      }, [ID]);
      check(calls.length === n, `(request ${n} was made)`);
    };
    await cutAndWait('astray', 5);
    check(await page.$(`${windowOf('import')} [data-cut-astray]`) && await app('import', (a) => a.mask.astray > 0.2), 'a cut-out that does not line up with the picture is flagged');
    await page.click(`${windowOf('import')} [data-action="dropCut"]`);
    await page.waitForFunction((id) => !foundry.applications.instances.get(`${id}-import`).mask && document.querySelector(`#${id}-import [name="diffTolerance"]`), ID);
    check((await compare()).kept === compared.kept, 'and can be dropped, for the comparison again');

    await cutAndWait('cut', 6);
    const asked = calls[5];
    const given = png(asked.body.contents[0].parts[1].inline_data.data);
    check(asked.url === sent.url && asked.headers['x-goog-api-key'] === KEY && asked.body.contents[0].parts[0].text.includes('Segment and extract') && asked.body.contents[0].parts[0].text.includes(WHAT),
      'Gemini is asked to cut out what was described');
    check(given.png && given.width === fake.width && given.height === fake.height && asked.body.generationConfig.imageConfig.background === 'TRANSPARENT' && asked.body.generationConfig.imageConfig.aspectRatio === fake.plan.shape,
      'in the picture it drew, on a transparent background');
    const cut = await compare();
    log(`  (cut out: ${(cut.missing * 100).toFixed(2)}% of the piece missed, ${(cut.stray * 100).toFixed(2)}% of the picture kept in error)`);
    check(cut.missing < 0.015 && cut.stray < 0.001 && cut.missing < compared.missing, 'its outline finds the piece better than comparing did');
    const colours = await page.evaluate((id) => {
      const importer = foundry.applications.instances.get(`${id}-import`);
      const { data, width, height } = importer.working;
      const where = importer.template.where;
      // Any solid pixel of the piece: its colour against the picture's at the same place.
      for (let i = 0; i < width * height; i++) {
        if (data[i * 4 + 3] !== 255) continue;
        const x = (i % width) + where.x;
        const y = Math.floor(i / width) + where.y;
        const p = (y * importer.original.width + x) * 4;
        return [...data.slice(i * 4, i * 4 + 3)].every((v, c) => v === importer.original.data[p + c]);
      }
      return false;
    }, ID);
    check(colours, 'in the picture\'s own colours, not the cut-out\'s');
    check(await page.$(`${windowOf('import')} [data-cut-used]`) && !(await page.$(`${windowOf('import')} [name="diffTolerance"]`)) && !(await page.$(`${windowOf('import')} [data-cut-astray]`)), 'and the window says whose outline it is');
    await shot('72-direct-cut');

    log('importing it');
    await page.click(`${windowOf('import')} [data-action="import"]`);
    await page.waitForFunction(([id, n]) => Object.keys(game.modules.get(id).api.getLibrary().pieces).length === n, [ID, Object.keys(before.pieces).length + 1]);
    const after = await lib();
    const id = Object.keys(after.pieces).find((p) => !before.pieces[p]);
    made.push(id);
    const piece = after.pieces[id];
    const fit = piece.fits[baseId];
    const lies = [fit.x - fit.w / 2, fit.y - fit.h / 2, fit.x + fit.w / 2, fit.y + fit.h / 2];
    check(piece.slot && piece.original && piece.original !== piece.src && fit && lies.every((v, k) => (k < 2 ? v <= cut.box[k] + 0.005 : v >= cut.box[k] - 0.005) && Math.abs(v - cut.box[k]) < 0.08),
      `a piece was added (${id}) where Gemini drew it (${lies.map((v) => v.toFixed(3))} round ${cut.box.map((v) => v.toFixed(3))}), with the whole picture kept to bring parts back from`);
    await page.waitForFunction(([i, p]) => {
      const fitter = foundry.applications.instances.get(`${i}-fit`);
      return fitter?.rendered && fitter.piece?.id === p && [...fitter.element.querySelectorAll('[data-stage] img')].every((img) => img.complete);
    }, [ID, id]);
    await page.waitForTimeout(600);
    await shot('73-direct-placed');
    check(calls.length === 6 && calls.every((c) => c.url === sent.url), 'six requests in all, every one to that address');

    log('forgetting the key');
    await page.evaluate((i) => foundry.applications.instances.get(`${i}-fit`).close(), ID);
    await page.evaluate((i) => { foundry.applications.instances.get(`${i}-generator`).bringToFront(); }, ID);
    await page.click(`${windowOf('generator')} [data-action="forgetKey"]`);
    await page.waitForFunction((i) => document.querySelector(`#${i}-generator [data-action="draw"]`)?.disabled && !document.querySelector(`#${i}-generator [data-action="forgetKey"]`), ID);
    check(await page.evaluate(([i, key]) => game.settings.get(i, 'geminiKey') === '' && !Object.keys(localStorage).some((k) => localStorage.getItem(k)?.includes(key)), [ID, KEY]), 'the key is gone from this browser');
    await page.evaluate((i) => { game.modules.get(i).api.import({ as: 'added' }); }, ID);
    await page.waitForFunction((i) => foundry.applications.instances.get(`${i}-import`)?.rendered, ID);
    check(!(await page.$(`${windowOf('import')} [data-action="cutOut"]`)), 'and with it the offer to cut out');
  } finally {
    await page.unroute(GOOGLE).catch(() => {});
    for (const route of held.splice(0)) await route.abort().catch(() => {});
    await page.evaluate(async ([id, ids]) => {
      ui.notifications.clear();
      for (const name of ['fit', 'import', 'generator', 'library']) await foundry.applications.instances.get(`${id}-${name}`)?.close();
      await game.settings.set(id, 'geminiKey', '');
      await game.modules.get(id).api.updateLibrary((library) => {
        for (const p of ids) delete library.pieces[p];
      });
      delete window.drTruth;
    }, [ID, made]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
