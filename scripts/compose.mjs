/**
 * Drawing a look: its layers onto a canvas, and the two pictures made of it (the portrait and the token).
 *
 * A look is drawn larger than the picture it makes (up to `OVERSAMPLE` times, never past the layers' own size) and
 * then shrunk to it by averaging (core/finish.mjs `shrinkPixels`): smooth at any ratio, in any browser. Pieces are drawn
 * with their finish: their edge and colours worked (once per picture and size, and kept for the next drawing), and
 * the shadow they cast on what is under them. A piece an image generator drew on a base can have what is left of that
 * base's figure taken out of it (core/edge.mjs `separateFrom`), with the figure laid under its picture.
 */
import { loc } from './constants.mjs';
import { separateFrom } from './core/edge.mjs';
import { SHADOW_COLOUR, blurPlane, changesPicture, cleanFinish, finishKey, finishPixels, shadowPlan, shrinkPixels } from './core/finish.mjs';
import { alphaBounds } from './core/matte.mjs';
import { fitBox, fitMatrix, framePlan, invertMatrix, padFrame, pointInFrame, unionBox } from './core/fit.mjs';
import { lookLayers, tokenFrameOf } from './core/library.mjs';
import { canvasOf, loadImage, loadedImage, newCanvas } from './images.mjs';

/** How much larger than its picture a look is drawn, before it is shrunk to it. */
const OVERSAMPLE = 3;
/** The most pixels a look is drawn at before shrinking. */
const MAX_WORK = 4096 * 4096;
/** How many pixels of finished pieces are kept for the next drawing. */
const KEEP_PIXELS = 40e6;

/**
 * Load a look's images. A layer whose image can't be loaded is left out (and reported), so one missing file doesn't
 * cost the character the whole picture.
 * @returns {Promise<{layers: object[], images: HTMLImageElement[], missing: string[]}>}
 */
export async function loadLayers(layers, { fresh = false } = {}) {
  // The figures pieces were drawn on, for those that take it out: drawn without it when it can't be loaded.
  const unders = [...new Set(layers.filter((l) => l.under).map((l) => l.under.src))];
  await Promise.allSettled(unders.map((src) => loadImage(src, { fresh })));
  const results = await Promise.allSettled(layers.map((l) => loadImage(l.src, { fresh })));
  const out = { layers: [], images: [], missing: [] };
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      out.layers.push(layers[i]);
      out.images.push(r.value);
    } else out.missing.push(layers[i].src);
  });
  return out;
}

/* ---- finished pieces --------------------------------------------------------------------------------------------- */

/** Finished pictures of pieces, by picture, finish and scale, oldest first. */
const finished = new Map();
let finishedPixels = 0;

function keep(key, canvas) {
  finished.set(key, canvas);
  finishedPixels += canvas.width * canvas.height;
  for (const [k, c] of finished) {
    if (finishedPixels <= KEEP_PIXELS || finished.size <= 1) break;
    finished.delete(k);
    finishedPixels -= c.width * c.height;
  }
}

/** Forget every finished picture (a piece's picture file was replaced under the same name). */
export function forgetFinished() {
  finished.clear();
  finishedPixels = 0;
}

/**
 * The figure a piece was drawn on, laid under the piece's picture at a size of it: RGBA, transparent where there was
 * no figure.
 * @param {{image: CanvasImageSource, fit: object, width: number, height: number}} under  The base's picture, and where
 *   the piece sits on it (core/library.mjs `drawnUnder`).
 * @param {number} pieceWidth   The piece's picture's own size.
 * @param {number} pieceHeight
 * @param {number} width        The size to lay it out at.
 * @param {number} height
 * @returns {Uint8ClampedArray|null}  Null when the piece's place cannot be undone (squashed flat).
 */
export function underPixels(under, pieceWidth, pieceHeight, width, height) {
  const bw = under.width || under.image.naturalWidth || under.image.width;
  const bh = under.height || under.image.naturalHeight || under.image.height;
  const back = invertMatrix(fitMatrix(under.fit, { width: pieceWidth, height: pieceHeight }, bw, bh));
  if (!back) return null;
  const sx = width / pieceWidth;
  const sy = height / pieceHeight;
  const ctx = newCanvas(width, height).getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(back[0] * sx, back[1] * sy, back[2] * sx, back[3] * sy, back[4] * sx, back[5] * sy);
  ctx.drawImage(under.image, 0, 0, bw, bh);
  return ctx.getImageData(0, 0, width, height).data;
}

