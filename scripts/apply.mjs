import { MID, sourceIdOf, t } from "./util.mjs";
import { casterClassOf, casterDefaults, castingForClass, entryName, traditionLabel } from "./spells.mjs";
import { entryOf, secondClass } from "./rules.mjs";
import { classEntryOf, pendingGranted, placeArchetypeSlots, placeClassSpells, withSpellLock } from "./class-spells.mjs";
import { syncInnate } from "./innate.mjs";
import { getDoc, loadIndex } from "./data.mjs";
import { boostsUpTo, skillRanks, skippedSkillPicks, slotLevel } from "./rules.mjs";
import { abcSources, itemSource, lores, withAncestryBoosts, withBackgroundBoosts } from "./sources.mjs";
import { decodeChoiceKey, dropEdits, planFromActor, plansOf, refreshSheetPlan, savePlans } from "./plan.mjs";
import { boostsEdited, edited, itemsToSwap } from "./edits.mjs";
import { answering } from "./choices.mjs";
import { armSecondClass, dualActive, firstClassItem, secondClassItem, slotInUse, slotLocation } from "./dualclass.mjs";

/*
 * Putting a plan on a real character. applyCreation: a new character (level, boosts, ranks, then ancestry → heritage → background → class, lores, feats). applyRebuild: a respec; everything build-made is taken off, then the plan goes on (gear, coins, effects stay).
 * applyUpTo: an existing character gets the boosts, increases and feats the sheet lacks up to a level, and what the plan changes of what is there (plan.edits, plan.skills.ranks); nothing else on the sheet is touched.
 */

async function createOne(actor, src) {
  const [made] = await actor.createEmbeddedDocuments("Item", [src]);
  return made ?? null;
}

export async function applyCreation(actor, plan, options = {}) {
  answering(actor, plan);
  try { return await withSpellLock(actor, () => creation(actor, plan, options)); } finally { answering(actor, null); }
}

async function creation(actor, plan, { level = 1, progress = () => {} } = {}) {
  const idx = await loadIndex();
  const done = [];
  progress(t("Apply.Step.Base"));
  const ranks = skillRanks(plan, level, idx);
  // Dual Class Items won't let a character leave level 1 without both classes: make both at level 1, then raise the level.
  const lateLevel = dualActive() && !!plan.class2 && (actor.level ?? 1) <= 1 && level > 1;
  await actor.update({
    "system.details.level.value": lateLevel ? 1 : level,
    "system.build.attributes.boosts": boostsUpTo(plan, level),
    ...Object.fromEntries(Object.entries(ranks).filter(([, r]) => r > 0).map(([k, r]) => [`system.skills.${k}.rank`, r]))
  }, { rpbApply: true });
  for (const { key, src } of await abcSources(plan)) {
    progress(t(`Apply.Step.${key}`));
    if (key === "class2") armSecondClass(actor);
    const made = await createOne(actor, src);
    if (made) done.push(made.name);
  }
  if (lateLevel) await actor.update({ "system.details.level.value": level }, { rpbApply: true });
  const have = new Set(actor.itemTypes.lore.map(l => l.name));
  // The background as it is on the sheet (translated), else the index.
  const loreNames = actor.background?.system?.trainedSkills?.lore ?? lores(plan, idx);
  const newLores = loreNames.filter(n => n && !have.has(n)).map(name => ({ type: "lore", name, system: { proficient: { value: 1 } } }));
  if (newLores.length) await actor.createEmbeddedDocuments("Item", newLores);
  progress(t("Apply.Step.Feats"));
  done.push(...await placeFeats(actor, plan, 1, level));
  progress(t("Apply.Step.ClassSpells"));
  done.push(...await placeClassSpells(actor, castingOf(plan, idx), level, casterName(plan, idx, actor), plan));
  done.push(...await placeSecondCasting(actor, plan, idx, level));
  done.push(...await placeArchetypeSlots(actor));
  done.push(...await placeSpells(actor, plan, 1, level));
  done.push(...await syncInnate(actor, plan));
  await rememberPlan(actor, plan);
  return done;
}

/** What a rebuild takes off the sheet. */
const BUILD_TYPES = ["ancestry", "heritage", "background", "class", "deity", "feat", "lore", "spellcastingEntry", "spell"];

