import { lookNow } from "./look.mjs";

/*
 * The Console look's keys, in a builder window only:
 *   1–8 a build step · Ctrl+↑ / Ctrl+↓ the level before / after · Ctrl+K or / the search box
 *   in a list: ↑ / ↓ move (and show it) · Enter choose · Space show · Esc back to the level (a feat or spell list)
 *   in the top search box (and no other field): ↓ / ↑ into the list (first / last row) · Enter choose the top match ·
 *   Esc empty the box, or leave it when it is already empty
 * A key acts only while focus is inside the builder window and not in a text field (input, select, textarea, editable text) —
 * the search box's four keys aside — and only in the Console look. A key it acts on stops there (Foundry does not also get it: no hotbar macro for "1", no canvas
 * pan for an arrow); every other key, and every key outside the window, is left to Foundry.
 */

const TEXT = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

/** Focus is in something that takes typing. */
export function inTextField(el) {
  return !!el?.closest?.(TEXT);
}

/**
 * What a key does, or null (left alone). ctx: { look, inWindow, inField, inFind, onControl, hasList, picker } —
 * inFind: focus is in the Console's top search box (a text field too); onControl: focus is on a button or link other than a
 * list row (Enter and Space are then that button's own).
 * Plain data in, plain data out — the tests call it directly.
 */
export function keyAction(ev, { look = "console", inWindow = false, inField = false, inFind = false, onControl = false, hasList = false, picker = false } = {}) {
  if (look !== "console" || !inWindow || ev.isComposing || ev.keyCode === 229 || ev.altKey || ev.metaKey) return null;
  if (inFind) {
    // the search box: four keys, unmodified; everything else is typing
    if (ev.ctrlKey || ev.shiftKey) return null;
    if (ev.key === "ArrowDown") return hasList ? { a: "into", d: 1 } : null;
    if (ev.key === "ArrowUp") return hasList ? { a: "into", d: -1 } : null;
    if (ev.key === "Enter") return hasList ? { a: "top" } : null;
    if (ev.key === "Escape") return { a: "clear" };
    return null;
  }
  if (inField) return null;
  const k = ev.key;
  const code = ev.code ?? "";
  if (ev.ctrlKey) {
    if (code === "KeyK" || k === "k" || k === "K") return { a: "search" };
    if (k === "ArrowUp") return { a: "level", d: -1 };
    if (k === "ArrowDown") return { a: "level", d: 1 };
    return null;
  }
  if (ev.shiftKey) return null;
  const digit = /^Digit([1-8])$/.exec(code)?.[1] ?? /^Numpad([1-8])$/.exec(code)?.[1] ?? (/^[1-8]$/.test(k) ? k : null);
  if (digit) return { a: "step", n: Number(digit) };
  if (k === "/" || code === "Slash" || code === "NumpadDivide") return { a: "search" };
  if (hasList && k === "ArrowDown") return { a: "move", d: 1 };
  if (hasList && k === "ArrowUp") return { a: "move", d: -1 };
  if (hasList && !onControl && k === "Enter") return { a: "choose" };
  if (hasList && !onControl && (k === " " || code === "Space")) return { a: "peek" };
  if (picker && k === "Escape") return { a: "back" };
  return null;
}

/** The window's keys (once per window). steps: the build steps in nav order. */
export function installConsoleKeys(app, steps) {
  const root = app.element;
  if (!root || root.dataset.rpbKeys) return;
  root.dataset.rpbKeys = "1";
  root.addEventListener("keydown", ev => {
    const el = app.element;
    const target = ev.target;
    const ctx = {
      look: lookNow(), inWindow: !!el?.contains(target), inField: inTextField(target), inFind: !!target?.matches?.(".rpb-cmd input"),
      onControl: !!target?.closest?.("button, a[href], [role=button], label, summary") && !target.closest(".rpb-row"),
      hasList: !!el?.querySelector(".rpb-list .rpb-row"), picker: !!app.ui?.picker
    };
    const act = keyAction(ev, ctx);
    if (!act || !runKey(app, act, steps, target)) return;
    ev.preventDefault();
    ev.stopPropagation();
  });
}

/** Do it by pressing the window's own buttons (the same as a click). Returns false when there was nothing to do. */
export function runKey(app, act, steps, target = null) {
  const el = app.element;
  const q = s => el.querySelector(s);
  switch (act.a) {
    case "search": {
      const box = q(".rpb-cmd input:not([disabled])") ?? q(".rpb-filter input[type=search]");
      if (!box) return false;
      box.focus();
      box.select?.();
      return true;
    }
    case "step": {
      const b = q(`.rpb-nav [data-a=step][data-step="${steps[act.n - 1]}"]`);
      if (!b) return false;
      app.keepFocus = true;
      b.click();
      return true;
    }
    case "level": {
      const step = app.ui?.step ?? "";
      const cur = step.startsWith("level-") && !app.ui?.picker ? Number(step.slice(6)) : app.ui?.picker?.level ?? app.ui?.previewLevel ?? 0;
      const to = Math.max(1, Math.min(20, (cur || (act.d > 0 ? 0 : 2)) + act.d));
      const b = q(`.rpb-nav [data-a=step][data-step="level-${to}"]`);
      if (!b) return false;
      app.keepFocus = true;
      b.click();
      return true;
    }
    case "back": {
      const b = q(".rpb-pick-title .back[data-a=picker-close]");
      if (!b) return false;
      app.keepFocus = true;
      b.click();
      return true;
    }
    case "move": {
      const rows = [...el.querySelectorAll(".rpb-list .rpb-row")];
      if (!rows.length) return false;
      const at = rows.indexOf(target?.closest?.(".rpb-row")) >= 0 ? rows.indexOf(target.closest(".rpb-row")) : rows.findIndex(r => r.classList.contains("peek"));
      const next = rows[at < 0 ? (act.d > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + act.d))];
      next.click();
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: "nearest" });
      return true;
    }
    case "into": {
      // from the search box into the list: its first (↓) or last (↑) row, shown (the list first caught up with what was typed)
      app.refreshList?.();
      const rows = [...el.querySelectorAll(".rpb-list .rpb-row")];
      const row = act.d > 0 ? rows[0] : rows.at(-1);
      if (!row) return false;
      row.click();
      row.focus({ preventScroll: true });
      row.scrollIntoView?.({ block: "nearest" });
      return true;
    }
    case "top": {
      app.refreshList?.();
      const row = q(".rpb-list .rpb-row");
      if (!row?.dataset.uuid) return false;
      app.keepFocus = true;
      app.choose(row.dataset.uuid);
      return true;
    }
    case "clear": {
      const box = target;
      if (!box) return false;
      if (box.value) {
        // empty: the whole list again (the same path as typing)
        box.value = "";
        box.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        // already empty: out of the box, focus stays in the window (its keys keep working)
        const content = el.querySelector(".window-content");
        if (content) content.focus({ preventScroll: true }); else box.blur();
      }
      return true;
    }
    case "peek": {
      const row = target?.closest?.(".rpb-row") ?? q(".rpb-list .rpb-row.peek");
      if (!row) return false;
      row.click();
      return true;
    }
    case "choose": {
      const row = target?.closest?.(".rpb-row") ?? q(".rpb-list .rpb-row.peek");
      if (!row?.dataset.uuid) return false;
      app.keepFocus = true;
      app.choose(row.dataset.uuid);
      return true;
    }
  }
  return false;
}
