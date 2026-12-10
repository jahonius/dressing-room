/**
 * Dressing Room: layered character appearances for Foundry VTT.
 *
 * A character's look is a base figure plus the pieces it wears (hair, clothing, accessories), each an image layer.
 * The look is drawn into two ordinary picture files, the portrait and the token, and those are set on the actor: so
 * the character sheet, the token, and any module that shows character art all show it, with no knowledge of layers.
 *
 * This file is start-up: settings, hooks and the API. The work is in bake.mjs (making the pictures), compose.mjs
 * (drawing), core/ (the image processing and data, free of Foundry and the DOM) and apps/ (the windows).
 */
import { FLAG, MODULE_ID, SETTING, loc } from './constants.mjs';
import * as bundle from './core/bundle.mjs';
import * as edge from './core/edge.mjs';
import * as finish from './core/finish.mjs';
import * as fit from './core/fit.mjs';
import * as geminiCore from './core/gemini.mjs';
import * as libraryCore from './core/library.mjs';
import * as matte from './core/matte.mjs';
import * as paint from './core/paint.mjs';
import * as segment from './core/segment.mjs';
import * as template from './core/template.mjs';
import * as zip from './core/zip.mjs';
import { applyLook, bake, dressedActors, isStale, listen, removeLook, requestBake, sweep } from './bake.mjs';
import { canDress, getLibrary, getLook, getOutfits, libraryChanged, updateLibrary } from './store.mjs';
import { focusSheetPortrait } from './sheet-focus.mjs';
import { exportLibrary, importBundle, readBundle } from './transfer.mjs';
import { DressingRoom } from './apps/dressing-room.mjs';
import { EdgeEditor } from './apps/edge-editor.mjs';
import { FitEditor } from './apps/fit-editor.mjs';
import { Generator } from './apps/generator.mjs';
import { Importer } from './apps/importer.mjs';
import { Library } from './apps/library.mjs';

/** The settings menu's button: it opens the one library window rather than a window of its own. */
class LibraryMenu extends foundry.applications.api.ApplicationV2 {
  async render() {
    Library.open();
    return this;
  }
}

/** Bring the pictures up to date a moment after the last change (a run of edits is one sweep). */
const sweepSoon = foundry.utils.debounce(() => sweep().catch((err) => console.error(`${MODULE_ID} |`, err)), 1500);

Hooks.once('init', () => {
  game.settings.register(MODULE_ID, SETTING.library, {
    scope: 'world',
    config: false,
    type: Object,
    default: {},
    onChange: () => {
      libraryChanged();
      Library.refresh();
      DressingRoom.refreshAll();
      sweepSoon();
    }
  });
  game.settings.registerMenu(MODULE_ID, 'libraryMenu', {
    name: 'DRESSINGROOM.Library.Title',
    label: 'DRESSINGROOM.Library.Open',
    hint: 'DRESSINGROOM.Setting.LibraryHint',
    icon: 'fa-solid fa-book-open',
    type: LibraryMenu,
    restricted: true
  });
  const size = (key, fallback, min, max) => game.settings.register(MODULE_ID, key, {
    name: `DRESSINGROOM.Setting.${key}`,
    hint: `DRESSINGROOM.Setting.${key}Hint`,
    scope: 'world',
    config: true,
    type: new foundry.data.fields.NumberField({ required: true, integer: true, min, max, step: 64, initial: fallback }),
    default: fallback,
    onChange: () => sweepSoon()
  });
  size(SETTING.portraitSize, 1600, 256, 4096);
  size(SETTING.tokenSize, 512, 128, 2048);
  game.settings.register(MODULE_ID, SETTING.importSize, {
    name: 'DRESSINGROOM.Setting.importSize',
    hint: 'DRESSINGROOM.Setting.importSizeHint',
    scope: 'world',
    config: true,
    type: new foundry.data.fields.NumberField({ required: true, integer: true, min: 512, max: 8192, step: 128, initial: 4096 }),
    default: 4096
  });
  game.settings.register(MODULE_ID, SETTING.playersChange, {
    name: 'DRESSINGROOM.Setting.playersChange',
    hint: 'DRESSINGROOM.Setting.playersChangeHint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true
  });
  game.settings.register(MODULE_ID, SETTING.sheetFocus, {
    name: 'DRESSINGROOM.Setting.sheetFocus',
    hint: 'DRESSINGROOM.Setting.sheetFocusHint',
    scope: 'client',
    config: true,
    type: Boolean,
    default: true
  });
  // Drawing with Google's Gemini API (scripts/gemini.mjs). The key stays in the Gamemaster's browser: a world setting
  // can be read by every player.
  game.settings.register(MODULE_ID, SETTING.geminiKey, { scope: 'client', config: false, type: String, default: '' });
  game.settings.register(MODULE_ID, SETTING.geminiSize, { scope: 'client', config: false, type: String, default: '2K' });
  game.settings.register(MODULE_ID, SETTING.geminiModel, {
    name: 'DRESSINGROOM.Setting.geminiModel',
    hint: 'DRESSINGROOM.Setting.geminiModelHint',
    scope: 'world',
    config: true,
    type: String,
    default: geminiCore.DEFAULT_MODEL
  });

  game.modules.get(MODULE_ID).api = api;
});

