/**
 * The import window (GM): bring an image into the library as
 *
 *  - **pieces cut from a sheet**: several drawings on one image (four hair styles, four outfits) are found, cut out
 *    and saved one file each, captions left behind;
 *  - **one piece, as drawn**: a layer drawn on a base's canvas, kept whole;
 *  - **a base figure**, kept whole.
 *
 * Any of them can have a flat background removed first (a scan on paper, a grey backdrop).
 */
import { MODULE_ID, SETTING, TEMPLATES, fmt, loc } from '../constants.mjs';
import { defaultTokenFrame } from '../core/fit.mjs';
import { hashString, slugify, uniqueId } from '../core/library.mjs';
import { alphaBounds, hasTransparency, removeBackground } from '../core/matte.mjs';
import { analyseSheet, clearDust, cutGroup, groupRect, mergeGroups, readingOrder, regroup, splitGroup } from '../core/segment.mjs';
import { baseName, canvasOf, encode, loadImage, nameFromFile, newCanvas, readPixels, upload } from '../images.mjs';
import { getLibrary, storageRoot, updateLibrary } from '../store.mjs';
import { FitEditor } from './fit-editor.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** The share of the image an enclosed patch of background must cover to be cleared as a pocket. */
const POCKET = 0.0002;

export class Importer extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open the import window.
   * @param {{as?: 'sheet'|'piece'|'base', slot?: string, src?: string}} [options]
   */
  static open(options = {}) {
    if (!game.user.isGM) return null;
    // One import window: opening it again starts it afresh.
    this.#instance ??= new this();
    this.#instance.start(options);
    this.#instance.render({ force: true });
    if (options.src) this.#instance.load(options.src);
    return this.#instance;
  }

  constructor(options = {}) {
    super(options);
    this.start({});
  }

  /** Begin with nothing loaded. */
  start(start = {}) {
    // A load still under way belongs to the window's last use.
    this.#loads++;
    const library = getLibrary();
    this.as = ['sheet', 'piece', 'base'].includes(start.as) ? start.as : 'sheet';
    this.slot = library.slots.some((s) => s.id === start.slot) ? start.slot : library.slots.find((s) => s.z > 0)?.id ?? library.slots[0].id;
    this.src = null;
    this.name = '';
    this.background = { remove: false, tolerance: 24, pockets: true, seeds: [] };
    this.gap = 3;
    this.captions = true;
    /** The image as loaded, and after the background was removed: ImageData. */
    this.original = null;
    this.working = null;
    this.workCanvas = null;
    /** The working image reduced for the window. */
    this.preview = null;
    this.analysis = null;
    /** The pieces found on a sheet: `{ group, name, slot, include }`. */
    this.items = [];
    this.selected = new Set();
    this.seeding = false;
    this.busy = false;
  }

  /** Bumped by every load, so a slow one that was overtaken doesn't overwrite its successor. */
  #loads = 0;

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-import`,
    classes: [MODULE_ID, 'dr-import'],
    window: { title: 'DRESSINGROOM.Import.Title', icon: 'fa-solid fa-scissors', resizable: true },
    position: { width: 1100, height: 800 },
    actions: {
      choose: Importer.#onChoose,
      select: Importer.#onSelect,
      merge: Importer.#onMerge,
      split: Importer.#onSplit,
      seed: Importer.#onSeed,
      undoSeed: Importer.#onUndoSeed,
      import: Importer.#onImport
    }
  };

  static PARTS = { body: { template: `${TEMPLATES}/importer.hbs` } };

  _onClose(options) {
    if (Importer.#instance === this) Importer.#instance = null;
    super._onClose(options);
  }

  /* ---- the image -------------------------------------------------------------------------------------------------- */

  /** Load an image and work out what is on it. */
  async load(src) {
    const turn = ++this.#loads;
    this.busy = true;
    // Renders queue up: this one follows the window's opening, and does nothing if the window was closed.
    await this.render();
    try {
      const img = await loadImage(src);
      if (turn !== this.#loads) return;
      const { data } = readPixels(img, Number(game.settings.get(MODULE_ID, SETTING.importSize)) || 4096);
      this.src = src;
      this.name = nameFromFile(src);
      this.original = data;
      // An image with no transparency has a background to take out.
      this.background = { remove: !hasTransparency(data.data, data.width, data.height), tolerance: 24, pockets: true, seeds: [] };
      this.items = [];
      this.selected.clear();
      this.#process();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    } finally {
      if (turn === this.#loads) {
        this.busy = false;
        this.render();
      }
    }
  }

  /** Remove the background (when asked) and analyse the result. */
  #process() {
    const { width, height } = this.original;
    const pixels = new Uint8ClampedArray(this.original.data);
    if (this.background.remove) {
      removeBackground(pixels, width, height, { tolerance: this.background.tolerance, pockets: this.background.pockets ? POCKET : 0, seeds: this.background.seeds });
    }
    this.working = new ImageData(pixels, width, height);
    this.analysis = analyseSheet(pixels, width, height, { gap: this.gap / 100, captions: this.captions });
    // Kept whole: the dust goes now, so the preview shows what will be saved.
    if (this.as !== 'sheet' && this.background.remove) clearDust(pixels, this.analysis);
    this.workCanvas = canvasOf(this.working);
    // The preview is scaled down once here, not with every redraw of the window.
    const scale = Math.min(1, 1600 / Math.max(width, height));
    this.preview = newCanvas(width * scale, height * scale);
    const ctx = this.preview.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.workCanvas, 0, 0, this.preview.width, this.preview.height);
    this.#itemise();
  }

  /** The list of pieces from the analysis' groups; names typed so far are kept by position. */
  #itemise(groups = this.analysis.groups) {
    const before = this.items;
    this.items = groups.map((group, i) => ({
      group,
      name: before[i]?.name ?? `${this.name} ${i + 1}`,
      slot: before[i]?.slot ?? this.slot,
      include: before[i]?.include ?? true
    }));
    this.selected.clear();
  }

  /* ---- drawing ---------------------------------------------------------------------------------------------------- */

  async _prepareContext() {
    const library = getLibrary();
    const loaded = Boolean(this.working);
    const isSheet = this.as === 'sheet';
    const count = this.items.filter((i) => i.include).length;
    const context = {
      loaded,
      busy: this.busy,
      file: this.src ? baseName(this.src) : '',
      as: this.as,
      asChoices: { sheet: loc('Import.As.sheet'), piece: loc('Import.As.piece'), base: loc('Import.As.base') },
      asHint: loc(`Import.Hint.${this.as}`),
      isSheet,
      isPiece: this.as === 'piece',
      name: this.name,
      slot: this.slot,
      slots: library.slots,
      background: this.background,
      seeds: this.background.seeds.length,
      seeding: this.seeding && this.background.remove,
      gap: this.gap,
      captions: this.captions,
      canMerge: this.selected.size > 1,
      canSplit: [...this.selected].some((i) => this.items[i]?.group.components.length > 1),
      canImport: loaded && !this.busy && (isSheet ? count > 0 : Boolean(this.name.trim())),
      importLabel: isSheet ? fmt('Import.DoPieces', { n: count }) : loc(this.as === 'base' ? 'Import.DoBase' : 'Import.DoPiece')
    };
    if (!loaded) return context;
    const { width, height } = this.working;
    context.width = width;
    context.height = height;
    context.captionCount = this.analysis.captions.size;
    context.items = isSheet ? this.items.map((item, index) => {
      const r = groupRect(this.analysis, item.group);
      const pct = (v, of) => `${Math.round((v / of) * 1e5) / 1e3}%`;
      return {
        ...item,
        index,
        n: index + 1,
        selected: this.selected.has(index),
        size: `${r.width}×${r.height}`,
        style: `left:${pct(r.x, width)};top:${pct(r.y, height)};width:${pct(r.width, width)};height:${pct(r.height, height)};`
      };
    }) : [];
    return context;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const el = this.element;
    this.#paint();

    const on = (selector, type, fn) => el.querySelector(selector)?.addEventListener(type, fn);
    on('[name="as"]', 'change', (e) => {
      this.as = e.currentTarget.value;
      if (this.original) this.#process();
      this.render();
    });
    on('[name="name"]', 'change', (e) => { this.name = e.currentTarget.value; this.render(); });
    on('[name="slot"]', 'change', (e) => {
      this.slot = e.currentTarget.value;
      // The sheet's slot is every piece's slot, until one is set on its own.
      for (const item of this.items) item.slot = this.slot;
      this.render();
    });
    on('[name="remove"]', 'change', (e) => { this.background.remove = e.currentTarget.checked; this.#reprocess(); });
    on('[name="pockets"]', 'change', (e) => { this.background.pockets = e.currentTarget.checked; this.#reprocess(); });
    on('[name="tolerance"]', 'change', (e) => { this.background.tolerance = Number(e.currentTarget.value); this.#reprocess(); });
    on('[name="tolerance"]', 'input', (e) => { e.currentTarget.nextElementSibling.textContent = e.currentTarget.value; });
    on('[name="gap"]', 'change', (e) => { this.gap = Number(e.currentTarget.value); this.#regroup(); });
    on('[name="gap"]', 'input', (e) => { e.currentTarget.nextElementSibling.textContent = `${e.currentTarget.value}%`; });
    on('[name="captions"]', 'change', (e) => { this.captions = e.currentTarget.checked; this.#regroup(); });

    for (const input of el.querySelectorAll('[data-item]')) {
      input.addEventListener('change', () => {
        const item = this.items[Number(input.closest('[data-index]').dataset.index)];
        if (!item) return;
        if (input.dataset.item === 'include') item.include = input.checked;
        else item[input.dataset.item] = input.value;
        this.render();
      });
    }
    // Clearing a leftover patch of background: a click on the picture.
    el.querySelector('[data-sheet]')?.addEventListener('click', (event) => {
      if (!this.seeding || !this.background.remove) return;
      const rect = event.currentTarget.getBoundingClientRect();
      this.background.seeds.push({
        x: Math.round(((event.clientX - rect.left) / rect.width) * this.original.width),
        y: Math.round(((event.clientY - rect.top) / rect.height) * this.original.height)
      });
      this.#reprocess();
    });
  }

  /** Show the working image in the window's canvas. */
  #paint() {
    const canvas = this.element.querySelector('[data-preview]');
    if (!canvas || !this.preview) return;
    canvas.width = this.preview.width;
    canvas.height = this.preview.height;
    canvas.getContext('2d').drawImage(this.preview, 0, 0);
  }

  #reprocess() {
    if (this.original) this.#process();
    this.render();
  }

  #regroup() {
    if (this.analysis) {
      regroup(this.analysis, { gap: this.gap / 100, captions: this.captions });
      this.#itemise();
    }
    this.render();
  }

  /* ---- actions ---------------------------------------------------------------------------------------------------- */

  static #onChoose() {
    const FilePicker = foundry.applications.apps.FilePicker.implementation;
    new FilePicker({ type: 'image', current: this.src ?? '', callback: (path) => this.load(path) }).render({ force: true });
  }

  static #onSelect(event, target) {
    const index = Number(target.closest('[data-index]').dataset.index);
    if (this.selected.has(index)) this.selected.delete(index);
    else this.selected.add(index);
    this.render();
  }

  /** Join the selected pieces into one. */
  static #onMerge() {
    const picked = [...this.selected].sort((a, b) => a - b).map((i) => this.items[i]).filter(Boolean);
    if (picked.length < 2) return;
    const merged = { ...picked[0], group: mergeGroups(picked.map((p) => p.group)) };
    this.#replace(picked, [merged]);
  }

  /** Split the selected pieces into their separate parts. */
  static #onSplit() {
    const picked = [...this.selected].map((i) => this.items[i]).filter((item) => item?.group.components.length > 1);
    if (!picked.length) return;
    const parts = picked.flatMap((item) => splitGroup(this.analysis, item.group).map((group, i) => ({ ...item, group, name: `${item.name} ${String.fromCharCode(97 + (i % 26))}` })));
    this.#replace(picked, parts);
  }

  #replace(remove, add) {
    const kept = this.items.filter((item) => !remove.includes(item));
    const order = readingOrder([...kept, ...add].map((item) => ({ ...item.group, item })));
    this.items = order.map((box) => box.item);
    this.selected.clear();
    this.render();
  }

  static #onSeed() {
    this.seeding = !this.seeding;
    this.render();
  }

  static #onUndoSeed() {
    this.background.seeds.pop();
    this.#reprocess();
  }

  static async #onImport() {
    if (this.busy || !this.working) return;
    this.busy = true;
    await this.render();
    try {
      const made = this.as === 'sheet' ? await this.#importPieces() : await this.#importWhole();
      await this.close();
      const { Library } = await import('./library.mjs');
      Library.open();
      // Straight on to placing them, when there is a figure to place them on.
      if (made.length && Object.keys(getLibrary().bases).length) FitEditor.open({ pieces: made });
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
      this.busy = false;
      if (this.rendered) this.render();
    }
  }

  /** Cut the chosen pieces out of the sheet and add them to the library. Returns their ids. */
  async #importPieces() {
    const library = getLibrary();
    const { data } = this.working;
    const taken = new Set(Object.keys(library.pieces));
    const origin = `${slugify(baseName(this.src), 'sheet')}-${hashString(this.src).slice(0, 4)}`;
    const records = [];
    for (const item of this.items.filter((i) => i.include)) {
      const cut = cutGroup(data, this.analysis, item.group);
      if (!cut) continue;
      const name = item.name.trim() || `${this.name} ${records.length + 1}`;
      const id = uniqueId(name, taken, 'piece');
      taken.add(id);
      const blob = await encode(canvasOf(cut.data, cut.width, cut.height));
      const src = await upload(blob, `${storageRoot()}/pieces/${item.slot}`, `${id}-${foundry.utils.randomID(6)}`);
      records.push({ id, name, slot: item.slot, src, original: null, behind: null, width: cut.width, height: cut.height, origin, fits: {} });
    }
    if (!records.length) throw new Error(loc('Import.Nothing'));
    await updateLibrary((lib) => {
      for (const r of records) lib.pieces[r.id] = r;
    });
    ui.notifications.info(fmt('Import.DonePieces', { n: records.length }));
    return records.map((r) => r.id);
  }

  /** Save the whole image as a base or as one piece. Returns the ids of the pieces that need placing. */
  async #importWhole() {
    const library = getLibrary();
    const { width, height, data } = this.working;
    const name = this.name.trim();
    const blob = await encode(this.workCanvas);
    if (this.as === 'base') {
      const id = uniqueId(name, library.bases, 'base');
      const src = await upload(blob, `${storageRoot()}/bases`, `${id}-${foundry.utils.randomID(6)}`);
      const box = alphaBounds(data, width, height);
      const bounds = box ? { x: box.x / width, y: box.y / height, w: box.width / width, h: box.height / height } : null;
      await updateLibrary((lib) => {
        lib.bases[id] = { id, name, src, width, height, bounds, token: defaultTokenFrame(bounds, { width, height }) };
      });
      ui.notifications.info(fmt('Import.DoneBase', { name }));
      return [];
    }
    const id = uniqueId(name, library.pieces, 'piece');
    const src = await upload(blob, `${storageRoot()}/pieces/${this.slot}`, `${id}-${foundry.utils.randomID(6)}`);
    await updateLibrary((lib) => {
      lib.pieces[id] = { id, name, slot: this.slot, src, original: null, behind: null, width, height, origin: null, fits: {} };
    });
    ui.notifications.info(fmt('Import.DonePieces', { n: 1 }));
    // A piece drawn on a base's canvas needs no placing.
    const fitsABase = Object.values(getLibrary().bases).some((b) => Math.abs(b.width / b.height - width / height) / (width / height) < 0.02);
    return fitsABase ? [] : [id];
  }
}
