import { esc, t } from "../util.mjs";
import { blankSheet, canCreateMore, charactersFor } from "../create.mjs";
import { draftOf } from "../plan.mjs";
import { splitName } from "../look.mjs";
import { rpbDialog } from "./dialog.mjs";

/* Which character to build: a list of the user's own (create.mjs charactersFor), and "new" while the world's limit allows one more. */

function subLine(a) {
  if (blankSheet(a)) return t("Who.Blank");
  const word = i => (i?.name ? splitName(i.name).main : "");
  return [`Lv ${a.level ?? 1}`, [word(a.ancestry), word(a.class)].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
}

/** Ask. current: the actor on screen (left out). Returns an actor, "new" or null (closed). */
export async function pickCharacter({ current = null } = {}) {
  const list = charactersFor().filter(a => a !== current);
  const row = a => `<button type="button" class="rpb-char" data-id="${a.id}"><img src="${esc(a.img)}" alt="" loading="lazy">
    <span><b>${esc(a.name)}</b><small>${esc(subLine(a))}</small></span>${game.user.character?.id === a.id ? `<i class="fa-solid fa-star" data-tooltip="${esc(t("Who.Main"))}"></i>` : ""}</button>`;
  const make = canCreateMore() ? `<button type="button" class="rpb-char new" data-id="new"><i class="fa-solid fa-user-plus"></i>
    <span><b>${t("Who.New")}</b>${draftOf() ? `<small>${t("Who.Draft")}</small>` : ""}</span></button>` : "";
  let picked = null;
  await rpbDialog.wait({
    window: { title: t("Who.Title"), icon: "fa-solid fa-users" },
    position: { width: 380 },
    content: `<div class="rpb-chars">${list.map(row).join("")}${make}</div>`,
    buttons: [{ action: "close", label: t("Who.Close"), icon: "fa-solid fa-xmark" }],
    rejectClose: false,
    render: (ev, dialog) => {
      const d = dialog ?? ev?.target;
      d?.element?.querySelector(".rpb-chars")?.addEventListener("click", e => {
        const b = e.target.closest("[data-id]");
        if (b) { picked = b.dataset.id; d.close(); }
      });
    }
  }).catch(() => null);
  return picked === "new" ? "new" : picked ? game.actors.get(picked) ?? null : null;
}