Hooks.once('ready', () => {
  listen();
  // Looks changed while no GM was connected (or pieces moved since) are drawn now.
  if (game.users.activeGM?.isSelf) setTimeout(() => sweepSoon(), 2000);
});

/* ---- ways in -------------------------------------------------------------------------------------------------------- */

// The sheet's header menu.
Hooks.on('getHeaderControlsActorSheetV2', (app, controls) => {
  const actor = app.document;
  if (!canDress(actor)) return;
  controls.push({ icon: 'fa-solid fa-shirt', label: 'DRESSINGROOM.Open', action: 'dressingRoom', onClick: () => DressingRoom.open(actor) });
});

// Sheets of the older application generation.
Hooks.on('getActorSheetHeaderButtons', (app, buttons) => {
  const actor = app.actor ?? app.document;
  if (!canDress(actor)) return;
  buttons.unshift({ label: loc('Open'), class: 'dressing-room', icon: 'fa-solid fa-shirt', onclick: () => DressingRoom.open(actor) });
});

// The Actors sidebar: a character's right-click menu, and the library for the GM.
Hooks.on('getActorContextOptions', (app, options) => {
  const actorOf = (li) => game.actors.get(li.closest('[data-entry-id]')?.dataset.entryId);
  options.push({
    label: 'DRESSINGROOM.Open',
    icon: 'fa-solid fa-shirt',
    visible: (li) => canDress(actorOf(li)),
    onClick: (event, li) => DressingRoom.open(actorOf(li))
  });
});

