/**
 * Carrying a library from one world (or server) to another: one file holding every base, slot and piece with its
 * placements, and the pictures they use (core/bundle.mjs). Made here, and read here.
 */
import { MODULE_ID, loc } from './constants.mjs';
import { MANIFEST, mergeLibrary, packLibrary, readManifest, settle, splitName, storedName } from './core/bundle.mjs';
import { slugify } from './core/library.mjs';
import { crc32, unzip, zip } from './core/zip.mjs';
import { uploadFile } from './images.mjs';
import { getLibrary, storageRoot, updateLibrary } from './store.mjs';

/** A file that cannot be brought in, for a reason to tell the user (not a fault to log). */
export class BundleError extends Error {}

/**
 * Pack the world's library into one file.
 * @param {object} [options]
 * @param {(done: number, of: number) => void} [options.onProgress]
 * @returns {Promise<{blob: Blob, name: string, missing: string[]}>}  `missing`: pictures that could not be read, and
 *   were left out.
 */
export async function exportLibrary({ onProgress } = {}) {
  const { manifest, files } = packLibrary(getLibrary(), game.modules.get(MODULE_ID)?.version ?? null);
  const entries = [{ name: MANIFEST, data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) }];
  const missing = [];
  let done = 0;
  for (const file of files) {
    try {
      const response = await fetch(file.src);
      if (!response.ok) throw new Error(String(response.status));
      entries.push({ name: file.name, data: new Uint8Array(await response.arrayBuffer()) });
    } catch {
      missing.push(file.src);
    }
    onProgress?.(++done, files.length);
  }
  return { blob: new Blob([await zip(entries)], { type: 'application/zip' }), name: `${MODULE_ID}-${game.world.id}.zip`, missing };
}

/**
 * Read a library file.
 * @param {Blob} file
 * @returns {Promise<{library: object, files: Map<string, Uint8Array>}>}  The library in it (its pictures named as
 *   they are in the file), and the pictures by those names.
 * @throws {BundleError} With a message for the user when the file is not a library, or is from a later version of
 *   the module.
 */
export async function readBundle(file) {
  let entries;
  try {
    entries = await unzip(new Uint8Array(await file.arrayBuffer()));
  } catch (err) {
    console.debug(`${MODULE_ID} |`, err);
    throw new BundleError(loc('Transfer.NotBundle'));
  }
  const manifest = entries.find((e) => e.name === MANIFEST);
  if (!manifest) throw new BundleError(loc('Transfer.NotBundle'));
  let library;
  try {
    library = readManifest(new TextDecoder().decode(manifest.data));
  } catch (err) {
    throw new BundleError(loc(err.message === 'newer' ? 'Transfer.Newer' : 'Transfer.NotBundle'));
  }
  return { library, files: new Map(entries.filter((e) => e.name !== MANIFEST).map((e) => [e.name, e.data])) };
}

/** What bringing a library file in would do to the world's library, without doing it (core/bundle.mjs `mergeLibrary`). */
export function previewImport(bundle, { replace = false } = {}) {
  return mergeLibrary(getLibrary(), bundle.library, { replace });
}

/**
 * Bring a library file into the world's library (GM): its pictures are saved in the world's folder, and what the
 * library does not have is added.
 * @param {{library: object, files: Map<string, Uint8Array>}} bundle  From `readBundle`.
 * @param {object} [options]
 * @param {boolean} [options.replace=false]  Where the library has a base or piece of the same id already, take the
 *   file's instead of keeping what is there.
 * @param {(done: number, of: number) => void} [options.onProgress]
 * @returns {Promise<{added: object, replaced: object, kept: object, dropped: string[]}>}  Counts of slots, bases and
 *   pieces; `dropped` names what was left out because its picture was missing or of a kind that cannot be saved.
 */
export async function importBundle(bundle, { replace = false, onProgress } = {}) {
  const plan = mergeLibrary(getLibrary(), bundle.library, { replace });
  const kinds = CONST.IMAGE_FILE_EXTENSIONS;
  const root = storageRoot();
  const names = [...new Set(plan.pending.map((p) => p.name))];
  const paths = new Map();
  let done = 0;
  for (const name of names) {
    const data = bundle.files.get(name);
    const { ext } = splitName(name);
    // Only pictures, and only of the kinds Foundry keeps.
    if (data && Object.hasOwn(kinds, ext)) {
      const first = plan.pending.find((p) => p.name === name);
      const folder = first.kind === 'base' ? `${root}/bases` : `${root}/pieces/${slugify(plan.library.pieces[first.id].slot, 'pieces')}`;
      // Named by its contents: the same picture brought in again is the same file.
      paths.set(name, await uploadFile(new File([data], storedName(name, crc32(data)), { type: kinds[ext] }), folder));
    }
    onProgress?.(++done, names.length);
  }
  let result = plan;
  let dropped = [];
  await updateLibrary((library) => {
    // Into the library as it is now: it may have changed while the pictures were being saved.
    result = mergeLibrary(library, bundle.library, { replace });
    dropped = settle(result.library, result.pending, paths);
    Object.assign(library, { slots: result.library.slots, bases: result.library.bases, pieces: result.library.pieces });
  });
  return { added: result.added, replaced: result.replaced, kept: result.kept, dropped };
}
