/**
 * The template window (GM): what to hand an image generator so that it draws a new piece on a base figure, and where
 * to bring back what it draws.
 *
 * The window makes two things: a **template picture** (the base on a flat colour, in a shape generators draw in) and
 * a **prompt** asking for the same picture with one thing added. Nothing is sent anywhere from here: both are carried
 * to the generator by hand, and the picture it makes is brought back through the import window, which keeps only what
 * was added (core/template.mjs).
 */
import { MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { slugify } from '../core/library.mjs';
import { KEYS, pickKey, templatePlan } from '../core/template.mjs';
import { loadImage, newCanvas, readPixels } from '../images.mjs';
import { getLibrary } from '../store.mjs';
import { Importer } from './importer.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const hex = (colour) => `#${colour.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/**
 * Draw a base's template picture.
 * @param {object} base   The base, from the library.
 * @param {string|null} [keyName]  Which of the flat colours to put it on; the one furthest from the figure's own
 *   colours when omitted.
 * @returns {Promise<{canvas: HTMLCanvasElement, plan: object, key: {name: string, colour: number[]}, picked: string}>}
 *   `picked` is the colour that would be chosen for the figure.
 */
export async function drawTemplate(base, keyName = null) {
  const img = await loadImage(base.src);
  const size = { width: base.width || img.naturalWidth, height: base.height || img.naturalHeight };
  const plan = templatePlan(size);
  // The figure's colours, from a small copy of it.
  const small = readPixels(img, 512).data;
  const picked = pickKey(small.data, small.width, small.height);
  const key = KEYS.find((k) => k.name === keyName) ?? picked;
  const canvas = newCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = hex(key.colour);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, plan.x, plan.y, plan.w, plan.h);
  return { canvas, plan, key, picked: picked.name };
}

export class Generator extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open the template window.
   * @param {{base?: string, slot?: string}} [options]  The base to make a template of (the first when omitted), and
   *   the slot the new piece is for.
   */
  static open({ base, slot } = {}) {
    if (!game.user.isGM) {
      ui.notifications.warn(loc('Error.GMOnly'));
      return null;
    }
    const library = getLibrary();
    const baseId = library.bases[base] ? base : Object.keys(library.bases)[0];
    if (!baseId) {
      ui.notifications.warn(loc('Fit.NoBase'));
      return null;
    }
    this.#instance ??= new this();
    const app = this.#instance;
    app.baseId = baseId;
    app.slot = library.slots.some((s) => s.id === slot) ? slot : app.slot ?? library.slots.find((s) => s.z > 0)?.id ?? library.slots[0].id;
    return app.render({ force: true });
  }

  constructor(options = {}) {
    super(options);
    this.baseId = null;
    this.slot = null;
    /** The flat colour chosen by hand, or null for the one that suits the figure. */
    this.key = null;
    /** What to add, in the user's words. */
    this.what = '';
    /** The template as drawn: `drawTemplate`'s. */
    this.drawn = null;
  }

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-generator`,
    classes: [MODULE_ID, 'dr-import', 'dr-generator'],
    window: { title: 'DRESSINGROOM.Generate.Title', icon: 'fa-solid fa-wand-magic-sparkles', resizable: true },
    position: { width: 1000, height: 800 },
    actions: {
      saveTemplate: Generator.#onSaveTemplate,
      copyPrompt: Generator.#onCopyPrompt,
      bringIn: Generator.#onBringIn
    }
  };

  static PARTS = { body: { template: `${TEMPLATES}/generator.hbs` } };

  _onClose(options) {
    if (Generator.#instance === this) Generator.#instance = null;
    super._onClose(options);
  }

  get base() {
    return getLibrary().bases[this.baseId];
  }

  /** The words to give the generator with the template. */
  get prompt() {
    const key = this.drawn?.key ?? KEYS[0];
    return fmt('Generate.Prompt', {
      colour: loc(`Generate.Colour.${key.name}`),
      hex: hex(key.colour),
      what: this.what.trim() || loc('Generate.WhatBlank'),
      shape: this.drawn?.plan.shape ?? ''
    });
  }

  async _prepareContext() {
    const library = getLibrary();
    const base = this.base;
    this.drawn = base ? await drawTemplate(base, this.key).catch((err) => {
      console.error(`${MODULE_ID} |`, err);
      return null;
    }) : null;
    const picked = this.drawn?.picked ?? KEYS[0].name;
    return {
      base,
      bases: Object.values(library.bases).map((b) => ({ id: b.id, name: b.name })),
      manyBases: Object.keys(library.bases).length > 1,
      slots: library.slots,
      slot: this.slot,
      what: this.what,
      keys: [{ id: '', name: fmt('Generate.KeyAuto', { colour: loc(`Generate.Colour.${picked}`) }) }, ...KEYS.map((k) => ({ id: k.name, name: loc(`Generate.Colour.${k.name}`) }))],
      key: this.key ?? '',
      drawn: Boolean(this.drawn),
      width: this.drawn?.plan.width ?? 1,
      height: this.drawn?.plan.height ?? 1,
      size: this.drawn ? `${this.drawn.plan.width}×${this.drawn.plan.height} (${this.drawn.plan.shape})` : '',
      prompt: this.prompt
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const el = this.element;
    const view = el.querySelector('[data-template]');
    if (view && this.drawn) {
      view.width = this.drawn.canvas.width;
      view.height = this.drawn.canvas.height;
      view.getContext('2d').drawImage(this.drawn.canvas, 0, 0);
    }
    const on = (selector, type, fn) => el.querySelector(selector)?.addEventListener(type, fn);
    on('[name="base"]', 'change', (e) => { this.baseId = e.currentTarget.value; this.render(); });
    on('[name="key"]', 'change', (e) => { this.key = e.currentTarget.value || null; this.render(); });
    on('[name="slot"]', 'change', (e) => { this.slot = e.currentTarget.value; });
    // The prompt follows the description as it is typed.
    on('[name="what"]', 'input', (e) => {
      this.what = e.currentTarget.value;
      const prompt = el.querySelector('[name="prompt"]');
      if (prompt) prompt.value = this.prompt;
    });
    on('[data-generated]', 'change', (e) => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (file) this.#bringIn(file);
    });
  }

  /** Save the template picture on this computer. */
  static async #onSaveTemplate() {
    if (!this.drawn) return;
    const blob = await new Promise((resolve) => { this.drawn.canvas.toBlob(resolve, 'image/png'); });
    if (!blob) return ui.notifications.error(`${loc('Title')}: ${loc('Error.Encode')}`);
    foundry.utils.saveDataToFile(blob, 'image/png', `template-${slugify(this.base.name, 'base')}.png`);
  }

  static async #onCopyPrompt() {
    await game.clipboard.copyPlainText(this.prompt);
    ui.notifications.info(loc('Generate.Copied'));
  }

  static #onBringIn() {
    this.element.querySelector('[data-generated]')?.click();
  }

  /** The picture the generator made: on to the import window, which keeps what was added. */
  #bringIn(file) {
    Importer.open({ as: 'added', base: this.baseId, slot: this.slot, file, name: this.what.trim() || null });
  }
}
