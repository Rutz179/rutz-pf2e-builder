import { ATTRS, MID, randomId, setting, skillSlugs, sourceIdOf } from "./util.mjs";
import { firstClassItem, secondClassItem, slotFromLocation } from "./dualclass.mjs";
import { cachedIndex, resolveEntry } from "./data.mjs";
import { edited, keptEdits } from "./edits.mjs";

/*
 * A plan is one build, level 1–20: { id, name, base: "free"|"sheet", updated, ancestry, heritage, background, class (refs { uuid, name, img, slug }), class2|null, notes,
 * boosts: { ancestry: { alt, slots, altPicks }, background, classKey, classKey2, levels: { "1"|"5"|"10"|"15"|"20": [..] } }, skills: { trained, increases: { lvl: slug }, extra }, feats: { "<group>-<level>": ref },
 * skills.ranks: { slug: rank } ranks changed on the sheet, edits: [keys] what else a sheet plan changed of what the sheet has (edits.mjs),
 * choices: { [item uuid with "." → "~"]: { [rule index]: value, _slug } }, spells: { casting, byLevel: { lvl: [ref] }, grants: { "<slug>|<n>": [ref] } }, sheet: { level, settled, ranks }|null }.
 * sheet.settled: the level up to which the sheet's own choices are final for the plan (set when the plan is read off the sheet or applied to it). A level the sheet reaches after that without the builder keeps the plan's picks until they are applied.
 * base "sheet" follows the character (what comes after its level is planned; level-up applies it); "free" is a what-if build. Plans live on the actor flags, or on the user as a draft.
 */

export function newPlan(name = "", base = "free") {
  return {
    id: randomId(), name, base, updated: Date.now(),
    ancestry: null, heritage: null, background: null, class: null, class2: null, deity: null,
    boosts: { ancestry: { alt: false, slots: {}, altPicks: [] }, background: {}, classKey: null, classKey2: null, levels: {} },
    skills: { trained: [], increases: {}, extra: {}, ranks: {} },
    feats: {},
    choices: {},
    spells: { casting: null, byLevel: {}, grants: {} },
    sheet: null,
    edits: [],
    notes: ""
  };
}

export function normalizePlan(p) {
  const base = newPlan(p?.name ?? "", p?.base ?? "free");
  const out = foundry.utils.mergeObject(base, foundry.utils.deepClone(p ?? {}), { inplace: false });
  out.boosts.ancestry ??= { alt: false, slots: {}, altPicks: [] };
  out.boosts.ancestry.slots ??= {};
  out.boosts.ancestry.altPicks ??= [];
  out.boosts.background ??= {};
  out.boosts.levels ??= {};
  out.class2 ??= null;
  out.boosts.classKey2 ??= null;
  out.skills.trained ??= [];
  out.skills.increases ??= {};
  out.skills.extra ??= {};
  out.skills.ranks ??= {};
  if (!Array.isArray(out.edits)) out.edits = [];
  out.feats ??= {};
  out.choices = fixChoices(out.choices);
  out.spells ??= { casting: null, byLevel: {} };
  out.spells.byLevel ??= {};
  out.spells.grants ??= {};
  return out;
}

/* ---------------- answers to an item's questions (ChoiceSets) ---------------- */

const enc = uuid => String(uuid ?? "").replace(/\./g, "~");
export const decodeChoiceKey = key => String(key).replace(/~/g, ".");

/** Plans saved with dotted keys, which Foundry spread into nested objects, are put back. */
function fixChoices(c) {
  const out = {};
  const leaf = v => v && typeof v === "object" && !Array.isArray(v)
    && Object.entries(v).every(([k, x]) => (/^\d+$/.test(k) || k === "_slug") && (x === null || typeof x !== "object"));
  const walk = (obj, path) => {
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      const key = [...path, k].join(".");
      if (leaf(v)) out[enc(key)] = { ...(out[enc(key)] ?? {}), ...v };
      else walk(v, [...path, k]);
    }
  };
  walk(c, []);
  return out;
}

export function picksOf(plan, uuid) {
  return plan?.choices?.[enc(uuid)] ?? {};
}