export function rebuildLoss(actor) {
  const items = actor.items.filter(i => BUILD_TYPES.includes(i.type));
  const of = type => items.filter(i => i.type === type);
  return {
    abc: ["ancestry", "heritage", "background", "class", "deity"].flatMap(of).map(i => i.name),
    feats: of("feat").filter(f => !["classfeature", "ancestryfeature", "pfsboon", "curse", "deityboon"].includes(f.system?.category)).length,
    spells: of("spell").length,
    ids: items.map(i => i.id)
  };
}

export async function applyRebuild(actor, plan, options = {}) {
  answering(actor, plan);
  try {
    return await withSpellLock(actor, async () => {
      const level = Math.max(1, Math.min(20, options.level ?? actor.level ?? 1));
      (options.progress ?? (() => {}))(t("Apply.Step.Clear"));
      const ids = [...new Set(rebuildLoss(actor).ids)];
      if (ids.length) {
        // PF2e also takes away what those items granted; skip whatever is already gone.
        await actor.deleteEmbeddedDocuments("Item", ids.filter(id => actor.items.has(id)));
      }
      const src = actor._source.system;
      const reset = { "system.build.attributes.boosts": Object.fromEntries([1, 5, 10, 15, 20].map(lv => [lv, []])) };
      for (const k of Object.keys(src.skills ?? {})) reset[`system.skills.${k}.rank`] = 0;
      await actor.update(reset, { rpbApply: true });
      return await creation(actor, plan, { ...options, level });
    });
  } finally { answering(actor, null); }
}

/** The name the spellcasting entry takes: the class the spells follow. */
function casterName(plan, idx, actor) {
  const cls = casterClassOf(plan, idx);
  if (cls && plan.class2 && cls.uuid === plan.class2.uuid) return plan.class2.name ?? cls.name;
  return plan.class?.name ?? actor?.class?.name ?? "";
}

/** Dual class with two casting classes: the second one's spellcasting entry and daily slots too (its spells are picked on the sheet). */
async function placeSecondCasting(actor, plan, idx, level) {
  const cls2 = secondClass(plan, idx);
  if (!cls2 || casterClassOf(plan, idx)?.uuid === cls2.uuid) return [];
  const c = castingForClass(cls2.slug, cls2.casting);
  if (!c?.tradition) return [];
  return placeClassSpells(actor, c, level, plan.class2?.name ?? cls2.name, plan);
}

/** How the plan casts: what was set in the spells step, else the class's usual way. */
function castingOf(plan, idx) {
  const c = plan.spells?.casting;
  const slug = casterClassOf(plan, idx)?.slug ?? null;
  if (c?.tradition) return { ...c, slug };
  const d = casterDefaults(plan, idx);
  return d ? { tradition: d.tradition ?? c?.tradition ?? null, mode: d.mode, attr: d.attr, slug } : null;
}

/** Feats of slots from..to that the character does not have in that slot yet. */
/** A feat on the sheet in this slot that the plan changes: another feat, or the same with other answers. */
function replacedIn(actor, plan, slot, ref) {
  if (!ref || !(edited(plan, slot) || edited(plan, pickKey(ref.uuid)))) return null;
  const cur = actor.itemTypes.feat.find(f => f.system?.location === slotLocation(slot, plan));
  if (!cur) return null;
  const isIt = sourceIdOf(cur) === ref.uuid || (!!cur.slug && cur.slug === ref.slug);
  return isIt && !edited(plan, pickKey(ref.uuid)) ? null : cur;
}

const pickKey = uuid => `pick-${String(uuid).replace(/\./g, "~")}`;
const sheetItem = (actor, key) => ({ class: () => firstClassItem(actor), class2: () => secondClassItem(actor), deity: () => actor.itemTypes?.deity?.[0] }[key] ?? (() => actor[key]))() ?? null;

/** Feats that aren't in a slot (class features) whose questions were answered anew: taken off and put on again. */
function reanswered(actor, plan) {
  const slots = new Set(Object.keys(plan.feats).map(s => slotLocation(s, plan)));
  return (plan.edits ?? []).filter(k => k.startsWith("pick-")).map(k => decodeChoiceKey(k.slice(5)))
    .map(uuid => ({ uuid, item: (actor.itemTypes?.feat ?? []).find(f => sourceIdOf(f) === uuid || (f.slug && f.slug === plan.choices?.[pickKey(uuid).slice(5)]?._slug)) }))
    .filter(x => x.item && !slots.has(x.item.system?.location) && !x.item.flags?.pf2e?.grantedBy);
}

