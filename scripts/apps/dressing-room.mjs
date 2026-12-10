/**
 * A character's dressing room: pick a base, put pieces on and take them off, save outfits, frame the token, and apply
 * the result to the character's portrait and token.
 *
 * The window works on a copy of the look: nothing changes on the character until Apply.
 */
import { FLAG, MODULE_ID, TEMPLATES, fmt, loc } from '../constants.mjs';
import { cleanFrame } from '../core/fit.mjs';
import { lookHash, tidyWear, toggleWear, tokenFrameOf, wardrobe } from '../core/library.mjs';
import { frameStyle, renderPreview } from '../compose.mjs';
import { applyLook, removeLook } from '../bake.mjs';
import { canDress, deleteOutfit, getLibrary, getLook, getOutfits, saveOutfit, updateLibrary } from '../store.mjs';
import { FitEditor } from './fit-editor.mjs';
import { Library } from './library.mjs';

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const sameWear = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
const sameFrame = (a, b) => (!a && !b) || (a && b && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) < 1e-6));

export class DressingRoom extends HandlebarsApplicationMixin(ApplicationV2) {
  static #open = new Map();

  /** Open a character's dressing room (one window each). */
  static open(actor) {
    if (!canDress(actor)) {
      ui.notifications.warn(loc('Error.NotAllowed'));
      return null;
    }
    const app = this.#open.get(actor.uuid) ?? new this({ actor });
    this.#open.set(actor.uuid, app);
    return app.render({ force: true });
  }

  /** Redraw every open dressing room (the library changed). */
  static refreshAll() {
    for (const app of this.#open.values()) if (app.rendered) app.render();
  }

  /** Redraw an actor's dressing room, if open (its pictures or outfits changed, here or on another client). */
  static refreshFor(actor) {
    const app = this.#open.get(actor.uuid);
    if (app?.rendered && !app.busy) app.render();
  }

  constructor({ actor, ...options } = {}) {
    super({ id: `${MODULE_ID}-${actor.uuid.replace(/\./g, '-')}`, ...options });
    this.actor = actor;
    this.look = getLook(actor);
    this.framing = false;
    this.busy = false;
  }

  static DEFAULT_OPTIONS = {
    classes: [MODULE_ID, 'dr-room'],
    window: { icon: 'fa-solid fa-shirt', resizable: true },
    position: { width: 940, height: 760 },
    actions: {
      wear: DressingRoom.#onWear,
      clearSlot: DressingRoom.#onClearSlot,
      fit: DressingRoom.#onFit,
      apply: DressingRoom.#onApply,
      restore: DressingRoom.#onRestore,
      saveOutfit: DressingRoom.#onSaveOutfit,
      tryOutfit: DressingRoom.#onTryOutfit,
      wearOutfit: DressingRoom.#onWearOutfit,
      deleteOutfit: DressingRoom.#onDeleteOutfit,
      frame: DressingRoom.#onFrame,
      resetFrame: DressingRoom.#onResetFrame,
      frameDefault: DressingRoom.#onFrameDefault,
      library: DressingRoom.#onLibrary
    }
  };

  static PARTS = { body: { template: `${TEMPLATES}/dressing-room.hbs` } };

  /** The title names the character, who may be renamed while the window is open. */
  _configureRenderOptions(options) {
    options.window = { ...options.window, title: this.title };
    super._configureRenderOptions(options);
  }

  get title() {
    return fmt('Room.Title', { name: this.actor.name });
  }

  /** The look on show: the working copy, started from the first base when the character has none yet. */
  #working(library) {
    if (!this.look || !library.bases[this.look.base]) {
      const base = Object.keys(library.bases)[0];
      this.look = base ? { base, wear: this.look?.wear ?? [], tokenMode: this.look?.tokenMode ?? 'frame', tokenFrame: null } : null;
    }
    if (this.look) this.look.wear = tidyWear(library, this.look.wear);
    return this.look;
  }

