/**
 * The import window (GM): bring an image into the library as
 *
 *  - **pieces cut from a sheet**: several drawings on one image (four hair styles, four outfits) are found, cut out
 *    and saved one file each, captions left behind;
 *  - **one piece, as drawn**: a layer drawn on a base's canvas, kept whole;
 *  - **a base figure**, kept whole;
 *  - **what an image generator added** to a base: a picture made from a base's template (apps/generator.mjs), with
 *    everything that is the same as the base taken out. What is left is a piece, already in its place.
 *
 * Any of them can have a flat background removed first (a scan on paper, a grey backdrop). The image comes from the
 * server's files, or straight from this computer.
 */
import { MODULE_ID, SETTING, TEMPLATES, fmt, loc } from '../constants.mjs';
import { defaultTokenFrame } from '../core/fit.mjs';
import { hashString, slugify, uniqueId } from '../core/library.mjs';
import { alphaBounds, despill, hasTransparency, removeBackground } from '../core/matte.mjs';
import { analyseSheet, clearDust, cutGroup, groupRect, mergeGroups, readingOrder, regroup, splitGroup } from '../core/segment.mjs';
import { nearestAspect } from '../core/gemini.mjs';
import { canvasIn, differenceLayer, maskLayer, templatePlan } from '../core/template.mjs';
import { GeminiError, askGemini, getKey, getSize } from '../gemini.mjs';
import { baseName, canvasOf, encode, loadImage, nameFromFile, newCanvas, readPixels, upload } from '../images.mjs';
import { getLibrary, storageRoot, updateLibrary } from '../store.mjs';
import { FitEditor } from './fit-editor.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** The share of the image an enclosed patch of background must cover to be cleared as a pocket. */
const POCKET = 0.0002;
/** The same in a picture made from a template: its background is a colour nothing else has, so any patch of it goes. */
const KEY_POCKET = 0.00002;
/** A cut-out with more than this share of it lying where the picture has nothing does not line up with the picture. */
const ASTRAY = 0.08;
/** The longer side of a picture sent to be cut out, at most: the outline needs no more. */
const CUT_SIDE = 2048;
/** Round what a generator added, this share of the picture's longer side is kept with it: room to bring parts back. */
const ADDED_MARGIN = 0.04;

const KINDS = ['sheet', 'piece', 'base', 'added'];

/** A box of an RGBA picture, as a picture of its own. */
function cropPixels(rgba, width, box) {
  const out = new Uint8ClampedArray(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * width + box.x) * 4;
    out.set(rgba.subarray(from, from + box.width * 4), y * box.width * 4);
  }
  return out;
}