export function setPick(plan, uuid, rule, value, slug) {
  const key = enc(uuid);
  const map = (plan.choices[key] ??= {});
  if (value === "" || value === null || value === undefined) delete map[rule]; else map[rule] = value;
  if (slug) map._slug = slug;
  if (!Object.keys(map).some(k => k !== "_slug")) delete plan.choices[key];
}

export function clonePlan(p, name) {
  const c = normalizePlan(foundry.utils.deepClone(p));
  c.id = randomId();
  c.name = name ?? p.name;
  c.updated = Date.now();
  return c;
}

/* ---------------- storage ---------------- */

export function maxPlans() {
  return Math.max(1, Math.min(10, Number(setting("maxPlans", 5)) || 5));
}

export function plansOf(actor) {
  const list = actor?.getFlag?.(MID, "plans");
  return Array.isArray(list) ? list.map(normalizePlan) : [];
}

export function activePlanId(actor) {
  return actor?.getFlag?.(MID, "activePlan") ?? null;
}

export async function savePlans(actor, plans, activeId) {
  const data = plans.map(p => ({ ...p, updated: p.updated ?? Date.now() }));
  await actor.update({ [`flags.${MID}.plans`]: data, ...(activeId !== undefined ? { [`flags.${MID}.activePlan`]: activeId } : {}) }, { render: false });
}

export function draftOf(user = game.user) {
  let d = user.getFlag(MID, "draft");
  if (Array.isArray(d)) d = d[0];
  return d ? normalizePlan(d) : null;
}

export async function saveDraft(plan, user = game.user) {
  // In a list, so the saved draft is replaced as a whole (removed picks stay removed).
  await user.setFlag(MID, "draft", [plan]);
}

export async function clearDraft(user = game.user) {
  await user.unsetFlag(MID, "draft");
}

/* ---------------- ranks gained outside the build ---------------- */

/** Skill ranks gained outside level-ups (scenario rewards, RP …) so the audit doesn't count them as surplus: flags.<MID>.extraSkills = [{ id, skill, from, to, note, at, level, msg? }] (msg: the chat card it came from). */
export function extraSkillsOf(actor) {
  const list = actor?.getFlag?.(MID, "extraSkills");
  const rank = v => Math.max(0, Math.min(4, Math.trunc(Number(v)) || 0));
  return (Array.isArray(list) ? list : []).filter(r => r && skillSlugs().includes(r.skill))
    .map(r => ({ ...r, from: rank(r.from), to: rank(r.to), note: String(r.note ?? "") }));
}

export async function saveExtraSkills(actor, list) {
  // the list is written whole, so a removed record stays removed
  await actor.update({ [`flags.${MID}.extraSkills`]: list });
}

export function newExtraSkill({ skill, from, to, note = "", level = 1, msg = null }) {
  return { id: randomId(), skill, from, to, note: String(note ?? "").trim(), at: Date.now(), level, ...(msg ? { msg } : {}) };
}

/* ---------------- reading a real character ---------------- */

/** A sheet item as a plan reference. When its source is a pack the builder doesn't list (a translation's mirror, an import, none), the reference points at the matching list entry so class and feats are found again. */
function refFromItem(item) {
  if (!item) return null;
  const slug = item.slug ?? item.system?.slug ?? null;
  const own = sourceIdOf(item) ?? item.uuid;
  const entry = resolveEntry(cachedIndex(), { uuid: own, slug, type: item.type });
  return { uuid: entry?.uuid ?? own, name: item.name, img: item.img, slug, level: item.level ?? 0, type: item.type };
}