/**
 * A piece's picture with its edge and colours worked, at a scale (1: its own size): a canvas, kept for the next time
 * it is asked for. The picture itself when its finish changes nothing of it and it need not be made smaller.
 * @param {HTMLImageElement|HTMLCanvasElement} image
 * @param {object|null} finish
 * @param {number} [scale=1]  At most 1.
 * @param {{image: CanvasImageSource|null, src: string, fit: object, width: number, height: number}|null} [under]  The
 *   figure an image generator drew the piece on, for a finish that takes it out (left in when its image is missing).
 * @returns {{image: CanvasImageSource, width: number, height: number}}
 */
export function finishedPicture(image, finish, scale = 1, under = null) {
  const width = image.naturalWidth ?? image.width;
  const height = image.naturalHeight ?? image.height;
  const s = Math.min(1, scale);
  if (!changesPicture(finish) && s > 0.45) return { image, width, height };
  const f = cleanFinish(finish);
  const parted = f?.separate && under?.image ? under : null;
  const fit = parted ? parted.fit : null;
  const key = `${image.src ?? ''}|${width}x${height}|${finishKey(finish, { picture: true })}|${s.toFixed(3)}`
    + (parted ? `|${parted.src}|${[fit.x, fit.y, fit.w, fit.h, fit.rot, fit.flip ? 1 : 0].join(',')}` : '');
  let canvas = finished.get(key);
  if (canvas) {
    // The most recently used goes last.
    finished.delete(key);
    finished.set(key, canvas);
  } else {
    const full = newCanvas(width, height);
    const ctx = full.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    let rgba = ctx.getImageData(0, 0, width, height).data;
    let w = width;
    let h = height;
    if (s < 1) {
      w = Math.max(1, Math.round(width * s));
      h = Math.max(1, Math.round(height * s));
      rgba = shrinkPixels(rgba, width, height, w, h);
    }
    // What is left of the figure goes first, compared with it in the generator's own colours.
    const back = parted ? underPixels(parted, width, height, w, h) : null;
    if (back) separateFrom(rgba, back, w, h, { match: f.match, reach: 6 * s });
    finishPixels(rgba, w, h, finish, { scale: s });
    canvas = canvasOf(rgba, w, h);
    if (image.src) keep(key, canvas);
  }
  return { image: canvas, width: canvas.width, height: canvas.height };
}

/** The scale to work a picture at, in steps (a window resized a little uses the pictures it has). */
function workingScale(scale) {
  if (scale >= 1) return 1;
  return Math.min(1, 2 ** (Math.ceil(Math.log2(scale) * 4) / 4));
}

/**
 * The pictures to draw a look's layers with: each piece finished, at about the size it is drawn at.
 * @param {object[]} layers
 * @param {HTMLImageElement[]} images
 * @param {{width: number, height: number}} base
 * @param {number} scale  Picture pixels per base pixel.
 * @returns {{image: CanvasImageSource, width: number, height: number}[]}
 */
export function layerSources(layers, images, base, scale) {
  return layers.map((layer, i) => {
    const img = images[i];
    const size = { width: img.naturalWidth ?? img.width, height: img.naturalHeight ?? img.height };
    if (layer.kind === 'base') return { image: img, ...size };
    // Picture pixels for each of the piece's own.
    const f = layer.fit;
    const drawn = scale * Math.max((f.w * base.width) / size.width, (f.h * base.height) / size.height);
    const under = layer.under ? { ...layer.under, image: loadedImage(layer.under.src) } : null;
    return finishedPicture(img, layer.finish, workingScale(drawn), under);
  });
}

/* ---- drawing ----------------------------------------------------------------------------------------------------- */

/**
 * The shadow a piece casts, on what is drawn so far (and nowhere else). It darkens by multiplying, as shade does: a
 * colour goes towards the shadow's, black line work stays black, and nothing becomes more or less transparent.
 * @param {CanvasRenderingContext2D} ctx
 * @param {boolean} [alone]  Leave only the shadow on the canvas, as a dark veil where it falls on what was drawn (for a
 *   window to lay over the figure), clearing the rest.
 */
