export const MODULE_ID = 'dressing-room';

/** The module's flags on an actor. */
export const FLAG = Object.freeze({
  /** The look being worn: `{ base, wear, tokenMode, tokenFrame }` (core/library.mjs). */
  look: 'look',
  /** Saved outfits: `[{ id, name, wear }]`. */
  outfits: 'outfits',
  /** The pictures the actor shows: `{ hash, portrait, token, focus }`. */
  baked: 'baked',
  /** Every look made for this actor so far, by hash: `{ [hash]: { portrait, token, focus } }`. */
  made: 'made',
  /** The art the actor had before its first look: `{ img, token }`. */
  original: 'original'
});

export const SETTING = Object.freeze({
  library: 'library',
  portraitSize: 'portraitSize',
  tokenSize: 'tokenSize',
  importSize: 'importSize',
  playersChange: 'playersChange',
  sheetFocus: 'sheetFocus',
  /** The Gamemaster's Gemini API key: a client setting, kept in the browser and never in the world. */
  geminiKey: 'geminiKey',
  geminiModel: 'geminiModel',
  geminiSize: 'geminiSize'
});

export const SOCKET = `module.${MODULE_ID}`;

export const loc = (key) => game.i18n.localize(`DRESSINGROOM.${key}`);
export const fmt = (key, data) => game.i18n.format(`DRESSINGROOM.${key}`, data);

/** The module's templates folder. */
export const TEMPLATES = `modules/${MODULE_ID}/templates`;
