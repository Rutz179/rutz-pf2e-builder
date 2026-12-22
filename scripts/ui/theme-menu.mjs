import { MID, esc, t } from "../util.mjs";
import { THEMES, themeNow } from "../look.mjs";

/* The theme palette: a button in the window's title line (not in its ⋮ menu) and, under it, one line per theme with its dark and its light swatch. Kept on this computer. */

/** Put the palette button before the header's own buttons (once: Foundry keeps the frame between renders). */
export function addThemeButton(app) {
  const head = app.element?.querySelector(".window-header");
  if (!head || head.querySelector(".rpb-theme-btn")) return;
  const b = head.ownerDocument.createElement("button");
  b.type = "button";
  b.className = "header-control icon fa-solid fa-palette rpb-theme-btn";   // header-control: a press on it does not drag the window
  b.dataset.tooltip = t("Theme.Name");
  b.setAttribute("aria-label", t("Theme.Name"));
  b.addEventListener("click", ev => { ev.stopPropagation(); toggle(app, b); });
  head.insertBefore(b, head.querySelector(".header-control"));
}

function toggle(app, btn) {
  const root = app.element;
  const shut = () => { root.querySelector(".rpb-theme-menu")?.remove(); doc.removeEventListener("pointerdown", away, true); doc.removeEventListener("keydown", esc_, true); };
  const doc = root.ownerDocument;
  const away = ev => { if (!root.querySelector(".rpb-theme-menu")?.contains(ev.target) && ev.target !== btn) shut(); };
  const esc_ = ev => { if (ev.key === "Escape") { ev.stopPropagation(); ev.preventDefault(); shut(); btn.focus(); } };
  if (root.querySelector(".rpb-theme-menu")) return shut();
  const menu = doc.createElement("div");
  menu.className = "rpb-theme-menu";
  menu.setAttribute("role", "menu");
  const now = themeNow();
  const swatch = (k, light) => {
    const on = now.name === k && now.light === light, [ground, accent] = THEMES[k][light ? "light" : "dark"];
    const label = `${t(`Theme.${k}`)} · ${t(light ? "Theme.Light" : "Theme.Dark")}`;
    return `<button type="button" role="menuitemradio" aria-checked="${on}" class="${on ? "on" : ""}" data-theme="${k}${light ? "-light" : ""}" data-tooltip="${esc(label)}" aria-label="${esc(label)}"
      style="--sw: ${ground}; --sa: ${accent}"><i class="fa-solid ${light ? "fa-sun" : "fa-moon"}"></i></button>`;
  };
  menu.innerHTML = Object.keys(THEMES).map(k => `<div><span>${esc(t(`Theme.${k}`))}</span>${swatch(k, false)}${swatch(k, true)}</div>`).join("");
  menu.addEventListener("click", async ev => {
    const b = ev.target.closest("[data-theme]");
    if (!b) return;
    ev.stopPropagation();
    await game.settings.set(MID, "theme", b.dataset.theme);
    for (const x of menu.querySelectorAll("[data-theme]")) { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-checked", String(on)); }
  });
  menu.style.top = `${root.querySelector(".window-header").offsetHeight}px`;
  root.appendChild(menu);
  doc.addEventListener("pointerdown", away, true);
  doc.addEventListener("keydown", esc_, true);
}