function castShadow(ctx, layer, source, base, view, scale, alone = false) {
  const canvas = ctx.canvas;
  const clearAll = () => {
    if (!alone) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  };
  const plan = shadowPlan(layer.finish, base.height * scale);
  if (!plan) return clearAll();
  // The piece's box on the canvas, with room for the shadow's spread.
  const box = fitBox(layer.fit, base.width, base.height);
  const pad = plan.sigma * 3;
  const x0 = Math.max(0, Math.floor((box.x - view.x) * scale - pad));
  const y0 = Math.max(0, Math.floor((box.y - view.y) * scale - pad));
  const x1 = Math.min(canvas.width, Math.ceil((box.x + box.width - view.x) * scale + pad));
  const y1 = Math.min(canvas.height, Math.ceil((box.y + box.height - view.y) * scale + pad));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return clearAll();
  // The piece's outline, spread.
  const shade = newCanvas(w, h);
  const sctx = shade.getContext('2d', { willReadFrequently: true });
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.setTransform(scale, 0, 0, scale, -view.x * scale - x0, -view.y * scale - y0);
  sctx.transform(...fitMatrix(layer.fit, source, base.width, base.height));
  sctx.drawImage(source.image, 0, 0);
  const outline = sctx.getImageData(0, 0, w, h).data;
  const plane = new Float32Array(w * h);
  for (let i = 0; i < plane.length; i++) plane[i] = outline[i * 4 + 3];
  blurPlane(plane, w, h, plan.sigma);
  // Where it falls: the outline's box, moved by the light.
  const dx = Math.round(plan.dx);
  const dy = Math.round(plan.dy);
  const fx0 = Math.max(0, x0 + dx);
  const fy0 = Math.max(0, y0 + dy);
  const fx1 = Math.min(canvas.width, x1 + dx);
  const fy1 = Math.min(canvas.height, y1 + dy);
  if (fx1 <= fx0 || fy1 <= fy0) return clearAll();
  const fw = fx1 - fx0;
  const fh = fy1 - fy0;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const under = ctx.getImageData(fx0, fy0, fw, fh);
  const px = under.data;
  // How much of each channel goes at full strength: little, for the shadow's own colour.
  const keep = SHADOW_COLOUR.map((c) => 1 - c / 255);
  const veil = keep.reduce((a, b) => a + b, 0) / 3;
  for (let y = 0; y < fh; y++) {
    const row = (fy0 + y - dy - y0) * w - x0 - dx;
    for (let x = 0; x < fw; x++) {
      const p = (y * fw + x) * 4;
      const k = (plane[row + fx0 + x] / 255) * plan.opacity;
      if (alone) {
        // A veil of black: laid over the figure it darkens it by about as much.
        px[p] = 0;
        px[p + 1] = 0;
        px[p + 2] = 0;
        px[p + 3] = k * veil * px[p + 3];
      } else if (k > 0 && px[p + 3]) {
        px[p] *= 1 - k * keep[0];
        px[p + 1] *= 1 - k * keep[1];
        px[p + 2] *= 1 - k * keep[2];
      }
    }
  }
  if (alone) ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.putImageData(under, fx0, fy0);
  ctx.restore();
}

/**
 * Draw layers onto a canvas context, with the shadows the pieces cast.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object[]} layers                 In drawing order (core/library.mjs `lookLayers`).
 * @param {{image: CanvasImageSource, width: number, height: number}[]} sources  What to draw each with
 *   (`layerSources`).
 * @param {{width: number, height: number}} base  The base canvas, in pixels.
 * @param {{x: number, y: number}} view     The top-left corner of the part of the base canvas to show, in pixels.
 * @param {number} scale                    Picture pixels per canvas pixel.
 * @param {{shadeOnly?: number}} [options]  `shadeOnly`: the index of a layer that only casts its shadow, and is not
 *   drawn; the canvas is left holding that shadow alone, where it falls on what was drawn before it (for a window that
 *   shows the piece being placed, and the figure, on their own).
 */
export function drawLayers(ctx, layers, sources, base, view, scale, { shadeOnly = -1 } = {}) {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  layers.forEach((layer, i) => {
    const source = sources[i];
    if (i === shadeOnly) return castShadow(ctx, layer, source, base, view, scale, true);
    if (layer.kind === 'piece') castShadow(ctx, layer, source, base, view, scale);
    ctx.setTransform(scale, 0, 0, scale, -view.x * scale, -view.y * scale);
    ctx.transform(...fitMatrix(layer.fit, source, base.width, base.height));
    ctx.drawImage(source.image, 0, 0);
  });
  ctx.restore();
}

/**
 * The box around everything a look draws, as a frame (fractions of the base canvas): measured on a small rendering.
 * Layers may reach past the base canvas (a gown's train on a tightly cropped base); the box follows them.
 */
export function figureFrame(layers, images, base) {
  const reach = unionBox([{ x: 0, y: 0, width: base.width, height: base.height }, ...layers.map((l) => fitBox(l.fit, base.width, base.height))]);
  const scale = Math.min(1, 640 / Math.max(reach.width, reach.height));
  const probe = newCanvas(reach.width * scale, reach.height * scale);
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  // The pictures as they are, without shadows: a shadow only darkens what is there.
  const plain = images.map((img) => ({ image: img, width: img.naturalWidth, height: img.naturalHeight }));
  drawLayers(ctx, layers.map((l) => ({ ...l, finish: null })), plain, base, reach, scale);
  const pixels = ctx.getImageData(0, 0, probe.width, probe.height);
  const box = alphaBounds(pixels.data, probe.width, probe.height, 12);
  if (!box) return { x: 0, y: 0, w: 1, h: 1 };
  // One probe pixel of slack: the measurement is only as fine as the probe.
  return {
    x: (reach.x + (box.x - 1) / scale) / base.width,
    y: (reach.y + (box.y - 1) / scale) / base.height,
    w: ((box.width + 2) / scale) / base.width,
    h: ((box.height + 2) / scale) / base.height
  };
}

