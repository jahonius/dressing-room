/**
 * Images in the browser: loading, reading pixels, encoding, and saving into the world's folder.
 */
import { loc } from './constants.mjs';

const FilePicker = () => foundry.applications.apps.FilePicker.implementation;

const loading = new Map();
/** The images that have loaded, by path: for drawing code that cannot wait. */
const loaded = new Map();

/** Wait for an image element to decode a URL. */
function decode(url, src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Remote art (an S3 bucket, a CDN) must be fetched with CORS or its pixels can't be read back.
    if (/^(https?:)?\/\//i.test(url) && !url.startsWith(window.location.origin)) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`${loc('Error.Load')}: ${src}`));
    img.src = url;
  });
}

/**
 * Load an image, decoded and ready to draw. Each path is loaded once and shared.
 * @param {string} src
 * @param {{fresh?: boolean}} [options]  `fresh`: fetch the file again, past the browser's cache (a layer that was
 *   re-exported under the same name).
 * @returns {Promise<HTMLImageElement>}
 */
export function loadImage(src, { fresh = false } = {}) {
  if (!fresh && loading.has(src)) return loading.get(src);
  const promise = (async () => {
    if (!fresh) return decode(src, src);
    const response = await fetch(src, { cache: 'reload' });
    if (!response.ok) throw new Error(`${loc('Error.Load')}: ${src}`);
    const url = URL.createObjectURL(await response.blob());
    try {
      return await decode(url, src);
    } finally {
      URL.revokeObjectURL(url);
    }
  })();
  loading.set(src, promise);
  promise.then((img) => { if (loading.get(src) === promise) loaded.set(src, img); }, () => { if (loading.get(src) === promise) loading.delete(src); });
  return promise;
}

/** An image `loadImage` has finished loading, or null. */
export function loadedImage(src) {
  return loaded.get(src) ?? null;
}

/** Forget a loaded image (its file was replaced). */
export function forgetImage(src) {
  loading.delete(src);
  loaded.delete(src);
}

export function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/**
 * An image's pixels, reduced so its longer side is at most `maxSide`.
 * @returns {{canvas: HTMLCanvasElement, data: ImageData, scale: number}}
 */
export function readPixels(img, maxSide = Infinity) {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = newCanvas(img.naturalWidth * scale, img.naturalHeight * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { canvas, data: ctx.getImageData(0, 0, canvas.width, canvas.height), scale };
}

/** A canvas holding pixels: an ImageData, or raw RGBA with its width and height. */
export function canvasOf(rgba, width, height) {
  const data = rgba instanceof ImageData ? rgba
    : new ImageData(rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height);
  const canvas = newCanvas(data.width, data.height);
  canvas.getContext('2d').putImageData(data, 0, 0);
  return canvas;
}

/**
 * Encode a canvas. WebP where the browser can write it (it keeps transparency at a fraction of a PNG's size); a browser
 * that can't hands back a PNG, and the blob's type says which.
 * @returns {Promise<Blob>}
 */
export function encode(canvas, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(loc('Error.Encode')))), 'image/webp', quality);
  });
}

const EXTENSION = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' };

const made = new Set();

/** Make a folder (and its parents) in the user data, if it isn't there. */
export async function ensureFolder(path) {
  const parts = path.split('/').filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    // `worlds` and the world's own folder are always there.
    if (i <= 2 || made.has(dir)) continue;
    try {
      await FilePicker().createDirectory('data', dir);
    } catch (err) {
      // "Already exists" is what we want; anything else will show when the upload fails.
      if (!/EEXIST|exist/i.test(String(err?.message ?? err))) console.debug('dressing-room | createDirectory', dir, err);
    }
    made.add(dir);
  }
}

/** The files in a folder of the user data (empty when the folder isn't there). */
export async function listFiles(path) {
  try {
    const result = await FilePicker().browse('data', path);
    return { files: result.files ?? [], dirs: result.dirs ?? [] };
  } catch {
    return { files: [], dirs: [] };
  }
}

/**
 * Save a picture into the user data.
 * @param {Blob} blob
 * @param {string} folder  The folder, e.g. `worlds/my-world/dressing-room/pieces`.
 * @param {string} name    The file's name without an extension.
 * @returns {Promise<string>} The saved file's path.
 */
export function upload(blob, folder, name) {
  return uploadFile(new File([blob], `${name}.${EXTENSION[blob.type] ?? 'png'}`, { type: blob.type }), folder);
}

/**
 * Save a file into the user data, under the name it has.
 * @param {File} file
 * @param {string} folder
 * @returns {Promise<string>} The saved file's path.
 */
export async function uploadFile(file, folder) {
  await ensureFolder(folder);
  const response = await FilePicker().upload('data', folder, file, {}, { notify: false });
  if (!response?.path) throw new Error(loc('Error.Upload'));
  forgetImage(response.path);
  return response.path;
}

/** Whether this user can save files into the world's folder. */
export function canUpload(user = game.user) {
  return user.isGM || user.can('FILES_UPLOAD');
}

/** A file's name without folder or extension. */
export function baseName(path) {
  return decodeURIComponent(String(path).split(/[?#]/)[0].split('/').pop() ?? '').replace(/\.[a-z0-9]+$/i, '');
}

/** A name for people from a file's name: "daily_noble-braids" → "Daily noble braids". */
export function nameFromFile(path) {
  const text = baseName(path).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/** The image files Foundry can show. */
export const IMAGE_FILE = /\.(webp|png|jpe?g|avif|gif|svg)(\?.*)?$/i;