export class Importer extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open the import window.
   * @param {{as?: 'sheet'|'piece'|'base'|'added', slot?: string, src?: string, file?: File, base?: string, name?: string, what?: string}} [options]
   *   `src`: an image among the server's files; `file`: one from this computer. `base`: for `as: 'added'`, the base
   *   the picture was made from. `name`: what to call the piece. `what`: for `as: 'added'`, what was added, in the
   *   words the generator was given.
   */
  static open(options = {}) {
    if (!game.user.isGM) return null;
    // One import window: opening it again starts it afresh.
    this.#instance ??= new this();
    this.#instance.start(options);
    this.#instance.render({ force: true });
    if (options.file) this.#instance.loadFile(options.file);
    else if (options.src) this.#instance.load(options.src);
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
    this.as = KINDS.includes(start.as) ? start.as : 'sheet';
    this.slot = library.slots.some((s) => s.id === start.slot) ? start.slot : library.slots.find((s) => s.z > 0)?.id ?? library.slots[0].id;
    /** For a generator's picture: the base it was made from, how alike counts as the same, and what it is compared with. */
    this.baseId = library.bases[start.base] ? start.base : Object.keys(library.bases)[0] ?? null;
    this.diff = { tolerance: 40, clean: 2 };
    this.template = null;
    this.cutout = null;
    /** What was added, in words: what Gemini is asked to cut out. */
    this.what = typeof start.what === 'string' && start.what.trim() ? start.what.trim() : null;
    /** Where the new piece is, as Gemini cut it out: `{ data }`, RGBA of the picture's size whose alpha is the mask. */
    this.mask = null;
    /** While Gemini is cutting: what calls it off. */
    this.cutting?.abort();
    this.cutting = null;
    this.src = null;
    /** The file's name, to show and to name things after. */
    this.label = '';
    /** A name asked for by whoever opened the window. */
    this.wanted = typeof start.name === 'string' && start.name.trim() ? start.name.trim() : null;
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

  /** The address made for a file from this computer, to give up when it is done with. */
  #local = null;

  #forgetLocal() {
    if (this.#local) URL.revokeObjectURL(this.#local);
    this.#local = null;
  }

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-import`,
    classes: [MODULE_ID, 'dr-import'],
    window: { title: 'DRESSINGROOM.Import.Title', icon: 'fa-solid fa-scissors', resizable: true },
    position: { width: 1100, height: 800 },
    actions: {
      choose: Importer.#onChoose,
      chooseLocal: Importer.#onChooseLocal,
      cutOut: Importer.#onCutOut,
      cancelCut: Importer.#onCancelCut,
      dropCut: Importer.#onDropCut,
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
    this.cutting?.abort();
    this.#forgetLocal();
    super._onClose(options);
  }

  /* ---- the image -------------------------------------------------------------------------------------------------- */

  /** Load an image from this computer. */
  loadFile(file) {
    this.#forgetLocal();
    this.#local = URL.createObjectURL(file);
    return this.load(this.#local, file.name);
  }

  /**
   * Load an image and work out what is on it.
   * @param {string} src
   * @param {string} [label]  The file's name, when `src` does not say it.
   */
  async load(src, label = src) {
    if (src !== this.#local) this.#forgetLocal();
    const turn = ++this.#loads;
    this.busy = true;
    // Renders queue up: this one follows the window's opening, and does nothing if the window was closed.
    await this.render();
    try {
      const img = await loadImage(src);
      if (turn !== this.#loads) return;
      const { data } = readPixels(img, Number(game.settings.get(MODULE_ID, SETTING.importSize)) || 4096);
      this.src = src;
      this.label = baseName(label);
      this.name = this.wanted ? this.wanted.charAt(0).toUpperCase() + this.wanted.slice(1) : nameFromFile(label);
      this.original = data;
      // An image with no transparency has a background to take out.
      this.background = { remove: !hasTransparency(data.data, data.width, data.height), tolerance: 24, pockets: true, seeds: [] };
      this.items = [];
      this.selected.clear();
      this.template = null;
      // A cut-out belongs to the picture it was made from.
      this.cutting?.abort();
      this.cutting = null;
      this.mask = null;
      if (this.as === 'added') await this.#prepareTemplate();
      if (turn !== this.#loads) return;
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

  /**
   * For a generator's picture: what the generator was given (the base on its template), at the picture's size, to
   * compare the picture with.
   */
  async #prepareTemplate() {
    this.template = null;
    const base = getLibrary().bases[this.baseId];
    if (!base || !this.original) return;
    const { width, height } = this.original;
    const img = await loadImage(base.src);
    const where = canvasIn(templatePlan({ width: base.width || img.naturalWidth, height: base.height || img.naturalHeight }), { width, height });
    // The figure at the size its canvas has in the picture, and then in its place in a picture of that size.
    const figure = newCanvas(where.width, where.height);
    const fctx = figure.getContext('2d');
    fctx.imageSmoothingQuality = 'high';
    fctx.drawImage(img, 0, 0, where.width, where.height);
    const whole = newCanvas(width, height);
    const wctx = whole.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(figure, where.x, where.y);
    this.template = { baseId: base.id, where, figure, data: wctx.getImageData(0, 0, width, height).data };
  }

  /** Remove the background (when asked) and analyse the result. */
  #process() {
    let { width, height } = this.original;
    let pixels = new Uint8ClampedArray(this.original.data);
    const added = this.as === 'added' && this.template;
    if (this.background.remove) {
      const pockets = this.background.pockets ? (added ? KEY_POCKET : POCKET) : 0;
      const cut = removeBackground(pixels, width, height, { tolerance: this.background.tolerance, pockets, seeds: this.background.seeds });
      // A template's background is a strong colour, and would stay as a halo along the cut.
      if (added) despill(pixels, width, height, cut.colour);
    }
    this.cutout = null;
    if (added) {
      // What the generator added, on the base's canvas and nothing more: it then lines up with the base by itself.
      // Where Gemini cut the piece out, its outline is taken; otherwise the picture is compared with the base.
      let layer;
      if (this.mask) {
        const cut = maskLayer(pixels, this.mask.data, width, height);
        layer = cut.layer;
        Object.assign(this.mask, { kept: cut.kept, astray: cut.astray });
      } else {
        layer = differenceLayer(pixels, this.template.data, width, height, this.diff);
      }
      // The picture as it came, figure and all: kept as the piece's first picture, so that the eraser can bring back
      // whatever was wrongly taken out with the figure.
      this.cutout = cropPixels(pixels, width, this.template.where);
      pixels = cropPixels(layer, width, this.template.where);
      ({ width, height } = this.template.where);
    }
    this.working = new ImageData(pixels, width, height);
    this.analysis = analyseSheet(pixels, width, height, { gap: this.gap / 100, captions: this.captions });
    // Kept whole: the dust goes now, so the preview shows what will be saved.
    if (this.as !== 'sheet' && !added && this.background.remove) clearDust(pixels, this.analysis);
    this.workCanvas = canvasOf(this.working);
    // The preview is scaled down once here, not with every redraw of the window.
    const scale = Math.min(1, 1600 / Math.max(width, height));
    this.preview = newCanvas(width * scale, height * scale);
    const ctx = this.preview.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (added) {
      // Over a faint figure, to see where it sits.
      ctx.globalAlpha = 0.4;
      ctx.drawImage(this.template.figure, 0, 0, this.preview.width, this.preview.height);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(this.workCanvas, 0, 0, this.preview.width, this.preview.height);
    this.#itemise();
  }

  /** The kind of import, or the base a generator's picture belongs to, changed: start again from the image. */
  async #rework() {
    const turn = ++this.#loads;
    this.template = null;
    try {
      if (this.as === 'added' && this.original) await this.#prepareTemplate();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    }
    if (turn !== this.#loads) return;
    if (this.original) this.#process();
    this.render();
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
    const isAdded = this.as === 'added';
    const count = this.items.filter((i) => i.include).length;
    const context = {
      loaded,
      busy: this.busy,
      file: this.label,
      as: this.as,
      asChoices: Object.fromEntries(KINDS.map((kind) => [kind, loc(`Import.As.${kind}`)])),
      asHint: loc(`Import.Hint.${this.as}`),
      isSheet,
      isAdded,
      hasSlot: this.as === 'piece' || isAdded,
      bases: Object.values(library.bases).map((b) => ({ id: b.id, name: b.name })),
      manyBases: Object.keys(library.bases).length > 1,
      baseId: this.baseId,
      diff: this.diff,
      // Having Gemini cut the piece out: offered when there is a key to ask with.
      cut: {
        can: isAdded && loaded && Boolean(this.template) && Boolean(getKey()),
        noKey: isAdded && !getKey(),
        what: this.what ?? this.name,
        busy: Boolean(this.cutting),
        used: Boolean(this.mask),
        astray: (this.mask?.astray ?? 0) > ASTRAY
      },
      // The generator was asked to keep the template's shape; when it did not, the piece may sit wrong.
      oddShape: isAdded && Boolean(this.template) && !this.template.where.sameShape,
      noBase: isAdded && !this.baseId,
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
      canImport: loaded && !this.busy && !this.cutting && (isSheet ? count > 0 : Boolean(this.name.trim())) && (!isAdded || Boolean(this.template)),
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
      this.#rework();
    });
    on('[name="addedBase"]', 'change', (e) => {
      this.baseId = e.currentTarget.value;
      this.#rework();
    });
    for (const [field, name] of [['tolerance', 'diffTolerance'], ['clean', 'diffClean']]) {
      on(`[name="${name}"]`, 'change', (e) => { this.diff[field] = Number(e.currentTarget.value); this.#reprocess(); });
      on(`[name="${name}"]`, 'input', (e) => { e.currentTarget.nextElementSibling.textContent = e.currentTarget.value; });
    }
    for (const input of el.querySelectorAll('[data-local]')) {
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        input.value = '';
        if (file) this.loadFile(file);
      });
    }
    on('[name="name"]', 'change', (e) => { this.name = e.currentTarget.value; this.render(); });
    on('[name="cutWhat"]', 'change', (e) => { this.what = e.currentTarget.value.trim() || null; });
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
    new FilePicker({ type: 'image', current: this.src && this.src !== this.#local ? this.src : '', callback: (path) => this.load(path) }).render({ force: true });
  }

  /** An image from this computer, not from the server's files. */
  static #onChooseLocal() {
    this.element.querySelector('[data-local]')?.click();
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

  /* ---- cutting out with Gemini ------------------------------------------------------------------------------------- */

  /**
   * Ask Gemini to isolate the new piece in the picture, and use the outline of what it sends back in place of the
   * comparison with the base. The picture is sent to Google: only at this button.
   */
  static async #onCutOut() {
    if (this.cutting || this.busy || this.as !== 'added' || !this.original) return;
    const what = (this.element.querySelector('[name="cutWhat"]')?.value ?? this.what ?? this.name ?? '').trim();
    if (!what) return ui.notifications.warn(loc('Generate.NeedWhat'));
    this.what = what;
    const control = new AbortController();
    const turn = this.#loads;
    this.cutting = control;
    await this.render();
    try {
      const { width, height } = this.original;
      // The picture as it came, no larger than the outline needs.
      const scale = Math.min(1, CUT_SIDE / Math.max(width, height));
      const small = newCanvas(Math.round(width * scale), Math.round(height * scale));
      const sctx = small.getContext('2d');
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(canvasOf(this.original), 0, 0, small.width, small.height);
      const picture = await new Promise((resolve) => { small.toBlob(resolve, 'image/png'); });
      if (!picture) throw new Error(loc('Error.Encode'));
      // Only the outline is used: there is no call for the largest size.
      const size = getSize() === '1K' ? '1K' : '2K';
      const { images } = await askGemini({ prompt: fmt('Generate.CutPrompt', { what }), images: [picture], aspect: nearestAspect(width, height), size }, { signal: control.signal });
      // Another picture was loaded meanwhile: this outline is not its.
      if (this.cutting !== control || turn !== this.#loads) return;
      const bitmap = await createImageBitmap(images.at(-1));
      const full = newCanvas(width, height);
      const fctx = full.getContext('2d', { willReadFrequently: true });
      fctx.imageSmoothingQuality = 'high';
      fctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
      this.mask = { data: fctx.getImageData(0, 0, width, height).data };
      this.#process();
      if (!this.mask.kept) {
        this.mask = null;
        this.#process();
        ui.notifications.warn(loc('Import.CutEmpty'));
      }
    } catch (err) {
      if (!(err instanceof GeminiError)) console.error(`${MODULE_ID} |`, err);
      if (!err.cancelled) ui.notifications.error(`${loc('Title')}: ${err.message}`, { permanent: err instanceof GeminiError });
    } finally {
      if (this.cutting === control) {
        this.cutting = null;
        if (this.rendered) this.render();
      }
    }
  }

  static #onCancelCut() {
    this.cutting?.abort();
  }

  /** Back to comparing the picture with the base. */
  static #onDropCut() {
    if (!this.mask) return;
    this.mask = null;
    if (this.original) this.#process();
    this.render();
  }

  static async #onImport() {
    if (this.busy || this.cutting || !this.working) return;
    this.busy = true;
    await this.render();
    try {
      const added = this.as === 'added';
      const made = this.as === 'sheet' ? await this.#importPieces() : added ? await this.#importAdded() : await this.#importWhole();
      // A generator's piece is shown on the base it was made for: to see that it sits right, and to tidy it.
      const base = added ? this.template.baseId : undefined;
      await this.close();
      const { Library } = await import('./library.mjs');
      Library.open();
      // Straight on to placing them, when there is a figure to place them on.
      if (made.length && Object.keys(getLibrary().bases).length) FitEditor.open({ pieces: made, base });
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
    const origin = `${slugify(this.label, 'sheet')}-${hashString(this.src).slice(0, 4)}`;
    const records = [];
    for (const item of this.items.filter((i) => i.include)) {
      const cut = cutGroup(data, this.analysis, item.group);
      if (!cut) continue;
      const name = item.name.trim() || `${this.name} ${records.length + 1}`;
      const id = uniqueId(name, taken, 'piece');
      taken.add(id);
      const blob = await encode(canvasOf(cut.data, cut.width, cut.height));
      const src = await upload(blob, `${storageRoot()}/pieces/${item.slot}`, `${id}-${foundry.utils.randomID(6)}`);
      records.push({ id, name, slot: item.slot, src, original: null, behind: null, sent: false, width: cut.width, height: cut.height, origin, fits: {} });
    }
    if (!records.length) throw new Error(loc('Import.Nothing'));
    await updateLibrary((lib) => {
      for (const r of records) lib.pieces[r.id] = r;
    });
    ui.notifications.info(fmt('Import.DonePieces', { n: records.length }));
    return records.map((r) => r.id);
  }

  /**
   * Save what a generator added to a base as a piece: cut down to what is there (and a margin), and placed where it
   * was drawn. The same part of the generator's whole picture is saved as the piece's first picture: what the eraser
   * brings back from. Returns the piece's id, in a list.
   */
  async #importAdded() {
    const library = getLibrary();
    const { width, height, data } = this.working;
    const tight = alphaBounds(data, width, height);
    if (!tight) throw new Error(loc('Import.NothingAdded'));
    const margin = Math.round(Math.max(width, height) * ADDED_MARGIN);
    const x = Math.max(0, tight.x - margin);
    const y = Math.max(0, tight.y - margin);
    const box = { x, y, width: Math.min(width, tight.x + tight.width + margin) - x, height: Math.min(height, tight.y + tight.height + margin) - y };
    const name = this.name.trim();
    const id = uniqueId(name, library.pieces, 'piece');
    const folder = `${storageRoot()}/pieces/${this.slot}`;
    const stamp = foundry.utils.randomID(6);
    const save = async (pixels, file) => upload(await encode(canvasOf(cropPixels(pixels, width, box), box.width, box.height)), folder, file);
    const first = await save(this.cutout, `${id}-${stamp}-first`);
    const src = await save(data, `${id}-${stamp}`);
    // The working picture is the base's canvas: where the piece is in it is where it goes on the base.
    const fit = { x: (box.x + box.width / 2) / width, y: (box.y + box.height / 2) / height, w: box.width / width, h: box.height / height, rot: 0, flip: false };
    const baseId = this.template.baseId;
    await updateLibrary((lib) => {
      // The first picture shows the figure as the generator drew it: what its colours are measured by (the finish).
      lib.pieces[id] = { id, name, slot: this.slot, src, original: first, behind: null, sent: false, width: box.width, height: box.height, origin: null, drawnOn: baseId, fits: { [baseId]: fit } };
    });
    ui.notifications.info(fmt('Import.DonePieces', { n: 1 }));
    return [id];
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
      lib.pieces[id] = { id, name, slot: this.slot, src, original: null, behind: null, sent: false, width, height, origin: null, fits: {} };
    });
    ui.notifications.info(fmt('Import.DonePieces', { n: 1 }));
    // A piece drawn on a base's canvas needs no placing.
    const fitsABase = Object.values(getLibrary().bases).some((b) => Math.abs(b.width / b.height - width / height) / (width / height) < 0.02);
    return fitsABase ? [] : [id];
  }
}
