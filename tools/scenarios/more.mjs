/**
 * What smoke.mjs leaves out, driven through the API: outfits and reuse of pictures already drawn, the token's two
 * modes, tokens on a scene, layers drawn on the base canvas, redrawing after a piece is moved, taking a look off, a
 * player's change drawn by the GM's client, and the face shown on the sheet.
 *
 * Run it after smoke.mjs: it uses the library that leaves behind.
 */
const ID = 'dressing-room';

export default async function more({ page, shot, log, open }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const state = (actorId) => page.evaluate(([id, a]) => {
    const actor = game.actors.get(a);
    return {
      img: actor.img,
      proto: actor.prototypeToken.texture.src,
      tokens: game.scenes.contents.flatMap((sc) => sc.tokens.filter((t) => t.actorId === a)).map((t) => t.texture.src),
      baked: actor.getFlag(id, 'baked') ?? null,
      made: Object.keys(actor.getFlag(id, 'made') ?? {}).length,
      look: actor.getFlag(id, 'look') ?? null,
      original: actor.getFlag(id, 'original') ?? null,
      outfits: (actor.getFlag(id, 'outfits') ?? []).map((o) => o.name)
    };
  }, [ID, actorId]);
  const sizeOf = (src) => page.evaluate((s) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
    img.onerror = () => reject(new Error(`cannot load ${s}`));
    img.src = s;
  }), src);
  const files = (actorId) => page.evaluate(async ([id, a]) => {
    const FilePicker = foundry.applications.apps.FilePicker.implementation;
    return (await FilePicker.browse('data', `worlds/${game.world.id}/${id}/actors/${a}`)).files.length;
  }, [ID, actorId]);

  /** Wait until the actor's pictures are drawn and shown everywhere, the look's hash being (or not being) `hash`. */
  const settled = (actorId, hash, same) => page.waitForFunction(([id, a, h, eq]) => {
    const actor = game.actors.get(a);
    const baked = actor.getFlag(id, 'baked');
    if (!baked || (baked.hash === h) !== eq) return false;
    return actor.img === baked.portrait && game.scenes.contents.flatMap((sc) => sc.tokens.filter((t) => t.actorId === a)).every((t) => t.texture.src === baked.token);
  }, [ID, actorId, hash, same]);

  const lib = await page.evaluate((id) => game.modules.get(id).api.getLibrary(), ID);
  check(Object.keys(lib.bases).length === 1 && Object.keys(lib.pieces).length >= 8, 'the library from smoke.mjs is there');

  /* ---- a character with a token on a scene ---------------------------------------------------------------------- */
  const actorId = await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] More'))) await a.delete();
    for (const s of game.scenes.filter((x) => x.name.startsWith('[Rig]'))) await s.delete();
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    const actor = await Actor.create({ name: '[Rig] More', type, img: 'icons/svg/mystery-man.svg', prototypeToken: { actorLink: true, texture: { src: 'icons/svg/mystery-man.svg' } } });
    const scene = await Scene.create({ name: '[Rig] Scene' });
    // The unsaved document this is made from stays among the actor's tokens, like one dragged from the sidebar: the
    // module must leave it alone.
    const unsaved = await actor.getTokenDocument({ x: 100, y: 100 }, { parent: scene });
    await scene.createEmbeddedDocuments('Token', [unsaved.toObject()]);
    globalThis.rigUnsavedToken = unsaved;
    return actor.id;
  });

  log('setLook');
  let result = await page.evaluate(([id, a]) => game.modules.get(id).api.setLook(a, { wear: ['court-arrangement', 'high-court-gown'] }), [ID, actorId]);
  let s = await state(actorId);
  check(result === 'done', 'the GM draws its own change');
  check(s.img === s.baked.portrait && s.proto === s.baked.token, 'portrait and prototype token are the drawn pictures');
  check(s.tokens.length === 1 && s.tokens[0] === s.baked.token, 'the token on the scene shows the token picture');
  check(s.original.img === 'icons/svg/mystery-man.svg' && s.original.token === 'icons/svg/mystery-man.svg', 'the original art is remembered');
  const [tw, th] = await sizeOf(s.baked.token);
  check(tw === th && tw <= 512, `the framed token is square (${tw}x${th})`);
  const [pw, ph] = await sizeOf(s.baked.portrait);
  check(ph === 1600 && pw < ph, `the portrait is the whole figure (${pw}x${ph})`);
  const first = s.baked;

  log('outfits');
  await page.evaluate(async ([id, a]) => {
    const api = game.modules.get(id).api;
    const actor = game.actors.get(a);
    // Saved through the same code the window's button uses.
    const { saveOutfit } = await import(`/modules/${id}/scripts/store.mjs`);
    await saveOutfit(actor, 'Court', api.getLook(actor));
    await api.setLook(actor, { wear: ['ritual-braids', 'battle-robes'] });
    await saveOutfit(actor, 'War', api.getLook(actor));
  }, [ID, actorId]);
  s = await state(actorId);
  check(s.outfits.join() === 'Court,War', 'two outfits saved');
  check(s.baked.hash !== first.hash && s.made === 2, 'a second look was drawn');
  const before = await files(actorId);
  await page.evaluate(([id, a]) => game.modules.get(id).api.wearOutfit(a, 'court'), [ID, actorId]);
  s = await state(actorId);
  check(s.baked.portrait === first.portrait && s.img === first.portrait, 'switching back reuses the first look’s pictures');
  check(await files(actorId) === before, 'and saves no new files');

  log('the whole figure as token');
  await page.evaluate(([id, a]) => game.modules.get(id).api.setLook(a, { tokenMode: 'figure' }), [ID, actorId]);
  s = await state(actorId);
  const [fw, fh] = await sizeOf(s.baked.token);
  check(fh > fw && fh === 512, `the whole-figure token is tall (${fw}x${fh})`);
  check(s.tokens[0] === s.baked.token, 'the scene token follows');
  await page.evaluate(([id, a]) => game.modules.get(id).api.setLook(a, { tokenMode: 'frame' }), [ID, actorId]);

  log('a layer drawn on the base canvas');
  const aligned = await page.evaluate(async (id) => {
    const api = game.modules.get(id).api;
    const { Library } = await import(`/modules/${id}/scripts/apps/library.mjs`);
    const base = Object.values(api.getLibrary().bases)[0];
    // The base picture itself stands in for a layer exported at the base's canvas size.
    const [pieceId] = await Library.addFiles([base.src], 'accessory');
    const piece = api.getLibrary().pieces[pieceId];
    return { pieceId, fitted: api.core.library.isFitted(piece, base), fit: api.core.library.fitOn(piece, base), again: (await Library.addFiles([base.src], 'accessory')).length };
  }, ID);
  check(aligned.fitted && aligned.fit.w === 1 && aligned.fit.h === 1 && aligned.fit.x === 0.5, 'it needs no placing and covers the canvas');
  check(aligned.again === 0, 'the same file is not added twice');
  await page.evaluate(([id, p]) => game.modules.get(id).api.updateLibrary((l) => { delete l.pieces[p]; }), [ID, aligned.pieceId]);

  log('moving a piece redraws those who wear it');
  s = await state(actorId);
  const hashBefore = s.baked.hash;
  await page.evaluate((id) => game.modules.get(id).api.updateLibrary((l) => { l.pieces['high-court-gown'].fits[Object.keys(l.bases)[0]].y += 0.002; }), ID);
  await settled(actorId, hashBefore, false);
  s = await state(actorId);
  check(s.img === s.baked.portrait && s.tokens[0] === s.baked.token, 'the sweep redrew the character after the piece moved');
  await page.evaluate((id) => game.modules.get(id).api.updateLibrary((l) => { l.pieces['high-court-gown'].fits[Object.keys(l.bases)[0]].y -= 0.002; }), ID);
  await settled(actorId, hashBefore, true);

  log('a forced redraw saves under a new name');
  const old = (await state(actorId)).baked.portrait;
  await page.evaluate(([id, a]) => game.modules.get(id).api.refresh(a, { force: true }), [ID, actorId]);
  s = await state(actorId);
  check(s.baked.portrait !== old && s.baked.hash === hashBefore && s.img === s.baked.portrait, 'new files, same look');

  log('the sheet shows the face');
  await page.evaluate(async (a) => { await game.actors.get(a).sheet.render({ force: true }); }, actorId);
  await page.waitForFunction((a) => {
    const actor = game.actors.get(a);
    const img = [...(actor.sheet.element?.querySelectorAll('img') ?? [])].find((i) => i.getAttribute('src') === actor.img);
    return img?.complete && img.naturalWidth > 0;
  }, actorId);
  await page.waitForTimeout(800);
  const portrait = await page.evaluate((a) => {
    const actor = game.actors.get(a);
    const img = [...actor.sheet.element.querySelectorAll('img')].find((i) => i.getAttribute('src') === actor.img);
    const style = getComputedStyle(img);
    return { fit: style.objectFit, position: style.objectPosition, box: [img.clientWidth, img.clientHeight] };
  }, actorId);
  log(`  sheet portrait: ${JSON.stringify(portrait)}`);
  if (portrait.fit === 'cover') check(/^50% (\d|1\d)(\.\d+)?%$/.test(portrait.position), `the crop is near the top, on the face (${portrait.position})`);
  await shot('20-sheet-face');
  const offered = await page.evaluate((a) => {
    const sheet = game.actors.get(a).sheet;
    // Sheets of the current application generation list their header menu this way.
    return typeof sheet._headerControlButtons === 'function' ? [...sheet._headerControlButtons()].some((c) => c.action === 'dressingRoom') : null;
  }, actorId);
  if (offered !== null) check(offered, 'the sheet’s header menu offers the dressing room');
  await page.evaluate(async (a) => { await game.actors.get(a).sheet.close(); }, actorId);

  /* ---- the GM's windows: one of each, started afresh when opened again ------------------------------------------- */
  log('the import window, opened twice');
  await page.evaluate((id) => {
    const api = game.modules.get(id).api;
    api.import({ as: 'sheet', slot: 'hair', src: 'dr-assets/hair.png' });
    // Opened again before the first image is in: that load must not land in the window's second use.
    api.import({ as: 'base', src: 'dr-assets/base.jpg' });
  }, ID);
  await page.waitForFunction((id) => {
    const app = foundry.applications.instances.get(`${id}-import`);
    return app?.rendered && !app.busy && app.working && app.src === 'dr-assets/base.jpg' && !app.element.querySelector('.fa-spinner');
  }, ID);
  await page.waitForTimeout(2500);
  const imp = await page.evaluate((id) => {
    const app = foundry.applications.instances.get(`${id}-import`);
    return { as: app.as, src: app.src, windows: document.querySelectorAll(`#${id}-import`).length, removing: app.background.remove, rows: app.element.querySelectorAll('.dr-items li').length };
  }, ID);
  check(imp.as === 'base' && imp.src === 'dr-assets/base.jpg' && imp.windows === 1 && imp.removing && imp.rows === 0, `one window, on the second image (${JSON.stringify(imp)})`);
  await page.evaluate((id) => foundry.applications.instances.get(`${id}-import`).close(), ID);

  log('the fitting window, opened twice');
  const titles = [];
  const fitTitle = () => page.evaluate((id) => {
    const app = foundry.applications.instances.get(`${id}-fit`);
    return app?.rendered ? [app.element.querySelector('.window-title').textContent.trim(), app.element.querySelector('.dr-panel h3').textContent.trim()] : null;
  }, ID);
  const fitShows = (name) => page.waitForFunction(([id, n]) => {
    const app = foundry.applications.instances.get(`${id}-fit`);
    return app?.rendered && app.element.querySelector('.dr-panel h3')?.textContent.trim() === n;
  }, [ID, name]);
  await page.evaluate((id) => { game.modules.get(id).api.fit({ pieces: ['ritual-braids'] }); }, ID);
  await fitShows('Ritual braids');
  titles.push(await fitTitle());
  await page.evaluate((id) => { game.modules.get(id).api.fit({ pieces: ['battle-robes', 'high-court-gown'] }); }, ID);
  await fitShows('Battle robes');
  titles.push(await fitTitle());
  await page.click(`#${ID}-fit [data-action="skip"]`);
  await fitShows('High court gown');
  titles.push(await fitTitle());
  const fitWindows = await page.evaluate((id) => document.querySelectorAll(`#${id}-fit`).length, ID);
  // The last piece has nothing to skip to: the window is closed instead.
  const skipOnLast = await page.evaluate((id) => Boolean(document.querySelector(`#${id}-fit [data-action="skip"]`)), ID);
  await page.evaluate((id) => foundry.applications.instances.get(`${id}-fit`).close(), ID);
  await page.waitForFunction((id) => !document.querySelector(`#${id}-fit`), ID);
  check(!skipOnLast, 'no skipping past the last piece');
  log(`  titles: ${JSON.stringify(titles)}`);
  check(fitWindows === 1 && titles.every(([title, name]) => title.endsWith(name)), 'one window, its title following the piece');

  log('Redraw all characters');
  await page.evaluate((id) => { game.modules.get(id).api.library(); }, ID);
  await page.waitForSelector(`#${ID}-library [data-action="redrawAll"]`);
  const beforeRedraw = (await state(actorId)).baked;
  await shot('22-library');
  await page.click(`#${ID}-library [data-action="redrawAll"]`);
  await page.waitForFunction(([id, a, old]) => {
    const actor = game.actors.get(a);
    const baked = actor.getFlag(id, 'baked');
    return baked.portrait !== old && actor.img === baked.portrait && game.scenes.contents.flatMap((sc) => sc.tokens.filter((t) => t.actorId === a)).every((t) => t.texture.src === baked.token);
  }, [ID, actorId, beforeRedraw.portrait]);
  s = await state(actorId);
  check(s.baked.hash === beforeRedraw.hash, 'every dressed character was drawn again');
  await page.evaluate((id) => foundry.applications.instances.get(`${id}-library`).close(), ID);

  /* ---- a player's change, drawn by the GM's client ---------------------------------------------------------------- */
  log('a player');
  await page.evaluate(async (a) => {
    const user = game.users.getName('Rig Player') ?? await User.create({ name: 'Rig Player', role: CONST.USER_ROLES.PLAYER });
    await game.actors.get(a).update({ [`ownership.${user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
  }, actorId);
  const seat = await open('Rig Player');
  const player = seat.page;
  player.setDefaultTimeout(180000);
  const can = await player.evaluate(([id, a]) => ({ upload: game.user.can('FILES_UPLOAD'), dress: game.modules.get(id).api.canDress(game.actors.get(a)), gm: game.user.isGM }), [ID, actorId]);
  check(!can.upload && can.dress && !can.gm, 'the player may dress the character but cannot upload');
  const hashGM = (await state(actorId)).baked.hash;
  result = await player.evaluate(([id, a]) => game.modules.get(id).api.setLook(a, { wear: ['daily-noble-braids', 'daily-ritual-garb'] }), [ID, actorId]);
  check(result === 'asked', 'the player’s change is handed to the GM');
  await settled(actorId, hashGM, false);
  s = await state(actorId);
  check(s.look.wear.join() === 'daily-noble-braids,daily-ritual-garb' && s.tokens[0] === s.baked.token, 'the GM’s client drew the player’s look');
  // The player's own window.
  await player.evaluate(([id, a]) => { game.modules.get(id).api.open(a); }, [ID, actorId]);
  await player.waitForSelector(`[id^="${ID}-Actor"] .dr-stage`);
  await player.waitForTimeout(1500);
  const seen = await player.evaluate((id) => ({
    library: Boolean(document.querySelector(`[id^="${id}-Actor"] [data-action="library"]`)),
    fit: Boolean(document.querySelector(`[id^="${id}-Actor"] [data-action="fit"]`)),
    tiles: document.querySelectorAll(`[id^="${id}-Actor"] .dr-tile`).length
  }), ID);
  check(!seen.library && !seen.fit && seen.tiles >= 8, 'the player sees the pieces but none of the GM’s tools');
  await shot('21-player-room', player);
  await seat.context.close();

  /* ---- taking the look off ---------------------------------------------------------------------------------------- */
  log('removeLook');
  await page.evaluate(([id, a]) => game.modules.get(id).api.removeLook(a), [ID, actorId]);
  s = await state(actorId);
  check(s.img === 'icons/svg/mystery-man.svg' && s.proto === 'icons/svg/mystery-man.svg' && s.tokens[0] === 'icons/svg/mystery-man.svg', 'the original art is back, on the scene token too');
  check(!s.look && !s.baked && s.outfits.length === 2, 'the look is gone and the outfits are kept');

  await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] More'))) await a.delete();
    for (const sc of game.scenes.filter((x) => x.name.startsWith('[Rig]'))) await sc.delete();
  });
  log('all checks passed');
}
