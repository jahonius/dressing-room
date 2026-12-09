/**
 * Run the module in a real Foundry, headless, against a throwaway world: your own worlds and data folder are never
 * touched. A scenario script drives the page and can save screenshots.
 *
 *   node tools/headless.mjs tools/scenarios/smoke.mjs
 *
 * It builds a data folder of its own (the licence copied in, this repo linked in as the module, a system, a test
 * world), starts a Foundry server on its own port, joins as the Gamemaster in headless Chromium with the module
 * enabled, runs the scenario, and stops the server. Exit code 1 when the scenario throws.
 *
 * Settings (environment variables):
 *   FOUNDRY_APP      the Foundry installation (the folder with main.mjs); default ~/.foundryvtt
 *   FOUNDRY_DATA     a data folder to copy the licence from (its Config/license.json); needed the first time unless
 *                    Foundry's data is in ~/FoundryVTT-Data or ~/.local/share/FoundryVTT. After that the rig's own
 *                    copy is used. Only an activated (signed) licence counts.
 *   RIG_DATA         the throwaway data folder; default ~/.cache/dressing-room-rig
 *   RIG_PORT         the server's port; default 30151
 *   RIG_SYSTEM       a game system's folder to use (linked in); needed the first time: any system will do
 *   RIG_MODULE       a folder to use as the module instead of this repo: an unpacked release zip, to test what ships
 *   RIG_ASSETS       a folder of images to make available to the scenario as `dr-assets/…` (linked in)
 *   RIG_SHOTS        where screenshots go; default <RIG_DATA>/shots
 *   RIG_CANVAS=1     draw the game canvas (off by default: software WebGL is slow)
 *   PLAYWRIGHT_FROM  a folder whose node_modules has Playwright, when this repo's doesn't
 *
 * A scenario is a module with `export default async function ({ page, shot, open, log, dataDir, shots, errors })`:
 * `page` is the Gamemaster's, `shot(name, page?)` saves a screenshot, `open(userName)` joins as another user and
 * returns `{ context, page }`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const home = os.homedir();
const dataDir = process.env.RIG_DATA ?? path.join(home, '.cache', 'dressing-room-rig');
const port = Number(process.env.RIG_PORT ?? 30151);
const shots = path.resolve(process.env.RIG_SHOTS ?? path.join(dataDir, 'shots'));
const WORLD = 'dressing-room-rig';
const MODULE = JSON.parse(fs.readFileSync(path.join(repo, 'module.json'), 'utf8')).id;

function fail(message) {
  console.error(`headless: ${message}`);
  process.exit(2);
}

const scenarioPath = process.argv[2];
if (!scenarioPath) fail('give a scenario script: node tools/headless.mjs tools/scenarios/smoke.mjs');

/* ---- the data folder ------------------------------------------------------------------------------------------------ */

const app = process.env.FOUNDRY_APP ?? path.join(home, '.foundryvtt');
if (!fs.existsSync(path.join(app, 'main.mjs'))) fail(`no Foundry installation at ${app} (set FOUNDRY_APP)`);
const ownLicence = path.join(dataDir, 'Config/license.json');
/** Whether a licence file is an activated one: a key that was entered but never signed opens the licence screen. */
function activated(file) {
  try {
    return Boolean(JSON.parse(fs.readFileSync(file, 'utf8')).signature);
  } catch {
    return false;
  }
}
// The folder named on purpose, then the copy a past run left in the rig, then the usual places.
const licence = [process.env.FOUNDRY_DATA && path.join(process.env.FOUNDRY_DATA, 'Config/license.json'), ownLicence,
  path.join(home, 'FoundryVTT-Data/Config/license.json'), path.join(home, '.local/share/FoundryVTT/Config/license.json')]
  .filter(Boolean).find(activated);
if (!licence) fail('no activated Foundry licence found (set FOUNDRY_DATA to a data folder whose Config/license.json is signed)');

for (const d of ['Config', 'Data/systems', 'Data/modules', `Data/worlds/${WORLD}`]) fs.mkdirSync(path.join(dataDir, d), { recursive: true });
fs.mkdirSync(shots, { recursive: true });
if (licence !== ownLicence) fs.copyFileSync(licence, ownLicence);
fs.writeFileSync(path.join(dataDir, 'Config/options.json'), JSON.stringify({ dataPath: dataDir, compressStatic: true, fullscreen: false,
  hostname: null, language: 'en.core', localHostname: null, port, proxyPort: null, proxySSL: false, routePrefix: null,
  updateChannel: 'stable', upnp: false, awsConfig: null, compressSocket: true, cssTheme: 'dark', tempDir: null, deleteNEDB: false,
  hotReload: false, passwordSalt: null, unixSocket: null, sslCert: null, sslKey: null, world: null, serviceConfig: null }, null, 2));

/** Link `target` in at `link` (replacing a link that points elsewhere; never a real folder). */
function link(target, at) {
  const existing = fs.lstatSync(at, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink() && fs.readlinkSync(at) !== target) fs.unlinkSync(at);
  if (!fs.lstatSync(at, { throwIfNoEntry: false })) fs.symlinkSync(target, at, 'dir');
}
link(process.env.RIG_MODULE ? path.resolve(process.env.RIG_MODULE) : repo, path.join(dataDir, 'Data/modules', MODULE));
if (process.env.RIG_ASSETS) link(path.resolve(process.env.RIG_ASSETS), path.join(dataDir, 'Data/dr-assets'));

