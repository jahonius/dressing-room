/**
 * The library window (GM): the world's base figures, the pieces that go on them, and the slots pieces belong to.
 *
 * Layers can be added three ways: a file or a folder of files used where they are (layers drawn on a base's canvas
 * need nothing more), or cut from a sheet with the import window.
 */
import { dressedActors, sweep } from '../bake.mjs';
import { MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { sameCanvas } from '../core/fit.mjs';
import { isFitted, slugify, uniqueId } from '../core/library.mjs';
import { IMAGE_FILE, baseName, listFiles, loadImage, nameFromFile } from '../images.mjs';
import { getLibrary, updateLibrary } from '../store.mjs';
import { FitEditor } from './fit-editor.mjs';
import { Importer } from './importer.mjs';

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/** A file named like this is the behind-the-body half of the piece with the rest of the name. */
const BEHIND = /[-_. ](behind|back)$/i;

export class Library extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  static open() {
    if (!game.user.isGM) {
      ui.notifications.warn(loc('Error.GMOnly'));
      return null;
    }
    this.#instance ??= new this();
    return this.#instance.render({ force: true });
  }

  /** Redraw the window if it is open (the library changed). */
  static refresh() {
    if (this.#instance?.rendered) this.#instance.render();
  }

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-library`,
    classes: [MODULE_ID, 'dr-library-app'],
    window: { title: 'DRESSINGROOM.Library.Title', icon: 'fa-solid fa-book-open', resizable: true },
    position: { width: 900, height: 780 },
    actions: {
      importSheet: Library.#onImportSheet,
      addBase: Library.#onAddBase,
      addFile: Library.#onAddFile,
      addFolder: Library.#onAddFolder,
      fitPiece: Library.#onFitPiece,
      erasePiece: Library.#onErasePiece,
      fitAll: Library.#onFitAll,
      pickBehind: Library.#onPickBehind,
      clearBehind: Library.#onClearBehind,
      deletePiece: Library.#onDeletePiece,
      deleteBase: Library.#onDeleteBase,
      addSlot: Library.#onAddSlot,
      deleteSlot: Library.#onDeleteSlot,
      redrawAll: Library.#onRedrawAll
    }
  };

  static PARTS = { body: { template: `${TEMPLATES}/library.hbs` } };

  _onClose(options) {
    if (Library.#instance === this) Library.#instance = null;
    super._onClose(options);
  }

  /** The pieces that still need placing on some base. */
  static unplaced(library = getLibrary()) {
    const bases = Object.values(library.bases);
    return Object.values(library.pieces).filter((p) => bases.some((b) => !isFitted(p, b)));
  }

  async _prepareContext() {
    const library = getLibrary();
    const bases = Object.values(library.bases);
    const pieces = Object.values(library.pieces).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return {
      bases,
      slots: library.slots.map((slot) => {
        const mine = pieces.filter((p) => p.slot === slot.id);
        return {
          ...slot,
          count: mine.length,
          pieces: mine.map((p) => ({
            ...p,
            unplaced: bases.filter((b) => !isFitted(p, b)).map((b) => b.name).join(', '),
            aligned: bases.length > 0 && bases.every((b) => sameCanvas(p, b)),
            size: p.width ? `${p.width}×${p.height}` : ''
          }))
        };
      }),
      slotChoices: library.slots,
      unplaced: bases.length ? Library.unplaced(library).length : 0,
      hasBase: bases.length > 0,
      hasPieces: pieces.length > 0,
      dressed: dressedActors().length
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    for (const input of this.element.querySelectorAll('[data-edit]')) {
      input.addEventListener('change', () => this.#onEdit(input));
    }
  }

  /** A name, slot, order or "several at once" was changed. */
  async #onEdit(input) {
    const field = input.dataset.edit;
    const value = input.type === 'checkbox' ? input.checked : input.value;
    const baseId = input.closest('[data-base]')?.dataset.base;
    const pieceId = input.closest('[data-piece]')?.dataset.piece;
    const slotId = input.closest('[data-slot-row]')?.dataset.slotRow;
    await updateLibrary((library) => {
      if (baseId && library.bases[baseId] && field === 'name') library.bases[baseId].name = String(value).trim() || library.bases[baseId].name;
      if (pieceId && library.pieces[pieceId]) {
        if (field === 'name') library.pieces[pieceId].name = String(value).trim() || library.pieces[pieceId].name;
        if (field === 'slot') library.pieces[pieceId].slot = value;
      }
      const slot = library.slots.find((s) => s.id === slotId);
      if (slot) {
        if (field === 'name') slot.name = String(value).trim() || slot.name;
        if (field === 'z' && Number.isFinite(Number(value))) slot.z = Number(value);
        if (field === 'multiple') slot.multiple = Boolean(value);
      }
    });
  }

  /* ---- adding ----------------------------------------------------------------------------------------------------- */

  static #onImportSheet() {
    Importer.open({ as: 'sheet' });
  }

  static #onAddBase() {
    Importer.open({ as: 'base' });
  }

  static #pick(type, callback) {
    const FilePicker = foundry.applications.apps.FilePicker.implementation;
    new FilePicker({ type, callback }).render({ force: true });
  }

  /** Add one image file as a piece, used where it is. */
  static #onAddFile(event, target) {
    const slot = target.closest('[data-slot]').dataset.slot;
    Library.#pick('image', async (path) => {
      const added = await Library.addFiles([path], slot);
      Library.#placeNew(added);
    });
  }

  /** Add every image in a folder as pieces, used where they are. */
  static #onAddFolder(event, target) {
    const slot = target.closest('[data-slot]').dataset.slot;
    Library.#pick('folder', async (path) => {
      const added = await Library.addFolder(path, slot);
      if (!added.length) ui.notifications.warn(loc('Library.FolderEmpty'));
      Library.#placeNew(added);
    });
  }

  /** Pieces that weren't drawn on a base's canvas go straight to the fitting window. */
  static #placeNew(ids) {
    const library = getLibrary();
    const bases = Object.values(library.bases);
    const loose = ids.filter((id) => library.pieces[id] && bases.some((b) => !isFitted(library.pieces[id], b)));
    if (loose.length && bases.length) FitEditor.open({ pieces: loose });
  }

  /**
   * Add image files to the library as pieces of a slot, used where they are. A file named like another with
   * `-behind` (or `-back`) on the end becomes that piece's behind-the-body image.
   * @param {string[]} paths
   * @param {string} slotId
   * @returns {Promise<string[]>} The new pieces' ids.
   */
  static async addFiles(paths, slotId) {
    const images = paths.filter((p) => IMAGE_FILE.test(p));
    const fronts = images.filter((p) => !BEHIND.test(baseName(p)));
    const backs = new Map(images.filter((p) => BEHIND.test(baseName(p))).map((p) => [baseName(p).replace(BEHIND, '').toLowerCase(), p]));
    const sized = await Promise.all(fronts.map(async (src) => {
      try {
        const img = await loadImage(src);
        return { src, width: img.naturalWidth, height: img.naturalHeight };
      } catch {
        return null;
      }
    }));
    const added = [];
    await updateLibrary((library) => {
      // A piece's file is the one it was added from, even after parts of its picture were erased.
      const known = new Set(Object.values(library.pieces).flatMap((p) => [p.src, p.original]).filter(Boolean));
      for (const file of sized) {
        if (!file || known.has(file.src)) continue;
        const name = nameFromFile(file.src) || loc('Piece');
        const id = uniqueId(name, library.pieces, 'piece');
        library.pieces[id] = { id, name, slot: slotId, src: file.src, original: null, behind: backs.get(baseName(file.src).toLowerCase()) ?? null, width: file.width, height: file.height, origin: null, fits: {} };
        added.push(id);
      }
    });
    if (added.length) ui.notifications.info(fmt('Import.DonePieces', { n: added.length }));
    return added;
  }

  /**
   * Add a folder of layer files. Its own images go to `slotId`; the images of a sub-folder named after a slot go to
   * that slot (`hair/`, `clothing/` …).
   * @returns {Promise<string[]>} The new pieces' ids.
   */
  static async addFolder(path, slotId) {
    const library = getLibrary();
    const { files, dirs } = await listFiles(path);
    const added = await Library.addFiles(files, slotId);
    for (const dir of dirs) {
      const name = slugify(decodeURIComponent(dir.split('/').filter(Boolean).pop() ?? ''));
      const slot = library.slots.find((s) => s.id === name || slugify(s.name) === name);
      if (!slot) continue;
      added.push(...await Library.addFiles((await listFiles(dir)).files, slot.id));
    }
    return added;
  }

  /* ---- characters ------------------------------------------------------------------------------------------------- */

  /**
   * Draw every dressed character again from the files as they are now. Changes made in the library are picked up by
   * themselves; this is for an image file replaced under its old name, which nothing in the library records.
   */
  static async #onRedrawAll(event, target) {
    target.disabled = true;
    try {
      const count = await sweep({ force: true });
      ui.notifications.info(fmt('Library.Redrawn', { count }));
    } finally {
      target.disabled = false;
    }
  }

  /* ---- pieces ----------------------------------------------------------------------------------------------------- */

  static #onFitPiece(event, target) {
    FitEditor.open({ pieces: [target.closest('[data-piece]').dataset.piece] });
  }

  static #onErasePiece(event, target) {
    FitEditor.open({ pieces: [target.closest('[data-piece]').dataset.piece], erase: true });
  }

  static #onFitAll() {
    FitEditor.open({ pieces: Library.unplaced().map((p) => p.id) });
  }

  static #onPickBehind(event, target) {
    const id = target.closest('[data-piece]').dataset.piece;
    Library.#pick('image', (path) => updateLibrary((library) => {
      if (library.pieces[id]) library.pieces[id].behind = path;
    }));
  }

  static async #onClearBehind(event, target) {
    const id = target.closest('[data-piece]').dataset.piece;
    await updateLibrary((library) => {
      if (library.pieces[id]) library.pieces[id].behind = null;
    });
  }

  static async #confirm(title, text) {
    return DialogV2.confirm({ window: { title, icon: 'fa-solid fa-trash' }, content: `<p>${text}</p>`, rejectClose: false });
  }

  static async #onDeletePiece(event, target) {
    const id = target.closest('[data-piece]').dataset.piece;
    const piece = getLibrary().pieces[id];
    if (!piece || !await Library.#confirm(loc('Library.DeletePiece'), fmt('Library.DeletePieceAsk', { name: foundry.utils.escapeHTML(piece.name) }))) return;
    await updateLibrary((library) => { delete library.pieces[id]; });
  }

  static async #onDeleteBase(event, target) {
    const id = target.closest('[data-base]').dataset.base;
    const base = getLibrary().bases[id];
    if (!base || !await Library.#confirm(loc('Library.DeleteBase'), fmt('Library.DeleteBaseAsk', { name: foundry.utils.escapeHTML(base.name) }))) return;
    await updateLibrary((library) => {
      delete library.bases[id];
      for (const piece of Object.values(library.pieces)) delete piece.fits[id];
    });
  }

  /* ---- slots ------------------------------------------------------------------------------------------------------ */

  static async #onAddSlot() {
    await updateLibrary((library) => {
      const name = loc('Slot.New');
      const top = Math.max(0, ...library.slots.map((s) => s.z));
      library.slots.push({ id: uniqueId(name, new Set(library.slots.map((s) => s.id)), 'slot'), name, z: top + 10, multiple: false });
    });
  }

  static async #onDeleteSlot(event, target) {
    const id = target.closest('[data-slot-row]').dataset.slotRow;
    const library = getLibrary();
    if (library.slots.length < 2 || Object.values(library.pieces).some((p) => p.slot === id)) return;
    await updateLibrary((lib) => { lib.slots = lib.slots.filter((s) => s.id !== id); });
  }
}
