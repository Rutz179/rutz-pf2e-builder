import { ATTRS } from "./util.mjs";

/*
 * What a "sheet" plan has changed of what is already on the character. Everything else in such a plan follows the sheet (plan.mjs refreshSheetPlan); a part listed in
 * plan.edits keeps the plan's own pick until it is applied (apply.mjs) or taken back. The parts, by key:
 *   ancestry heritage background class class2 deity   the item itself        anc-boosts bg-boosts class-key class2-key   the choices kept on those items
 *   lv-<n>  a level's attribute boosts        <group>-<n>  a feat slot        inc-<n> extra-<n>  a level's skill increase or training
 *   pick-<item>  the answers to an item's questions (plan.choices)
 * Skill ranks changed on the sheet are kept apart, as plan.skills.ranks { skill: rank }.
 */

export const BASE = ["ancestry", "heritage", "background", "class", "class2", "deity"];
/** A base item's own choices: with the item itself changed they go with it. */
const OWN = { "anc-boosts": "ancestry", "bg-boosts": "background", "class-key": "class", "class2-key": "class2" };
const FEAT = /^(?!lv-|inc-|extra-|pick-|class-key|class2-key|anc-|bg-)[a-z]+2?-\d+$/;
export const isFeatKey = key => FEAT.test(key);

const pairs = o => Object.entries(o ?? {}).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).sort().join();
const same = (a, b) => (a && b && typeof a === "object" && typeof b === "object" ? a.uuid === b.uuid || (!!a.slug && a.slug === b.slug) : (a || "") === (b || ""));
const answers = map => Object.entries(map ?? {}).filter(([k]) => k !== "_slug").map(([k, v]) => `${k}:${v}`).sort().join();

/** The plan's parts for what a character of `level` already has. */
function partsOf(plan, level) {
  const out = new Map();
  const b = plan.boosts;
  const gab = !!game.pf2e?.settings?.variants?.gab;
  for (const k of BASE) out.set(k, plan[k] ?? null);
  out.set("anc-boosts", b.ancestry.alt ? `alt:${[...b.ancestry.altPicks].sort()}` : pairs(b.ancestry.slots));
  out.set("bg-boosts", pairs(b.background));
  out.set("class-key", b.classKey ?? "");
  out.set("class2-key", b.classKey2 ?? "");
  for (const [g, list] of Object.entries(b.levels)) {
    if (!Array.isArray(list)) continue;
    if (gab && Number(g) > 1) for (let i = 0; i < 4; i++) { if (g - 3 + i <= level) out.set(`lv-${g - 3 + i}`, ATTRS.includes(list[i]) ? list[i] : ""); }
    else if (Number(g) <= level) out.set(`lv-${g}`, list.filter(a => ATTRS.includes(a)).sort().join());
  }
  for (const [slot, ref] of Object.entries(plan.feats)) if (ref && Number(slot.split("-").pop()) <= level) out.set(slot, ref);
  for (const [k, map] of [["inc", plan.skills.increases], ["extra", plan.skills.extra]]) for (const [lv, s] of Object.entries(map ?? {})) if (s && Number(lv) <= level) out.set(`${k}-${lv}`, s);
  for (const [k, map] of Object.entries(plan.choices ?? {})) out.set(`pick-${k}`, answers(map));
  return out;
}

/** Answers a plan may not touch on the sheet: the item isn't there, or the same item is still to come in a later slot (its answer is that one's). */
const fixedPick = (plan, fresh, key, level) => {
  const k = key.slice(5);
  return !fresh.choices?.[k] || Object.entries(plan.feats).some(([slot, ref]) => ref && Number(slot.split("-").pop()) > level && ref.uuid === k.replace(/~/g, "."));
};

/**
 * The plan's edits that still differ from the sheet. A plan unlocked before 20261221 (it kept every pick of its own for
 * the levels on the sheet): each of those picks that differs is an edit.
 */
export function keptEdits(plan, fresh) {
  const level = fresh.sheet.level;
  const mine = partsOf(plan, level), sheet = partsOf(fresh, level);
  const keys = plan.unlocked ? [...mine.keys()].filter(k => mine.get(k) && (/^(lv|inc|extra)-/.test(k) || isFeatKey(k))) : plan.edits ?? [];
  return keys.filter(k => !same(mine.get(k), sheet.get(k)));
}

export const partsNow = plan => (plan?.base === "sheet" && plan.sheet ? partsOf(plan, plan.sheet.level) : null);

/** After a change in the window: which parts of the sheet it changed (before: partsNow() from before it), or put back as they are. */
export function noteEdits(plan, before, fresh) {
  if (!before || !plan.sheet) return;
  const level = plan.sheet.level;
  const after = partsOf(plan, level), sheet = partsOf(fresh, level);
  const ed = new Set(plan.edits ?? []);
  const touched = [...new Set([...before.keys(), ...after.keys()])].filter(k => !same(before.get(k), after.get(k)));
  for (const k of touched) {
    if (k.startsWith("pick-") && fixedPick(plan, fresh, k, level)) continue;
    // a slot emptied: the sheet's feat again
    if (isFeatKey(k) && !after.get(k)) { if (fresh.feats[k]) plan.feats[k] = fresh.feats[k]; ed.delete(k); continue; }
    if (same(after.get(k), sheet.get(k))) ed.delete(k); else ed.add(k);
  }
  // the sheet's own ancestry, background or class picked again: with what the sheet has chosen on it
  const back = k => touched.includes(k) && same(after.get(k), sheet.get(k));
  if (back("ancestry")) { plan.ancestry = fresh.ancestry; plan.heritage = fresh.heritage; plan.boosts.ancestry = fresh.boosts.ancestry; ed.delete("heritage"); }
  if (back("background")) { plan.background = fresh.background; plan.boosts.background = fresh.boosts.background; }
  if (back("class")) { plan.class = fresh.class; plan.boosts.classKey = fresh.boosts.classKey; }
  if (back("class2")) { plan.class2 = fresh.class2; plan.boosts.classKey2 = fresh.boosts.classKey2; }
  for (const [k, item] of Object.entries(OWN)) if (touched.includes(item)) ed.delete(k);
  for (const [s, r] of Object.entries(plan.skills.ranks ?? {})) if (Number(r) === Number(fresh.sheet.ranks[s] ?? 0)) delete plan.skills.ranks[s];
  plan.edits = [...ed];
}

export const edited = (plan, key) => !!plan?.edits?.includes(key);

/** Is a boost list (PF2e's group: 1, 5, 10 …) changed for a level on the sheet? Gradual boosts: any of its levels. */
export function boostsEdited(plan, group) {
  const g = Number(group);
  return edited(plan, `lv-${g}`) || (!!game.pf2e?.settings?.variants?.gab && g > 1 && [1, 2, 3].some(i => edited(plan, `lv-${g - i}`)));
}

/** Everything a sheet plan changes there. */
export const editCount = plan => (plan?.base === "sheet" ? (plan.edits?.length ?? 0) + Object.keys(plan.skills?.ranks ?? {}).length : 0);

/** The base items to take off and put on again: changed ones, and ones whose questions were answered anew. `fresh`: the sheet read as a plan. */
export function itemsToSwap(plan, fresh) {
  const ed = plan.edits ?? [];
  const picked = ref => ref && ed.includes(`pick-${ref.uuid.replace(/\./g, "~")}`);
  return BASE.filter(k => ed.includes(k) || (picked(plan[k]) && picked(fresh[k])));
}
