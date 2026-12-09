/**
 * Making a look's pictures and putting them on the actor: the portrait (`actor.img`, which the sheet and every module
 * that shows character art read) and the token image.
 *
 * The pictures are ordinary files in the world's folder, named by a hash of everything they depend on, so a look that
 * was made before (switching back to yesterday's outfit) is reused without drawing it again.
 *
 * Saving files needs the "Upload Files" permission, which players usually lack: a player's change is drawn by the
 * active GM's client instead (asked over the module's socket), or picked up when a GM next logs in.
 */
import { FLAG, MODULE_ID, SOCKET, fmt, loc } from './constants.mjs';
import { lookHash } from './core/library.mjs';
import { renderLook } from './compose.mjs';
import { canUpload, encode, listFiles, upload } from './images.mjs';
import { canDress, getLibrary, getLook, outputSettings, storageRoot } from './store.mjs';

/** The folder an actor's pictures go in: one per world actor, one per unlinked token. */
function actorFolder(actor) {
  const key = actor.isToken ? `${actor.token.parent.id}.${actor.token.id}` : actor.id;
  return `${storageRoot()}/actors/${key}`;
}

/** The token documents that show an actor's token image. */
function tokensOf(actor) {
  if (actor.isToken) return [actor.token];
  return actor.getDependentTokens().filter((t) => {
    // Only tokens placed on a scene: one being dragged out of the sidebar or previewed is a token document too, but
    // it was never saved and cannot be updated.
    if (!t.id || t.parent?.tokens?.get(t.id) !== t) return false;
    // An unlinked token that was given a look of its own keeps it.
    return t.actorLink || !t.delta?._source?.flags?.[MODULE_ID]?.[FLAG.look];
  });
}

/** A path's file name, whatever its folder or encoding. */
const fileName = (path) => decodeURIComponent(String(path).split('/').pop());

const queue = new Map();

/**
 * Make an actor's pictures and put them on the actor. Calls for the same actor run one after another.
 * @param {Actor} actor
 * @param {{force?: boolean}} [options]  `force`: draw again even when the pictures are up to date.
 * @returns {Promise<boolean>} Whether the actor now shows its look.
 */
export function bake(actor, options = {}) {
  const previous = queue.get(actor.uuid) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(() => bakeNow(actor, options));
  queue.set(actor.uuid, run);
  run.finally(() => { if (queue.get(actor.uuid) === run) queue.delete(actor.uuid); }).catch(() => {});
  return run;
}

async function bakeNow(actor, { force = false } = {}) {
  const look = getLook(actor);
  if (!look) return false;
  const library = getLibrary();
  const sizes = outputSettings();
  const hash = lookHash(library, look, sizes);
  if (!hash) {
    ui.notifications.warn(fmt('Warn.BaseGone', { name: actor.name }));
    return false;
  }
  const baked = actor.getFlag(MODULE_ID, FLAG.baked);
  const shown = baked?.hash === hash && actor.img === baked.portrait;
  if (shown && !force) return true;

  // A look that was made before (yesterday's outfit) is reused, as long as its files are still there.
  const folder = actorFolder(actor);
  let made = force ? null : actor.getFlag(MODULE_ID, FLAG.made)?.[hash] ?? null;
  if (made) {
    const names = new Set((await listFiles(folder)).files.map(fileName));
    if (!names.has(fileName(made.portrait)) || !names.has(fileName(made.token))) made = null;
  }
  if (!made) {
    // Drawing again on purpose reads the layer files afresh (one may have been re-exported under the same name), and
    // saves under a new name: a browser that has the old picture cached would go on showing it.
    const drawn = await renderLook(library, look, sizes, { fresh: force });
    if (drawn.missing.length) ui.notifications.warn(fmt('Warn.MissingLayers', { name: actor.name, files: drawn.missing.join(', ') }));
    const name = force ? `${hash}-${Date.now().toString(36)}` : hash;
    made = {
      portrait: await upload(await encode(drawn.portrait, 0.9), folder, `portrait-${name}`),
      token: await upload(await encode(drawn.token, 0.9), folder, `token-${name}`),
      focus: drawn.focus
    };
  }
  const { portrait, token } = made;

  // Remember the art the actor came with, once.
  const original = actor.getFlag(MODULE_ID, FLAG.original)
    ?? { img: actor.img ?? null, token: (actor.isToken ? actor.token.texture.src : actor.prototypeToken.texture.src) ?? null };
  const update = {
    img: portrait,
    [`flags.${MODULE_ID}.${FLAG.baked}`]: { hash, ...made },
    [`flags.${MODULE_ID}.${FLAG.made}.${hash}`]: made,
    [`flags.${MODULE_ID}.${FLAG.original}`]: original
  };
  if (!actor.isToken) update['prototypeToken.texture.src'] = token;
  await actor.update(update);
  for (const t of tokensOf(actor)) {
    if (t.texture.src !== token) await t.update({ 'texture.src': token });
  }
  return true;
}

