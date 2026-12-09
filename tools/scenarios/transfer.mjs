/**
 * Moving a library: exported as one file from the library window, then brought back into a library that has changed
 * since, both ways (keeping what is there, and replacing it).
 *
 * Run it after smoke.mjs: it uses the library that leaves behind, and puts it back as it found it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MANIFEST, readManifest } from '../../scripts/core/bundle.mjs';
import { unzip } from '../../scripts/core/zip.mjs';

const ID = 'dressing-room';

export default async function transfer({ page, shot, log, dataDir }) {
  page.setDefaultTimeout(180000);
  const check = (ok, what) => {
    if (!ok) throw new Error(`failed: ${what}`);
    log(`  ok: ${what}`);
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const lib = () => page.evaluate((id) => game.modules.get(id).api.getLibrary(), ID);
  const onDisk = (src) => fs.readFileSync(path.join(dataDir, 'Data', decodeURIComponent(src)));
  const libWindow = `#${ID}-library`;
  const file = path.join(dataDir, 'transfer-test.zip');
  const junk = path.join(dataDir, 'transfer-junk.zip');

  const before = await lib();
  const baseId = Object.keys(before.bases)[0];
  const ids = Object.keys(before.pieces).sort();
  check(baseId && ids.length >= 4 && ids.every((id) => !before.pieces[id].original), `a library to move: ${ids.length} pieces`);
  const [gone, alsoGone, mine] = ids;
  const world = await page.evaluate(() => game.world.id);
  const actorId = await page.evaluate(async () => {
    for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Transfer'))) await a.delete();
    const type = Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? game.documentTypes.Actor.find((t) => t !== 'base');
    return (await Actor.create({ name: '[Rig] Transfer', type })).id;
  });
  await page.evaluate(([id, a, p]) => game.modules.get(id).api.setLook(a, { wear: [p] }), [ID, actorId, mine]);
  const baked = () => page.evaluate(([id, a]) => game.actors.get(a).getFlag(id, 'baked'), [ID, actorId]);
  const bakedFirst = await baked();
  check(bakedFirst?.hash, 'and a character wearing one of them');

  /** Choose a file in the library window, and answer the question it asks. */
  const bringIn = async (chosen, { replace = false, shotName = null } = {}) => {
    await page.setInputFiles(`${libWindow} [data-bundle]`, chosen);
    await page.waitForSelector('.dr-transfer button[data-action="import"]');
    const said = await page.evaluate(() => document.querySelector('.dr-transfer').textContent);
    if (shotName) await shot(shotName);
    if (replace) await page.check('.dr-transfer input[name="replace"][value="1"]');
    await page.click('.dr-transfer button[data-action="import"]');
    return said;
  };

  try {
    log('exporting');
    await page.evaluate((id) => { game.modules.get(id).api.library(); }, ID);
    await page.waitForSelector(`${libWindow} [data-action="exportLibrary"]`);
    await page.locator(`${libWindow} [data-action="exportLibrary"]`).scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot('50-transfer');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click(`${libWindow} [data-action="exportLibrary"]`)]);
    await download.saveAs(file);
    check(download.suggestedFilename() === `${ID}-${world}.zip`, `the library window saved ${download.suggestedFilename()}`);
    await page.waitForFunction((sel) => {
      const button = document.querySelector(`${sel} [data-action="exportLibrary"]`);
      return button && !button.disabled && document.querySelector(`${sel} [data-transfer-status]`).hidden;
    }, libWindow);
    check(true, 'and its buttons are free again');

    const entries = await unzip(new Uint8Array(fs.readFileSync(file)));
    const packed = readManifest(new TextDecoder().decode(entries.find((e) => e.name === MANIFEST).data));
    check(same(Object.keys(packed.pieces).sort(), ids) && same(Object.keys(packed.bases), Object.keys(before.bases)) && same(packed.slots, before.slots), 'the file lists every base, slot and piece');
    check(ids.every((id) => same(packed.pieces[id].fits, before.pieces[id].fits) && packed.pieces[id].name === before.pieces[id].name), 'with their names and placements');
    const inFile = (name) => entries.find((e) => e.name === name)?.data;
    const pictures = [[packed.bases[baseId].src, before.bases[baseId].src], ...ids.map((id) => [packed.pieces[id].src, before.pieces[id].src])];
    check(pictures.every(([name, src]) => name.startsWith('files/') && inFile(name) && Buffer.compare(Buffer.from(inFile(name)), onDisk(src)) === 0), `and holds their ${pictures.length} pictures, byte for byte`);
    check(entries.length === pictures.length + 1, 'and nothing else');
    const other = spawnSync('python3', ['-c', 'import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nsys.exit(1 if z.testzip() else 0)', file]);
    if (other.error) log('  (python3 is not here to check the file with another tool)');
    else check(other.status === 0, 'another ZIP tool reads it, and finds it whole');

    log('importing into a library that has changed: keeping what is there');
    await page.evaluate(([id, a, b, c, base]) => game.modules.get(id).api.updateLibrary((library) => {
      delete library.pieces[a];
      delete library.pieces[b];
      library.pieces[c].name = 'Mine now';
      library.pieces[c].fits[base] = { x: 0.1, y: 0.1, w: 0.1, h: 0.1, rot: 0, flip: false };
    }), [ID, gone, alsoGone, mine, baseId]);
    await page.waitForFunction(([id, a, h]) => game.actors.get(a).getFlag(id, 'baked')?.hash !== h, [ID, actorId, bakedFirst.hash]);
    const bakedMine = await baked();
    await page.waitForSelector(`${libWindow} [data-piece="${mine}"]`);
    const said = await bringIn(file, { shotName: '51-transfer-ask' });
    check(said.includes(String(ids.length)) && said.includes('2') && said.includes(String(ids.length - 2 + 1)), `the window says what the file holds, what is new and what is here already (${said.replace(/\s+/g, ' ').slice(0, 160)}…)`);
    await page.waitForFunction(([id, a, b]) => {
      const { pieces } = game.modules.get(id).api.getLibrary();
      return pieces[a] && pieces[b];
    }, [ID, gone, alsoGone]);
    const kept = await lib();
    const back = kept.pieces[gone];
    const was = before.pieces[gone];
    check(back.name === was.name && back.slot === was.slot && back.width === was.width && same(back.fits, was.fits), 'what was missing is back, placed as it was');
    check(new RegExp(`^worlds/${world}/${ID}/pieces/${was.slot}/[a-z0-9-]+-[0-9a-f]{8}\\.webp$`).test(back.src), `its picture saved in the world's folder (${back.src})`);
    check(Buffer.compare(onDisk(back.src), onDisk(was.src)) === 0, 'the same picture');
    check(kept.pieces[mine].name === 'Mine now' && kept.pieces[mine].fits[baseId].x === 0.1 && kept.pieces[mine].src === before.pieces[mine].src, 'what was here already was left as it was');
    check(kept.bases[baseId].src === before.bases[baseId].src, 'the base too');
    check(same(Object.keys(kept.pieces).sort(), ids), 'and nothing was doubled');

    log('importing again: replacing what is there');
    await page.waitForSelector(`${libWindow} [data-piece="${gone}"]`);
    await bringIn(file, { replace: true });
    await page.waitForFunction(([id, p, name]) => game.modules.get(id).api.getLibrary().pieces[p].name === name, [ID, mine, before.pieces[mine].name]);
    const replaced = await lib();
    check(same(replaced.pieces[mine].fits, before.pieces[mine].fits), 'the file\'s placement took the place of mine');
    check(replaced.pieces[mine].src !== before.pieces[mine].src && Buffer.compare(onDisk(replaced.pieces[mine].src), onDisk(before.pieces[mine].src)) === 0, 'with the file\'s picture');
    check(replaced.pieces[gone].src === back.src, 'a picture brought in twice is one file, not two');
    check(/-[0-9a-f]{8}\.webp$/.test(replaced.bases[baseId].src) && replaced.bases[baseId].width === before.bases[baseId].width
      && same(replaced.bases[baseId].token, before.bases[baseId].token), 'the base was replaced as well, token frame and all');
    check(same(Object.keys(replaced.pieces).sort(), ids) && same(replaced.slots, before.slots), 'the library has the same pieces and slots as when it was exported');
    await page.waitForFunction(([id, a, h]) => {
      const actor = game.actors.get(a);
      const made = actor.getFlag(id, 'baked');
      return made && made.hash !== h && actor.img === made.portrait;
    }, [ID, actorId, bakedMine.hash]);
    check(true, 'and the character wearing a replaced piece was redrawn');

    log('a file that is not a library');
    fs.writeFileSync(junk, 'This is a sentence, not a library.');
    await page.setInputFiles(`${libWindow} [data-bundle]`, junk);
    const refusal = await page.evaluate(() => game.i18n.localize('DRESSINGROOM.Transfer.NotBundle'));
    await page.waitForFunction((text) => document.querySelector('#notifications')?.textContent.includes(text), refusal);
    check(same(await lib(), replaced) && !(await page.$('.dr-transfer')), 'is refused with a word of explanation, and changes nothing');
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-action="importLibrary"]`).disabled, libWindow);

    log('from a script');
    const scripted = await page.evaluate(async (id) => {
      const api = game.modules.get(id).api;
      const { blob, name, missing } = await api.exportLibrary();
      const again = await api.importLibrary(blob);
      let refused = null;
      try {
        await api.importLibrary(new Blob(['nonsense']));
      } catch (err) {
        refused = err.message;
      }
      return { size: blob.size, name, missing, again, refused };
    }, ID);
    check(scripted.size > 100000 && scripted.missing.length === 0, `exportLibrary gives the file (${Math.round(scripted.size / 1024)} kB)`);
    check(scripted.again.kept.pieces === ids.length && scripted.again.added.pieces === 0 && scripted.again.replaced.pieces === 0 && scripted.again.dropped.length === 0, 'importLibrary reports what it did: here, nothing new');
    check(scripted.refused === refusal, 'and refuses what is not a library');
  } finally {
    for (const f of [file, junk]) fs.rmSync(f, { force: true });
    await page.evaluate(async ([id, library]) => {
      for (const el of document.querySelectorAll('.dr-transfer')) foundry.applications.instances.get(el.id)?.close();
      await foundry.applications.instances.get(`${id}-library`)?.close();
      await game.modules.get(id).api.updateLibrary((lib) => Object.assign(lib, library));
      for (const a of game.actors.filter((x) => x.name.startsWith('[Rig] Transfer'))) await a.delete();
    }, [ID, before]).catch((err) => log(`cleanup: ${err.message}`));
  }
  log('all checks passed');
}
