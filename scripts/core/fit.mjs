/**
 * Where a layer sits on a base, and which part of the finished figure a picture shows. No DOM.
 *
 * Everything is measured against the base's canvas, as fractions, so the numbers hold whatever size the images are:
 *
 *  - A **fit** places a layer: `x`,`y` is the layer's centre (fractions of the canvas' width and height), `w`,`h` its
 *    size (the same fractions), `rot` a rotation in degrees about the centre, `flip` a mirror left-to-right.
 *    A layer drawn on the same canvas as the base (the usual way to supply layers) is simply `FULL`.
 *  - A **frame** is a rectangle `{x, y, w, h}` (top-left corner and size, the same fractions): the part of the figure a
 *    token shows.
 */

/** The fit of a layer drawn on the base's own canvas. */
export const FULL = Object.freeze({ x: 0.5, y: 0.5, w: 1, h: 1, rot: 0, flip: false });

const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** A complete, valid fit from whatever was stored. */
export function cleanFit(fit) {
  if (!fit || typeof fit !== 'object') return { ...FULL };
  return {
    x: num(fit.x, 0.5),
    y: num(fit.y, 0.5),
    w: Math.max(0.001, Math.abs(num(fit.w, 1))),
    h: Math.max(0.001, Math.abs(num(fit.h, 1))),
    rot: ((num(fit.rot, 0) + 180) % 360 + 360) % 360 - 180,
    flip: Boolean(fit.flip)
  };
}

/** A valid frame, or null. */
export function cleanFrame(frame) {
  if (!frame || typeof frame !== 'object') return null;
  const w = num(frame.w, 0);
  const h = num(frame.h, 0);
  if (!(w > 0) || !(h > 0)) return null;
  return { x: num(frame.x, 0), y: num(frame.y, 0), w, h };
}

/**
 * The height (as a fraction of the canvas) that keeps a layer's own proportions at a given width.
 * @param {number} w  Width as a fraction of the canvas' width.
 * @param {{width: number, height: number}} layer  The layer image's size in pixels.
 * @param {{width: number, height: number}} base   The base canvas' size in pixels.
 */
export function proportionalHeight(w, layer, base) {
  return w * (base.width / base.height) * (layer.height / layer.width);
}

/**
 * Whether a layer was drawn on the base's canvas: same proportions, within 2%.
 */
export function sameCanvas(layer, base) {
  if (!layer?.width || !layer?.height || !base?.width || !base?.height) return false;
  const a = layer.width / layer.height;
  const b = base.width / base.height;
  return Math.abs(a - b) / b < 0.02;
}

/**
 * Where a layer goes before anyone has placed it: over the whole canvas when it was drawn on the base's canvas,
 * otherwise as large as fits, centred.
 */
export function defaultFit(layer, base) {
  if (!layer?.width || !layer?.height || !base?.width || !base?.height || sameCanvas(layer, base)) return { ...FULL };
  const w = Math.min(1, (layer.width / layer.height) / (base.width / base.height));
  return { x: 0.5, y: 0.5, w, h: proportionalHeight(w, layer, base), rot: 0, flip: false };
}

/**
 * A starting fit for a layer taken from the same sheet as one already placed: drawn at the same scale, so the same
 * pixels-per-canvas, centred where the other one is.
 * @param {{width: number, height: number}} layer
 * @param {{width: number, height: number}} like      The layer already placed.
 * @param {object} likeFit                            Its fit.
 * @param {{width: number, height: number}} base
 */
export function fitLike(layer, like, likeFit, base) {
  const f = cleanFit(likeFit);
  const w = f.w * (layer.width / like.width);
  return { x: f.x, y: f.y, w, h: proportionalHeight(w, layer, base) * (f.h / proportionalHeight(f.w, like, base)), rot: f.rot, flip: f.flip };
}

/**
 * The four corners of a placed layer, in canvas pixels: top-left, top-right, bottom-right, bottom-left (of the layer
 * as drawn, before the mirror).
 */
export function fitCorners(fit, width, height) {
  const f = cleanFit(fit);
  const cx = f.x * width;
  const cy = f.y * height;
  const hw = (f.w * width) / 2;
  const hh = (f.h * height) / 2;
  const rad = (f.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([px, py]) => ({ x: cx + px * cos - py * sin, y: cy + px * sin + py * cos }));
}

