/**
 * Drawing a look: its layers onto a canvas, and the two pictures made of it (the portrait and the token).
 */
import { loc } from './constants.mjs';
import { alphaBounds } from './core/matte.mjs';
import { fitBox, fitMatrix, framePlan, padFrame, pointInFrame, unionBox } from './core/fit.mjs';
import { lookLayers, tokenFrameOf } from './core/library.mjs';
import { loadImage, newCanvas } from './images.mjs';

/**
 * Load a look's images. A layer whose image can't be loaded is left out (and reported), so one missing file doesn't
 * cost the character the whole picture.
 * @returns {Promise<{layers: object[], images: HTMLImageElement[], missing: string[]}>}
 */
export async function loadLayers(layers, { fresh = false } = {}) {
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

/**
 * Draw layers onto a canvas context.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object[]} layers                 In drawing order (core/library.mjs `lookLayers`).
 * @param {HTMLImageElement[]} images       The layers' images, in the same order.
 * @param {{width: number, height: number}} base  The base canvas, in pixels.
 * @param {{x: number, y: number, width: number, height: number}} view  The part of the base canvas to show, in pixels.
 * @param {number} scale                    Picture pixels per canvas pixel.
 */
export function drawLayers(ctx, layers, images, base, view, scale) {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  layers.forEach((layer, i) => {
    const img = images[i];
    const size = { width: img.naturalWidth, height: img.naturalHeight };
    ctx.setTransform(scale, 0, 0, scale, -view.x * scale, -view.y * scale);
    ctx.transform(...fitMatrix(layer.fit, size, base.width, base.height));
    ctx.drawImage(img, 0, 0);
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
  drawLayers(ctx, layers, images, base, reach, scale);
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

/** Draw one picture of a look: the part of the figure in `frame`, its longer side at most `maxSide` pixels. */
export function renderFrame(layers, images, base, frame, maxSide) {
  const plan = framePlan(frame, base, maxSide);
  const canvas = newCanvas(plan.outWidth, plan.outHeight);
  drawLayers(canvas.getContext('2d'), layers, images, base, plan, plan.scale);
  return canvas;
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