  /** Whether the working look differs from the one the character wears. */
  #changed() {
    const saved = getLook(this.actor);
    if (!this.look) return false;
    if (!saved) return true;
    return saved.base !== this.look.base || !sameWear(saved.wear, this.look.wear) || saved.tokenMode !== this.look.tokenMode
      || !sameFrame(saved.tokenFrame, this.look.tokenFrame);
  }

  async _prepareContext() {
    const library = getLibrary();
    const look = this.#working(library);
    const context = { isGM: game.user.isGM, busy: this.busy, hasBase: Boolean(look), actor: this.actor };
    if (!look) return context;

    const base = library.bases[look.base];
    const worn = new Set(look.wear);
    const saved = getLook(this.actor);
    const frame = tokenFrameOf(library, { ...look, tokenMode: 'frame' });
    Object.assign(context, {
      base,
      bases: Object.values(library.bases).map((b) => ({ id: b.id, name: b.name, selected: b.id === base.id })),
      manyBases: Object.keys(library.bases).length > 1,
      slots: wardrobe(library, base.id).filter((row) => row.pieces.length).map(({ slot, pieces }) => ({
        ...slot,
        empty: !pieces.some((p) => worn.has(p.piece.id)),
        pieces: pieces.map(({ piece, fitted }) => ({ ...piece, fitted, worn: worn.has(piece.id) }))
      })),
      noPieces: !Object.keys(library.pieces).length,
      outfits: getOutfits(this.actor).map((o) => ({ ...o, active: (!o.base || o.base === look.base) && sameWear(tidyWear(library, o.wear), look.wear) })),
      tokenMode: look.tokenMode,
      tokenFrame: look.tokenMode === 'frame',
      frameStyle: frame ? frameStyle(frame) : '',
      framing: this.framing && look.tokenMode === 'frame',
      ownFrame: Boolean(look.tokenFrame),
      changed: this.#changed(),
      dressed: Boolean(saved),
      shown: Boolean(saved) && this.actor.getFlag(MODULE_ID, FLAG.baked)?.portrait === this.actor.img
    });
    return context;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const el = this.element;
    el.querySelector('[name="base"]')?.addEventListener('change', (e) => {
      this.look.base = e.currentTarget.value;
      // Another figure: its own frame.
      this.look.tokenFrame = null;
      this.render();
    });
    el.querySelector('[name="tokenMode"]')?.addEventListener('change', (e) => {
      this.look.tokenMode = e.currentTarget.value === 'figure' ? 'figure' : 'frame';
      this.render();
    });
    const frame = el.querySelector('[data-frame]');
    frame?.addEventListener('pointerdown', (event) => this.#dragFrame(event, frame));

    // The look, drawn as its portrait will be. The same canvas goes back after each redraw of the window, showing the
    // last look until the new one is drawn.
    const stage = el.querySelector('[data-stage]');
    if (stage) {
      stage.prepend(this.#canvas);
      this.#resize?.disconnect();
      this.#resize = new ResizeObserver(() => this.#paintSoon());
      this.#resize.observe(stage);
      this.#paint();
    }
  }

  _onClose(options) {
    DressingRoom.#open.delete(this.actor.uuid);
    this.#resize?.disconnect();
    clearTimeout(this.#soon);
    super._onClose(options);
  }

  /* ---- the picture ------------------------------------------------------------------------------------------------ */

  #canvas = Object.assign(document.createElement('canvas'), { className: 'dr-layer dr-look', width: 1, height: 1 });
  #resize = null;
  #soon = null;
  /** What the canvas shows: the look's hash and the size it was drawn at. */
  #painted = '';
  #painting = 0;

  #paintSoon() {
    clearTimeout(this.#soon);
    this.#soon = setTimeout(() => this.#paint(), 150);
  }

  async #paint() {
    const stage = this.element?.querySelector('[data-stage]');
    const library = getLibrary();
    const look = this.look;
    if (!stage || !look) return;
    const side = Math.round(Math.max(stage.clientWidth, stage.clientHeight) * (window.devicePixelRatio || 1));
    if (!(side > 0)) return;
    const key = `${lookHash(library, look, {})}|${side}`;
    if (key === this.#painted) return;
    const turn = ++this.#painting;
    try {
      const drawn = await renderPreview(library, { ...look, wear: [...look.wear] }, side);
      if (turn !== this.#painting || !drawn) return;
      this.#canvas.width = drawn.width;
      this.#canvas.height = drawn.height;
      this.#canvas.getContext('2d').drawImage(drawn, 0, 0);
      this.#painted = key;
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
    }
  }

  /* ---- the token's frame ------------------------------------------------------------------------------------------ */

  /** Move the frame, or size it from its corner (it stays a square in pixels). */
  #dragFrame(event, frameEl) {
    if (event.button !== 0 || !this.framing) return;
    event.preventDefault();
    const library = getLibrary();
    const stage = frameEl.parentElement.getBoundingClientRect();
    const start = { ...tokenFrameOf(library, { ...this.look, tokenMode: 'frame' }) };
    const sizing = Boolean(event.target.closest('[data-handle]'));
    const at = (e) => ({ x: (e.clientX - stage.left) / stage.width, y: (e.clientY - stage.top) / stage.height });
    const from = at(event);
    const frame = { ...start };
    const move = (e) => {
      const p = at(e);
      if (sizing) {
        const px = Math.max(12, (p.x - start.x) * stage.width, (p.y - start.y) * stage.height);
        frame.w = px / stage.width;
        frame.h = px / stage.height;
      } else {
        frame.x = start.x + p.x - from.x;
        frame.y = start.y + p.y - from.y;
      }
      frameEl.style.cssText = frameStyle(frame);
    };
    const stop = () => {
      frameEl.removeEventListener('pointermove', move);
      frameEl.removeEventListener('pointerup', stop);
      frameEl.removeEventListener('pointercancel', stop);
      this.look.tokenFrame = cleanFrame(frame);
      this.render();
    };
    frameEl.setPointerCapture(event.pointerId);
    frameEl.addEventListener('pointermove', move);
    frameEl.addEventListener('pointerup', stop);
    frameEl.addEventListener('pointercancel', stop);
  }

  static #onFrame() {
    this.framing = !this.framing;
    this.render();
  }

  static #onResetFrame() {
    this.look.tokenFrame = null;
    this.render();
  }

  /** Make this frame the base's usual one (GM). */
  static async #onFrameDefault() {
    const frame = cleanFrame(this.look.tokenFrame);
    if (!frame) return;
    const baseId = this.look.base;
    await updateLibrary((library) => {
      if (library.bases[baseId]) library.bases[baseId].token = frame;
    });
    this.look.tokenFrame = null;
    ui.notifications.info(loc('Room.FrameSaved'));
    this.render();
  }

  /* ---- pieces ----------------------------------------------------------------------------------------------------- */

  static #onWear(event, target) {
    this.look.wear = toggleWear(getLibrary(), this.look.wear, target.closest('[data-piece]').dataset.piece);
    this.render();
  }

  static #onClearSlot(event, target) {
    const library = getLibrary();
    const slot = target.closest('[data-slot]').dataset.slot;
    this.look.wear = this.look.wear.filter((id) => library.pieces[id]?.slot !== slot);
    this.render();
  }

  static #onFit(event, target) {
    event.stopPropagation();
    FitEditor.open({ pieces: [target.closest('[data-piece]').dataset.piece], base: this.look.base });
  }

  static #onLibrary() {
    Library.open();
  }

  /* ---- outfits ---------------------------------------------------------------------------------------------------- */

  static async #onSaveOutfit() {
    const data = await DialogV2.input({
      window: { title: loc('Room.SaveOutfit'), icon: 'fa-solid fa-floppy-disk' },
      content: `<div class="form-group"><label>${loc('Room.OutfitName')}</label><div class="form-fields"><input type="text" name="name" autofocus required></div></div>`,
      ok: { label: loc('Room.Save') },
      rejectClose: false
    });
    const name = String(data?.name ?? '').trim();
    if (!name) return;
    await saveOutfit(this.actor, name, this.look);
    this.render();
  }

  #outfit(target) {
    return getOutfits(this.actor).find((o) => o.id === target.closest('[data-outfit]').dataset.outfit);
  }

  #putOn(outfit) {
    const library = getLibrary();
    if (outfit.base && library.bases[outfit.base] && outfit.base !== this.look.base) {
      this.look.base = outfit.base;
      this.look.tokenFrame = null;
    }
    this.look.wear = tidyWear(library, outfit.wear);
  }

  static #onTryOutfit(event, target) {
    const outfit = this.#outfit(target);
    if (!outfit) return;
    this.#putOn(outfit);
    this.render();
  }

  static async #onWearOutfit(event, target) {
    const outfit = this.#outfit(target);
    if (!outfit) return;
    this.#putOn(outfit);
    await this.#apply();
  }

  static async #onDeleteOutfit(event, target) {
    const outfit = this.#outfit(target);
    if (!outfit) return;
    await deleteOutfit(this.actor, outfit.id);
    this.render();
  }

  /* ---- applying --------------------------------------------------------------------------------------------------- */

  async #apply() {
    if (this.busy || !this.look) return;
    this.busy = true;
    await this.render();
    try {
      const result = await applyLook(this.actor, this.look);
      if (result === 'done') ui.notifications.info(fmt('Room.Applied', { name: this.actor.name }));
      else ui.notifications.info(loc(result === 'asked' ? 'Room.Asked' : 'Room.Waiting'));
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    } finally {
      this.busy = false;
      if (this.rendered) this.render();
    }
  }

  static async #onApply() {
    await this.#apply();
  }

  static async #onRestore() {
    const yes = await DialogV2.confirm({
      window: { title: loc('Room.Restore'), icon: 'fa-solid fa-rotate-left' },
      content: `<p>${fmt('Room.RestoreAsk', { name: foundry.utils.escapeHTML(this.actor.name) })}</p>`,
      rejectClose: false
    });
    if (!yes) return;
    try {
      await removeLook(this.actor);
      this.look = null;
      this.framing = false;
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`${loc('Title')}: ${err.message}`);
    }
    if (this.rendered) this.render();
  }
}
