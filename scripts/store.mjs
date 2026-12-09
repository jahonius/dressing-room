/**
 * Where the module keeps things: the library in a world setting, a character's look in its flags, files in the world's
 * folder.
 */
import { FLAG, MODULE_ID, SETTING, loc } from './constants.mjs';
import { DEFAULT_SLOTS, cleanLibrary, cleanLook, emptyLibrary, uniqueId } from './core/library.mjs';

let cached = null;

/** Forget the cached library (the setting changed). */
export function libraryChanged() {
  cached = null;
}

/** The world's library, cleaned. Treat it as read-only; change it with `updateLibrary`. */
export function getLibrary() {
  if (cached) return cached;
  const raw = game.settings.get(MODULE_ID, SETTING.library);
  cached = raw && Object.keys(raw).length ? cleanLibrary(raw)
    // A new world: the usual slots, named in the world's language.
    : emptyLibrary(DEFAULT_SLOTS.map((s) => ({ ...s, name: loc(`Slot.${s.id}`) })));
  return cached;
}

/**
 * Change the library (GM only): `change` gets a copy to edit.
 * @param {(library: object) => void|Promise<void>} change
 * @returns {Promise<object>} The saved library.
 */
export async function updateLibrary(change) {
  const library = foundry.utils.deepClone(getLibrary());
  await change(library);
  const clean = cleanLibrary(library);
  cached = clean;
  await game.settings.set(MODULE_ID, SETTING.library, clean);
  return clean;
}

/** The look an actor wears, or null. */
export function getLook(actor) {
  return cleanLook(actor?.getFlag(MODULE_ID, FLAG.look));
}

/** An actor's saved outfits: `[{ id, name, wear }]`. */
export function getOutfits(actor) {
  const raw = actor?.getFlag(MODULE_ID, FLAG.outfits);
  return (Array.isArray(raw) ? raw : []).filter((o) => o && typeof o.id === 'string' && typeof o.name === 'string')
    .map((o) => ({ id: o.id, name: o.name, base: typeof o.base === 'string' ? o.base : null, wear: Array.isArray(o.wear) ? o.wear.filter((id) => typeof id === 'string') : [] }));
}

/** Save an outfit on an actor (replacing one of the same name). */
export async function saveOutfit(actor, name, look) {
  const outfits = getOutfits(actor);
  const existing = outfits.find((o) => o.name.toLowerCase() === name.toLowerCase());
  const outfit = { id: existing?.id ?? uniqueId(name, new Set(outfits.map((o) => o.id)), 'outfit'), name, base: look.base, wear: [...look.wear] };
  const next = existing ? outfits.map((o) => (o === existing ? outfit : o)) : [...outfits, outfit];
  await actor.setFlag(MODULE_ID, FLAG.outfits, next);
  return outfit;
}

export async function deleteOutfit(actor, id) {
  await actor.setFlag(MODULE_ID, FLAG.outfits, getOutfits(actor).filter((o) => o.id !== id));
}

/** The module's folder in the world's data: bases, pieces and the pictures made for actors live under it. */
export function storageRoot() {
  return `worlds/${game.world.id}/${MODULE_ID}`;
}

/** The settings that change the pictures made for a look. */
export function outputSettings() {
  return {
    portrait: Number(game.settings.get(MODULE_ID, SETTING.portraitSize)) || 1600,
    token: Number(game.settings.get(MODULE_ID, SETTING.tokenSize)) || 512
  };
}

/** Whether this user may change an actor's look. */
export function canDress(actor, user = game.user) {
  if (!actor || actor.pack || actor.documentName !== 'Actor') return false;
  if (user.isGM) return true;
  return actor.testUserPermission(user, 'OWNER') && game.settings.get(MODULE_ID, SETTING.playersChange);
}