/**
 * Give an actor a look and have its pictures made: here when this user can save files, else by the active GM.
 * @param {Actor} actor
 * @param {object} look  `{ base, wear, tokenMode, tokenFrame }`
 * @returns {Promise<'done'|'asked'|'waiting'>} Whether the pictures were made here, a GM was asked to, or no one who
 *   can is connected (they will be made when a GM logs in).
 */
export async function applyLook(actor, look) {
  if (!canDress(actor)) throw new Error(loc('Error.NotAllowed'));
  await actor.update({ [`flags.${MODULE_ID}.${FLAG.look}`]: { base: look.base, wear: [...look.wear], tokenMode: look.tokenMode ?? 'frame', tokenFrame: look.tokenFrame ?? null } });
  return requestBake(actor);
}

/** Have an actor's pictures brought up to date by whoever can. */
export async function requestBake(actor, { force = false } = {}) {
  if (canUpload()) {
    await bake(actor, { force });
    return 'done';
  }
  if (game.users.activeGM) {
    game.socket.emit(SOCKET, { type: 'bake', uuid: actor.uuid, force });
    return 'asked';
  }
  return 'waiting';
}

/** Take an actor's look off and give it back the art it had before. */
export async function removeLook(actor) {
  if (!canDress(actor)) throw new Error(loc('Error.NotAllowed'));
  const original = actor.getFlag(MODULE_ID, FLAG.original);
  const baked = actor.getFlag(MODULE_ID, FLAG.baked);
  const update = {};
  // Put back only what is still ours: art changed by hand since stays.
  if (original && baked && actor.img === baked.portrait && original.img) update.img = original.img;
  const tokens = tokensOf(actor);
  if (original?.token && baked && !actor.isToken && actor.prototypeToken.texture.src === baked.token) update['prototypeToken.texture.src'] = original.token;
  if (Object.keys(update).length) await actor.update(update);
  if (original?.token && baked) {
    for (const t of tokens) if (t.texture.src === baked.token) await t.update({ 'texture.src': original.token });
  }
  for (const key of [FLAG.look, FLAG.baked, FLAG.made, FLAG.original]) await actor.unsetFlag(MODULE_ID, key);
}

/** Every actor with a look: the world's actors, and unlinked tokens given a look of their own. */
export function dressedActors() {
  const actors = game.actors.filter((a) => getLook(a));
  for (const scene of game.scenes) {
    for (const t of scene.tokens) {
      if (!t.actorLink && t.delta?._source?.flags?.[MODULE_ID]?.[FLAG.look] && t.actor) actors.push(t.actor);
    }
  }
  return actors;
}

/** Whether an actor's pictures no longer match its look (a piece was moved, a setting changed). */
export function isStale(actor, library = getLibrary()) {
  const look = getLook(actor);
  if (!look) return false;
  const hash = lookHash(library, look, outputSettings());
  if (!hash) return false;
  const baked = actor.getFlag(MODULE_ID, FLAG.baked);
  return baked?.hash !== hash;
}

let sweeping = null;

/**
 * Bring every dressed actor's pictures up to date (the active GM's job: after logging in, and when the library or
 * the picture settings change).
 * @param {{force?: boolean}} [options]  `force`: draw every dressed actor again, reading the layer files afresh.
 * @returns {Promise<number>} How many actors were redrawn.
 */
export async function sweep({ force = false } = {}) {
  if (!game.users.activeGM?.isSelf) return 0;
  if (sweeping) return sweeping;
  sweeping = (async () => {
    let count = 0;
    const library = getLibrary();
    for (const actor of dressedActors()) {
      if (!force && !isStale(actor, library)) continue;
      try {
        if (await bake(actor, { force })) count++;
      } catch (err) {
        console.error(`${MODULE_ID} | could not update ${actor.name}`, err);
      }
    }
    return count;
  })();
  try {
    return await sweeping;
  } finally {
    sweeping = null;
  }
}

/** Listen for players asking for their pictures to be made. */
export function listen() {
  game.socket.on(SOCKET, async (message) => {
    if (message?.type !== 'bake' || !game.users.activeGM?.isSelf) return;
    const actor = await fromUuid(message.uuid);
    if (!actor || !getLook(actor)) return;
    try {
      await bake(actor, { force: Boolean(message.force) });
    } catch (err) {
      console.error(`${MODULE_ID} | could not update ${actor.name}`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    }
  });
}
