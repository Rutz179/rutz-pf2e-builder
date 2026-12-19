import { MID, setting, t } from "./util.mjs";

/*
 * The builder's two looks, chosen on each computer (client settings "look" and "tone"):
 *  - console (콘솔, default): SUIT-based "RPB Console Sans", dense rows, a search box in the top bar, number keys (keys.mjs);
 *  - codex (서재): Noto Serif KR for names and reading, Noto Sans KR for controls, hairlines, a contents page.
 * Each has a dark and a light tone; "auto" follows Foundry's own colour scheme (core uiConfig; "" = the browser's).
 * Every window and dialog of the module wears it: class "rpb-ui" + data-rpb-look / data-rpb-tone on the frame
 * (styles/builder.css paints by them). A look's fonts are loaded the first time it is worn (fonts/<look>.css).
 */

export const LOOKS = ["console", "codex"];
export const TONES = ["auto", "light", "dark"];
export const DEFAULT_LOOK = "console";
const FONT_CSS = { console: "../fonts/console.css", codex: "../fonts/codex.css" };

/** The look this computer shows. */
export function lookNow() {
  const v = setting("look", DEFAULT_LOOK);
  return LOOKS.includes(v) ? v : DEFAULT_LOOK;
}

/** The tone as chosen: auto | light | dark. */
export function toneChoice() {
  const v = setting("tone", "auto");
  return TONES.includes(v) ? v : "auto";
}

/** Foundry's own colour scheme for windows ("applications") or for the sidebar and chat ("interface"): light | dark | "" (the browser's). */
export function foundryScheme(kind = "applications") {
  let v = "";
  try { v = game.settings.get("core", "uiConfig")?.colorScheme?.[kind] ?? ""; } catch (_) { v = ""; }
  return v === "light" || v === "dark" ? v : "";
}

/** What "auto" stands for now: Foundry's scheme, else the browser's / OS's (dark when it cannot tell). */
export function systemTone(kind = "applications") {
  const f = foundryScheme(kind);
  if (f) return f;
  try { return globalThis.matchMedia?.("(prefers-color-scheme: light)")?.matches ? "light" : "dark"; } catch (_) { return "dark"; }
}

/** The tone drawn now: light | dark. Chat cards follow the interface scheme (the chat's own), windows the applications scheme. */
export function toneNow({ chat = false } = {}) {
  const c = toneChoice();
  return c === "auto" ? systemTone(chat ? "interface" : "applications") : c;
}

/** The look's @font-face sheet, added to the page once, the first time the look is worn. Returns the <link> (or null). */
export function ensureFonts(look = lookNow(), doc = globalThis.document) {
  const rel = FONT_CSS[look];
  if (!rel || !doc?.head) return null;
  const had = doc.head.querySelector(`link[data-rpb-fonts="${look}"]`);
  if (had) return had;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL(rel, import.meta.url).href;
  link.dataset.rpbFonts = look;
  doc.head.appendChild(link);
  return link;
}

/**
 * Put the look on an element: a window's frame, a dialog's, or a chat card. Windows also get Foundry's own theme class for the tone,
 * so Foundry's controls inside (checkboxes, scrollbars, header buttons) match it.
 */
export function wear(el, { chat = false } = {}) {
  if (!el?.classList) return el;
  const look = lookNow();
  const tone = toneNow({ chat });
  el.classList.add("rpb-ui");
  el.dataset.rpbLook = look;
  el.dataset.rpbTone = tone;
  if (!chat) {
    el.classList.remove(tone === "light" ? "theme-dark" : "theme-light");
    el.classList.add("themed", `theme-${tone}`);
  }
  ensureFonts(look, el.ownerDocument);
  return el;
}

/**
 * The module's open windows, dialogs and chat cards wear the look again. redraw: its own windows are also drawn again
 * (a new look changes their markup; a new tone is only colours, so it does not need it).
 */
export function refreshLooks({ redraw = true } = {}) {
  const apps = globalThis.foundry?.applications?.instances?.values?.() ?? [];
  for (const app of apps) {
    const el = app?.element;
    if (!el?.classList?.contains("rpb-ui")) continue;
    wear(el);
    if (redraw && app.rendered && el.classList.contains("rpb-app")) app.render();
  }
  for (const card of globalThis.document?.querySelectorAll?.(".rpb-ui.rpb-card-msg, .rpb-ui.rpb-chat-card") ?? []) wear(card, { chat: true });
}

/** The two settings (this computer's own). Shown in the builder's settings window (tab "look"), which players may open for them. */
export function registerLookSettings() {
  game.settings.register(MID, "look", {
    name: t("Look.Name"), hint: t("Look.Hint"), scope: "client", config: false, type: String, default: DEFAULT_LOOK,
    choices: { console: t("Look.console"), codex: t("Look.codex") }, onChange: () => refreshLooks()
  });
  game.settings.register(MID, "tone", {
    name: t("Look.Tone"), hint: t("Look.ToneHint"), scope: "client", config: false, type: String, default: "auto",
    choices: { auto: t("Look.auto"), light: t("Look.light"), dark: t("Look.dark") }, onChange: () => refreshLooks({ redraw: false })
  });
}

let hooked = false;
/** "auto" follows Foundry's scheme and the OS's when they change; a chosen tone is put back if Foundry re-themes a window. */
export function followScheme() {
  if (hooked) return;
  hooked = true;
  const redo = () => refreshLooks({ redraw: false });
  Hooks.on("clientSettingChanged", key => { if (key === "core.uiConfig") redo(); });
  Hooks.on("updateSetting", s => { if (s?.key === "core.uiConfig") redo(); });
  try { globalThis.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => { if (!foundryScheme()) redo(); }); } catch (_) { /* no media queries */ }
}

/** "마셜 헌신(Marshal Dedication)" → { main: "마셜 헌신", sub: "Marshal Dedication" }; a separate original name is the sub line. */
export function splitName(name, original = "") {
  const s = String(name ?? "");
  const m = /^(.+?)\s*\(([^()]*[A-Za-z][^()]*)\)\s*$/.exec(s);
  if (m) return { main: m[1], sub: m[2].trim() };
  const o = String(original ?? "");
  return { main: s, sub: o && o !== s && !s.includes(o) ? o : "" };
}