/**
 * Draw one picture of a look: the part of the figure in `frame`, its longer side at most `maxSide` pixels. Drawn
 * larger, then shrunk.
 * @returns {HTMLCanvasElement}
 */
export function renderFrame(layers, images, base, frame, maxSide) {
  const plan = framePlan(frame, base, maxSide);
  const work = Math.max(plan.scale, Math.min(1, plan.scale * OVERSAMPLE, Math.sqrt(MAX_WORK / Math.max(1, plan.width * plan.height))));
  const canvas = newCanvas(plan.width * work, plan.height * work);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  drawLayers(ctx, layers, layerSources(layers, images, base, work), base, plan, work);
  if (canvas.width <= plan.outWidth && canvas.height <= plan.outHeight) return canvas;
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return canvasOf(shrinkPixels(rgba, canvas.width, canvas.height, plan.outWidth, plan.outHeight), plan.outWidth, plan.outHeight);
}

/**
 * Draw a look's pictures.
 * @param {object} library
 * @param {object} look
 * @param {{portrait: number, token: number}} sizes  The longest side of each picture, in pixels.
 * @param {{fresh?: boolean}} [options]  `fresh`: read the layer files again, past the browser's cache.
 * @returns {Promise<{portrait: HTMLCanvasElement, token: HTMLCanvasElement, focus: {x: number, y: number}, missing: string[]}>}
 *   `focus` is where the token's frame (the face, usually) falls in the portrait, as fractions of it.
 */
export async function renderLook(library, look, sizes, { fresh = false } = {}) {
  const all = lookLayers(library, look);
  if (!all) throw new Error(loc('Error.NoBase'));
  const { layers, images, missing } = await loadLayers(all, { fresh });
  const baseIndex = layers.findIndex((l) => l.kind === 'base');
  if (baseIndex < 0) throw new Error(`${loc('Error.Load')}: ${library.bases[look.base].src}`);
  const recorded = library.bases[look.base];
  const base = recorded.width && recorded.height ? { width: recorded.width, height: recorded.height }
    : { width: images[baseIndex].naturalWidth, height: images[baseIndex].naturalHeight };

  const figure = padFrame(figureFrame(layers, images, base), base, 0.02);
  const portrait = renderFrame(layers, images, base, figure, sizes.portrait);
  const frame = tokenFrameOf(library, look);
  const token = renderFrame(layers, images, base, frame ?? figure, sizes.token);
  // The face, for sheets that show only part of a tall portrait: the middle of the base's usual token frame.
  const face = frame ?? recorded.token;
  const focus = face ? pointInFrame({ x: face.x + face.w / 2, y: face.y + face.h / 2 }, figure) : { x: 0.5, y: 0.15 };
  return { portrait, token, focus, missing };
}

/**
 * Draw a look over its base's whole canvas, for a window to show: as the portrait will look, at the size it is shown.
 * @param {object} library
 * @param {object} look
 * @param {number} maxSide  The longer side, in pixels.
 * @returns {Promise<HTMLCanvasElement|null>}  Null when the look's base is gone.
 */
export async function renderPreview(library, look, maxSide) {
  const all = lookLayers(library, look);
  if (!all) return null;
  const { layers, images } = await loadLayers(all);
  const baseIndex = layers.findIndex((l) => l.kind === 'base');
  if (baseIndex < 0) return null;
  const recorded = library.bases[look.base];
  const base = recorded.width && recorded.height ? { width: recorded.width, height: recorded.height }
    : { width: images[baseIndex].naturalWidth, height: images[baseIndex].naturalHeight };
  return renderFrame(layers, images, base, { x: 0, y: 0, w: 1, h: 1 }, maxSide);
}

/**
 * The inline style that places a layer on a stage element (a box with the base's proportions): the same placement
 * `drawLayers` draws.
 */
export function layerStyle(fit) {
  const pct = (v) => `${Math.round(v * 1e5) / 1e3}%`;
  return `left:${pct(fit.x)};top:${pct(fit.y)};width:${pct(fit.w)};height:${pct(fit.h)};`
    + `transform:translate(-50%,-50%) rotate(${Math.round(fit.rot * 100) / 100}deg)${fit.flip ? ' scaleX(-1)' : ''};`;
}

/** The inline style of a frame on a stage element. */
export function frameStyle(frame) {
  const pct = (v) => `${Math.round(v * 1e5) / 1e3}%`;
  return `left:${pct(frame.x)};top:${pct(frame.y)};width:${pct(frame.w)};height:${pct(frame.h)};`;
}