/** The upright box around a placed layer, in canvas pixels: `{x, y, width, height}`. */
export function fitBox(fit, width, height) {
  const pts = fitCorners(fit, width, height);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The box around several pixel boxes. */
export function unionBox(boxes) {
  const list = boxes.filter(Boolean);
  if (!list.length) return null;
  const x = Math.min(...list.map((b) => b.x));
  const y = Math.min(...list.map((b) => b.y));
  return { x, y, width: Math.max(...list.map((b) => b.x + b.width)) - x, height: Math.max(...list.map((b) => b.y + b.height)) - y };
}

/**
 * The 2D-canvas transform that draws a layer image (its own pixel size `layer.width`×`layer.height`, drawn at 0,0)
 * into canvas pixels: `[a, b, c, d, e, f]` for `ctx.transform(...)`.
 */
export function fitMatrix(fit, layer, width, height) {
  const f = cleanFit(fit);
  const sx = ((f.w * width) / layer.width) * (f.flip ? -1 : 1);
  const sy = (f.h * height) / layer.height;
  const rad = (f.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // translate(centre) · rotate · scale · translate(-half the layer)
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const e = f.x * width - (a * layer.width) / 2 - (c * layer.height) / 2;
  const g = f.y * height - (b * layer.width) / 2 - (d * layer.height) / 2;
  return [a, b, c, d, e, g];
}

/**
 * Where a point of a placed layer falls on the canvas.
 * @param {object} fit
 * @param {{u: number, v: number}} point  The point as fractions of the layer image: 0,0 is its top-left corner, 1,1 its
 *   bottom-right (of the image itself, before the mirror).
 * @param {number} width   The canvas' width in pixels.
 * @param {number} height  The canvas' height in pixels.
 * @returns {{x: number, y: number}} Fractions of the canvas.
 */
export function layerPoint(fit, point, width, height) {
  const f = cleanFit(fit);
  const dx = (point.u - 0.5) * f.w * width * (f.flip ? -1 : 1);
  const dy = (point.v - 0.5) * f.h * height;
  const rad = (f.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: f.x + (dx * cos - dy * sin) / width, y: f.y + (dx * sin + dy * cos) / height };
}

/**
 * The reverse of `layerPoint`: which point of a placed layer lies under a point of the canvas. Outside the layer the
 * result is outside 0–1.
 * @param {object} fit
 * @param {{x: number, y: number}} point  Fractions of the canvas.
 * @returns {{u: number, v: number}} Fractions of the layer image.
 */
export function pointOnLayer(fit, point, width, height) {
  const f = cleanFit(fit);
  const px = (point.x - f.x) * width;
  const py = (point.y - f.y) * height;
  const rad = (f.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = px * cos + py * sin;
  const ly = -px * sin + py * cos;
  return { u: (lx / (f.w * width)) * (f.flip ? -1 : 1) + 0.5, v: ly / (f.h * height) + 0.5 };
}

/**
 * Move a fit so that a point of the layer lies on a given point of the canvas. Its size, turn and mirror are kept:
 * this is what holds a pinned spot still while the layer is sized or turned around it.
 * @param {object} fit
 * @param {{u: number, v: number}} point   The point of the layer.
 * @param {{x: number, y: number}} target  Where it should be, as fractions of the canvas.
 */
export function fitWithPointAt(fit, point, target, width, height) {
  const f = cleanFit(fit);
  const now = layerPoint(f, point, width, height);
  return { ...f, x: f.x + target.x - now.x, y: f.y + target.y - now.y };
}

/**
 * A token's starting frame for a base: a square over the top of the figure, as wide as the figure (head and
 * shoulders for a standing figure), the whole canvas' width at most.
 * @param {{x: number, y: number, w: number, h: number}|null} bounds  The figure's box on the canvas, as fractions.
 * @param {{width: number, height: number}} base
 */
export function defaultTokenFrame(bounds, base) {
  const b = cleanFrame(bounds) ?? { x: 0, y: 0, w: 1, h: 1 };
  const aspect = base.width / base.height;
  // A square in pixels: w·width = h·height.
  let w = Math.min(b.w * 0.9, b.h / aspect, 1 / Math.max(1, aspect));
  if (!(w > 0)) w = Math.min(1, 1 / aspect);
  const h = w * aspect;
  const x = b.x + b.w / 2 - w / 2;
  const y = Math.max(b.y - h * 0.04, Math.min(0, b.y));
  return { x, y, w, h };
}

/**
 * Size a picture of part of the figure.
 * @param {{x: number, y: number, w: number, h: number}} frame  The part shown, as fractions of the canvas.
 * @param {{width: number, height: number}} base
 * @param {number} maxSide  The longest side of the picture, in pixels. The picture is never larger than its source.
 * @returns {{x: number, y: number, width: number, height: number, scale: number, outWidth: number, outHeight: number}}
 *   The source box in canvas pixels, the scale from canvas pixels to picture pixels, and the picture's size.
 */
export function framePlan(frame, base, maxSide) {
  const x = frame.x * base.width;
  const y = frame.y * base.height;
  const width = frame.w * base.width;
  const height = frame.h * base.height;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { x, y, width, height, scale, outWidth: Math.max(1, Math.round(width * scale)), outHeight: Math.max(1, Math.round(height * scale)) };
}

/** Grow a frame by a fraction of its longer side (in pixels) all round. */
export function padFrame(frame, base, pad = 0.03) {
  const px = Math.max(frame.w * base.width, frame.h * base.height) * pad;
  const dx = px / base.width;
  const dy = px / base.height;
  return { x: frame.x - dx, y: frame.y - dy, w: frame.w + dx * 2, h: frame.h + dy * 2 };
}

/**
 * Where a point of the figure falls in a picture of a frame, as fractions of the picture (0–1, clamped).
 * Used to tell a sheet which part of a tall portrait to show.
 */
export function pointInFrame(point, frame) {
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return { x: clamp((point.x - frame.x) / frame.w), y: clamp((point.y - frame.y) / frame.h) };
}

/**
 * The CSS `object-position` (two percentages) that shows a given point of an image in the middle of a box the image
 * covers (`object-fit: cover`), as nearly as the image's edges allow.
 * @param {{x: number, y: number}} focus  The point, as fractions of the image.
 * @param {{width: number, height: number}} image  The image's size.
 * @param {{width: number, height: number}} box    The box's size.
 * @returns {{x: number, y: number}} Percentages (0–100).
 */
export function coverPosition(focus, image, box) {
  if (!(image.width > 0) || !(image.height > 0) || !(box.width > 0) || !(box.height > 0)) return { x: 50, y: 50 };
  const scale = Math.max(box.width / image.width, box.height / image.height);
  const axis = (f, size, boxSize) => {
    const spare = size * scale - boxSize;
    if (spare <= 0.5) return 50;
    const offset = Math.max(0, Math.min(spare, f * size * scale - boxSize / 2));
    return (offset / spare) * 100;
  };
  return { x: axis(focus.x, image.width, box.width), y: axis(focus.y, image.height, box.height) };
}

/**
 * How much a placed piece's picture is enlarged in a look's pictures: output pixels for each pixel of its own. Above 1
 * the picture is stretched past what it holds, and looks soft.
 * @param {object} fit
 * @param {{width: number, height: number}} layer  The piece's picture, in pixels.
 * @param {{width: number, height: number, bounds?: object, token?: object}} base
 * @param {{portrait: number, token: number}} sizes  The pictures' longest sides, in pixels.
 * @returns {{portrait: number, token: number}|null}  Null when a size is unknown.
 */
export function enlargement(fit, layer, base, sizes) {
  if (!layer?.width || !layer?.height || !base?.width || !base?.height) return null;
  const f = cleanFit(fit);
  // Pixels of the base canvas for each of the piece's own.
  const onBase = Math.max((f.w * base.width) / layer.width, (f.h * base.height) / layer.height);
  const figure = padFrame(cleanFrame(base.bounds) ?? { x: 0, y: 0, w: 1, h: 1 }, base, 0.02);
  const token = cleanFrame(base.token) ?? defaultTokenFrame(base.bounds, base);
  return {
    portrait: onBase * framePlan(figure, base, sizes.portrait).scale,
    token: onBase * framePlan(token, base, sizes.token).scale
  };
}

/** The transform that undoes a 2D-canvas transform `[a, b, c, d, e, f]`; null when it cannot be undone. */
export function invertMatrix([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
