/**
 * The edge window (GM): clean a base figure's edge. A figure cut out of a white background keeps a thin light band
 * round it, which shows as an outline on any backdrop but white; this takes it out of the picture itself
 * (core/edge.mjs), shown as it is changed on a backdrop that makes a halo plain, at any zoom.
 *
 * Saving writes a new picture for the base and keeps the one it had. The window always works from that first picture,
 * so cleaning again does not pile up on the last cleaning, and going back to it is always possible. Every character
 * on the base is drawn again; the pieces placed on it stay where they are, as the picture keeps its size.
 */
import { MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { HALO_MAX, SHRINK_MAX, SOFTEN_MAX, WHITE, cleanEdge, cleanPicture, defaultHalo, hexColour, parseColour } from '../core/edge.mjs';
import { encode, loadImage, readPixels, upload } from '../images.mjs';
import { getLibrary, storageRoot, updateLibrary } from '../store.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** What the picture is shown on. Blue makes a light halo plainest. */
export const BACKDROPS = Object.freeze({ blue: '#0000ff', dark: '#1d1d1d', light: '#f4f4f4', checker: '' });

/** How far the view can be enlarged: picture pixels shown this many times over. */
const MAX_ZOOM = 3;
/** A press that moves less than this (in screen pixels) is a click, not a drag. */
const CLICK = 4;

export class EdgeEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open the edge window.
   * @param {{base?: string}} [options]  The base to clean (the first when omitted).
   */
  static open({ base } = {}) {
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
    if (app.baseId !== baseId) app.start(baseId);
    return app.render({ force: true });
  }

  constructor(options = {}) {
    super(options);
    this.start(null);
  }

  /** Begin on a base. */
  start(baseId) {
    this.baseId = baseId;
    /** The picture worked from: `{baseId, src, width, height, data}`, read when the window is drawn. */
    this.source = null;
    /** The settings being tried: always complete, while the window is open (`cleanEdge` says whether they do anything). */
    this.edge = null;
    /** How many pixels the halo's removal changed, as last shown. */
    this.changed = 0;
    /** The zoom: 0 shows the whole figure; 1 is the largest. */
    this.zoom = 0;
    this.backdrop = 'blue';
    /** Showing the picture as it was, to compare. */
    this.comparing = false;
    this.saving = false;
    this.#shown = '';
  }

  /** The picture on the stage. */
  #canvas = Object.assign(document.createElement('canvas'), { className: 'dr-edge-picture', width: 1, height: 1 });
  /** What the canvas shows, so the same is not worked out twice. */
  #shown = '';
  #timer = null;
  #turn = 0;
  #observer = null;

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-edge`,
    classes: [MODULE_ID, 'dr-edge'],
    window: { icon: 'fa-solid fa-broom', resizable: true },
    position: { width: 1000, height: 820 },
    actions: {
      zoomWhole: EdgeEditor.#onZoomWhole,
      zoomClose: EdgeEditor.#onZoomClose,
      resetEdge: EdgeEditor.#onResetEdge,
      backToOriginal: EdgeEditor.#onBackToOriginal,
      cancel: EdgeEditor.#onCancel,
      save: EdgeEditor.#onSave
    }
  };

  static PARTS = { body: { template: `${TEMPLATES}/edge-editor.hbs` } };

  /** The title names the base. */
  _configureRenderOptions(options) {
    options.window = { ...options.window, title: this.title };
    super._configureRenderOptions(options);
  }

  get title() {
    return fmt('Edge.Title', { name: this.base?.name ?? '' });
  }

  get base() {
    return getLibrary().bases[this.baseId];
  }

  _onClose(options) {
    if (EdgeEditor.#instance === this) EdgeEditor.#instance = null;
    clearTimeout(this.#timer);
    this.#observer?.disconnect();
    this.#observer = null;
    super._onClose(options);
  }

  /** Read the picture the base had before any cleaning, and start from the settings it was cleaned with, if it was. */
  async #read(base) {
    const src = base.original ?? base.src;
    if (this.source?.baseId === base.id && this.source.src === src) return;
    const img = await loadImage(src);
    const { data } = readPixels(img);
    this.source = { baseId: base.id, src, width: data.width, height: data.height, data: data.data };
    const kept = cleanEdge(base.edge);
    this.edge = kept ?? { halo: defaultHalo(data.width, data.height), colour: [...WHITE], shrink: 0, soften: 0 };
    this.#shown = '';
  }

  async _prepareContext() {
    const base = this.base;
    if (base) {
      try {
        await this.#read(base);
      } catch (err) {
        console.error(`${MODULE_ID} |`, err);
        ui.notifications.error(`${loc('Title')}: ${err.message}`);
      }
    }
    const edge = this.edge ?? { halo: 0, colour: [...WHITE], shrink: 0, soften: 0 };
    return {
      base,
      ready: Boolean(this.source),
      size: this.source ? `${this.source.width}×${this.source.height}` : '',
      halo: edge.halo,
      shrink: edge.shrink,
      soften: edge.soften,
      colour: hexColour(edge.colour),
      max: { halo: HALO_MAX, shrink: SHRINK_MAX, soften: SOFTEN_MAX },
      backdrops: Object.keys(BACKDROPS).map((id) => ({ id, name: loc(`Edge.Backdrops.${id}`) })),
      backdrop: this.backdrop,
      zoom: this.zoom,
      cleaned: Boolean(base?.original),
      saving: this.saving
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const el = this.element;
    const stage = el.querySelector('[data-stage]');
    if (stage) stage.append(this.#canvas);
    this.#showBackdrop();
    this.#showValues();
    for (const input of el.querySelectorAll('[data-edge]')) {
      input.addEventListener('input', () => {
        this.edge[input.dataset.edge] = Number(input.value);
        this.#showValues();
        this.#paintSoon();
      });
    }
    el.querySelector('[name="colour"]')?.addEventListener('input', (e) => {
      this.edge.colour = parseColour(e.currentTarget.value) ?? [...WHITE];
      this.#paintSoon();
    });
    el.querySelector('[name="backdrop"]')?.addEventListener('change', (e) => {
      this.backdrop = Object.hasOwn(BACKDROPS, e.currentTarget.value) ? e.currentTarget.value : 'blue';
      this.#showBackdrop();
    });
    el.querySelector('[name="zoom"]')?.addEventListener('input', (e) => this.#setZoom(Number(e.currentTarget.value)));
    // Hold to see the picture as it was.
    const compare = el.querySelector('[data-compare]');
    if (compare) {
      const show = (on) => {
        if (this.comparing === on) return;
        this.comparing = on;
        compare.classList.toggle('active', on);
        this.#paint();
      };
      compare.addEventListener('pointerdown', (e) => {
        compare.setPointerCapture(e.pointerId);
        show(true);
      });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) compare.addEventListener(type, () => show(false));
      compare.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') show(true); });
      compare.addEventListener('keyup', () => show(false));
    }
    const viewport = el.querySelector('[data-viewport]');
    if (viewport) {
      this.#pan(viewport);
      this.#observer?.disconnect();
      this.#observer = new ResizeObserver(() => this.#layout());
      this.#observer.observe(viewport);
    }
    this.#layout();
    this.#paint();
  }

  /* ---- the view --------------------------------------------------------------------------------------------------- */

  #showBackdrop() {
    const stage = this.element?.querySelector('[data-stage]');
    if (!stage) return;
    stage.classList.toggle('dr-checker', this.backdrop === 'checker');
    stage.style.backgroundColor = BACKDROPS[this.backdrop] || '';
  }

  /** The scale that shows the whole figure in the view. */
  #fitScale(viewport) {
    const s = this.source;
    if (!s || !viewport) return 1;
    return Math.max(0.01, Math.min((viewport.clientWidth - 24) / s.width, (viewport.clientHeight - 24) / s.height));
  }

  /** The picture's size on screen, from the zoom: from the whole figure up to `MAX_ZOOM` screen pixels a pixel. */
  #scale(viewport) {
    const fit = this.#fitScale(viewport);
    const most = Math.max(fit, MAX_ZOOM);
    return fit * (most / fit) ** this.zoom;
  }

  /**
   * Size the stage for the zoom, keeping a spot of the picture where it was on screen.
   * @param {{x: number, y: number}} [hold]  The spot, as fractions of the picture, and where it should be in the view
   *   (fractions of the view); the middle of the view when omitted.
   */
  #layout(hold = null) {
    const viewport = this.element?.querySelector('[data-viewport]');
    const stage = this.element?.querySelector('[data-stage]');
    const s = this.source;
    if (!viewport || !stage || !s) return;
    const at = hold ?? {
      x: (viewport.scrollLeft + viewport.clientWidth / 2) / Math.max(1, viewport.scrollWidth),
      y: (viewport.scrollTop + viewport.clientHeight / 2) / Math.max(1, viewport.scrollHeight),
      vx: 0.5,
      vy: 0.5
    };
    const scale = this.#scale(viewport);
    stage.style.width = `${Math.round(s.width * scale)}px`;
    stage.style.height = `${Math.round(s.height * scale)}px`;
    // Pixels shown large are shown as squares, to judge an edge by.
    this.#canvas.classList.toggle('dr-pixelated', scale >= 1.99);
    viewport.classList.toggle('zoomed', this.zoom > 0);
    viewport.scrollLeft = at.x * viewport.scrollWidth - at.vx * viewport.clientWidth;
    viewport.scrollTop = at.y * viewport.scrollHeight - at.vy * viewport.clientHeight;
    const slider = this.element.querySelector('[name="zoom"]');
    if (slider) slider.value = String(this.zoom);
  }

  #setZoom(zoom, hold = null) {
    this.zoom = Math.max(0, Math.min(1, Number(zoom) || 0));
    this.#layout(hold);
  }

  /** Drag to move about the picture; click to look closer there (or, close up, to see the whole figure again). */
  #pan(viewport) {
    viewport.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const start = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      let dragged = false;
      const move = (e) => {
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (!dragged && Math.hypot(dx, dy) < CLICK) return;
        dragged = true;
        viewport.classList.add('dragging');
        viewport.scrollLeft = start.left - dx;
        viewport.scrollTop = start.top - dy;
      };
      const stop = (e) => {
        viewport.removeEventListener('pointermove', move);
        viewport.removeEventListener('pointerup', stop);
        viewport.removeEventListener('pointercancel', stop);
        viewport.classList.remove('dragging');
        if (dragged || e.type !== 'pointerup') return;
        const stage = viewport.querySelector('[data-stage]');
        const r = stage.getBoundingClientRect();
        const v = viewport.getBoundingClientRect();
        const hold = {
          x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
          vx: (e.clientX - v.left) / v.width,
          vy: (e.clientY - v.top) / v.height
        };
        // Close up shows each pixel of the picture as two of the screen's.
        const fit = this.#fitScale(viewport);
        const close = fit >= 2 ? 1 : Math.log(2 / fit) / Math.log(Math.max(fit, MAX_ZOOM) / fit);
        this.#setZoom(this.zoom > 0 ? 0 : close, hold);
      };
      viewport.setPointerCapture(event.pointerId);
      viewport.addEventListener('pointermove', move);
      viewport.addEventListener('pointerup', stop);
      viewport.addEventListener('pointercancel', stop);
    });
  }

  /** The numbers beside the sliders. */
  #showValues() {
    const el = this.element;
    if (!el || !this.edge) return;
    const px = (v) => fmt('Edge.Pixels', { n: v });
    const text = { halo: this.edge.halo ? px(this.edge.halo) : loc('Edge.Off'), shrink: px(this.edge.shrink), soften: px(this.edge.soften) };
    for (const out of el.querySelectorAll('[data-value]')) out.textContent = text[out.dataset.value] ?? '';
  }

  /* ---- the picture ------------------------------------------------------------------------------------------------- */

  #paintSoon() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#paint(), 200);
  }

  /** Show the picture cleaned with the settings being tried (or as it was, while comparing). */
  async #paint() {
    clearTimeout(this.#timer);
    const s = this.source;
    if (!s || !this.element) return;
    const edge = this.comparing ? null : cleanEdge(this.edge);
    const key = JSON.stringify([s.src, edge]);
    if (key === this.#shown) return;
    const turn = ++this.#turn;
    const busy = this.element.querySelector('[data-working]');
    if (busy) busy.hidden = false;
    // Let the window say it is working before the work holds it up.
    await new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 0)); });
    if (turn !== this.#turn || !this.element) return;
    const rgba = new Uint8ClampedArray(s.data);
    const { changed } = cleanPicture(rgba, s.width, s.height, edge);
    const canvas = this.#canvas;
    if (canvas.width !== s.width || canvas.height !== s.height) Object.assign(canvas, { width: s.width, height: s.height });
    canvas.getContext('2d').putImageData(new ImageData(rgba, s.width, s.height), 0, 0);
    this.#shown = key;
    canvas.dataset.shown = key;
    if (!this.comparing) this.changed = changed;
    if (busy) busy.hidden = true;
    const note = this.element.querySelector('[data-changed]');
    if (note) {
      note.textContent = this.comparing ? loc('Edge.AsItWas') : edge ? fmt('Edge.Changed', { count: this.changed.toLocaleString() }) : loc('Edge.Nothing');
    }
  }

  /* ---- actions ----------------------------------------------------------------------------------------------------- */

  static #onZoomWhole() {
    this.#setZoom(0);
  }

  static #onZoomClose() {
    const viewport = this.element?.querySelector('[data-viewport]');
    const fit = this.#fitScale(viewport);
    this.#setZoom(fit >= 2 ? 1 : Math.log(2 / fit) / Math.log(Math.max(fit, MAX_ZOOM) / fit));
  }

  /** The settings the window starts from on a picture never cleaned. */
  static #onResetEdge() {
    const s = this.source;
    if (!s || this.saving) return;
    this.edge = { halo: defaultHalo(s.width, s.height), colour: [...WHITE], shrink: 0, soften: 0 };
    this.render();
  }

  static #onCancel() {
    return this.close();
  }

  /** Save the picture as shown: a new file for the base, the one it was cleaned from kept. */
  static async #onSave() {
    const base = this.base;
    const s = this.source;
    if (!base || !s || this.saving) return;
    const edge = cleanEdge(this.edge);
    if (!edge) return base.original ? EdgeEditor.#onBackToOriginal.call(this) : this.close();
    this.saving = true;
    this.#showSaving();
    try {
      this.comparing = false;
      await this.#paint();
      const src = await upload(await encode(this.#canvas), `${storageRoot()}/bases`, `${base.id}-edge-${foundry.utils.randomID(6)}`);
      await updateLibrary((library) => {
        const b = library.bases[base.id];
        if (!b) return;
        b.original = s.src;
        b.src = src;
        b.edge = edge;
      });
      ui.notifications.info(fmt('Edge.Saved', { name: base.name }));
      this.saving = false;
      await this.close();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
      this.saving = false;
      this.#showSaving();
    }
  }

  /** Give the base back the picture it had before it was cleaned. */
  static async #onBackToOriginal() {
    const base = this.base;
    if (!base?.original || this.saving) return;
    this.saving = true;
    this.#showSaving();
    try {
      await updateLibrary((library) => {
        const b = library.bases[base.id];
        if (!b?.original) return;
        b.src = b.original;
        b.original = null;
        b.edge = null;
      });
      ui.notifications.info(fmt('Edge.Restored', { name: base.name }));
      this.saving = false;
      await this.close();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
      this.saving = false;
      this.#showSaving();
    }
  }

  #showSaving() {
    const el = this.element;
    if (!el) return;
    const status = el.querySelector('[data-saving]');
    if (status) status.hidden = !this.saving;
    for (const button of el.querySelectorAll('footer button')) button.disabled = this.saving;
  }
}