const systemsDir = path.join(dataDir, 'Data/systems');
if (process.env.RIG_SYSTEM) {
  const dir = path.resolve(process.env.RIG_SYSTEM);
  link(dir, path.join(systemsDir, JSON.parse(fs.readFileSync(path.join(dir, 'system.json'), 'utf8')).id));
}
const systemId = fs.readdirSync(systemsDir).find((d) => fs.existsSync(path.join(systemsDir, d, 'system.json')));
if (!systemId) fail('the rig has no game system yet: set RIG_SYSTEM to a system folder (any system will do)');
const system = JSON.parse(fs.readFileSync(path.join(systemsDir, systemId, 'system.json'), 'utf8'));
const worldJson = path.join(dataDir, `Data/worlds/${WORLD}/world.json`);
if (!fs.existsSync(worldJson)) {
  fs.writeFileSync(worldJson, JSON.stringify({ id: WORLD, title: 'Dressing Room Rig', system: systemId,
    description: 'Throwaway world for the headless runner.', coreVersion: system.compatibility?.verified ?? '14',
    compatibility: { minimum: system.compatibility?.minimum ?? '14', verified: system.compatibility?.verified ?? '14' }, version: '1.0.0' }, null, 2));
}

/* ---- the server ----------------------------------------------------------------------------------------------------- */

const server = spawn(process.execPath, ['main.mjs', `--dataPath=${dataDir}`, `--port=${port}`, `--world=${WORLD}`, '--noupnp', '--noupdate'],
  { cwd: app, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
const started = new Promise((resolve, reject) => {
  const onData = (d) => {
    serverLog += d;
    if (/Server started and listening/.test(serverLog)) resolve();
    if (/EADDRINUSE/.test(String(d))) reject(new Error(`port ${port} is in use (set RIG_PORT)`));
  };
  server.stdout.on('data', onData);
  server.stderr.on('data', onData);
  server.on('exit', (code) => reject(new Error(`Foundry exited (${code})\n${serverLog.slice(-2000)}`)));
});
const stopServer = () => { if (server.exitCode === null) server.kill('SIGTERM'); };
process.on('exit', stopServer);
process.on('SIGINT', () => { stopServer(); process.exit(130); });
process.on('SIGTERM', () => { stopServer(); process.exit(143); });

let exitCode = 0;
let browser;
const errors = [];
try {
  await Promise.race([started, new Promise((_, rej) => setTimeout(() => rej(new Error('Foundry did not start in 90s')), 90000))]);
  // Foundry works out its invitation links just after it starts listening; joining before then fails to load the world.
  await new Promise((r) => setTimeout(r, 8000));

  const require = createRequire(path.join(process.env.PLAYWRIGHT_FROM ?? repo, 'package.json'));
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { fail('Playwright is missing: npm install playwright here, or set PLAYWRIGHT_FROM to a folder that has it'); }
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

  const open = async (who = 'gamemaster') => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    if (!process.env.RIG_CANVAS) await context.addInitScript(() => { try { localStorage.setItem('core.noCanvas', 'true'); } catch { /* not a game page */ } });
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${who}] ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`[${who}] ${e.message}\n${e.stack ?? ''}`));
    page.on('response', (r) => { if (r.status() === 404) errors.push(`[${who}] 404 ${r.url()}`); });
    await page.goto(`http://localhost:${port}/join`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('select[name="userid"]', { timeout: 60000 });
    const user = await page.$$eval('select[name="userid"] option', (options, name) => options.find((o) => new RegExp(name, 'i').test(o.textContent))?.value
      ?? (name === 'gamemaster' ? options.find((o) => o.value)?.value : null), who);
    if (!user) throw new Error(`no user "${who}" to join as`);
    await page.selectOption('select[name="userid"]', user);
    await Promise.all([page.waitForURL(/\/game/, { timeout: 60000 }), page.click('button[name="join"]')]);
    await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 60000 }).catch(async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 90000 });
    });
    // Headless, the notifications area isn't drawn and Foundry's queue throws on every notification; draw it.
    await page.evaluate(async () => { if (!ui.notifications?.element) await ui.notifications?.render?.({ force: true }); });
    return { context, page };
  };

  let { context, page } = await open();
  if (!(await page.evaluate((id) => game.modules.get(id)?.active, MODULE))) {
    // First run: enable the module in the test world, then log in again.
    await page.evaluate(async (id) => game.settings.set('core', 'moduleConfiguration', { ...game.settings.get('core', 'moduleConfiguration'), [id]: true }), MODULE);
    await context.close();
    ({ context, page } = await open());
  }
  if (!(await page.evaluate((id) => game.modules.get(id)?.active, MODULE))) throw new Error('the module did not become active');

  const shot = async (name, target = page) => {
    const file = path.join(shots, `${name}.png`);
    await target.screenshot({ path: file });
    return file;
  };
  const { default: scenario } = await import(pathToFileURL(path.resolve(scenarioPath)).href);
  await scenario({ page, shot, shots, dataDir, open, log: console.log, errors });

} catch (err) {
  console.error(err.stack ?? err.message ?? err);
  exitCode = 1;
} finally {
  const ours = errors.filter((e) => new RegExp(`modules/${MODULE}|^\\[\\w+\\] 404`).test(e));
  if (ours.length) {
    console.log('\nBrowser errors from the module:');
    for (const e of ours.slice(0, 30)) console.log(`  ${e.slice(0, 600)}`);
    exitCode = 1;
  }
  if (process.env.RIG_ALL_ERRORS) for (const e of errors) console.log(`  (all) ${e.slice(0, 400)}`);
  await browser?.close().catch(() => {});
  stopServer();
}
process.exit(exitCode);