/** A "sheet" plan for an existing character: its ancestry, background, class and every choice so far, so later levels are planned on top. */
export function planFromActor(actor, name) {
  const p = newPlan(name ?? actor.name, "sheet");
  p.ancestry = refFromItem(actor.ancestry);
  p.heritage = refFromItem(actor.heritage);
  p.background = refFromItem(actor.background);
  const first = firstClassItem(actor);
  const second = secondClassItem(actor);
  p.class = refFromItem(first);
  p.class2 = second ? refFromItem(second) : null;
  p.deity = refFromItem(actor.deity ?? actor.itemTypes?.deity?.[0]);
  const anc = actor.ancestry?._source?.system;
  if (anc) {
    p.boosts.ancestry.alt = Array.isArray(anc.alternateAncestryBoosts);
    p.boosts.ancestry.altPicks = [...(anc.alternateAncestryBoosts ?? [])];
    for (const [k, b] of Object.entries(anc.boosts ?? {})) if (b?.selected) p.boosts.ancestry.slots[k] = b.selected;
  }
  for (const [k, b] of Object.entries(actor.background?._source?.system?.boosts ?? {})) if (b?.selected) p.boosts.background[k] = b.selected;
  p.boosts.classKey = first?._source?.system?.keyAbility?.selected ?? first?.system?.keyAbility?.selected ?? null;
  p.boosts.classKey2 = second ? (second._source?.system?.keyAbility?.selected ?? second.system?.keyAbility?.selected ?? null) : null;
  const levels = actor._source?.system?.build?.attributes?.boosts ?? {};
  for (const [lv, list] of Object.entries(levels)) if (Array.isArray(list)) p.boosts.levels[lv] = [...list];
  const secondSlug = second ? (second.slug ?? second.system?.slug ?? null) : null;
  for (const feat of actor.itemTypes?.feat ?? []) {
    // The second class's feats sit in the Dual Class Items ladder ("dc-class-<slug>-<level>").
    const loc = slotFromLocation(feat.system?.location, secondSlug);
    if (!loc || !/^[a-z]+2?-\d+$/.test(loc)) continue;
    p.feats[loc] = refFromItem(feat);
  }
  // what the items on the sheet were answered (one of a kind only: two of the same feat share a key)
  const seen = new Set();
  for (const item of [actor.ancestry, actor.heritage, actor.background, first, second, ...(actor.itemTypes?.feat ?? [])]) {
    const rules = item?._source?.system?.rules;
    if (!Array.isArray(rules) || !rules.some(r => r?.key === "ChoiceSet")) continue;
    const ref = refFromItem(item);
    if (seen.has(ref.uuid)) { delete p.choices[enc(ref.uuid)]; continue; }
    seen.add(ref.uuid);
    rules.forEach((r, i) => { if (r?.key === "ChoiceSet" && ["string", "number"].includes(typeof r.selection) && r.selection !== "") setPick(p, ref.uuid, i, r.selection, ref.slug); });
  }
  const ranks = {};
  for (const slug of skillSlugs()) ranks[slug] = Number(actor.skills?.[slug]?.rank ?? actor.system?.skills?.[slug]?.rank ?? 0) || 0;
  const mods = Object.fromEntries(ATTRS.map(a => [a, Number(actor.system?.abilities?.[a]?.mod ?? 0) || 0]));
  p.sheet = { level: actor.level ?? 1, settled: actor.level ?? 1, ranks, mods, actorId: actor.id };
  return p;
}

