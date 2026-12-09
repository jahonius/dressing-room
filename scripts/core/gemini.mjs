/**
 * Having Google's Gemini image model draw a picture or cut something out of one: what to send it, and how to read
 * what comes back. No DOM and no network here: scripts/gemini.mjs does the sending.
 *
 * The `generateContent` interface (v1beta) is the one used: a browser may call it, and it keeps nothing of what it is
 * sent. (The newer Interactions interface stores each exchange, and its picture features are documented with a header
 * a browser is not allowed to send.)
 */

/** The model asked by default: the first with transparent backgrounds and object extraction. */
export const DEFAULT_MODEL = 'gemini-nano-banana-3';

export const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta';

/** The picture shapes the model draws in, width:height. */
export const ASPECTS = Object.freeze(['1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3', '4:5', '5:4', '8:1', '9:16', '16:9', '21:9']);

/** The picture sizes that can be asked for. (The model also has 8K: more than a piece of a portrait needs.) */
export const SIZES = Object.freeze(['1K', '2K', '4K']);

/** Where a request for a model goes. */
export function modelUrl(model = DEFAULT_MODEL) {
  return `${ENDPOINT}/models/${encodeURIComponent(String(model).trim() || DEFAULT_MODEL)}:generateContent`;
}

/** Of the shapes the model draws in, the one nearest a picture's own. */
export function nearestAspect(width, height) {
  const aspect = width / height;
  let best = ASPECTS[0];
  let fill = 0;
  for (const name of ASPECTS) {
    const [w, h] = name.split(':').map(Number);
    const f = Math.min(aspect / (w / h), w / h / aspect);
    if (f > fill + 1e-9) {
      fill = f;
      best = name;
    }
  }
  return best;
}

/**
 * The body of a request for a picture.
 * @param {object} ask
 * @param {string} ask.prompt                              What to draw.
 * @param {{mime: string, data: string}[]} [ask.images]    Pictures to go by, base64.
 * @param {string} [ask.aspect]                            The shape wanted, one of `ASPECTS`; the model's choice when
 *   omitted (that of the picture it is given).
 * @param {string} [ask.size='2K']                         One of `SIZES`.
 * @param {boolean} [ask.transparent=true]                 Ask for a transparent background (a PNG with alpha).
 */
export function imageRequest({ prompt, images = [], aspect, size = '2K', transparent = true }) {
  const imageConfig = { imageSize: SIZES.includes(size) ? size : '2K' };
  if (ASPECTS.includes(aspect)) imageConfig.aspectRatio = aspect;
  if (transparent) imageConfig.background = 'TRANSPARENT';
  return {
    contents: [{
      parts: [{ text: String(prompt) }, ...images.map((image) => ({ inline_data: { mime_type: image.mime, data: image.data } }))]
    }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig }
  };
}

/**
 * What a reply holds: its pictures (the model's thinking-aloud sketches left out), what it said, and why it gave no
 * picture when it gave none.
 * @returns {{images: {mime: string, data: string}[], text: string, refused: string|null}}
 */
export function readReply(json) {
  const reply = Array.isArray(json) ? json[0] : json;
  const candidate = reply?.candidates?.[0];
  const images = [];
  let text = '';
  for (const part of candidate?.content?.parts ?? []) {
    if (!part || part.thought) continue;
    const inline = part.inlineData ?? part.inline_data;
    if (inline?.data) images.push({ mime: inline.mimeType ?? inline.mime_type ?? 'image/png', data: inline.data });
    else if (typeof part.text === 'string') text += part.text;
  }
  let refused = null;
  if (!images.length) {
    const reason = reply?.promptFeedback?.blockReason ?? candidate?.finishReason ?? null;
    refused = reason && reason !== 'STOP' ? String(reason) : null;
  }
  return { images, text: text.trim(), refused };
}

/**
 * The message in an error reply: Google's own words when it sent any. The body comes as `{error: {…}}`, or as a list
 * holding one such.
 * @param {number} status       The HTTP status.
 * @param {*} body              The reply's body, parsed if it was JSON, or its text.
 * @returns {{message: string, reason: string}}  `reason`: Google's name for the kind of error, when it gave one
 *   ('API_KEY_INVALID', 'RESOURCE_EXHAUSTED', …).
 */
export function replyError(status, body) {
  const first = Array.isArray(body) ? body[0] : body;
  const error = first?.error;
  const info = error?.details?.find?.((d) => d?.reason);
  const message = typeof error?.message === 'string' && error.message.trim() ? error.message.trim()
    : typeof body === 'string' && body.trim() ? body.trim().slice(0, 300) : `HTTP ${status}`;
  return { message, reason: String(info?.reason ?? error?.status ?? '') };
}
