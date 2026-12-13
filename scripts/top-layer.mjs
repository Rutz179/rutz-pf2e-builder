/*
 * Rutz modules: a popup in the browser's top layer, in front of everything on the page (the sidebar, hotbar, windows,
 * any z-index), so it can never end up under the table's own UI. The same file in each Rutz module that uses it.
 *
 *   toTop(el)  once the element is in the page (again: nothing; { again: true } brings it in front of popups raised since —
 *              not while someone types in it: hiding a popover for a moment moves the focus away).
 *
 * The element stays where it is in the page (its styles and events as before). The browser's popover defaults
 * (colour, border, padding, margin, overflow, centring) are undone: what they change is put back as it was.
 * Foundry's tooltip is lifted after it, so tooltips still show over the popup.
 * Without the popover API (or if the browser refuses): the old way, a z-index above every window.
 */
const CLS = "rutz-top";
const SIDES = ["top", "right", "bottom", "left"];
const KEEP = ["color", "background-color", "overflow-x", "overflow-y", "max-width", "max-height",
  ...SIDES.flatMap((s) => [`margin-${s}`, `padding-${s}`, `border-${s}-style`, `border-${s}-width`, `border-${s}-color`])];
const ours = new WeakSet(); // popover attribute set by us (not one the element had)

export const topLayerOk = () => typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

function addStyle() {
  if (typeof document === "undefined" || document.getElementById("rutz-top-layer")) return;
  const st = document.createElement("style");
  st.id = "rutz-top-layer";
  // where it is stays its own left/top (the popover default centres it on the screen); no shade behind it
  st.textContent = `.${CLS}:popover-open { inset: auto; } .${CLS}::backdrop { display: none; }`;
  document.head.append(st);
}

const isOpen = (el) => { try { return el.matches(":popover-open"); } catch { return false; } };

/** A z-index above every window on the page (the fallback). */
export function topZ(self = null) {
  let z = 120;
  for (const w of document.querySelectorAll(".application, .window-app, .app")) {
    if (self && (w === self || w.contains(self))) continue;
    const v = Number.parseInt(getComputedStyle(w).zIndex, 10);
    if (Number.isFinite(v)) z = Math.max(z, v + 1);
  }
  return z;
}

function promote(el, again = false) {
  addStyle();
  const had = el.hasAttribute("popover") && !ours.has(el);
  if (had) {
    // a popover already (Foundry's own): only brought to the front
    if (isOpen(el)) { el.hidePopover(); el.showPopover(); }
    return true;
  }
  const first = !ours.has(el);
  if (!first && isOpen(el) && !again) return true;
  const before = {};
  let rect = null;
  if (first) { const cs = getComputedStyle(el); for (const p of KEEP) before[p] = cs.getPropertyValue(p); rect = el.getBoundingClientRect(); }
  if (first) { el.setAttribute("popover", "manual"); ours.add(el); el.classList.add(CLS); }
  if (isOpen(el)) el.hidePopover();
  el.showPopover();
  if (first) {
    const cs = getComputedStyle(el);
    for (const p of KEEP) if (!el.style.getPropertyValue(p) && cs.getPropertyValue(p) !== before[p]) el.style.setProperty(p, before[p]);
    // placed by its stylesheet (not by inline left/top): kept where it was on the screen
    if (rect && rect.width > 0 && rect.height > 0) {
      if (!el.style.left) el.style.left = `${Math.round(rect.left)}px`;
      if (!el.style.top) el.style.top = `${Math.round(rect.top)}px`;
    }
  }
  return true;
}

/** Foundry's tooltip over the popups: brought to the front when it is a popover itself; otherwise raised once and kept open
 *  (Foundry shows and hides its content as before). */
function liftTooltip() {
  const tt = globalThis.game?.tooltip?.tooltip ?? document.getElementById("tooltip");
  if (!tt?.isConnected) return;
  try { promote(tt, true); } catch { /* left as it is */ }
}

/** Raise a popup (see the top of the file). Returns "top" (top layer), "z" (z-index) or "" (not in the page). */
export function toTop(el, { again = false } = {}) {
  if (!el?.isConnected) return "";
  if (topLayerOk()) {
    try {
      promote(el, again);
      liftTooltip();
      return "top";
    } catch (err) {
      // a modal dialog, a fullscreen element…: the old way
      if (ours.has(el)) { try { el.removeAttribute("popover"); } catch { /* gone */ } ours.delete(el); el.classList.remove(CLS); }
    }
  }
  el.style.zIndex = String(topZ(el));
  return "z";
}

/** Is the element raised into the top layer (its left/top are then screen positions)? */
export const isTop = (el) => !!el && ours.has(el) && isOpen(el);
