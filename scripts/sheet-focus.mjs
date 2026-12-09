/**
 * A look's portrait is the whole figure: tall and narrow. A sheet that shows the portrait in a small box, cropped to
 * cover it, would show whatever falls in the middle (a torso). This points such a box at the face instead: the middle
 * of the token's frame, recorded when the pictures were made.
 *
 * It only touches images that already crop (`object-fit: cover`), and only changes which part they show.
 */
import { FLAG, MODULE_ID, SETTING } from './constants.mjs';
import { coverPosition } from './core/fit.mjs';

const observers = new WeakMap();

function point(img, focus) {
  const update = () => {
    if (!img.isConnected || !img.naturalWidth || !img.clientWidth) return;
    if (getComputedStyle(img).objectFit !== 'cover') return;
    const pos = coverPosition(focus, { width: img.naturalWidth, height: img.naturalHeight }, { width: img.clientWidth, height: img.clientHeight });
    img.style.objectPosition = `${pos.x.toFixed(1)}% ${pos.y.toFixed(1)}%`;
  };
  if (img.complete) update();
  img.addEventListener('load', update);
  observers.get(img)?.disconnect();
  const observer = new ResizeObserver(update);
  observer.observe(img);
  observers.set(img, observer);
}

/** Whether an image element shows the file at `src` (however the sheet wrote its address). */
function shows(img, src) {
  const own = img.getAttribute('src');
  if (!own) return false;
  if (own === src) return true;
  try {
    return new URL(own, document.baseURI).pathname === new URL(src, document.baseURI).pathname;
  } catch {
    return false;
  }
}

/** A render hook for actor sheets (either application generation). */
export function focusSheetPortrait(app, element) {
  if (!game.settings.get(MODULE_ID, SETTING.sheetFocus)) return;
  const actor = app.document ?? app.actor;
  if (actor?.documentName !== 'Actor') return;
  const baked = actor.getFlag(MODULE_ID, FLAG.baked);
  if (!baked?.focus || actor.img !== baked.portrait) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  for (const img of root?.querySelectorAll('img') ?? []) {
    if (shows(img, actor.img)) point(img, baked.focus);
  }
}
