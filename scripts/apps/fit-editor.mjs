/**
 * The fitting window: place a piece on a base by hand. Drag it to move, drag a corner (or use the wheel) to size it,
 * turn and mirror it; the result is saved as the piece's fit on that base (core/fit.mjs).
 *
 * Given several pieces (fresh from a sheet), it steps through them one after another.
 */
import { MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { cleanFit, fitLike, proportionalHeight } from '../core/fit.mjs';
import { startingFit } from '../core/library.mjs';
import { layerStyle } from '../compose.mjs';
import { getLibrary, updateLibrary } from '../store.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class FitEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open the fitting window.
   * @param {{pieces: string[], base?: string}} options  The pieces to place, in order, and the base to place them on
   *   (the first base when omitted).
   */
  static open({ pieces, base } = {}) {
    const library = getLibrary();
    const queue = (pieces ?? []).filter((id) => library.pieces[id]);
    const baseId = library.bases[base] ? base : Object.keys(library.bases)[0];
    if (!queue.length || !baseId) {
      ui.notifications.warn(loc(baseId ? 'Fit.NoPiece' : 'Fit.NoBase'));
      return null;
    }
    // One fitting window: opening it again starts it on the new pieces.
    this.#instance ??= new this();
    this.#instance.start(queue, baseId);
    return this.#instance.render({ force: true });
  }

  constructor(options = {}) {
    super(options);
    this.start([], null);
  }

  /** Begin on a list of pieces. */
  start(queue, baseId) {
    this.queue = queue;
    this.index = 0;
    this.baseId = baseId;
    this.fit = null;
    this.lock = true;
    this.opacity = 1;
    this.zoom = 1;
    /** Whether the piece has been framed in the view since it was shown. */
    this.framed = false;
  }

  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-fit`,
    classes: [MODULE_ID, 'dr-fit'],
    window: { icon: 'fa-solid fa-up-down-left-right', resizable: true },
    position: { width: 1040, height: 780 },
    actions: {
      save: FitEditor.#onSave,
      skip: FitEditor.#onSkip,
      reset: FitEditor.#onReset,
      flip: FitEditor.#onFlip,
      zoomPiece: FitEditor.#onZoomPiece,
      zoomFit: FitEditor.#onZoomFit
    }
  };

  static PARTS = { body: { template: `${TEMPLATES}/fit-editor.hbs` } };

  /** The title names the piece, which changes as the window works through its list. */
  _configureRenderOptions(options) {
    options.window = { ...options.window, title: this.title };
    super._configureRenderOptions(options);
  }

  get title() {
    return fmt('Fit.Title', { name: this.piece?.name ?? '' });
  }

  get piece() {
    return getLibrary().pieces[this.queue[this.index]];
  }

  get base() {
    return getLibrary().bases[this.baseId];
  }

  /** The piece image's proportions against the base canvas. */
  get #pieceSize() {
    const img = this.element?.querySelector('[data-piece]');
    const piece = this.piece;
    return piece.width && piece.height ? piece : { width: img?.naturalWidth || 1, height: img?.naturalHeight || 1 };
  }

  async _prepareContext() {
    const library = getLibrary();
    const piece = this.piece;
    const base = this.base;
    this.fit ??= startingFit(library, piece, base);
    const others = Object.values(library.pieces).filter((p) => p.id !== piece.id && p.fits?.[base.id])
      .sort((a, b) => (a.slot === piece.slot ? 0 : 1) - (b.slot === piece.slot ? 0 : 1) || a.name.localeCompare(b.name));
    return {
      piece,
      base,
      bases: Object.values(library.bases).map((b) => ({ id: b.id, name: b.name, selected: b.id === base.id })),
      manyBases: Object.keys(library.bases).length > 1,
      others,
      placed: Boolean(piece.fits?.[base.id]),
      progress: this.queue.length > 1 ? fmt('Fit.Progress', { n: this.index + 1, of: this.queue.length }) : '',
      last: this.index >= this.queue.length - 1,
      lock: this.lock,
      opacity: this.opacity,
      zoom: this.zoom
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const el = this.element;
    const stage = el.querySelector('[data-stage]');
    const viewport = el.querySelector('[data-viewport]');
    const box = el.querySelector('[data-box]');

    // Moving and sizing with the pointer.
    box.addEventListener('pointerdown', (event) => this.#startDrag(event, stage, box));
    viewport.addEventListener('wheel', (event) => this.#onWheel(event, box), { passive: false });
    // On the part's own root, which is replaced with each render (the window's element is not).
    el.querySelector('.dr-fit-main').addEventListener('keydown', (event) => this.#onKey(event));

    // The numbers.
    for (const input of el.querySelectorAll('[data-field]')) input.addEventListener('change', () => this.#onField(input));
    el.querySelector('[name="lock"]')?.addEventListener('change', (e) => { this.lock = e.currentTarget.checked; });
    el.querySelector('[name="opacity"]')?.addEventListener('input', (e) => { this.opacity = Number(e.currentTarget.value); this.#refresh(); });
    el.querySelector('[name="zoom"]')?.addEventListener('input', (e) => this.#setZoom(Number(e.currentTarget.value)));
    el.querySelector('[name="base"]')?.addEventListener('change', (e) => {
      this.baseId = e.currentTarget.value;
      this.fit = null;
      this.framed = false;
      this.render();
    });
    el.querySelector('[name="copy"]')?.addEventListener('change', (e) => this.#copyFrom(e.currentTarget.value));

    // Lay the stage out once the images' sizes are known, and again whenever the window is resized.
    this.#observer?.disconnect();
    this.#observer = new ResizeObserver(() => this.#layout());
    this.#observer.observe(viewport);
    const images = [...stage.querySelectorAll('img')];
    Promise.all(images.map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; })))).then(() => {
      if (!this.rendered) return;
      this.#layout();
      if (!this.framed) {
        this.framed = true;
        this.#zoomToPiece();
      }
    });
    this.#refresh();
  }

  #observer = null;

  _onClose(options) {
    this.#observer?.disconnect();
    if (FitEditor.#instance === this) FitEditor.#instance = null;
    super._onClose(options);
  }

  /* ---- drawing ---------------------------------------------------------------------------------------------------- */

  /** Size the stage: the base, as large as fits the view, times the zoom. */
  #layout() {
    const el = this.element;
    const viewport = el?.querySelector('[data-viewport]');
    const stage = el?.querySelector('[data-stage]');
    if (!viewport || !stage) return;
    const base = this.base;
    const img = stage.querySelector('.dr-base');
    const w = base.width || img?.naturalWidth || 1;
    const h = base.height || img?.naturalHeight || 1;
    const fit = Math.min((viewport.clientWidth - 24) / w, (viewport.clientHeight - 24) / h);
    if (!(fit > 0)) return;
    stage.style.width = `${Math.round(w * fit * this.zoom)}px`;
    stage.style.height = `${Math.round(h * fit * this.zoom)}px`;
  }

  /** Show the working fit: the piece, its outline, and the numbers. */
  #refresh() {
    const el = this.element;
    if (!el || !this.fit) return;
    const style = layerStyle(this.fit);
    for (const node of el.querySelectorAll('[data-follow]')) node.style.cssText = style;
    const piece = el.querySelector('[data-piece]');
    if (piece) piece.style.opacity = String(this.opacity);
    // The outline is never mirrored: its handles stay where they are.
    const box = el.querySelector('[data-box]');
    if (box) box.style.cssText = layerStyle({ ...this.fit, flip: false });
    const pct = (v) => (Math.round(v * 10000) / 100).toString();
    const values = { x: pct(this.fit.x), y: pct(this.fit.y), w: pct(this.fit.w), h: pct(this.fit.h), rot: (Math.round(this.fit.rot * 10) / 10).toString() };
    for (const input of el.querySelectorAll('[data-field]')) {
      if (document.activeElement !== input) input.value = values[input.dataset.field];
    }
    el.querySelector('[data-action="flip"]')?.classList.toggle('active', this.fit.flip);
  }

  #setZoom(zoom, centre = null) {
    const viewport = this.element.querySelector('[data-viewport]');
    const stage = this.element.querySelector('[data-stage]');
    // Keep the same point of the figure in the middle of the view.
    const before = stage.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    centre ??= { x: (view.left + view.width / 2 - before.left) / before.width, y: (view.top + view.height / 2 - before.top) / before.height };
    this.zoom = Math.max(1, Math.min(12, zoom));
    this.#layout();
    viewport.scrollLeft = stage.offsetLeft + centre.x * stage.offsetWidth - viewport.clientWidth / 2;
    viewport.scrollTop = stage.offsetTop + centre.y * stage.offsetHeight - viewport.clientHeight / 2;
    const slider = this.element.querySelector('[name="zoom"]');
    if (slider && document.activeElement !== slider) slider.value = String(this.zoom);
  }

  /** Zoom so the piece fills most of the view. */
  #zoomToPiece() {
    const viewport = this.element.querySelector('[data-viewport]');
    const stage = this.element.querySelector('[data-stage]');
    if (!stage.offsetWidth) return;
    const unit = { w: stage.offsetWidth / this.zoom, h: stage.offsetHeight / this.zoom };
    const zoom = Math.min((viewport.clientWidth * 0.7) / (this.fit.w * unit.w), (viewport.clientHeight * 0.7) / (this.fit.h * unit.h));
    this.#setZoom(zoom, { x: this.fit.x, y: this.fit.y });
  }

  /* ---- the pointer ------------------------------------------------------------------------------------------------ */

  #startDrag(event, stage, box) {
    if (event.button !== 0) return;
    event.preventDefault();
    box.focus({ preventScroll: true });
    const handle = event.target.closest('[data-handle]');
    const start = { ...this.fit };
    const rect = stage.getBoundingClientRect();
    const at = (e) => ({ x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height });
    const from = at(event);
    const rad = (start.rot * Math.PI) / 180;
    // The pointer in the piece's own axes, in stage pixels from its centre.
    const local = (p) => {
      const dx = (p.x - start.x) * rect.width;
      const dy = (p.y - start.y) * rect.height;
      return { x: dx * Math.cos(rad) + dy * Math.sin(rad), y: -dx * Math.sin(rad) + dy * Math.cos(rad) };
    };
    const grab = local(from);
    const move = (e) => {
      const p = at(e);
      if (!handle) {
        this.fit.x = start.x + p.x - from.x;
        this.fit.y = start.y + p.y - from.y;
      } else if (handle.dataset.handle === 'turn') {
        const angle = (Math.atan2((p.y - start.y) * rect.height, (p.x - start.x) * rect.width) * 180) / Math.PI + 90;
        // Snap to the upright within a couple of degrees; Shift turns freely.
        this.fit.rot = cleanFit({ rot: !e.shiftKey && Math.abs(((angle + 180) % 360 + 360) % 360 - 180) < 2 ? 0 : angle }).rot;
      } else {
        const now = local(p);
        if (this.lock) {
          const s = Math.max(0.01, Math.hypot(now.x, now.y) / Math.max(1, Math.hypot(grab.x, grab.y)));
          this.fit.w = start.w * s;
          this.fit.h = start.h * s;
        } else {
          this.fit.w = Math.max(0.002, start.w * Math.abs(now.x) / Math.max(1, Math.abs(grab.x)));
          this.fit.h = Math.max(0.002, start.h * Math.abs(now.y) / Math.max(1, Math.abs(grab.y)));
        }
      }
      this.#refresh();
    };
    const stop = () => {
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', stop);
      box.removeEventListener('pointercancel', stop);
    };
    box.setPointerCapture(event.pointerId);
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', stop);
    box.addEventListener('pointercancel', stop);
  }

  #onWheel(event, box) {
    if (event.ctrlKey) {
      event.preventDefault();
      this.#setZoom(this.zoom * Math.exp(-event.deltaY * 0.002));
      return;
    }
    // Over the piece the wheel sizes it; elsewhere it scrolls the view as usual.
    if (!box.contains(event.target)) return;
    event.preventDefault();
    const s = Math.exp(-event.deltaY * (event.shiftKey ? 0.0002 : 0.001));
    this.fit.w *= s;
    this.fit.h *= s;
    this.#refresh();
  }

  #onKey(event) {
    if (event.target.closest('input, select, textarea')) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    // One pixel of the base canvas; ten with Shift.
    const n = event.shiftKey ? 10 : 1;
    this.fit.x += (step[0] * n) / (this.base.width || 1000);
    this.fit.y += (step[1] * n) / (this.base.height || 1000);
    this.#refresh();
  }

  /* ---- the panel -------------------------------------------------------------------------------------------------- */

  #onField(input) {
    const value = Number(input.value);
    if (!Number.isFinite(value)) return this.#refresh();
    const field = input.dataset.field;
    const before = { ...this.fit };
    if (field === 'rot') this.fit.rot = value;
    else this.fit[field] = value / 100;
    // Keeping proportions: the other side follows.
    if (this.lock && field === 'w' && before.w > 0) this.fit.h = before.h * (this.fit.w / before.w);
    if (this.lock && field === 'h' && before.h > 0) this.fit.w = before.w * (this.fit.h / before.h);
    this.fit = cleanFit(this.fit);
    this.#refresh();
  }

  #copyFrom(id) {
    const library = getLibrary();
    const other = library.pieces[id];
    const fit = other?.fits?.[this.baseId];
    if (!fit) return;
    const size = this.#pieceSize;
    this.fit = other.width && other.height ? fitLike(size, other, fit, this.base)
      : { ...cleanFit(fit), h: proportionalHeight(cleanFit(fit).w, size, this.base) };
    this.#refresh();
    this.#zoomToPiece();
  }

  static #onFlip() {
    this.fit.flip = !this.fit.flip;
    this.#refresh();
  }

  static #onReset() {
    const library = getLibrary();
    const piece = { ...this.piece, fits: {} };
    this.fit = startingFit(library, piece, this.base);
    this.#refresh();
    this.#zoomToPiece();
  }

  static #onZoomPiece() {
    this.#zoomToPiece();
  }

  static #onZoomFit() {
    this.#setZoom(1);
  }

  static async #onSave() {
    const id = this.piece.id;
    const baseId = this.baseId;
    const fit = cleanFit(this.fit);
    await updateLibrary((library) => {
      if (library.pieces[id]) library.pieces[id].fits[baseId] = fit;
    });
    this.#next();
  }

  static #onSkip() {
    this.#next();
  }

  #next() {
    if (this.index >= this.queue.length - 1) return this.close();
    this.index++;
    this.fit = null;
    this.framed = false;
    return this.render();
  }
}
