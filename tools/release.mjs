/**
 * Publish a release of the module on GitHub. Foundry installs and updates from two files on the release: the manifest
 * (module.json, whose `manifest` URL points at the latest release) and a zip of what Foundry needs (module.zip, which
 * `download` points at for this version).
 *
 *   npm run release -- --dry-run   # build and check dist/module.zip only
 *   npm run release                # also tag v<version> at HEAD and create the GitHub release (needs the gh CLI)
 *
 * Before releasing: bump `version` in module.json (and its `download` URL) and package.json, add a "## <version>"
 * section to CHANGELOG.md (it becomes the release notes), then commit and push.
 *
 * Test exactly what ships by unpacking the zip and pointing the headless runner at it:
 *   RIG_MODULE=<unpacked folder> node tools/headless.mjs tools/scenarios/more.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');
const run = (cmd, args, opts = {}) => (execFileSync(cmd, args, { cwd: repo, encoding: 'utf8', ...opts }) ?? '').trim();
function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

// What Foundry needs. The tests and tools stay out.
const INCLUDE = ['module.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'scripts', 'templates', 'styles', 'lang'];

/* ---- the manifest ---------------------------------------------------------------------------------------------- */

const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'module.json'), 'utf8'));
const version = manifest.version;
const tag = `v${version}`;
const expected = {
  manifest: `${manifest.url}/releases/latest/download/module.json`,
  download: `${manifest.url}/releases/download/${tag}/module.zip`
};
for (const [key, url] of Object.entries(expected)) {
  if (manifest[key] !== url) fail(`module.json "${key}" should be ${url} (is ${manifest[key]})`);
}
const changelog = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
const section = changelog.split(/^## /m).find((s) => s.startsWith(`${version}\n`));
if (!section) fail(`CHANGELOG.md has no "## ${version}" section`);
const notes = section.slice(version.length).trim();

if (!dryRun) {
  if (run('git', ['status', '--porcelain'])) fail('the working tree has uncommitted changes; commit them first');
  run('git', ['fetch', '--quiet', '--tags', 'origin']);
  if (!run('git', ['branch', '-r', '--contains', 'HEAD'])) fail('HEAD isn\'t pushed to origin yet');
  if (run('git', ['tag', '--list', tag])) fail(`tag ${tag} already exists; bump the version`);
}

/* ---- the zip --------------------------------------------------------------------------------------------------- */

const dist = path.join(repo, 'dist');
const zipPath = path.join(dist, 'module.zip');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);
run('zip', ['-r', '-X', '-q', zipPath, ...INCLUDE]);
const files = new Set(run('unzip', ['-Z1', zipPath]).split('\n').filter((f) => !f.endsWith('/')));

// Every file the module loads must be in the zip: the manifest's own paths, relative imports between scripts, and
// `modules/<id>/…` paths in code and templates.
const missing = new Set();
const need = (file, from) => { if (!files.has(file)) missing.add(`${file} (${from})`); };
for (const f of [...manifest.esmodules, ...manifest.styles, ...manifest.languages.map((l) => l.path)]) need(f, 'module.json');
for (const key of ['readme', 'changelog', 'license']) if (manifest[key]) need(manifest[key], `module.json "${key}"`);
const own = new RegExp(`modules/${manifest.id}/([\\w./-]+\\.\\w+)`, 'g');
for (const f of files) {
  if (!/\.(mjs|js|hbs|html|css|json)$/.test(f)) continue;
  const text = fs.readFileSync(path.join(repo, f), 'utf8');
  if (f.endsWith('.mjs')) {
    // `import … from './x'`, `export … from './x'`, `import './x'` and `import('./x')`.
    const imports = /(?:import|export)\s[^'";]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|import\s+['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
    for (const m of text.matchAll(imports)) need(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1] ?? m[2] ?? m[3])), f);
  }
  for (const m of text.matchAll(own)) need(m[1], f);
}
// The templates are named in code by folder and file name.
for (const f of fs.readdirSync(path.join(repo, 'templates'))) need(`templates/${f}`, 'templates/');
if (missing.size) fail(`the zip is missing files the module loads:\n  ${[...missing].slice(0, 20).join('\n  ')}`);
const size = (fs.statSync(zipPath).size / 1e3).toFixed(0);
console.log(`dist/module.zip: ${files.size} files, ${size} kB, every referenced file present`);

/* ---- the release ----------------------------------------------------------------------------------------------- */

if (dryRun) {
  console.log(`dry run: no tag or release made. ${tag} would be released with these notes:\n\n${notes}`);
  process.exit(0);
}
const head = run('git', ['rev-parse', 'HEAD']);
run('gh', ['release', 'create', tag, zipPath, path.join(repo, 'module.json'), '--target', head, '--title', tag, '--notes', notes],
  { stdio: ['ignore', 'inherit', 'inherit'] });
console.log(`released ${tag}\n  manifest: ${expected.manifest}\n  download: ${expected.download}`);
