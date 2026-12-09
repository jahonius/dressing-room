/**
 * The whole flow, through the windows, with three reference images in the rig's `dr-assets/` folder (RIG_ASSETS):
 *
 *   base.jpg     a full-length figure on a plain background
 *   hair.png     a sheet of hair styles on a transparent background, with captions
 *   clothes.png  a sheet of outfits, the same
 *
 * Imports the base (background removed), cuts both sheets into pieces, places the pieces, dresses a character, and
 * checks the portrait and token were made. Screenshots of every step go to the shots folder.
 *
 * Starts from an empty library each time (the world's own files are left where they are).
 *
 * The piece names and the placements in `FITS` belong to the art this was written against (four drawings on each
 * sheet): with other images, change them to suit.
 */
const ID = 'dressing-room';

/**
 * Where the pieces of the reference sheets sit on the reference base, in % of the base picture: found by eye in the
 * fitting window. The outfits were drawn for a slightly narrower figure, so two of them are widened a little.
 */
export const FITS = {
  hair: [
    { x: 53.4, y: 16.6, w: 26, h: 24.02, rot: 0 },
    { x: 53, y: 11.9, w: 26, h: 14.75, rot: 0 },
    { x: 52.8, y: 14.9, w: 29, h: 24.32, rot: 0 },
    { x: 54, y: 14, w: 23.4, h: 18.99, rot: 0 }
  ],
  clothes: [
    { x: 51.5, y: 58.7, w: 56, h: 76.42, rot: 0 },
    { x: 52.5, y: 58, w: 67.7, h: 77.78, rot: 0 },
    { x: 54.5, y: 58, w: 90, h: 79.98, rot: 0 },
    { x: 59.5, y: 58, w: 122, h: 79.93, rot: 0 }
  ]
};