/** The changes to what the sheet's base items are and hold, as { key, from, to } (to null: taken off; from === to: other choices on the same item). */
export function pendingSwaps(actor, plan) {
  if (plan.base !== "sheet") return [];
  const fresh = planFromActor(actor, "");
  const swaps = itemsToSwap(plan, fresh);
  const out = swaps.map(k => ({ key: k, from: fresh[k]?.name ?? null, to: plan[k]?.name ?? null }));
  for (const [k, item] of [["anc-boosts", "ancestry"], ["bg-boosts", "background"], ["class-key", "class"], ["class2-key", "class2"]]) {
    if (edited(plan, k) && !swaps.includes(item) && plan[item]) out.push({ key: k, from: plan[item].name, to: plan[item].name });
  }
  for (const { item } of reanswered(actor, plan)) out.push({ key: "pick", from: item.name, to: item.name });
  return out;
}

/** Take an item off with what came with it (class features, the background's lore while it is only trained). PF2e also takes away what those granted; what is already gone is skipped. */
async function takeOff(actor, items) {
  const ids = new Set();
  for (const it of items) {
    ids.add(it.id);
    for (const i of actor.items) if (i.type === "feat" && i.system?.location === it.id) ids.add(i.id);
    if (it.type === "background") for (const l of actor.itemTypes?.lore ?? []) if ((it.system?.trainedSkills?.lore ?? []).includes(l.name) && Number(l.system?.proficient?.value ?? 0) <= 1) ids.add(l.id);
  }
  const have = [...ids].filter(id => actor.items.has(id));
  if (have.length) await actor.deleteEmbeddedDocuments("Item", have);
}

/** Put the plan's changes to the base items on the sheet. */
async function swapItems(actor, plan) {
  const done = [];
  const pending = pendingSwaps(actor, plan);
  if (!pending.length) return done;
  let keys = pending.map(p => p.key).filter(k => k in plan);
  // Dual Class Items: a new first class takes the second off with it, so both go on again
  if (dualActive() && plan.class2 && keys.includes("class")) keys = [...new Set([...keys, "class2"])];
  const features = reanswered(actor, plan);
  // the new items are read first: one that can't be read leaves the sheet's in place
  const sources = (await abcSources(plan)).filter(x => keys.includes(x.key));
  for (const k of keys.filter(k => plan[k] && !sources.some(x => x.key === k))) done.push(`⚠ ${plan[k].name}`);
  keys = keys.filter(k => !plan[k] || sources.some(x => x.key === k));
  await takeOff(actor, keys.map(k => sheetItem(actor, k)).filter(Boolean));
  for (const { key, src } of sources) {
    if (key === "class2") armSecondClass(actor);
    await createOne(actor, src);
  }
  if (keys.includes("background")) {
    const have = new Set(actor.itemTypes.lore.map(l => l.name));
    const add = (actor.background?.system?.trainedSkills?.lore ?? []).filter(n => n && !have.has(n)).map(name => ({ type: "lore", name, system: { proficient: { value: 1 } } }));
    if (add.length) await actor.createEmbeddedDocuments("Item", add);
  }
  // the same item with other boosts or another key attribute
  const updates = [];
  if (edited(plan, "anc-boosts") && !keys.includes("ancestry") && actor.ancestry) {
    const src = withAncestryBoosts(actor.ancestry.toObject(), plan);
    const alt = src.system.alternateAncestryBoosts;
    const had = Array.isArray(actor.ancestry._source?.system?.alternateAncestryBoosts);
    updates.push({ _id: actor.ancestry.id, "system.boosts": src.system.boosts, ...(alt ? { "system.alternateAncestryBoosts": alt } : had ? { "system.-=alternateAncestryBoosts": null } : {}) });
  }
  if (edited(plan, "bg-boosts") && !keys.includes("background") && actor.background) updates.push({ _id: actor.background.id, "system.boosts": withBackgroundBoosts(actor.background.toObject(), plan).system.boosts });
  for (const [k, item, pick] of [["class-key", "class", "classKey"], ["class2-key", "class2", "classKey2"]]) {
    const it = edited(plan, k) && !keys.includes(item) ? sheetItem(actor, item) : null;
    if (it) updates.push({ _id: it.id, "system.keyAbility.selected": plan.boosts[pick] ?? null });
  }
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
  for (const { uuid, item } of features) {
    if (!actor.items.has(item.id)) continue;   // went with its class
    const doc = await getDoc(uuid);
    if (!doc) { done.push(`⚠ ${item.name}`); continue; }
    const src = itemSource(doc, plan, { location: item.system?.location ?? null, key: uuid });   // read before the old one goes
    if (item._source?.system?.level) src.system.level = { ...item._source.system.level };
    await takeOff(actor, [item]);
    await createOne(actor, src);
  }
  return [...done, ...pending.map(p => p.to ?? t("Apply.Removed", { name: p.from }))];
}

