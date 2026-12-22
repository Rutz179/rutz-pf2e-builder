import { MID, setting } from "./util.mjs";

/*
 * The builder's look: one layout (20261219) in three themes, each dark and light, chosen on each computer (client setting "theme", the palette
 * button in the title line: ui/theme-menu.mjs):
 *  - console (콘솔, default): violet on near-black, "RPB Console Sans" (a SUIT subset);
 *  - codex (서재): oxblood, Noto Serif KR for names and reading, Noto Sans KR for controls;
 *  - classic (클래식): warm brown and gold; Gowun Batang with PF2e-KR on, else Foundry's own font.
 * Every window and dialog of the module wears it: class "rpb-ui" and data-rpb-theme on the frame (styles/builder.css paints by them), and Foundry's own
 * light or dark theme class, so Foundry's controls inside (checkboxes, scrollbars, header buttons) match it. A theme's fonts are loaded the first time
 * it is worn (fonts/<theme>.css). data-rpb-kr: PF2e-KR (Rutz's Korean translation) is on. Chat cards take the face only (the chat keeps its colours).
 */

/** Per theme: its font sheet and its swatches (ground, accent), dark then light. A stored theme is its name, "-light" after it for the light one. */
export const THEMES = {
  console: { fonts: "../fonts/console.css", dark: ["#0f1013", "#a48cf8"], light: ["#fbfbfc", "#6c3ed6"] },
  codex: { fonts: "../fonts/codex.css", dark: ["#15171c", "#c9463d"], light: ["#fbf9f5", "#9e2b23"] },
  classic: { fonts: null, dark: ["#15110c", "#d2a93a"], light: ["#f8f3e8", "#8a6414"] }
};

/** A setting this module no longer registers, as this computer still keeps it. */
function kept(key) {
  try { return JSON.parse(game.settings.storage.get("client").getItem(`${MID}.${key}`)); } catch (_) { return null; }
}

/** Foundry's own scheme for windows, else the browser's. */
function foundryIsLight() {
  let v = "";
  try { v = game.settings.get("core", "uiConfig")?.colorScheme?.applications ?? ""; } catch (_) { /* before Foundry's settings are there */ }
  if (v) return v === "light";
  try { return !!globalThis.matchMedia?.("(prefers-color-scheme: light)")?.matches; } catch (_) { return false; }
}

/** The theme this computer shows: the one picked; until one is, the look and tone of 2.0.3 if they were set here, else the console in Foundry's own light or dark. */
export function themeNow() {
  const [name, tone] = String(setting("theme", "") || "").split("-");
  if (Object.hasOwn(THEMES, name)) return { name, light: tone === "light" };
  const look = kept("look"), old = kept("tone");
  return { name: look === "codex" ? "codex" : "console", light: old === "light" || (old !== "dark" && foundryIsLight()) };
}

/** The theme's @font-face sheet, added to the page once. */
function ensureFonts(name, doc = globalThis.document) {
  const rel = THEMES[name]?.fonts;
  if (!rel || !doc?.head || doc.head.querySelector(`link[data-rpb-fonts="${name}"]`)) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL(rel, import.meta.url).href;
  link.dataset.rpbFonts = name;
  doc.head.appendChild(link);
}

/** PF2e-KR is on in this world (it brings Gowun Batang). */
export function hasKr() {
  try { return !!game.modules?.get?.("PF2e-KR")?.active; } catch (_) { return false; }
}

/** Put the look on an element: a window's frame, a dialog's, or a chat card. */
export function wear(el, { chat = false } = {}) {
  if (!el?.classList) return el;
  el.classList.add("rpb-ui");
  if (hasKr()) el.dataset.rpbKr = "1"; else delete el.dataset.rpbKr;
  if (!chat) {
    const { name, light } = themeNow();
    el.dataset.rpbTheme = light ? `${name}-light` : name;
    ensureFonts(name, el.ownerDocument);
    el.classList.remove(light ? "theme-dark" : "theme-light");
    el.classList.add("themed", light ? "theme-light" : "theme-dark");
  }
  return el;
}

/** The module's open windows, dialogs and chat cards wear the look again (a theme picked; Foundry re-themes its windows when its colour scheme changes). */
export function refreshLooks() {
  const apps = globalThis.foundry?.applications?.instances?.values?.() ?? [];
  for (const app of apps) {
    const el = app?.element;
    if (el?.classList?.contains("rpb-ui")) wear(el);
  }
  for (const card of globalThis.document?.querySelectorAll?.(".rpb-ui.rpb-card-msg, .rpb-ui.rpb-chat-card") ?? []) wear(card, { chat: true });
}

let hooked = false;
/** Foundry's colour scheme changed: the theme's own light or dark class is put back on the module's windows (with no theme picked yet, they follow it). */
export function followScheme() {
  if (hooked) return;
  hooked = true;
  Hooks.on("clientSettingChanged", key => { if (key === "core.uiConfig") refreshLooks(); });
  Hooks.on("updateSetting", s => { if (s?.key === "core.uiConfig") refreshLooks(); });
}

/** "마셜 헌신(Marshal Dedication)" → { main: "마셜 헌신", sub: "Marshal Dedication" }; a separate original name is the sub line. */
export function splitName(name, original = "") {
  const s = String(name ?? "");
  const m = /^(.+?)\s*\(([^()]*[A-Za-z][^()]*)\)\s*$/.exec(s);
  if (m) return { main: m[1], sub: m[2].trim() };
  const o = String(original ?? "");
  return { main: s, sub: o && o !== s && !s.includes(o) ? o : "" };
}