export default async function smoke({ page, shot, log }) {
  // A busy machine drawing in software can take a long while over one step.
  page.setDefaultTimeout(180000);
  const settle = (ms = 400) => page.waitForTimeout(ms);
  const idle = async (selector) => {
    await page.waitForSelector(selector, { timeout: 60000 });
    await page.waitForFunction((s) => !document.querySelector(`${s} .fa-spinner`), selector, { timeout: 120000 });
    await settle();
  };
  const library = () => page.evaluate((id) => game.modules.get(id).api.getLibrary(), ID);

  // A clean start.
  await page.evaluate(async (id) => {
    const api = game.modules.get(id).api;
    for (const actor of game.actors.filter((a) => a.name.startsWith('[Rig]'))) await actor.delete();
    await api.updateLibrary((lib) => { lib.bases = {}; lib.pieces = {}; });
  }, ID);

  /* ---- the base ----------------------------------------------------------------------------------------------------- */
  await page.evaluate((id) => { game.modules.get(id).api.import({ as: 'base', src: 'dr-assets/base.jpg' }); }, ID);
  await idle(`#${ID}-import [data-preview]`);
  await shot('01-import-base');
  await page.fill(`#${ID}-import [name="name"]`, 'Figure');
  await page.dispatchEvent(`#${ID}-import [name="name"]`, 'change');
  await settle();
  await page.click(`#${ID}-import [data-action="import"]`);
  await page.waitForFunction((id) => Object.keys(game.modules.get(id).api.getLibrary().bases).length === 1, ID, { timeout: 120000 });
  await idle(`#${ID}-library`);
  const base = Object.values((await library()).bases)[0];
  log(`base: ${base.name} ${base.width}x${base.height} bounds ${JSON.stringify(base.bounds)} token ${JSON.stringify(base.token)}`);
  if (!base.bounds || base.bounds.w > 0.6) throw new Error('the base was not cut out of its background');

  /* ---- the sheets --------------------------------------------------------------------------------------------------- */
  for (const [slot, file, names] of [
    ['hair', 'hair.png', ['Daily noble braids', 'Court arrangement', 'Royal ceremonial', 'Ritual braids']],
    ['clothing', 'clothes.png', ['Daily ritual garb', 'Battle robes', 'High court gown', 'Sovereign regalia']]
  ]) {
    const before = Object.keys((await library()).pieces).length;
    await page.evaluate(([id, s, f]) => { game.modules.get(id).api.import({ as: 'sheet', slot: s, src: `dr-assets/${f}` }); }, [ID, slot, file]);
    await idle(`#${ID}-import [data-preview]`);
    const found = await page.$$eval(`#${ID}-import .dr-items li`, (rows) => rows.length);
    log(`${file}: ${found} pieces found`);
    if (found !== names.length) throw new Error(`${file}: expected ${names.length} pieces, found ${found}`);
    for (let i = 0; i < names.length; i++) {
      await page.fill(`#${ID}-import .dr-items li[data-index="${i}"] [data-item="name"]`, names[i]);
      await page.dispatchEvent(`#${ID}-import .dr-items li[data-index="${i}"] [data-item="name"]`, 'change');
      await settle(150);
    }
    await shot(`02-import-${slot}`);
    await page.click(`#${ID}-import [data-action="import"]`);
    await page.waitForFunction(([id, n]) => Object.keys(game.modules.get(id).api.getLibrary().pieces).length === n, [ID, before + names.length], { timeout: 180000 });

    // The fitting window opens on the new pieces, one after another.
    const key = slot === 'hair' ? 'hair' : 'clothes';
    for (let i = 0; i < names.length; i++) {
      await page.waitForFunction(([id, name]) => document.querySelector(`#${id}-fit .dr-panel h3`)?.textContent === name, [ID, names[i]], { timeout: 60000 });
      await settle(600);
      if (i === 0) await shot(`03-fit-${slot}-start`);
      const fit = FITS[key][i];
      // Width and height are typed separately: no keeping of proportions.
      if (await page.isChecked(`#${ID}-fit [name="lock"]`)) await page.uncheck(`#${ID}-fit [name="lock"]`);
      for (const field of ['x', 'y', 'w', 'h', 'rot']) {
        await page.fill(`#${ID}-fit [data-field="${field}"]`, String(fit[field]));
        await page.dispatchEvent(`#${ID}-fit [data-field="${field}"]`, 'change');
      }
      await page.click(`#${ID}-fit [data-action="zoomPiece"]`);
      await settle(300);
      await shot(`04-fit-${slot}-${i + 1}`);
      await page.click(`#${ID}-fit [data-action="save"]`);
      await settle(500);
    }
    await page.waitForFunction((id) => !document.querySelector(`#${id}-fit`), ID, { timeout: 30000 });
  }
  await idle(`#${ID}-library`);
  await shot('05-library');

  /* ---- a character -------------------------------------------------------------------------------------------------- */
  const actorId = await page.evaluate(async () => {
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    const actor = await Actor.create({ name: '[Rig] Smoke', type });
    return actor.id;
  });
  await page.evaluate(([id, a]) => { game.modules.get(id).api.open(a); }, [ID, actorId]);
  const room = `[id^="${ID}-Actor"]`;
  await idle(`${room} .dr-stage`);
  await shot('06-room-bare');
  await page.click(`${room} [data-piece="daily-noble-braids"] [data-action="wear"]`);
  await settle();
  await page.click(`${room} [data-piece="battle-robes"] [data-action="wear"]`);
  await settle(800);
  await shot('07-room-dressed');
  await page.click(`${room} [data-action="apply"]`);
  await page.waitForFunction(([id, a]) => game.actors.get(a).getFlag(id, 'baked')?.portrait === game.actors.get(a).img, [ID, actorId], { timeout: 120000 });
  await idle(room);
  const made = await page.evaluate(([id, a]) => {
    const actor = game.actors.get(a);
    return { img: actor.img, token: actor.prototypeToken.texture.src, baked: actor.getFlag(id, 'baked'), original: actor.getFlag(id, 'original') };
  }, [ID, actorId]);
  log(`made: ${JSON.stringify(made)}`);
  for (const src of [made.img, made.token]) {
    const ok = await page.evaluate(async (s) => (await fetch(s)).ok, src);
    if (!ok) throw new Error(`the picture was not saved: ${src}`);
  }
  await shot('08-room-applied');

  // The pictures themselves.
  await page.evaluate(({ img, token }) => {
    const box = document.createElement('div');
    box.id = 'rig-pictures';
    box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#5a6a7a;display:flex;gap:24px;align-items:center;justify-content:center;';
    box.innerHTML = `<img src="${img}" style="max-height:96vh;border:1px solid #000"><img src="${token}" style="max-height:60vh;border:1px solid #000">`;
    document.body.append(box);
  }, made);
  await page.waitForFunction(() => [...document.querySelectorAll('#rig-pictures img')].every((i) => i.complete && i.naturalWidth));
  const sizes = await page.$$eval('#rig-pictures img', (imgs) => imgs.map((i) => `${i.naturalWidth}x${i.naturalHeight}`));
  log(`portrait ${sizes[0]}, token ${sizes[1]}`);
  await shot('09-pictures');
  await page.evaluate(() => document.querySelector('#rig-pictures').remove());

  // The sheet: its portrait box should show the face.
  await page.evaluate(async (a) => { await game.actors.get(a).sheet.render({ force: true }); }, actorId);
  await settle(1500);
  await shot('10-sheet');
}
