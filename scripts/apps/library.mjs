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
import { BundleError, exportLibrary, importBundle, previewImport, readBundle } from '../transfer.mjs';
import { EdgeEditor } from './edge-editor.mjs';
import { FitEditor } from './fit-editor.mjs';
import { Generator } from './generator.mjs';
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
      template: Library.#onTemplate,
      cleanEdge: Library.#onCleanEdge,
      addSlot: Library.#onAddSlot,
      deleteSlot: Library.#onDeleteSlot,
      redrawAll: Library.#onRedrawAll,
      exportLibrary: Library.#onExport,
      importLibrary: Library.#onImport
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
      hasAny: bases.length > 0 || pieces.length > 0,
      dressed: dressedActors().length
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    for (const input of this.element.querySelectorAll('[data-edit]')) {
      input.addEventListener('change', () => this.#onEdit(input));
    }
    this.element.querySelector('[data-bundle]')?.addEventListener('change', (event) => {
      const file = event.currentTarget.files?.[0];
      // So the same file can be chosen again.
      event.currentTarget.value = '';
      if (file) this.#importFile(file);
    });
    this.#showTransfer();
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
      const known = new Set(Object.values(library.pieces).flatMap((p) => [p.src, p.original, p.behind]).filter(Boolean));
      for (const file of sized) {
        if (!file || known.has(file.src)) continue;
        const name = nameFromFile(file.src) || loc('Piece');
        const id = uniqueId(name, library.pieces, 'piece');
        library.pieces[id] = { id, name, slot: slotId, src: file.src, original: null, behind: backs.get(baseName(file.src).toLowerCase()) ?? null, sent: false, width: file.width, height: file.height, origin: null, fits: {} };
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

  /* ---- moving the library ----------------------------------------------------------------------------------------- */

  /** What the export or import in hand is doing, for the status line; null when neither is. */
  #transfer = null;

  /** Show the state of an export or import: its buttons off while it runs, and how far it has got. */
  #showTransfer(text) {
    if (text !== undefined) this.#transfer = text;
    const el = this.element;
    if (!el) return;
    const busy = this.#transfer !== null;
    for (const name of ['exportLibrary', 'importLibrary']) {
      const button = el.querySelector(`[data-action="${name}"]`);
      if (button) button.disabled = busy || (name === 'exportLibrary' && button.hasAttribute('data-empty'));
    }
    const status = el.querySelector('[data-transfer-status]');
    if (status) {
      status.hidden = !busy;
      // The spinner is there only while something runs: a spinner in the window is how a script tells that it is busy.
      for (const name of ['fa-spinner', 'fa-spin']) status.querySelector('i').classList.toggle(name, busy);
      status.querySelector('span').textContent = this.#transfer ?? '';
    }
  }

  /** Save the whole library, pictures and all, as one file on this computer. */
  static async #onExport() {
    if (this.#transfer !== null) return;
    this.#showTransfer(loc('Transfer.Packing'));
    try {
      const { blob, name, missing } = await exportLibrary({ onProgress: (done, of) => this.#showTransfer(fmt('Transfer.PackingN', { done, of })) });
      foundry.utils.saveDataToFile(blob, 'application/zip', name);
      if (missing.length) ui.notifications.warn(fmt('Transfer.Missing', { count: missing.length, files: missing.join(', ') }), { permanent: true });
      else ui.notifications.info(fmt('Transfer.Exported', { name }));
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    } finally {
      this.#showTransfer(null);
    }
  }

  /** Choose a library file to bring in. */
  static #onImport() {
    if (this.#transfer !== null) return;
    this.element.querySelector('[data-bundle]')?.click();
  }

  /** A library file was chosen: say what it holds, ask what to do with what is here already, and bring it in. */
  async #importFile(file) {
    if (this.#transfer !== null) return;
    this.#showTransfer(loc('Transfer.Reading'));
    try {
      const bundle = await readBundle(file);
      const plan = previewImport(bundle, { replace: true });
      const total = (counts) => counts.bases + counts.pieces;
      const here = total(plan.replaced);
      const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const content = `<p>${fmt('Transfer.Holds', { file: esc(file.name), bases: Object.keys(bundle.library.bases).length, pieces: Object.keys(bundle.library.pieces).length })}</p>`
        + `<p>${fmt('Transfer.New', { count: total(plan.added) })}</p>`
        + (here ? `<p>${fmt('Transfer.Here', { count: here })}</p>`
          + `<label class="dr-check"><input type="radio" name="replace" value="" checked> ${loc('Transfer.Keep')}</label>`
          + `<label class="dr-check"><input type="radio" name="replace" value="1"> ${loc('Transfer.Replace')}</label>` : '');
      const choice = await DialogV2.wait({
        window: { title: loc('Transfer.Import'), icon: 'fa-solid fa-file-import' },
        classes: ['dr-transfer'],
        content,
        buttons: [
          { action: 'import', label: loc('Transfer.Import'), icon: 'fa-solid fa-file-import', default: true, callback: (event, button) => ({ replace: button.form?.elements.replace?.value === '1' }) },
          { action: 'cancel', label: loc('Transfer.Cancel'), icon: 'fa-solid fa-xmark', callback: () => null }
        ],
        rejectClose: false
      });
      if (!choice) return;
      const result = await importBundle(bundle, { replace: choice.replace, onProgress: (done, of) => this.#showTransfer(fmt('Transfer.SavingN', { done, of })) });
      ui.notifications.info(fmt('Transfer.Imported', { added: total(result.added), replaced: total(result.replaced), kept: total(result.kept) }));
      if (result.dropped.length) ui.notifications.warn(fmt('Transfer.Dropped', { names: result.dropped.join(', ') }), { permanent: true });
    } catch (err) {
      // The wrong file is the user's to hear about, not a fault.
      if (!(err instanceof BundleError)) console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    } finally {
      this.#showTransfer(null);
    }
  }

  /* ---- pieces ----------------------------------------------------------------------------------------------------- */

  static #onFitPiece(event, target) {
    FitEditor.open({ pieces: [target.closest('[data-piece]').dataset.piece] });
  }

  static #onErasePiece(event, target) {
    FitEditor.open({ pieces: [target.closest('[data-piece]').dataset.piece], erase: true });
  }

  /** What to give an image generator to have it draw a new piece on this base. */
  static #onTemplate(event, target) {
    Generator.open({ base: target.closest('[data-base]').dataset.base });
  }

  static #onCleanEdge(event, target) {
    EdgeEditor.open({ base: target.closest('[data-base]').dataset.base });
  }

  static #onFitAll() {
    FitEditor.open({ pieces: Library.unplaced().map((p) => p.id) });
  }

  static #onPickBehind(event, target) {
    const id = target.closest('[data-piece]').dataset.piece;
    Library.#pick('image', (path) => updateLibrary((library) => {
      if (library.pieces[id]) Object.assign(library.pieces[id], { behind: path, sent: false });
    }));
  }

  static async #onClearBehind(event, target) {
    const id = target.closest('[data-piece]').dataset.piece;
    await updateLibrary((library) => {
      if (library.pieces[id]) Object.assign(library.pieces[id], { behind: null, sent: false });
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
