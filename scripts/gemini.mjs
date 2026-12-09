/**
 * Asking Google's Gemini API for a picture, from this browser (core/gemini.mjs has what is sent and how the reply is
 * read).
 *
 * This is the one place the module sends anything outside the Foundry server, and it does so only when a Gamemaster
 * presses a button that says so: the pictures and words given here go to Google, under the Gamemaster's own API key.
 * The key is a client setting: kept in this browser, never in the world's data, where players could read it.
 */
import { MODULE_ID, SETTING, fmt, loc } from './constants.mjs';
import { DEFAULT_MODEL, SIZES, imageRequest, modelUrl, readReply, replyError } from './core/gemini.mjs';

/** The model can take minutes over a picture; its makers advise waiting at least this long. */
const TIMEOUT = 330000;

/** Something Gemini (or the way to it) said no to: shown to the user as it is, and not a fault in the module. */
export class GeminiError extends Error {
  constructor(message, { status = 0, cancelled = false } = {}) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
    /** The user called it off. */
    this.cancelled = cancelled;
  }
}

export const getKey = () => String(game.settings.get(MODULE_ID, SETTING.geminiKey) ?? '').trim();
export const setKey = (key) => game.settings.set(MODULE_ID, SETTING.geminiKey, String(key ?? '').trim());
export const getModel = () => String(game.settings.get(MODULE_ID, SETTING.geminiModel) ?? '').trim() || DEFAULT_MODEL;
export const getSize = () => {
  const size = game.settings.get(MODULE_ID, SETTING.geminiSize);
  return SIZES.includes(size) ? size : '2K';
};
export const setSize = (size) => game.settings.set(MODULE_ID, SETTING.geminiSize, SIZES.includes(size) ? size : '2K');

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
    reader.onerror = () => reject(reader.error ?? new Error(loc('Error.Encode')));
    reader.readAsDataURL(blob);
  });
}

function fromBase64(data, mime) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * Ask Gemini for a picture.
 * @param {object} ask
 * @param {string} ask.prompt
 * @param {Blob[]} [ask.images]          Pictures to go by. They are sent to Google.
 * @param {string} [ask.aspect]          The shape wanted (core/gemini.mjs `ASPECTS`).
 * @param {string} [ask.size]            '1K', '2K' or '4K'; the chosen setting when omitted.
 * @param {boolean} [ask.transparent]    Ask for a transparent background (the default).
 * @param {object} [options]
 * @param {AbortSignal} [options.signal] To call it off.
 * @returns {Promise<{images: Blob[], text: string}>}  At least one picture; the last is the finished one.
 * @throws {GeminiError} When there is no key, the request is refused, no picture comes back, or it was called off.
 */
export async function askGemini({ prompt, images = [], aspect, size, transparent = true }, { signal } = {}) {
  const key = getKey();
  if (!key) throw new GeminiError(loc('Gemini.NoKey'));
  const body = imageRequest({
    prompt,
    images: await Promise.all(images.map(async (blob) => ({ mime: blob.type || 'image/png', data: await toBase64(blob) }))),
    aspect,
    size: size ?? getSize(),
    transparent
  });
  const control = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    control.abort();
  }, TIMEOUT);
  const stop = () => control.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  let response;
  let reply;
  try {
    response = await fetch(modelUrl(getModel()), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: control.signal,
      // Nothing of the Foundry session goes along. (The page's address does, as with any request a browser makes to
      // another site: a key can be restricted to it on Google's side.)
      credentials: 'omit'
    });
    const text = await response.text();
    try {
      reply = JSON.parse(text);
    } catch {
      reply = text;
    }
  } catch (err) {
    if (signal?.aborted) throw new GeminiError(loc('Gemini.Cancelled'), { cancelled: true });
    if (timedOut) throw new GeminiError(loc('Gemini.TimedOut'));
    // The browser says no more than "failed to fetch": no connection, or the request was blocked on its way.
    console.debug(`${MODULE_ID} |`, err);
    throw new GeminiError(loc('Gemini.Unreachable'));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
  if (!response.ok) {
    const { message, reason } = replyError(response.status, reply);
    const known = { API_KEY_INVALID: 'Gemini.BadKey', RESOURCE_EXHAUSTED: 'Gemini.Quota' }[reason];
    throw new GeminiError(known ? fmt(known, { message }) : fmt('Gemini.Refused', { status: response.status, message }), { status: response.status });
  }
  const { images: made, text, refused } = readReply(reply);
  if (!made.length) {
    const said = text || refused || '';
    throw new GeminiError(said ? fmt('Gemini.NoPictureSaid', { said: said.slice(0, 400) }) : loc('Gemini.NoPicture'), { status: response.status });
  }
  return { images: made.map((image) => fromBase64(image.data, image.mime)), text };
}