Hooks.on('renderActorDirectory', (app, element) => {
  if (!game.user.isGM) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const actions = root?.querySelector('.directory-header .header-actions');
  if (!actions || actions.querySelector('.dressing-room-library')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dressing-room-library';
  button.innerHTML = `<i class="fa-solid fa-shirt" inert></i><span>${foundry.utils.escapeHTML(loc('Library.Short'))}</span>`;
  button.addEventListener('click', () => Library.open());
  actions.append(button);
});

// An open dressing room follows its actor (a GM's client finishing a player's pictures, an outfit saved elsewhere).
Hooks.on('updateActor', (actor, changes) => {
  if (changes.flags?.[MODULE_ID] || 'img' in changes) DressingRoom.refreshFor(actor);
  // The library counts the dressed characters.
  if (game.user.isGM && changes.flags?.[MODULE_ID] && 'look' in changes.flags[MODULE_ID]) Library.refresh();
});

// Sheets that crop the portrait: show the face.
Hooks.on('renderActorSheetV2', focusSheetPortrait);
Hooks.on('renderActorSheet', focusSheetPortrait);

/* ---- the API: game.modules.get('dressing-room').api ------------------------------------------------------------------ */

/** The actor a macro means: an Actor, a Token or TokenDocument, or an id or name. */
function resolveActor(ref) {
  if (!ref) return null;
  if (ref.documentName === 'Actor') return ref;
  if (ref.actor) return ref.actor;
  if (ref.document?.actor) return ref.document.actor;
  return game.actors.get(ref) ?? game.actors.getName(ref) ?? null;
}

const api = {
  /** Open a character's dressing room. */
  open: (actor) => DressingRoom.open(resolveActor(actor)),
  /** Open the library (GM). */
  library: () => Library.open(),
  /**
   * Open the import window (GM): `{ as: 'sheet'|'piece'|'base'|'added', slot, src }`. `file` (a File) in place of `src`
   * takes an image from this computer; for `as: 'added'` (a picture an image generator made from a base's template),
   * `base` names the base.
   */
  import: (options) => Importer.open(options),
  /** Open the template window (GM), which makes what an image generator needs to draw on a base: `{ base, slot }`. */
  generator: (options) => Generator.open(options),
  /** Open the fitting window (GM): `{ pieces: [ids], base, erase }`; `erase: true` opens it with the eraser out. */
  fit: (options) => FitEditor.open(options),
  /** Open the edge window (GM), which cleans the halo from round a base figure: `{ base }`. */
  edge: (options) => EdgeEditor.open(options),

  /** The library: `{ slots, bases, pieces }`. */
  getLibrary,
  /** Change the library (GM): `updateLibrary(lib => { … })`. */
  updateLibrary,
  /** The whole library and its pictures as one file, to take to another world: `{ blob, name, missing }`. */
  exportLibrary,
  /**
   * Bring such a file (a File or Blob) into this world's library (GM). `{ replace: true }` takes the file's bases and
   * pieces where the library has ones of the same id; otherwise those are kept. Returns counts of what was added,
   * replaced and kept.
   */
  importLibrary: async (file, options) => importBundle(await readBundle(file), options),
  /** A character's look (`{ base, wear, tokenMode, tokenFrame }`) or null, and its saved outfits. */
  getLook: (actor) => getLook(resolveActor(actor)),
  getOutfits: (actor) => getOutfits(resolveActor(actor)),

  /**
   * Give a character a look and update its portrait and token.
   * @param {Actor|Token|string} actor
   * @param {{base?: string, wear?: string[], tokenMode?: 'frame'|'figure', tokenFrame?: object|null}} look
   *   What to change; the rest of the character's current look is kept.
   */
  async setLook(actor, look = {}) {
    const target = resolveActor(actor);
    const library = getLibrary();
    const current = getLook(target) ?? { base: Object.keys(library.bases)[0], wear: [], tokenMode: 'frame', tokenFrame: null };
    const next = { ...current, ...look };
    if (!library.bases[next.base]) throw new Error(loc('Error.NoBase'));
    next.wear = libraryCore.tidyWear(library, next.wear);
    return applyLook(target, next);
  },

  /** Put a piece on (`on: true`), take it off (`false`), or swap (omitted). The piece is an id or a name. */
  async wear(actor, piece, on) {
    const target = resolveActor(actor);
    const library = getLibrary();
    const id = library.pieces[piece] ? piece : Object.values(library.pieces).find((p) => p.name.toLowerCase() === String(piece).toLowerCase())?.id;
    if (!id) throw new Error(`${loc('Error.NoPiece')}: ${piece}`);
    const wear = getLook(target)?.wear ?? [];
    const has = wear.includes(id);
    if (on === has) return 'done';
    return api.setLook(target, { wear: libraryCore.toggleWear(library, wear, id) });
  },

  /** Put on one of a character's saved outfits, by name or id. */
  async wearOutfit(actor, outfit) {
    const target = resolveActor(actor);
    const found = getOutfits(target).find((o) => o.id === outfit || o.name.toLowerCase() === String(outfit).toLowerCase());
    if (!found) throw new Error(`${loc('Error.NoOutfit')}: ${outfit}`);
    const library = getLibrary();
    return api.setLook(target, { wear: found.wear, ...(found.base && library.bases[found.base] ? { base: found.base } : {}) });
  },

  /** Take a character's look off and give back the art it had before. */
  removeLook: (actor) => removeLook(resolveActor(actor)),
  /** Draw a character's pictures again: `{ force: true }` even when they are up to date. */
  refresh: (actor, options) => requestBake(resolveActor(actor), options),
  /** Bring every dressed character's pictures up to date (the active GM); `{ force: true }` draws them all again. */
  sweep,
  bake,
  dressedActors,
  isStale,
  canDress,

  /** The image processing and data functions, for scripts. */
  core: { bundle, edge, finish, fit, gemini: geminiCore, library: libraryCore, matte, paint, segment, template, zip },
  FLAG,
  MODULE_ID
};
