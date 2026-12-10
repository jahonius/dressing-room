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
 * And it **finishes** a piece (core/finish.mjs): the shadow it casts, its edge and its colours, shown on the stage as
 * they will be drawn. A piece an image generator drew can have its colours matched to the base's.
 *
 * Given several pieces (fresh from a sheet), it steps through them one after another.
 */
import { MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { FULL, cleanFit, enlargement, fitLike, fitMatrix, fitWithPointAt, invertMatrix, layerPoint, pointOnLayer, proportionalHeight } from '../core/fit.mjs';
import { COLOURS, changesPicture, cleanFinish, figurePairs, finishKey, fullFinish, measureMatch } from '../core/finish.mjs';
import { drawnUnder, startingFit } from '../core/library.mjs';
import {
  ACTIONS, bringAllBack, brushStroke, cropSnapshot, fillPatch, ghostInto, joinBoxes, putSnapshot, sameAsSnapshot, snapshot,
  startWork, workState
} from '../core/paint.mjs';
import { drawLayers, finishedPicture, layerSources, layerStyle } from '../compose.mjs';
import { encode, loadImage, loadedImage, newCanvas, readPixels, upload } from '../images.mjs';
import { getLibrary, outputSettings, storageRoot, updateLibrary } from '../store.mjs';

/** A piece's finished picture is shown at no more than this many pixels. */
const FINISHED_PIXELS = 6e6;
/** A piece shown this much larger than its own picture is said to look soft. */
const SOFT = 1.25;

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
    /** The finish being worked on: `{finish, saving, measuring, note}`, or null. */
    this.finishing = null;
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
      saveErasing: FitEditor.#onSaveErasing,
      finish: FitEditor.#onFinish,
      matchBase: FitEditor.#onMatchBase,
      resetColours: FitEditor.#onResetColours,
      cancelFinish: FitEditor.#onCancelFinish,
      saveFinish: FitEditor.#onSaveFinish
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
      // A piece an image generator drew shows the figure too, as it drew it: its colours can be measured.
      canMatch: Boolean(piece.drawnOn && piece.original && library.bases[piece.drawnOn] && piece.fits?.[piece.drawnOn]),
      // And what is left of that figure round it can be taken out.
      canSeparate: Boolean(drawnUnder(library, piece)),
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

    // The finish: its sliders, the piece's finished picture in place of its own, and the shadow it casts.
    for (const input of el.querySelectorAll('[data-finish]')) input.addEventListener('input', () => this.#onFinishInput(input));
    stage.querySelector('[data-piece]').after(this.#finishedEl);
    stage.querySelector('img.dr-base').after(this.#shadeEl);
    this.#finishedKey = '';
    this.#drawFinished();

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
    this.finishing = null;
    clearTimeout(this.#finishTimer);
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
    // With a finish that changes the piece's picture, the finished one is shown instead (once it is drawn).
    const finished = !paint && Boolean(this.#finishedKey);
    if (piece) {
      piece.style.opacity = String(this.opacity);
      piece.hidden = Boolean(paint) || finished;
    }
    this.#finishedEl.hidden = !finished;
    this.#finishedEl.style.opacity = String(this.opacity);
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

    // Placing, erasing or finishing: each has its own part of the panel and its own buttons at the foot.
    const mode = paint ? 'erase' : this.finishing ? 'finish' : 'place';
    for (const node of el.querySelectorAll('[data-mode]')) node.hidden = node.dataset.mode !== mode;
    // A shadow is drawn at the next frame; one that is no longer wanted goes at once.
    if (paint || !this.#finish?.shadow) this.#shadeEl.hidden = true;
    this.#shadeSoon();
    this.#showFinishPanel();
    // A piece stretched past what its picture holds looks soft.
    const soft = el.querySelector('[data-soft-note]');
    if (soft) {
      const k = mode === 'place' ? enlargement(this.fit, this.#pieceSize, this.base, outputSettings()) : null;
      const where = k ? (k.token >= k.portrait ? 'Token' : 'Portrait') : null;
      const times = k ? Math.max(k.token, k.portrait) : 0;
      soft.hidden = !(times > SOFT);
      if (times > SOFT) soft.textContent = fmt(`Fit.Soft${where}`, { times: times.toFixed(1) });
    }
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
    this.finishing = null;
    return this.render();
  }

  /* ---- the finish ------------------------------------------------------------------------------------------------- */

  /** The piece's finished picture, on the stage in place of its own. */
  #finishedEl = Object.assign(document.createElement('canvas'), { className: 'dr-layer', hidden: true, width: 1, height: 1 });
  /** The shadow the piece casts on the figure, over the base. */
  #shadeEl = Object.assign(document.createElement('canvas'), { className: 'dr-layer dr-shade', hidden: true, width: 1, height: 1 });
  /** What the finished picture shows ('' while the piece's own is shown). */
  #finishedKey = '';
  #finishTimer = null;
  #shadeFrame = 0;

  /** The finish shown: the one being worked on, else the piece's own. */
  get #finish() {
    return this.finishing ? cleanFinish(this.finishing.finish) : cleanFinish(this.piece?.finish);
  }

  /** Draw the piece's finished picture, when its finish changes the picture. */
  #drawFinished() {
    this.#finishedEl.dataset.follow = '';
    this.#finishedEl.dataset.finished = '';
    const img = this.element?.querySelector('[data-piece]');
    if (!img) return;
    const finish = this.#finish;
    if (!changesPicture(finish)) {
      if (this.#finishedKey) {
        this.#finishedKey = '';
        this.#refresh();
      }
      return;
    }
    if (!img.complete || !img.naturalWidth) {
      img.addEventListener('load', () => this.#drawFinished(), { once: true });
      return;
    }
    const scale = Math.min(1, Math.sqrt(FINISHED_PIXELS / (img.naturalWidth * img.naturalHeight)));
    const under = this.#under(finish);
    const key = `${img.src}|${finishKey(finish, { picture: true })}|${scale}|${under?.image ? under.src : ''}`;
    if (key === this.#finishedKey) return;
    try {
      const out = finishedPicture(img, finish, scale, under);
      const canvas = this.#finishedEl;
      canvas.width = out.width;
      canvas.height = out.height;
      canvas.getContext('2d').drawImage(out.image, 0, 0);
      this.#finishedKey = key;
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
    }
    this.#refresh();
  }

  /**
   * The figure an image generator drew the piece on, laid under it, for a finish that takes it out: with its image
   * once that has loaded (the finished picture is drawn again then). Null when the finish does not take it out.
   */
  #under(finish) {
    if (!cleanFinish(finish)?.separate) return null;
    const under = drawnUnder(getLibrary(), this.piece);
    if (!under) return null;
    const image = loadedImage(under.src);
    if (!image) {
      loadImage(under.src).then(() => {
        if (!this.rendered) return;
        this.#drawFinished();
        this.#shadeSoon();
      }, (err) => console.warn(`${MODULE_ID} |`, err));
    }
    return { ...under, image };
  }

  /** The same, a moment after the last change: working an edge takes a while on a large picture. */
  #drawFinishedSoon() {
    clearTimeout(this.#finishTimer);
    this.#finishTimer = setTimeout(() => this.#drawFinished(), 120);
  }

  #shadeSoon() {
    if (this.#shadeFrame) return;
    this.#shadeFrame = requestAnimationFrame(() => {
      this.#shadeFrame = 0;
      this.#shade();
    });
  }

  /** Draw the shadow the piece casts, where it falls on the figure (and what is behind it). */
  #shade() {
    const canvas = this.#shadeEl;
    const stage = this.element?.querySelector('[data-stage]');
    const finish = this.#finish;
    const on = Boolean(stage && this.fit && !this.paint && finish?.shadow);
    canvas.hidden = !on;
    if (!on) return;
    const baseImg = stage.querySelector('img.dr-base');
    const pieceImg = stage.querySelector('[data-piece]');
    const behindImg = stage.querySelector('[data-behind]');
    // Called again once the pictures are in.
    if (![baseImg, pieceImg, behindImg].every((img) => !img || (img.complete && img.naturalWidth))) return;
    const size = this.#canvasSize;
    const side = Math.min(1024, Math.max(stage.clientWidth, stage.clientHeight) * (window.devicePixelRatio || 1));
    const scale = side / Math.max(size.width, size.height);
    if (!(scale > 0)) return;
    canvas.width = Math.max(1, Math.round(size.width * scale));
    canvas.height = Math.max(1, Math.round(size.height * scale));
    const layers = [];
    const images = [];
    // The figure the piece was drawn on, when its finish takes that out: the shadow is cast by what is left.
    const under = cleanFinish(finish)?.separate ? drawnUnder(getLibrary(), this.piece) : null;
    const extra = under ? { under } : {};
    if (behindImg) {
      layers.push({ kind: 'behind', fit: this.fit, finish, ...extra });
      images.push(behindImg);
    }
    layers.push({ kind: 'base', fit: FULL, finish: null });
    images.push(baseImg);
    layers.push({ kind: 'piece', fit: this.fit, finish, ...extra });
    images.push(pieceImg);
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawLayers(ctx, layers, layerSources(layers, images, size, scale), size, { x: 0, y: 0 }, scale, { shadeOnly: layers.length - 1 });
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      canvas.hidden = true;
    }
  }

  /** The finish's sliders and what they say. */
  #showFinishPanel() {
    const el = this.element;
    const finishing = this.finishing;
    if (!el || !finishing) return;
    const f = finishing.finish;
    const say = {
      shadow: `${Math.round(f.shadow * 100)}%`,
      spread: `${Math.round(f.spread * 100)}%`,
      shrink: `${f.shrink} px`,
      soften: `${f.soften} px`,
      rim: `${f.rim} px`,
      hue: `${f.hue > 0 ? '+' : ''}${f.hue}°`
    };
    for (const k of COLOURS) say[k] ??= `${f[k] > 0 ? '+' : ''}${f[k]}`;
    for (const input of el.querySelectorAll('[data-finish]')) {
      if (input.type === 'checkbox') input.checked = Boolean(f[input.dataset.finish]);
      else if (document.activeElement !== input) input.value = String(f[input.dataset.finish]);
    }
    for (const out of el.querySelectorAll('[data-value]')) out.textContent = say[out.dataset.value] ?? '';
    const note = el.querySelector('[data-match-note]');
    if (note) {
      note.textContent = finishing.measuring ? loc('Finish.Matching') : finishing.note || (f.match ? loc('Finish.MatchOn') : '');
      note.hidden = !note.textContent;
    }
    const match = el.querySelector('[data-action="matchBase"]');
    if (match) match.disabled = finishing.measuring || finishing.saving;
    for (const name of ['cancelFinish', 'saveFinish']) {
      const button = el.querySelector(`[data-action="${name}"]`);
      if (button) button.disabled = finishing.saving;
    }
    el.querySelector('[data-finish-saving]')?.toggleAttribute('hidden', !finishing.saving);
  }

  #onFinishInput(input) {
    const finishing = this.finishing;
    const key = input.dataset.finish;
    if (!finishing || !(key in finishing.finish)) return;
    finishing.finish[key] = input.type === 'checkbox' ? input.checked : Number(input.value) || 0;
    if (COLOURS.includes(key)) finishing.note = '';
    this.#showFinishPanel();
    // The shadow alone is quick to draw again; a change to the picture waits for the slider to rest.
    if (key !== 'shadow' && key !== 'spread') this.#drawFinishedSoon();
    this.#shadeSoon();
  }

  /** Begin finishing the piece: its finish, to change and see before saving. */
  static #onFinish() {
    if (this.paint || this.finishing) return;
    this.finishing = { finish: fullFinish(this.piece.finish), saving: false, measuring: false, note: '' };
    this.pinning = false;
    this.#refresh();
    this.#drawFinished();
  }

  /**
   * Match the piece's colours to the base's: compare the figure as the image generator drew it (in the piece's first
   * picture) with the base it was drawn on, and correct the piece by what that shows.
   */
  static async #onMatchBase() {
    const finishing = this.finishing;
    if (!finishing || finishing.measuring) return;
    const library = getLibrary();
    const piece = this.piece;
    const base = library.bases[piece.drawnOn];
    const fit = piece.fits?.[piece.drawnOn];
    if (!base || !fit || !piece.original) return;
    finishing.measuring = true;
    finishing.note = '';
    this.#showFinishPanel();
    try {
      const [first, now, figure] = await Promise.all([loadImage(piece.original), loadImage(piece.src), loadImage(base.src)]);
      const width = first.naturalWidth;
      const height = first.naturalHeight;
      const read = (draw) => {
        const ctx = newCanvas(width, height).getContext('2d', { willReadFrequently: true });
        draw(ctx);
        return ctx.getImageData(0, 0, width, height).data;
      };
      const bw = base.width || figure.naturalWidth;
      const bh = base.height || figure.naturalHeight;
      // The base, laid under the piece's picture where the piece sits on it.
      const back = invertMatrix(fitMatrix(fit, { width, height }, bw, bh));
      const ok = back && now.naturalWidth === width && now.naturalHeight === height;
      const pairs = ok ? figurePairs(
        read((ctx) => ctx.drawImage(first, 0, 0)),
        read((ctx) => ctx.drawImage(now, 0, 0)),
        read((ctx) => {
          ctx.imageSmoothingQuality = 'high';
          ctx.setTransform(...back);
          ctx.drawImage(figure, 0, 0, bw, bh);
        }),
        width, height
      ) : null;
      const result = pairs ? measureMatch(pairs.source, pairs.target) : null;
      if (this.finishing !== finishing) return;
      if (!result) finishing.note = loc('Finish.MatchNone');
      else {
        finishing.finish.match = { gain: result.gain, bias: result.bias };
        finishing.note = fmt('Finish.Matched', { before: result.before.toFixed(1), after: result.after.toFixed(1) });
      }
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      finishing.note = `${loc('Finish.MatchNone')} (${err.message})`;
    } finally {
      finishing.measuring = false;
    }
    if (this.finishing !== finishing) return;
    this.#showFinishPanel();
    this.#drawFinished();
    this.#shadeSoon();
  }

  static #onResetColours() {
    const finishing = this.finishing;
    if (!finishing) return;
    for (const k of COLOURS) finishing.finish[k] = 0;
    finishing.finish.match = null;
    finishing.note = '';
    this.#showFinishPanel();
    this.#drawFinished();
  }

  static #onCancelFinish() {
    this.finishing = null;
    this.#refresh();
    this.#drawFinished();
  }

  /** Save the finish on the piece: every look that wears it is drawn again. */
  static async #onSaveFinish() {
    const finishing = this.finishing;
    if (!finishing || finishing.saving) return;
    const piece = this.piece;
    const finish = cleanFinish(finishing.finish);
    finishing.saving = true;
    this.#showFinishPanel();
    try {
      await updateLibrary((library) => {
        if (library.pieces[piece.id]) library.pieces[piece.id].finish = finish;
      });
      ui.notifications.info(fmt('Finish.Saved', { name: piece.name }));
      if (this.finishing === finishing) this.finishing = null;
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
      finishing.saving = false;
    }
    if (!this.rendered) return;
    this.#refresh();
    this.#drawFinished();
  }
}
