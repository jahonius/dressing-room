/**
 * The fitting window: place a piece on a base by hand. Drag it to move, drag a corner (or use the wheel) to size it,
 * turn and mirror it; the result is saved as the piece's fit on that base (core/fit.mjs).
 *
 * A **pin** holds one spot of the piece still (a collar, a waistline): sizing, turning and mirroring then happen
 * around that spot instead of the piece's middle.
 *
 * The window also **erases**: over the base it has to sit on, parts of the piece's picture are rubbed out, or sent
 * behind the body, and can be brought back; with a brush, or a whole patch of one colour at a click (core/paint.mjs).
 * Saving writes new picture files; the first one is kept.
 *
 * Given several pieces (fresh from a sheet), it steps through them one after another.
 */
import { MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { cleanFit, fitLike, fitWithPointAt, layerPoint, pointOnLayer, proportionalHeight } from '../core/fit.mjs';
import { startingFit } from '../core/library.mjs';
import {
  ACTIONS, bringAllBack, brushStroke, cropSnapshot, fillPatch, ghostInto, joinBoxes, putSnapshot, sameAsSnapshot, snapshot,
  startWork, workState
} from '../core/paint.mjs';
import { layerStyle } from '../compose.mjs';
import { encode, loadImage, newCanvas, readPixels, upload } from '../images.mjs';
import { getLibrary, storageRoot, updateLibrary } from '../store.mjs';

/** How many steps of the eraser can be undone. */
const UNDO = 20;

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class FitEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  /**
   * Open the fitting window.
   * @param {{pieces: string[], base?: string, erase?: boolean}} options  The pieces to place, in order, and the base to
   *   place them on (the first base when omitted). `erase`: open with the eraser out.
   */
  static open({ pieces, base, erase = false } = {}) {
    const library = getLibrary();
    const queue = (pieces ?? []).filter((id) => library.pieces[id]);
    const baseId = library.bases[base] ? base : Object.keys(library.bases)[0];
    if (!queue.length || !baseId) {
      ui.notifications.warn(loc(baseId ? 'Fit.NoPiece' : 'Fit.NoBase'));
      return null;
    }
    // One fitting window: opening it again starts it on the new pieces.
    this.#instance ??= new this();
    const app = this.#instance;
    app.start(queue, baseId);
    const shown = app.render({ force: true });
    return erase ? shown.then(() => app.beginErasing()).then(() => app) : shown;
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
    /** Waiting for the click that says where the pin goes. */
    this.pinning = false;
    /** The eraser's work in hand (see `beginErasing`), or null. */
    this.paint = null;
  }

  /** The pins set in this session, by piece and base: `{u, v}`, a spot of the piece's picture (core/fit.mjs). */
  #pins = new Map();

  get #pinKey() {
    return `${this.queue[this.index]}|${this.baseId}`;
  }

  /** The spot of this piece that is held still while it is sized and turned, or null. */
  get pin() {
    return this.#pins.get(this.#pinKey) ?? null;
  }

  set pin(value) {
    if (value) this.#pins.set(this.#pinKey, value);
    else this.#pins.delete(this.#pinKey);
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
      zoomFit: FitEditor.#onZoomFit,
      pin: FitEditor.#onPin,
      unpin: FitEditor.#onUnpin,
      erase: FitEditor.#onErase,
      tool: FitEditor.#onTool,
      how: FitEditor.#onHow,
      undoStroke: FitEditor.#onUndoStroke,
      restoreAll: FitEditor.#onRestoreAll,
      cancelErasing: FitEditor.#onCancelErasing,
      saveErasing: FitEditor.#onSaveErasing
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

  /** The base canvas' size in pixels: what a fit's fractions are fractions of. */
  get #canvasSize() {
    const base = this.base;
    const img = this.element?.querySelector('.dr-base');
    return { width: base?.width || img?.naturalWidth || 1000, height: base?.height || img?.naturalHeight || 1000 };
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

    // Moving and sizing with the pointer; with the eraser out, rubbing out.
    box.addEventListener('pointerdown', (event) => (this.paint ? this.#startStroke(event, stage, box) : this.#startDrag(event, stage, box)));
    box.addEventListener('pointermove', (event) => this.#moveBrush(event, stage));
    box.addEventListener('pointerleave', () => this.#hideBrush());
    viewport.addEventListener('wheel', (event) => this.#onWheel(event, box), { passive: false });
    // The pin: a click anywhere on the figure places it (before the piece can take the click as a drag).
    stage.addEventListener('pointerdown', (event) => this.#placePin(event, stage), true);
    const pin = el.querySelector('[data-pin]');
    pin?.addEventListener('pointerdown', (event) => this.#dragPin(event, stage, pin));
    el.querySelector('[name="brush"]')?.addEventListener('input', (e) => {
      if (this.paint) this.paint.size = Number(e.currentTarget.value) || this.paint.size;
    });
    el.querySelector('[name="tolerance"]')?.addEventListener('input', (e) => this.#setTolerance(Number(e.currentTarget.value)));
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

    // The eraser's picture outlives a redraw of the window.
    this.#attachCanvas();

    // Lay the stage out now if the base's size is on record, once the images' sizes are known, and again whenever
    // the window is resized.
    this.#observer?.disconnect();
    this.#observer = new ResizeObserver(() => this.#layout());
    this.#observer.observe(viewport);
    this.#layout();
    this.#restoreScroll(viewport);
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

  /** Where the view was scrolled to, to return to after the window is redrawn in place. */
  #scroll = null;

  /** Redraw the window without losing the place in a zoomed view. */
  #redraw() {
    const viewport = this.element?.querySelector('[data-viewport]');
    if (viewport) this.#scroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
    return this.render();
  }

  #restoreScroll(viewport) {
    if (!this.#scroll) return;
    viewport.scrollLeft = this.#scroll.left;
    viewport.scrollTop = this.#scroll.top;
    this.#scroll = null;
  }

  _onClose(options) {
    this.#observer?.disconnect();
    this.paint = null;
    this.pinning = false;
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
    const paint = this.paint;
    const style = layerStyle(this.fit);
    for (const node of el.querySelectorAll('[data-follow]')) node.style.cssText = style;
    // The piece: its picture, or the eraser's working copy of it.
    const piece = el.querySelector('[data-piece]');
    if (piece) {
      piece.style.opacity = String(this.opacity);
      piece.hidden = Boolean(paint);
    }
    if (paint) paint.front.canvas.style.opacity = String(this.opacity);
    // The part the eraser sent behind the body is on its own working picture while the eraser is out.
    const behind = el.querySelector('[data-behind]');
    if (behind) behind.hidden = Boolean(paint?.behind);
    // The outline is never mirrored: its handles stay where they are.
    const box = el.querySelector('[data-box]');
    if (box) box.style.cssText = layerStyle({ ...this.fit, flip: false });
    const pct = (v) => (Math.round(v * 10000) / 100).toString();
    const values = { x: pct(this.fit.x), y: pct(this.fit.y), w: pct(this.fit.w), h: pct(this.fit.h), rot: (Math.round(this.fit.rot * 10) / 10).toString() };
    for (const input of el.querySelectorAll('[data-field]')) {
      if (document.activeElement !== input) input.value = values[input.dataset.field];
    }
    el.querySelector('[data-action="flip"]')?.classList.toggle('active', this.fit.flip);

    // Placing or erasing: each has its own part of the panel and its own buttons at the foot.
    for (const node of el.querySelectorAll('[data-mode]')) node.hidden = node.dataset.mode !== (paint ? 'erase' : 'place');
    box?.classList.toggle('painting', Boolean(paint));
    box?.classList.toggle('patch', Boolean(paint?.patch));
    el.querySelector('[data-viewport]')?.classList.toggle('pinning', this.pinning && !paint);

    // The pin.
    const pin = paint ? null : this.pin;
    const pinEl = el.querySelector('[data-pin]');
    if (pinEl) {
      pinEl.hidden = !pin;
      if (pin) {
        const size = this.#canvasSize;
        const at = layerPoint(this.fit, pin, size.width, size.height);
        pinEl.style.left = `${at.x * 100}%`;
        pinEl.style.top = `${at.y * 100}%`;
      }
    }
    const pinButton = el.querySelector('[data-action="pin"]');
    if (pinButton) {
      pinButton.classList.toggle('active', this.pinning);
      const label = pinButton.querySelector('span');
      if (label) label.textContent = loc(this.pin ? 'Fit.PinMove' : 'Fit.Pin');
    }
    const unpin = el.querySelector('[data-action="unpin"]');
    if (unpin) unpin.hidden = !this.pin;
    const pinNote = el.querySelector('[data-pin-note]');
    if (pinNote) pinNote.textContent = loc(this.pinning ? 'Fit.PinClick' : this.pin ? 'Fit.PinOn' : 'Fit.PinOff');

    // The eraser.
    if (paint) {
      for (const button of el.querySelectorAll('[data-tool]')) {
        button.classList.toggle('active', button.dataset.tool === paint.action);
        if (button.dataset.tool === 'behind') button.disabled = !paint.behind;
      }
      for (const button of el.querySelectorAll('[data-how]')) button.classList.toggle('active', (button.dataset.how === 'patch') === paint.patch);
      for (const row of el.querySelectorAll('[data-how-row]')) row.hidden = (row.dataset.howRow === 'patch') !== paint.patch;
      const brush = el.querySelector('[name="brush"]');
      if (brush) {
        brush.max = String(Math.max(40, Math.round(Math.max(paint.width, paint.height) / 4)));
        if (document.activeElement !== brush) brush.value = String(paint.size);
      }
      const tolerance = el.querySelector('[name="tolerance"]');
      if (tolerance && document.activeElement !== tolerance) tolerance.value = String(paint.tolerance);
      const note = el.querySelector('[data-tool-note]');
      if (note) {
        note.textContent = [loc(`Erase.Note.${paint.action}`), loc(paint.patch ? 'Erase.HowPatch' : 'Erase.HowBrush'), paint.behind ? '' : loc('Erase.OwnBehind')]
          .filter(Boolean).join(' ');
      }
      const undo = el.querySelector('[data-action="undoStroke"]');
      if (undo) undo.disabled = !paint.undo.length || paint.saving;
      const all = el.querySelector('[data-action="restoreAll"]');
      if (all) all.disabled = paint.saving || !workState(paint.work).changed;
      for (const name of ['cancelErasing', 'saveErasing']) {
        const button = el.querySelector(`[data-action="${name}"]`);
        if (button) button.disabled = paint.saving;
      }
      el.querySelector('[data-saving]')?.toggleAttribute('hidden', !paint.saving);
    } else this.#hideBrush();
  }

  /**
   * Change the working fit's size, turn or mirror. A pinned spot of the piece stays where it is on the figure.
   * @param {(fit: object) => void} change
   * @param {{x: number, y: number}|null} [held]  Where the pinned spot is to stay (where it is now, when omitted).
   */
  #reshape(change, held = null) {
    const pin = this.pin;
    const size = this.#canvasSize;
    if (pin) held ??= layerPoint(this.fit, pin, size.width, size.height);
    change(this.fit);
    if (pin) Object.assign(this.fit, fitWithPointAt(this.fit, pin, held, size.width, size.height));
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
    const size = this.#canvasSize;
    const pin = this.pin;
    const at = (e) => ({ x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height });
    const from = at(event);
    // Sizing and turning happen around the pinned spot when there is one, else around the piece's middle.
    const pivot = pin ? layerPoint(start, pin, size.width, size.height) : { x: start.x, y: start.y };
    const rad = (start.rot * Math.PI) / 180;
    // The pointer in the piece's own axes, in stage pixels from the pivot.
    const local = (p) => {
      const dx = (p.x - pivot.x) * rect.width;
      const dy = (p.y - pivot.y) * rect.height;
      return { x: dx * Math.cos(rad) + dy * Math.sin(rad), y: -dx * Math.sin(rad) + dy * Math.cos(rad) };
    };
    const grab = local(from);
    const angleOf = (p) => (Math.atan2((p.y - pivot.y) * rect.height, (p.x - pivot.x) * rect.width) * 180) / Math.PI;
    const move = (e) => {
      const p = at(e);
      if (!handle) {
        this.fit.x = start.x + p.x - from.x;
        this.fit.y = start.y + p.y - from.y;
      } else if (handle.dataset.handle === 'turn') {
        // About its middle, the piece's top points at the pointer; about a pin, it turns as far as the pointer swings.
        const angle = pin ? start.rot + angleOf(p) - angleOf(from) : angleOf(p) + 90;
        // Snap to the upright within a couple of degrees; Shift turns freely.
        const rot = cleanFit({ rot: !e.shiftKey && Math.abs(((angle + 180) % 360 + 360) % 360 - 180) < 2 ? 0 : angle }).rot;
        this.#reshape((fit) => { fit.rot = rot; }, pin ? pivot : null);
      } else {
        const now = local(p);
        let w = start.w;
        let h = start.h;
        if (this.lock) {
          const s = Math.max(0.01, Math.hypot(now.x, now.y) / Math.max(1, Math.hypot(grab.x, grab.y)));
          w = start.w * s;
          h = start.h * s;
        } else {
          // A side the pointer started level with the pivot on has nothing to measure against: it keeps its size.
          if (Math.abs(grab.x) >= 6) w = Math.max(0.002, start.w * Math.abs(now.x) / Math.abs(grab.x));
          if (Math.abs(grab.y) >= 6) h = Math.max(0.002, start.h * Math.abs(now.y) / Math.abs(grab.y));
        }
        this.#reshape((fit) => { fit.w = w; fit.h = h; }, pin ? pivot : null);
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

  /* ---- the pin ---------------------------------------------------------------------------------------------------- */

  /** The spot of the piece under the pointer, kept within the picture. */
  #spotAt(event, stage) {
    const rect = stage.getBoundingClientRect();
    const size = this.#canvasSize;
    const p = pointOnLayer(this.fit, { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }, size.width, size.height);
    const clamp = (v) => Math.max(0, Math.min(1, v));
    return { u: clamp(p.u), v: clamp(p.v) };
  }

  /** The click that places the pin. */
  #placePin(event, stage) {
    if (!this.pinning || this.paint || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.pin = this.#spotAt(event, stage);
    this.pinning = false;
    this.#refresh();
  }

  /** Dragging the pin moves it to another spot of the piece; the piece stays where it is. */
  #dragPin(event, stage, pinEl) {
    if (event.button !== 0 || this.pinning) return;
    event.preventDefault();
    event.stopPropagation();
    const move = (e) => {
      this.pin = this.#spotAt(e, stage);
      this.#refresh();
    };
    const stop = () => {
      pinEl.removeEventListener('pointermove', move);
      pinEl.removeEventListener('pointerup', stop);
      pinEl.removeEventListener('pointercancel', stop);
    };
    pinEl.setPointerCapture(event.pointerId);
    pinEl.addEventListener('pointermove', move);
    pinEl.addEventListener('pointerup', stop);
    pinEl.addEventListener('pointercancel', stop);
  }

  static #onPin() {
    this.pinning = !this.pinning;
    this.#refresh();
  }

  static #onUnpin() {
    this.pin = null;
    this.pinning = false;
    this.#refresh();
  }

  #onWheel(event, box) {
    if (event.ctrlKey) {
      event.preventDefault();
      this.#setZoom(this.zoom * Math.exp(-event.deltaY * 0.002));
      return;
    }
    // Over the piece the wheel sizes it; elsewhere, and with the eraser out, it scrolls the view as usual.
    if (this.paint || !box.contains(event.target)) return;
    event.preventDefault();
    const s = Math.exp(-event.deltaY * (event.shiftKey ? 0.0002 : 0.001));
    this.#reshape((fit) => {
      fit.w *= s;
      fit.h *= s;
    });
    this.#refresh();
  }

  #onKey(event) {
    if (event.target.closest('input, select, textarea')) return;
    if (this.paint) {
      // The eraser: Ctrl+Z takes back a step; the square brackets size the brush, or set how alike a patch must be.
      const size = { '[': 1 / 1.2, ']': 1.2 }[event.key];
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') this.#undoStroke();
      else if (size && this.paint.patch) this.#setTolerance(this.paint.tolerance + (size > 1 ? 4 : -4));
      else if (size) this.paint.size = Math.max(2, Math.round(this.paint.size * size));
      else return;
      event.preventDefault();
      event.stopPropagation();
      this.#refresh();
      return;
    }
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
    if (field === 'x' || field === 'y') this.fit[field] = value / 100;
    else {
      this.#reshape((fit) => {
        if (field === 'rot') fit.rot = value;
        else fit[field] = value / 100;
        // Keeping proportions: the other side follows.
        if (this.lock && field === 'w' && before.w > 0) fit.h = before.h * (fit.w / before.w);
        if (this.lock && field === 'h' && before.h > 0) fit.w = before.w * (fit.h / before.h);
      });
    }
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
    this.#reshape((fit) => { fit.flip = !fit.flip; });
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

  /* ---- the eraser ------------------------------------------------------------------------------------------------- */

  /**
   * Take the eraser out: the piece's picture becomes a working copy that the pointer rubs out, sends behind the body
   * and brings back. Nothing is saved until "Save the picture".
   */
  async beginErasing() {
    if (this.paint || !this.rendered) return;
    const piece = this.piece;
    try {
      const now = readPixels(await loadImage(piece.src)).data;
      const { width, height } = now;
      /** A picture's pixels, when it can be read and is the size of the piece's own. */
      const pixels = async (src) => {
        const img = src ? await loadImage(src).catch(() => null) : null;
        return img && img.naturalWidth === width && img.naturalHeight === height ? readPixels(img).data : null;
      };
      // The picture from before any work: what can be brought back, and where the colours are taken from.
      const first = await pixels(piece.original);
      // An image behind the body that is the piece's own is left alone; one made here is the other half of the work.
      const canSend = !piece.behind || piece.sent;
      const behind = first && piece.sent ? await pixels(piece.behind) : null;
      if (this.paint || !this.rendered || this.piece?.id !== piece.id) return;
      const work = first ? startWork(first.data, width, height, { front: now.data, behind: behind?.data }) : startWork(now.data, width, height);
      const layer = (rgba) => {
        const canvas = newCanvas(width, height);
        const image = new ImageData(rgba, width, height);
        canvas.getContext('2d').putImageData(image, 0, 0);
        return { canvas, image };
      };
      this.paint = {
        pieceId: piece.id,
        /** The file the work's colours come from: the piece's first picture. */
        baseline: first ? piece.original : piece.src,
        work,
        width,
        height,
        /** The pictures on the stage: `{canvas, image}` each. `behind` is null when the piece has its own. */
        front: layer(work.front),
        behind: canSend ? layer(work.behind) : null,
        /** What is no longer in front, shown while bringing back. */
        ghost: null,
        /** The work as it started, to tell whether anything was done. */
        begun: snapshot(work),
        /** @type {'erase'|'behind'|'restore'} */
        action: 'erase',
        /** A whole patch of one colour at a click, instead of the brush. */
        patch: false,
        tolerance: 28,
        /** The brush's width in pixels of the picture. */
        size: Math.max(4, Math.round(Math.max(width, height) * 0.03)),
        undo: [],
        /** The last patch taken, while it is still the last thing done: moving Tolerance takes it again. */
        lastPatch: null,
        saving: false
      };
      this.pinning = false;
      this.#attachCanvas();
      this.#refresh();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    }
  }

  /** Put the eraser's working pictures on the stage: the front in place of the piece's own, the part behind under the base. */
  #attachCanvas() {
    const stage = this.element?.querySelector('[data-stage]');
    const paint = this.paint;
    if (!stage || !paint) return;
    const dress = (layer, name) => {
      layer.canvas.className = 'dr-layer';
      layer.canvas.dataset.follow = '';
      layer.canvas.dataset.paint = name;
      return layer.canvas;
    };
    stage.querySelector('[data-piece]').after(dress(paint.front, 'front'));
    if (paint.ghost) paint.front.canvas.after(dress(paint.ghost, 'ghost'));
    if (paint.behind) stage.querySelector('.dr-base').before(dress(paint.behind, 'behind'));
  }

  /** Put the eraser away. */
  #endErasing() {
    for (const layer of [this.paint?.front, this.paint?.behind, this.paint?.ghost]) layer?.canvas.remove();
    this.paint = null;
    this.#hideBrush();
  }

  /** Show part (or all) of the working pixels on the working pictures. */
  #show(box = null) {
    const paint = this.paint;
    const b = box ?? { x: 0, y: 0, width: paint.width, height: paint.height };
    if (paint.ghost) ghostInto(paint.work, paint.ghost.image.data, b);
    for (const layer of [paint.front, paint.behind, paint.ghost]) {
      layer?.canvas.getContext('2d').putImageData(layer.image, 0, 0, b.x, b.y, b.width, b.height);
    }
  }

  /** Show, or stop showing, what is no longer in front: what "Bring back" has to find. */
  #showGhost(on) {
    const paint = this.paint;
    if (!paint || Boolean(paint.ghost) === on) return;
    if (!on) {
      paint.ghost.canvas.remove();
      paint.ghost = null;
      return;
    }
    const canvas = newCanvas(paint.width, paint.height);
    const image = new ImageData(paint.width, paint.height);
    ghostInto(paint.work, image.data);
    canvas.getContext('2d').putImageData(image, 0, 0);
    paint.ghost = { canvas, image };
    this.#attachCanvas();
  }

  /** Keep a step so it can be undone. */
  #remember(step) {
    const paint = this.paint;
    paint.undo.push(step);
    if (paint.undo.length > UNDO) paint.undo.shift();
    paint.lastPatch = null;
  }

  #startStroke(event, stage, box) {
    const paint = this.paint;
    if (event.button !== 0 || paint.saving) return;
    event.preventDefault();
    box.focus({ preventScroll: true });
    const rect = stage.getBoundingClientRect();
    const size = this.#canvasSize;
    // The pointer in pixels of the piece's picture.
    const at = (e) => {
      const p = pointOnLayer(this.fit, { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }, size.width, size.height);
      return { x: p.u * paint.width, y: p.v * paint.height };
    };
    if (paint.patch) {
      this.#takePatch(at(event), paint.action);
      return;
    }
    const before = snapshot(paint.work);
    let touched = null;
    let last = at(event);
    const rub = (a, b) => {
      const changed = brushStroke(paint.work, a, b, paint.size / 2, paint.action);
      if (!changed) return;
      touched = joinBoxes(touched, changed);
      this.#show(changed);
    };
    rub(last, last);
    const move = (e) => {
      const p = at(e);
      rub(last, p);
      last = p;
    };
    const stop = () => {
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', stop);
      box.removeEventListener('pointercancel', stop);
      // Only the part of the picture the stroke changed need be kept to undo it.
      if (touched && this.paint === paint) this.#remember(cropSnapshot(before, touched));
      if (this.paint === paint) this.#refresh();
    };
    box.setPointerCapture(event.pointerId);
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', stop);
    box.addEventListener('pointercancel', stop);
  }

  /** A whole patch of one colour, at a click. */
  #takePatch(point, action) {
    const paint = this.paint;
    const before = snapshot(paint.work);
    const changed = fillPatch(paint.work, point, paint.tolerance, action);
    if (changed) {
      const step = cropSnapshot(before, changed);
      this.#remember(step);
      paint.lastPatch = { point, action, step };
      this.#show(changed);
    }
    this.#refresh();
  }

  /** How alike colours must be to belong to a patch. Changing it takes the last patch again, to try another setting on it. */
  #setTolerance(value) {
    const paint = this.paint;
    if (!paint || paint.saving) return;
    paint.tolerance = Math.max(1, Math.min(120, Math.round(value) || paint.tolerance));
    const last = paint.lastPatch;
    if (last && paint.undo.at(-1) === last.step) {
      this.#undoStroke();
      this.#takePatch(last.point, last.action);
    } else this.#refresh();
  }

  /** The ring that shows the brush, under the pointer. */
  #moveBrush(event, stage) {
    const ring = this.element?.querySelector('[data-brush]');
    const paint = this.paint;
    if (!ring || !paint || paint.patch) return;
    const rect = stage.getBoundingClientRect();
    ring.hidden = false;
    ring.style.left = `${event.clientX - rect.left}px`;
    ring.style.top = `${event.clientY - rect.top}px`;
    // The brush is round on the picture: on a piece that was stretched, or turned, so is its ring.
    ring.style.width = `${(paint.size / paint.width) * this.fit.w * rect.width}px`;
    ring.style.height = `${(paint.size / paint.height) * this.fit.h * rect.height}px`;
    ring.style.transform = `translate(-50%, -50%) rotate(${this.fit.rot}deg)`;
  }

  #hideBrush() {
    const ring = this.element?.querySelector('[data-brush]');
    if (ring) ring.hidden = true;
  }

  #undoStroke() {
    const paint = this.paint;
    if (!paint?.undo.length || paint.saving) return;
    const step = paint.undo.pop();
    paint.lastPatch = null;
    putSnapshot(paint.work, step);
    this.#show(step);
  }

  static #onErase() {
    return this.beginErasing();
  }

  /** Which of the three things the pointer does. */
  static #onTool(event, target) {
    const paint = this.paint;
    const action = target.dataset.tool;
    if (!paint || !ACTIONS.includes(action) || (action === 'behind' && !paint.behind)) return;
    paint.action = action;
    this.#showGhost(action === 'restore');
    this.#refresh();
  }

  /** How it does it: with a brush, or a whole patch of one colour at a click. */
  static #onHow(event, target) {
    if (!this.paint) return;
    this.paint.patch = target.dataset.how === 'patch';
    this.#hideBrush();
    this.#refresh();
  }

  static #onUndoStroke() {
    this.#undoStroke();
    this.#refresh();
  }

  /** Bring everything back to the front, erased or sent behind (one step, which can be undone). */
  static #onRestoreAll() {
    const paint = this.paint;
    if (!paint || paint.saving) return;
    this.#remember(snapshot(paint.work));
    bringAllBack(paint.work);
    this.#show();
    this.#refresh();
  }

  static #onCancelErasing() {
    this.#endErasing();
    this.#refresh();
  }

  /**
   * Save the work: the picture in front as a new file, and the part sent behind the body as another. The first picture
   * is kept, so anything can be brought back later.
   */
  static async #onSaveErasing() {
    const paint = this.paint;
    if (!paint || paint.saving) return;
    const piece = this.piece;
    if (sameAsSnapshot(paint.work, paint.begun)) {
      // Nothing was done.
      this.#endErasing();
      return this.#refresh();
    }
    paint.saving = true;
    this.#refresh();
    try {
      const state = workState(paint.work);
      const folder = `${storageRoot()}/pieces/${piece.slot}`;
      const stamp = foundry.utils.randomID(6);
      // With everything back in front, the piece is simply its first picture again.
      const src = state.changed ? await upload(await encode(paint.front.canvas), folder, `${piece.id}-${stamp}`) : paint.baseline;
      const behind = state.behind && paint.behind ? await upload(await encode(paint.behind.canvas), folder, `${piece.id}-behind-${stamp}`) : null;
      await updateLibrary((library) => {
        const p = library.pieces[piece.id];
        if (!p) return;
        p.src = src;
        p.original = state.changed ? paint.baseline : null;
        // An image behind the body that is the piece's own is not this window's to change.
        if (paint.behind) Object.assign(p, { behind, sent: Boolean(behind) });
      });
      ui.notifications.info(fmt(state.changed ? 'Erase.Saved' : 'Erase.Restored', { name: piece.name }));
      this.#endErasing();
      // The piece's picture changed: draw the window again, where it was.
      await this.#redraw();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
      paint.saving = false;
      if (this.rendered) this.#refresh();
    }
  }

  /* ---- saving the placement --------------------------------------------------------------------------------------- */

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
    this.pinning = false;
    return this.render();
  }
}