/** Bring a sheet plan up to date with the character: all of it that is on the sheet, but for what the plan changes there (plan.edits). */
export function refreshSheetPlan(plan, actor) {
  if (plan.base !== "sheet" || !actor) return plan;
  const fresh = planFromActor(actor, plan.name);
  const level = fresh.sheet.level;
  // The level the plan last matched the sheet at. Levels the sheet reached since without the builder (the level raised on the sheet) are not settled:
  // what the plan had ready for them stays, wherever the sheet has nothing in its place, so the level-up card and "apply" can still put it on.
  const prev = Number(plan.sheet?.settled ?? plan.sheet?.level);
  const settled = Math.max(0, Math.min(level, Number.isFinite(prev) ? prev : level));
  plan = { ...plan, edits: keptEdits(plan, fresh) };
  const mine = key => edited(plan, key);
  const keep = (lv, key) => Number(lv) > level || mine(key);
  const reached = lv => Number(lv) > settled && Number(lv) <= level;
  const lvOf = slot => slot.split("-").pop();
  const picks = list => (Array.isArray(list) ? list.filter(a => ATTRS.includes(a)) : []);
  const gab = !!game.pf2e?.settings?.variants?.gab;
  const keepFeats = Object.fromEntries(Object.entries(plan.feats).filter(([slot]) => keep(lvOf(slot), slot) || (reached(lvOf(slot)) && !fresh.feats[slot])));
  const keepInc = Object.fromEntries(Object.entries(plan.skills.increases).filter(([lv]) => keep(lv, `inc-${lv}`) || reached(lv)));
  const keepExtra = Object.fromEntries(Object.entries(plan.skills.extra ?? {}).filter(([lv]) => keep(lv, `extra-${lv}`) || reached(lv)));
  const keepBoosts = Object.fromEntries(Object.entries(plan.boosts.levels).filter(([lv, list]) => keep(lv, gab && Number(lv) > 1 ? "" : `lv-${lv}`) || (!gab && reached(lv) && picks(list).length > picks(fresh.boosts.levels[lv]).length)));
  // Gradual boosts: a group the sheet is partway through keeps the sheet's first picks (but a level changed here), then the plan's. A level reached but not settled: the sheet's pick, else the plan's.
  if (gab) {
    for (const [g, list] of Object.entries(plan.boosts.levels)) {
      const own = i => Number(g) > 1 && mine(`lv-${g - 3 + i}`);
      if (!Array.isArray(list) || !(Number(g) > settled || [0, 1, 2, 3].some(own))) continue;
      if (Number(g) === 1 && mine("lv-1")) continue;
      const n = 4 - Math.max(0, Math.min(4, Number(g) - level));       // the group's levels the sheet has reached
      const done = 4 - Math.max(0, Math.min(4, Number(g) - settled));  // … and those settled
      if (n <= 0) continue;
      const onSheet = fresh.boosts.levels[g] ?? [];
      const head = [];
      for (let i = 0; i < n; i++) {
        if (own(i)) { head.push(ATTRS.includes(list[i]) && !head.includes(list[i]) ? list[i] : null); continue; }
        const mine = i >= done ? list[i] : null;
        head.push(ATTRS.includes(onSheet[i]) ? onSheet[i] : ATTRS.includes(mine) && !onSheet.includes(mine) && !head.includes(mine) ? mine : null);
      }
      const merged = [...head, ...list.slice(n).map(a => (head.includes(a) ? null : a))];
      while (merged.length && !ATTRS.includes(merged[merged.length - 1])) merged.pop();
      keepBoosts[g] = merged;
    }
  }
  const own = (part, ...keys) => (keys.some(mine) ? plan : fresh)[part];
  const boost = (part, ...keys) => (keys.some(mine) ? plan : fresh).boosts[part];
  const ranks = Object.fromEntries(Object.entries(plan.skills.ranks ?? {}).filter(([s, r]) => s in fresh.sheet.ranks && Number(r) !== fresh.sheet.ranks[s]));
  // answers: the sheet's for its items, unless changed here or wanted by the same item in a later slot
  const later = new Set(Object.entries(plan.feats).filter(([slot, ref]) => ref && Number(lvOf(slot)) > level).map(([, ref]) => enc(ref.uuid)));
  const onSheet = Object.fromEntries(Object.entries(fresh.choices).filter(([k]) => !mine(`pick-${k}`) && !later.has(k)));
  const out = normalizePlan({
    ...plan,
    ancestry: own("ancestry", "ancestry"), heritage: own("heritage", "heritage"), background: own("background", "background"),
    class: own("class", "class"), class2: own("class2", "class2"), deity: own("deity", "deity"),
    boosts: {
      ancestry: boost("ancestry", "ancestry", "anc-boosts"), background: boost("background", "background", "bg-boosts"),
      classKey: boost("classKey", "class", "class-key"), classKey2: boost("classKey2", "class2", "class2-key"),
      levels: { ...fresh.boosts.levels, ...keepBoosts }
    },
    feats: { ...fresh.feats, ...keepFeats },
    skills: { trained: plan.skills.trained, increases: keepInc, extra: keepExtra, ranks },
    choices: { ...plan.choices, ...onSheet },
    sheet: { ...fresh.sheet, ranks: { ...fresh.sheet.ranks, ...ranks }, settled }
  });
  delete out.unlocked;
  return out;
}

/** Nothing of the sheet changed any more. */
export function dropEdits(plan, actor) {
  return refreshSheetPlan({ ...plan, unlocked: false, edits: [], skills: { ...plan.skills, ranks: {} } }, actor);
}