async function placeFeats(actor, plan, from, to) {
  const done = [];
  const occupied = new Set(actor.itemTypes.feat.map(f => f.system?.location).filter(Boolean));
  const slots = Object.entries(plan.feats).filter(([slot, ref]) => ref && slotInUse(slot) && slotLevel(slot) >= from && slotLevel(slot) <= to)
    .sort((a, b) => slotLevel(a[0]) - slotLevel(b[0]));
  for (const [slot, ref] of slots) {
    const old = replacedIn(actor, plan, slot, ref);
    if (old && await getDoc(ref.uuid)) {   // (one that can't be read leaves the sheet's in place)
      await old.delete();
      done.push(t("Apply.Replaced", { old: old.name }));
      occupied.delete(slotLocation(slot, plan));
    }
    if (occupied.has(slotLocation(slot, plan))) continue;
    const doc = await getDoc(ref.uuid);
    if (!doc) { done.push(`⚠ ${ref.name}`); continue; }
    const made = await createOne(actor, itemSource(doc, plan, { location: slotLocation(slot, plan), taken: slotLevel(slot), key: ref.uuid }));
    if (made) done.push(made.name);
  }
  return done;
}

/** Spells planned for levels from..to that the sheet does not have yet, into the matching spellcasting entry. */
async function placeSpells(actor, plan, from, to) {
  const c = castingOf(plan, await loadIndex());
  // Tradition from a subclass (witch patron, sorcerer bloodline): the entry the class spells went into says it.
  const className = casterName(plan, await loadIndex(), actor);
  if (c && !c.tradition) c.tradition = classEntryOf(actor, c.mode, null, className)?.system?.tradition?.value ?? null;
  const wanted = Object.entries(plan.spells?.byLevel ?? {}).filter(([lv]) => Number(lv) >= from && Number(lv) <= to).flatMap(([, list]) => list).filter(Boolean);
  if (!c?.tradition || !wanted.length) return [];
  const done = [];
  let entry = classEntryOf(actor, c.mode, c.tradition, className);
  if (!entry) {
    [entry] = await actor.createEmbeddedDocuments("Item", [{
      type: "spellcastingEntry", name: entryName(actor.class?.name ?? plan.class?.name ?? "", c.tradition),
      system: { tradition: { value: c.tradition }, prepared: { value: c.mode }, ability: { value: c.attr }, proficiency: { value: 1 } },
      flags: { [MID]: { classEntry: c.slug ?? true } }
    }]);
    done.push(t("Spells.EntryMade"));
  }
  const have = new Set((actor.itemTypes.spell ?? []).map(s => sourceIdOf(s)).filter(Boolean));
  const sources = [];
  for (const ref of wanted) {
    if (have.has(ref.uuid)) continue;
    have.add(ref.uuid);
    const doc = await getDoc(ref.uuid);
    if (!doc) continue;
    const src = itemSource(doc, plan);
    src.system.location = { ...(src.system.location ?? {}), value: entry.id };
    sources.push(src);
  }
  if (sources.length) {
    const made = await actor.createEmbeddedDocuments("Item", sources);
    done.push(...made.map(m => m.name));
  }
  return done;
}

/** After a change on the sheet: the plan follows the sheet again, the rest of it is kept. */
async function rememberPlan(actor, plan) {
  const plans = plansOf(actor);
  const fresh = plan.base === "sheet" ? dropEdits(plan, actor) : refreshSheetPlan({ ...planFromActor(actor, plan.name), id: plan.id, feats: plan.feats, skills: plan.skills, boosts: { ...plan.boosts }, choices: plan.choices, spells: plan.spells, notes: plan.notes }, actor);
  // applied from here: the sheet's level is settled, the plan's picks start after it
  if (fresh.sheet) fresh.sheet.settled = fresh.sheet.level;
  fresh.updated = Date.now();
  if (!fresh.name || fresh.name === t("Plan.DraftName")) fresh.name = t("Plan.MainName");
  const i = plans.findIndex(p => p.id === plan.id);
  if (i >= 0) plans[i] = fresh; else plans.unshift(fresh);
  await savePlans(actor, plans, fresh.id);
  return fresh;
}

/** What applyUpTo would do, without doing it (for the confirmation and the level-up card). */
export async function pendingUpTo(actor, plan, upTo) {
  const idx = await loadIndex();
  const out = { swaps: pendingSwaps(actor, plan), boosts: [], skills: [], feats: [] };
  const src = actor._source.system;
  for (const [lv, list] of Object.entries(boostsUpTo(plan, upTo))) {
    const cur = src.build?.attributes?.boosts?.[lv] ?? [];
    if (list.length && (cur.length < list.length || (boostsEdited(plan, lv) && cur.join() !== list.join()))) out.boosts.push(Number(lv));
  }
  const ranks = skillRanks(plan, upTo, idx);
  for (const [k, r] of Object.entries(ranks)) {
    const eff = Number(actor.skills?.[k]?.rank ?? src.skills?.[k]?.rank ?? 0);
    if (r > eff || (r < eff && k in (plan.skills.ranks ?? {}))) out.skills.push({ slug: k, from: eff, to: r });
  }
  // picks for levels on the sheet that don't go on: the sheet already has every increase its level gives
  out.skipped = skippedSkillPicks(plan, upTo, idx);
  const occupied = new Set(actor.itemTypes.feat.map(f => f.system?.location).filter(Boolean));
  out.replace = [];
  for (const [slot, ref] of Object.entries(plan.feats)) {
    if (!ref || !slotInUse(slot) || slotLevel(slot) > upTo) continue;
    const old = replacedIn(actor, plan, slot, ref);
    if (old) { out.feats.push({ slot, name: ref.name }); out.replace.push({ slot, from: old.name, to: ref.name }); }
    else if (!occupied.has(slotLocation(slot, plan))) out.feats.push({ slot, name: ref.name });
  }
  const have = new Set((actor.itemTypes.spell ?? []).map(s => sourceIdOf(s)).filter(Boolean));
  out.spells = plan.spells?.casting?.tradition ? Object.entries(plan.spells.byLevel ?? {}).filter(([lv]) => Number(lv) <= upTo).flatMap(([, l]) => l).filter(r => r && !have.has(r.uuid)) : [];
  // innate spells and focus / familiar picks for what the sheet already has
  out.grants = await pendingGranted(actor, plan);
  out.empty = !out.swaps.length && !out.replace.length && !out.boosts.length && !out.skills.length && !out.feats.length && !out.spells.length && !out.grants.length;
  return out;
}

export async function applyUpTo(actor, plan, upTo, options = {}) {
  answering(actor, plan);
  try { return await withSpellLock(actor, () => upToLevel(actor, plan, upTo, options)); } finally { answering(actor, null); }
}

async function upToLevel(actor, plan, upTo, { raiseLevel = false } = {}) {
  const idx = await loadIndex();
  const done = [];
  if (raiseLevel && actor.level < upTo) {
    await actor.update({ "system.details.level.value": upTo }, { rpbApply: true });
    done.push(t("Apply.Raised", { level: upTo }));
  }
  if (plan.base === "sheet") done.push(...await swapItems(actor, plan));
  const src = actor._source.system;
  const update = {};
  for (const [lv, list] of Object.entries(boostsUpTo(plan, upTo))) {
    const cur = src.build?.attributes?.boosts?.[lv] ?? [];
    if (list.length && (cur.length < list.length || (boostsEdited(plan, lv) && cur.join() !== list.join()))) {
      update[`system.build.attributes.boosts.${lv}`] = list;
      done.push(t("Apply.Boosts", { level: lv }));
    }
  }
  const ranks = skillRanks(plan, upTo, idx);
  for (const [k, r] of Object.entries(ranks)) {
    const eff = Number(actor.skills?.[k]?.rank ?? src.skills?.[k]?.rank ?? 0);
    if (r > eff || (r < eff && k in (plan.skills.ranks ?? {}))) {
      update[`system.skills.${k}.rank`] = r;
      done.push(t("Apply.Skill", { skill: actor.skills?.[k]?.label ?? k, rank: game.i18n.localize(`PF2E.ProficiencyLevel${r}`) }));
    }
  }
  if (Object.keys(update).length) await actor.update(update, { rpbApply: true });
  done.push(...await placeFeats(actor, plan, 1, upTo));
  done.push(...await placeClassSpells(actor, castingOf(plan, idx), actor.level, casterName(plan, idx, actor), plan));
  done.push(...await placeSecondCasting(actor, plan, idx, actor.level));
  done.push(...await placeArchetypeSlots(actor));
  done.push(...await placeSpells(actor, plan, 1, upTo));
  done.push(...await syncInnate(actor, plan));
  await rememberPlan(actor, plan);
  return done;
}
