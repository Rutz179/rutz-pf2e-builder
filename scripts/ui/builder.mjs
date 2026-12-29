import { ATTRS, MAX_LEVEL, MID, attrLabel, debounce, enrich, esc, glyph, rankLabel, rarityLabel, setting, signed, skillLabel, skillSlugs, t, traitLabel } from "../util.mjs";
import { BOOK_KINDS, apLines, bookFilter, bookGroup, bookShown } from "../books.mjs";
import { cachedIndex, getDoc, hasDoc, loadIndex, loadSpells, norm, refOf } from "../data.mjs";
import { TRADITIONS, casterClassOf, casterDefaults, castingSummary, hasTable, isCantripRef, kindLabel, learnCount, learnText, maxSpellRank, plannedUuids, spellSlotsAt, slotsText, spellsAt, tableSlotsAt, traditionLabel } from "../spells.mjs";
import { planSpells } from "../class-spells.mjs";
import {
  BOOST_LEVELS, ancestryBoostSlots, ancestryFlaws, attributes, backgroundBoostSlots, boostDone, boostGroupAt, boostIndexAt, boostList,
  context, entryOf, featsForSlot, gradualBoosts,
  intBonusLevels, keyAttribute, keyAttribute2, keyOptions, subclassPicks, levelOneSkills, maxRankAt, openItems, planProgression, prereqState, rarityAllowed, variantAllowed, secondClass, sheetLacks, skillAudit, skillRanks, slotLevel, slotsAt
} from "../rules.mjs";
import { dualActive } from "../dualclass.mjs";
import { activePlanId, clearDraft, clonePlan, draftOf, dropEdits, extraSkillsOf, maxPlans, newPlan, normalizePlan, planFromActor, plansOf, picksOf, refreshSheetPlan, saveDraft, savePlans, setPick } from "../plan.mjs";
import { questionHolders, questionsOf } from "../choices.mjs";
import { previewStats } from "../preview.mjs";
import { applyCreation, applyRebuild, applyUpTo, pendingUpTo, rebuildLoss } from "../apply.mjs";
import { editCount, edited, isFeatKey, noteEdits, partsNow } from "../edits.mjs";
import { blankSheet, canCreateMore, canUpload, charactersFor, requestActor, uploadImage } from "../create.mjs";
import { pickCharacter } from "./characters.mjs";
import { addThemeButton } from "./theme-menu.mjs";
import { openCompare } from "./compare.mjs";
import { rpbDialog } from "./dialog.mjs";
import { deityAlignment } from "../deity-alignment.mjs";
import { editHomebrewCasting, homebrewBoxHtml } from "./casting.mjs";
import { addExtraSkills, extraDialog, extraLine, removeExtraSkill } from "../extra-skills.mjs";
import { splitName, wear } from "../look.mjs";
import { installKeys } from "../keys.mjs";
import { buildCode, exportBuild, importBuild, pickFile, readCode } from "../share.mjs";

/*
 * The builder window. Left: steps (요약 · 선조 · 배경 · 클래스 · 능력치 · 기술 · Lv 1…20) with a done / open / fixed dot; top: plans (up to 5), preview level, compare; middle: the step.
 * Every change is saved at once (on the character, or as the player's draft); rendering is plain HTML strings.
 */

const STEPS = ["overview", "ancestry", "background", "class", "deity", "attributes", "skills", "spells"];
const NEXT = { ancestry: "background", background: "class", class: "deity", deity: "attributes", attributes: "skills", skills: "spells", spells: "level-1" };
const STEP_KEY = { ancestry: "AncestryOnly", heritage: "Heritage", background: "Background", class: "Class", class2: "Class2", deity: "Deity" };
// a feat slot's picture (the level plan, a level's page): the same in both places
const GROUP_ICON = { ancestry: "fa-person", class: "fa-shield-halved", class2: "fa-shield", archetype: "fa-masks-theater", skill: "fa-graduation-cap", general: "fa-star" };
const INC_ICON = "fa-arrow-trend-up";
const BOOST_ICON = "fa-dumbbell";
const RARITY = ["common", "uncommon", "rare", "unique"];
const STEP_ICON = { overview: "fa-scroll", ancestry: "fa-person", background: "fa-book-open", class: "fa-shield-halved", deity: "fa-hands-praying", attributes: BOOST_ICON, skills: "fa-graduation-cap", spells: "fa-wand-sparkles" };

/** A name in two parts: the (translated) name, and the English one in brackets or the original (quieter). */
function nameHtml(name, original = "") {
  const { main, sub } = splitName(name, original);
  return `<span class="n-main">${esc(main)}</span>${sub ? ` <small class="n-sub">${esc(sub)}</small>` : ""}`;
}
/** Key hints: <kbd> chips and a word. */
const kbd = (keys, word) => `<span>${keys.map(k => `<kbd>${esc(k)}</kbd>`).join("")} ${esc(word)}</span>`;

function ownerOrDraft(actor) {
  return actor ? actor.isOwner : true;
}

/** Make any plan follow the character's sheet: what the sheet has is taken from it, the rest (later levels) kept. */
function toSheetPlan(plan, actor) {
  const base = planFromActor(actor, plan.name);
  return refreshSheetPlan({ ...base, id: plan.id, feats: plan.feats ?? {}, skills: plan.skills ?? base.skills, boosts: { ...(base.boosts ?? {}), ...(plan.boosts ?? {}) },
    choices: plan.choices ?? base.choices, spells: plan.spells ?? base.spells, notes: plan.notes ?? "", updated: Date.now() }, actor);
}

const BOOKED = new Set(["ancestry", "heritage", "background", "class", "deity", "feat"]);

export class BuilderApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    classes: ["rpb-app"],
    window: { resizable: true, icon: "fa-solid fa-compass-drafting" },
    position: { width: 1200, height: 800 }
  };

  constructor({ actor = null, position = null } = {}) {
    super({
      ...(position ? { position } : {}),
      id: actor ? `rpb-builder-${actor.id}` : "rpb-builder-new",
      // the header's ⋮ menu: the builder's settings (a GM's)
      window: { title: actor ? t("Window.TitleFor", { name: actor.name }) : t("Window.TitleNew"),
        controls: game.user?.isGM ? [{ icon: "fa-solid fa-sliders", label: t("Settings.Window"), action: "rpbSettings" }] : [] },
      actions: { rpbSettings: () => import("../settings-sections.mjs").then(m => m.openSettings()) }
    });
    this.actor = actor;
    this.idx = null;
    this.plans = [];
    this.ui = {
      step: "overview", sub: "ancestry", planId: null, picker: null, detail: null, search: "", tab: null,
      onlyMet: true, legacy: true, rarity: new Set(RARITY), limit: 200, attrBoost: new Set(), flaw: "any",
      previewLevel: actor ? Math.max(1, actor.level ?? 1) : Math.max(1, Number(setting("startLevel", 1)) || 1)
    };
    this.detailCache = new Map();
    this._choiceQs = new Map();
    this.saveSoon = debounce(() => this.save(), 500);
    this.searchSoon = debounce(() => this.refreshList(), 120);
    // the sheet changed: sheet plans read it again (their own picks stay)
    this.followSheet = debounce(() => {
      if (!this.rendered || !this.idx || !this.actor) return;
      this.plans = this.plans.map(p => refreshSheetPlan(p, this.actor));
      this.render();
    }, 250);
  }

  get plan() {
    return this.plans.find(p => p.id === this.ui.planId) ?? this.plans[0] ?? null;
  }

  get editable() {
    return ownerOrDraft(this.actor);
  }

  /* ---------------- loading & saving ---------------- */

  async _load() {
    if (this._loading) return;
    this._loading = true;
    this.idx = await loadIndex();
    if (this.actor) {
      let plans = plansOf(this.actor).map(p => refreshSheetPlan(p, this.actor));
      // an empty sheet (a GM's blank actor for a player): nothing to follow, so its plans are builds from scratch, put on it when ready
      const blank = blankSheet(this.actor);
      if (blank) plans = plans.map(p => (p.base === "sheet" ? normalizePlan({ ...p, base: "free", sheet: null, edits: [] }) : p));
      if (!plans.length) {
        plans = [blank ? newPlan(t("Plan.MainName"), "free") : planFromActor(this.actor, t("Plan.MainName"))];
        if (this.actor.isOwner) await savePlans(this.actor, plans, plans[0].id);
      }
      this.plans = plans;
      this.ui.planId = activePlanId(this.actor) ?? plans[0].id;
    } else {
      const draft = draftOf() ?? newPlan(t("Plan.DraftName"), "free");
      draft.meta ??= { charName: "", img: "", tokenImg: "", ring: true, userId: game.user.id };
      this.plans = [draft];
      this.ui.planId = draft.id;
    }
    this.render();
  }

  async save() {
    if (!this.plan || !this.editable) return;
    try {
      if (this.actor) await savePlans(this.actor, this.plans);
      else await saveDraft(this.plan);
    } catch (err) {
      console.warn(`${MID} | save`, err);
    }
  }

  mutate(fn, { rerender = true } = {}) {
    const plan = this.plan;
    if (!plan || !this.editable) return;
    const before = this.actor ? partsNow(plan) : null;
    fn(plan);
    if (before) noteEdits(plan, before, planFromActor(this.actor, plan.name));
    plan.updated = Date.now();
    this.saveSoon();
    if (rerender) this.render();
  }

  /* ---------------- ApplicationV2 plumbing ---------------- */

  async _renderHTML() {
    if (!this.idx) {
      this._load();
      return `<div class="rpb-loading"><i class="fa-solid fa-spinner fa-spin"></i> ${t("Common.Loading")}</div>`;
    }
    return this.html();
  }

  _replaceHTML(result, content) {
    const keep = {};
    for (const sel of [".rpb-list", ".rpb-main", ".rpb-nav-steps", ".rpb-detail", ".rpb-level-main", ".rpb-pane", ".rpb-overview"]) keep[sel] = content.querySelector(sel)?.scrollTop ?? 0;
    // focus was in the window (a click, a key): it stays in the window when its buttons are drawn again, so the keys keep working
    // (never taken back from somewhere else it went meanwhile, a dialog for one)
    const active = content.ownerDocument?.activeElement;
    const loose = !active || active === content.ownerDocument.body;
    const hadFocus = (!loose && !!this.element?.contains(active)) || (this.keepFocus && loose);
    this.keepFocus = false;
    content.innerHTML = result;
    if (this._sameView) for (const [sel, top] of Object.entries(keep)) { const el = content.querySelector(sel); if (el) el.scrollTop = top; }
    content.tabIndex = -1;
    if (hadFocus && !content.contains(content.ownerDocument.activeElement)) content.focus({ preventScroll: true });
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const root = this.element;
    wear(root);
    dressTitle(root);
    addThemeButton(this);
    installKeys(this, STEPS);
    if (!this._wired) {
      this._wired = true;
      root.addEventListener("click", ev => this.onClick(ev));
      root.addEventListener("dblclick", ev => {
        const row = ev.target.closest("[data-a=peek]");
        if (row) this.choose(row.dataset.uuid);
      });
      root.addEventListener("input", ev => this.onInput(ev));
      root.addEventListener("change", ev => this.onChange(ev));
    }
    this._sameView = true;
    this.fillDetail();
    this.warmPicks();
    this.fillClassSpells();
    this.fillStats();
    this.fillNames();
  }

  /** Fetch the items picked for the class's subclass (a rogue's racket …): they can add key attribute options. */
  async warmPicks() {
    const plan = this.plan;
    if (!plan || !this.idx) return;
    const want = [plan.class, plan.class2].map(r => entryOf(this.idx, r)).filter(Boolean).flatMap(c => subclassPicks(plan, c)).filter(u => !hasDoc(u));
    if (!want.length) return;
    await Promise.all(want.map(u => getDoc(u).catch(() => null)));
    if (this.rendered) this.render();
  }

  /* ---------------- top level ---------------- */

  html() {
    const plan = this.plan;
    if (!plan) return `<p>${t("Common.NoPlan")}</p>`;
    const main = this.mainHtml(plan);
    return `<div class="rpb">
      <aside class="rpb-nav">${this.navHtml(plan)}</aside>
      <section class="rpb-body">
        <header class="rpb-top">${this.topHtml(plan, { hasList: main.includes('class="rpb-list"') })}</header>
        ${this.changesHtml(plan)}
        <div class="rpb-main">${main}</div>
      </section>
    </div>`;
  }

  /** Under the top bar: what the plan changes of what is on the sheet, with "take back" and "apply". Nothing while it changes nothing. */
  changesHtml(plan) {
    const n = this.actor ? editCount(plan) : 0;
    if (!n) return "";
    const names = [...plan.edits.map(k => this.partLabel(k, plan)), ...Object.keys(plan.skills.ranks).map(s => skillLabel(s))];
    return `<div class="rpb-changes"><i class="fa-solid fa-pen-to-square"></i><span class="txt" data-tooltip="${esc(names.map(esc).join("<br>"))}"><b>${t("Edit.Count", { n })}</b> ${esc(names.join(" · "))}</span>
      ${this.editable ? `<button type="button" data-a="edits-drop"><i class="fa-solid fa-rotate-left"></i> ${t("Edit.Drop")}</button>
      <button type="button" class="primary" data-a="apply" data-mode="current"><i class="fa-solid fa-check"></i> ${t("Edit.Apply")}</button>` : ""}</div>`;
  }

  /** What a changed part (edits.mjs) is called. */
  partLabel(key, plan) {
    const step = k => t(`Step.${STEP_KEY[k]}`);
    if (STEP_KEY[key]) return step(key);
    const own = { "anc-boosts": "ancestry", "bg-boosts": "background", "class-key": "class", "class2-key": "class2" }[key];
    if (own) return `${step(own)} ${own.startsWith("class") ? t("Attr.Key") : t("List.Boost")}`;
    const [kind, lv] = key.split("-");
    if (kind === "lv") return `Lv ${lv} ${t("List.Boost")}`;
    if (kind === "inc") return `Lv ${lv} ${t("Level.Increase")}`;
    if (kind === "extra") return `Lv ${lv} ${t("Level.IntShort")}`;
    if (isFeatKey(key)) return `Lv ${lv} ${this.groupLabel(kind, plan)}`;
    const uuid = key.slice(5).replace(/~/g, ".");
    return splitName(this.idx.byUuid.get(uuid)?.name ?? [plan.ancestry, plan.heritage, plan.background, plan.class, plan.class2, ...Object.values(plan.feats)].find(x => x?.uuid === uuid)?.name
      ?? (this.actor?.itemTypes?.feat ?? []).find(f => f.sourceId === uuid)?.name ?? t("Detail.Choices")).main;
  }

  /** May the user change the ancestry, heritage, background and class here? On a character that is already made: a GM, and players where the world lets them rebuild. */
  mayRemake(plan) {
    return plan.base !== "sheet" || game.user.isGM || setting("allowRebuild", true);
  }

  /** Left: the build steps (an icon, what was chosen, a done / open dot), then Lv 1–20: a picture per choice (filled once made) and a count. */
  navHtml(plan) {
    const idx = this.idx;
    const open = openItems(plan, MAX_LEVEL, idx);
    const openSteps = new Set(open.map(o => o.step));
    const cls = entryOf(idx, plan.class);
    const prog = planProgression(plan, idx);
    const sheetLv = plan.base === "sheet" ? plan.sheet?.level ?? 0 : 0;
    // steps and levels with something changed of what is on the sheet
    const changed = new Set(Object.keys(plan.skills.ranks ?? {}).length && sheetLv ? ["skills"] : []);
    for (const k of sheetLv ? plan.edits : []) {
      const lv = /-(\d+)$/.exec(k)?.[1];
      if (/^(ancestry|heritage)$/.test(k)) changed.add("ancestry"); else if (/^(background|deity)$/.test(k)) changed.add(k); else if (/^class2?$/.test(k)) changed.add("class");
      else if (/-(boosts|key)$/.test(k)) changed.add("attributes"); else if (lv && !k.startsWith("pick-")) changed.add(`level-${lv}`);
    }
    const label = {
      overview: t("Step.Overview"), ancestry: t("Step.Ancestry"), background: t("Step.Background"), class: t("Step.Class"),
      deity: t("Step.Deity"), spells: t("Step.Spells"), attributes: t("Step.Attributes"), skills: t("Step.Skills")
    };
    const short = r => (r?.name ? splitName(r.name).main : null);
    const value = {
      ancestry: [short(plan.ancestry), short(plan.heritage)].filter(Boolean).join(" · "),
      background: short(plan.background) ?? "",
      class: [short(plan.class), dualActive() ? short(plan.class2) : null].filter(Boolean).join(" / "),
      deity: short(plan.deity) ?? "",
      spells: castingSummary(plan.spells?.casting)
    };
    const top = STEPS.map(s => {
      const dot = s === "overview" ? "" : changed.has(s) ? "chg" : openSteps.has(s) ? "open" : (s === "deity" && !plan.deity) || (s === "spells" && !plan.spells?.casting?.tradition) ? "" : "done";
      return `<button type="button" class="rpb-step ${this.ui.step === s ? "on" : ""}" data-a="step" data-step="${s}">
        <i class="fa-solid ${STEP_ICON[s]} ic"></i><span class="lbl">${label[s]}</span>${value[s] ? `<small>${esc(value[s])}</small>` : ""}${s === "overview" ? "" : `<span class="dot ${dot}"></span>`}</button>`;
    }).join("");
    // what each picture means (a tooltip on each)
    const tip = kind => (kind === "inc" ? t("Level.Increase") : kind === "boost" ? t("Attr.Title") : this.groupLabel(kind, plan));
    const icon = kind => (kind === "inc" ? INC_ICON : kind === "boost" ? BOOST_ICON : GROUP_ICON[kind] ?? "fa-star");
    const levels = [];
    for (let lv = 1; lv <= MAX_LEVEL; lv++) {
      const past = lv <= sheetLv;   // on the sheet: skill increases aren't kept by level there, so they count as made
      const parts = (cls ? slotsAt(prog, lv) : []).map(s => ({ kind: s.group, done: !!plan.feats[s.id] }));
      if (cls && lv > 1 && prog.skillIncrease.includes(lv)) parts.push({ kind: "inc", done: past || !!plan.skills.increases[lv] });
      if (prog.boosts.includes(lv)) parts.push({ kind: "boost", done: boostDone(plan, lv) });
      const dot = changed.has(`level-${lv}`) ? "chg" : past ? "past" : openSteps.has(`level-${lv}`) ? "open" : cls ? "done" : "";
      const atPreview = lv === this.ui.previewLevel ? "preview" : "";
      const icons = parts.map(p => `<i class="fa-solid ${icon(p.kind)} ${p.done ? "f" : ""}" role="img" aria-label="${esc(tip(p.kind))}" data-tooltip="${esc(tip(p.kind))}"></i>`).join("");
      const n = parts.filter(p => p.done).length;
      levels.push(`<button type="button" class="rpb-lv ${dot} ${n === parts.length && parts.length ? "full" : ""} ${this.ui.step === `level-${lv}` ? "on" : ""} ${atPreview}" data-a="step" data-step="level-${lv}">
        <b>Lv ${lv}</b><span class="icons">${icons}</span><em>${n}/${parts.length}</em></button>`);
    }
    const keys = ` <span class="keys"><kbd>Ctrl</kbd><kbd>↑</kbd><kbd>↓</kbd></span>`;
    return `${this.whoHtml()}<div class="rpb-nav-steps"><div class="rpb-lv-head first">${t("Nav.Build")}</div>${top}<div class="rpb-lv-head">${t("Nav.Levels")}${keys}</div>${levels.join("")}</div>`;
  }

  /** Over the steps: whose build this is, a way to the user's other characters, and to a new one. Nothing with one character and no room for more. */
  whoHtml() {
    const a = this.actor;
    const others = charactersFor().some(x => x !== a), make = !!a && canCreateMore();
    if (!others && !make) return "";
    const face = `${a ? `<img src="${esc(a.img)}" alt="">` : `<i class="fa-solid fa-user-plus"></i>`}<b>${esc(a?.name ?? t("Plan.DraftName"))}</b>`;
    return `<div class="rpb-who">${others ? `<button type="button" class="cur" data-a="who" data-tooltip="${esc(t("Who.Switch"))}">${face}<i class="fa-solid fa-chevron-down"></i></button>` : `<div class="cur">${face}</div>`}
      ${make ? `<button type="button" class="new" data-a="who-new" data-tooltip="${esc(t("Who.New"))}" aria-label="${esc(t("Who.New"))}"><i class="fa-solid fa-user-plus"></i></button>` : ""}</div>`;
  }

  /** Another character (null: a new one) in this window's place. This one's changes save themselves. */
  switchTo(actor) {
    const { left, top, width, height } = this.position;
    openBuilder(actor, { position: { left, top, width, height } });
    this.close();
  }

  topHtml(plan, { hasList = false } = {}) {
    const tabs = this.plans.map(p => `<button type="button" class="rpb-plan ${p.id === plan.id ? "on" : ""}" data-a="plan" data-id="${p.id}"
        data-tooltip="${esc(p.base === "sheet" ? t("Plan.SheetHint") : t("Plan.FreeHint"))}">
        <i class="fa-solid ${p.base === "sheet" ? "fa-user-pen" : "fa-flask"}"></i> <span class="nm">${esc(p.name || t("Plan.Unnamed"))}</span>
        ${this.actor && activePlanId(this.actor) === p.id ? `<i class="fa-solid fa-star star" data-tooltip="${esc(t("Plan.ActiveHint"))}"></i>` : ""}</button>`).join("");
    const canAdd = this.actor && this.editable && this.plans.length < maxPlans();
    const levelOpts = Array.from({ length: MAX_LEVEL }, (_, i) => `<option value="${i + 1}" ${i + 1 === this.ui.previewLevel ? "selected" : ""}>Lv ${i + 1}</option>`).join("");
    // the search box of the list on screen, up here (Ctrl+K); without a list it waits, greyed
    const find = `<label class="rpb-cmd ${hasList ? "" : "off"}"><i class="fa-solid fa-magnifying-glass"></i><input type="search" data-a="search" value="${esc(hasList ? this.ui.search : "")}"
        placeholder="${esc(t(hasList ? "List.Search" : "Keys.NoList"))}" ${hasList ? "" : "disabled"}><kbd>Ctrl K</kbd></label>`;
    return `<div class="rpb-plans">${tabs}
        ${canAdd ? `<button type="button" class="rpb-plan add" data-a="plan-menu" data-tooltip="${esc(t("Plan.AddHint"))}"><i class="fa-solid fa-plus"></i></button>` : ""}</div>
      <div class="rpb-top-right">${find}
        <label class="rpb-preview" data-tooltip="${esc(t("Top.PreviewHint"))}"><i class="fa-solid fa-eye"></i> <span class="pl">${t("Top.Preview")}</span> <select data-a="preview-level">${levelOpts}</select></label>
        <button type="button" data-a="compare"><i class="fa-solid fa-scale-balanced"></i> ${t("Top.Compare")}</button>
        ${this.actor ? `<button type="button" data-a="familiar" data-tooltip="${esc(t("Fam.OpenHint"))}"><i class="fa-solid fa-feather"></i> ${t("Fam.Short")}</button>` : ""}
      </div>`;
  }

  mainHtml(plan) {
    if (this.ui.picker?.kind === "spell") return this.spellPickerHtml(plan);
    if (this.ui.picker?.kind === "choice") return this.choicePickerHtml(plan);
    if (this.ui.picker) return this.featPickerHtml(plan);
    const step = this.ui.step;
    if (step === "overview") return this.overviewHtml(plan);
    if (step === "ancestry") return this.ui.sub === "heritage" && plan.ancestry ? this.heritageHtml(plan) : this.ancestryHtml(plan);
    if (step === "background") return this.abcHtml(plan, "background");
    if (step === "class") return this.abcHtml(plan, "class");
    if (step === "deity") return this.abcHtml(plan, "deity");
    if (step === "attributes") return this.attributesHtml(plan);
    if (step === "skills") return this.skillsHtml(plan);
    if (step === "spells") return this.spellsHtml(plan);
    if (step.startsWith("level-")) return this.levelHtml(plan, Number(step.slice(6)));
    return "";
  }

  /* ---------------- shared list + detail ---------------- */

  rowHtml(e, { selected = false, prereq = null, check = false } = {}) {
    const pr = prereq ? `<span class="pr ${prereq.state}" data-tooltip="${esc(prereq.parts.map(p => `${p.ok === true ? "✔" : p.ok === false ? "✖" : "?"} ${p.text}`).join("<br>") || t("Feat.NoPrereq"))}">${prereq.state === "ok" ? "✔" : prereq.state === "no" ? "✖" : "?"}</span>` : "";
    const lv = e.type === "feat" || e.type === "heritage" ? (e.type === "feat" ? `<span class="lvl">${e.level}</span>` : "") : "";
    // A checkbox to tick a spell in or out without opening it (the row itself still shows the details).
    const box = check ? `<span class="chk ${selected ? "on" : ""}" data-a="check" data-uuid="${e.uuid}" data-tooltip="${esc(t(selected ? "Spells.Untick" : "Spells.Tick"))}"><i class="fa-${selected ? "solid fa-square-check" : "regular fa-square"}"></i></span>` : "";
    return `<button type="button" class="rpb-row ${check ? "has-chk" : ""} ${selected ? "sel" : ""} ${this.ui.detail === e.uuid ? "peek" : ""} ${prereq?.state === "no" ? "unmet" : ""}" data-a="peek" data-uuid="${e.uuid}">
      ${box}${lv}<img src="${esc(e.img)}" alt="" loading="lazy"><span class="nm">${nameHtml(e.name, e.original)}</span>
      ${e.action ? `<span class="act">${glyph(e.action)}</span>` : ""}
      ${alignmentHtml(e)}${divineHtml(e)}
      ${e.rarity !== "common" ? `<span class="rar ${e.rarity}">${esc(rarityLabel(e.rarity))}</span>` : ""}
      ${e.remaster === false ? `<span class="legacy" data-tooltip="${esc(t("List.LegacyHint"))}">L</span>` : ""}
      ${pr}</button>`;
  }

  /** Ancestry / background: which attributes it boosts (fixed or a two-way choice — not the free boost) and its flaws. */
  boostInfo(e) {
    const slots = Object.values(e.boosts ?? {}).map(b => b?.value ?? []).filter(v => Array.isArray(v));
    const boosts = new Set(slots.filter(v => v.length > 0 && v.length < 6).flat());
    const flaws = new Set(Object.values(e.flaws ?? {}).flatMap(b => b?.value ?? []));
    return { boosts, flaws };
  }

  attrFilterHtml(flaws = true) {
    const chips = ATTRS.map(a => `<label class="chip ${this.ui.attrBoost.has(a) ? "on" : ""}"><input type="checkbox" data-a="f-boost" data-attr="${a}" ${this.ui.attrBoost.has(a) ? "checked" : ""}> +${esc(attrLabel(a))}</label>`).join("");
    const flaw = ["any", "none", "has"].map(k => `<option value="${k}" ${this.ui.flaw === k ? "selected" : ""}>${t(`List.Flaw.${k}`)}</option>`).join("");
    return `<div class="opts attrs"><span class="lbl" data-tooltip="${esc(t("List.BoostHint"))}">${t("List.Boost")}</span>${chips}
      ${flaws ? `<select data-a="f-flaw">${flaw}</select>` : ""}</div>`;
  }

  /** Lists by book: "general" with chips for its kinds, and each adventure on its own. Kept on this computer. */
  get books() {
    return bookFilter(setting("books", null));
  }

  get bookEntries() {
    const pk = this.ui.picker, s = this.ui.step;
    if (pk) return pk.kind ? [] : featsForSlot(this.idx, this.plan, pk, { tab: this.ui.tab });
    if (s === "ancestry" && this.ui.sub === "heritage") return this.heritagesFor(this.plan);
    return this.idx?.[s] ?? [];
  }

  get traitSel() {
    const tr = this.ui.trait, pk = this.ui.picker;
    return tr && pk && tr.id === pk.id ? tr.v : "";
  }

  traitFilterHtml(on) {
    if (!on || !this.ui.picker || this.ui.picker.kind) return "";
    const n = new Map();
    for (const e of featsForSlot(this.idx, this.plan, this.ui.picker, { tab: this.ui.tab })) for (const tr of e.traits) n.set(tr, (n.get(tr) ?? 0) + 1);
    const list = [...n].map(([k, c]) => [k, traitLabel(k), c]).sort((a, b) => a[1].localeCompare(b[1], game.i18n.lang));
    return `<select data-a="f-trait"><option value="">${t("List.AllTraits")}</option>${list.map(([k, l, c]) => `<option value="${esc(k)}" ${this.traitSel === k ? "selected" : ""}>${esc(l)} (${c})</option>`).join("")}</select>`;
  }

  bookFilterHtml() {
    const f = this.books, lines = apLines(this.bookEntries), n = lines.filter(([l]) => f.aps.includes(l)).length;
    const chip = (a, k, on, label, off = false) => `<label class="chip ${on && !off ? "on" : ""}"><input type="checkbox" data-a="${a}" data-k="${esc(k)}" ${on ? "checked" : ""} ${off ? "disabled" : ""}> ${label}</label>`;
    const kinds = BOOK_KINDS.map(k => chip("f-book", k, !f.off.includes(k), t(`List.Book.${k}`), !f.general)).join("");
    const ap = lines.length ? `<button type="button" class="chip ${n ? "on" : ""}" data-a="f-apopen">${t("List.Ap.Toggle", { on: n, n: lines.length })} <i class="fa-solid fa-chevron-${this.ui.apOpen ? "up" : "down"}"></i></button>` : "";
    const panel = lines.length && this.ui.apOpen ? `<div class="opts aps"><button type="button" class="chip all" data-a="f-apall" data-v="1">${t("List.Ap.AllOn")}</button><button type="button" class="chip all" data-a="f-apall">${t("List.Ap.AllOff")}</button>
      ${lines.map(([l, c]) => chip("f-apl", l, f.aps.includes(l), `${esc(l)} <small>${c}</small>`)).join("")}</div>` : "";
    return `<div class="opts books"><span class="lbl" data-tooltip="${esc(t("List.BooksHint"))}">${t("List.Books")}</span>${chip("f-general", "", f.general, t("List.General"))}${kinds}${ap}</div>${panel}`;
  }

  filterBarHtml({ tabs = null, prereq = false, attrs = false, books = false } = {}) {
    const hideLegacy = setting("hideLegacy", false);
    const rar = RARITY.map(r => `<label class="chip ${this.ui.rarity.has(r) ? "on" : ""}"><input type="checkbox" data-a="f-rarity" data-r="${r}" ${this.ui.rarity.has(r) ? "checked" : ""}> ${esc(rarityLabel(r))}</label>`).join("");
    // (the list's search box is the one in the top bar)
    return `<div class="rpb-filter">
      ${tabs ? `<div class="tabs">${tabs.map(([k, l]) => `<button type="button" class="${this.ui.tab === k ? "on" : ""}" data-a="tab" data-tab="${k}">${esc(l)}</button>`).join("")}</div>` : ""}
      <div class="opts">
        ${prereq ? `<label><input type="checkbox" data-a="f-met" ${this.ui.onlyMet ? "checked" : ""}> ${t("List.OnlyMet")}</label>
          <span class="legend" data-tooltip="${esc(t("List.LegendHint"))}"><b class="ok">✔</b> ${t("List.LegendOk")} <b class="no">✖</b> ${t("List.LegendNo")} <b class="unk">?</b> ${t("List.LegendUnknown")}</span>` : ""}
        <label class="rpb-check ${hideLegacy ? "locked" : ""}" ${hideLegacy ? `data-tooltip="${esc(t("List.LegacyDisabled"))}"` : ""}><input type="checkbox" data-a="f-legacy" ${this.ui.legacy && !hideLegacy ? "checked" : ""} ${hideLegacy ? "disabled" : ""}><span>${t("List.Legacy")}</span></label>
        ${rar}${this.traitFilterHtml(prereq)}
      </div>${attrs ? this.attrFilterHtml(this.ui.step !== "background") : ""}${books ? `<div class="rpb-books">${this.bookFilterHtml()}</div>` : ""}</div>`;
  }

  filtered(list, { books = this.ui.picker?.kind === "choice" ? null : this.books } = {}) {
    const q = norm(this.ui.search);
    const attrs = this.ui.attrBoost.size || this.ui.flaw !== "any";
    return list.filter(e => (!q || e.search.includes(q)) && ((this.ui.legacy && !setting("hideLegacy", false)) || e.remaster !== false) && this.ui.rarity.has(e.rarity) && rarityAllowed(e.rarity) && variantAllowed(e)
      && (!attrs || !["ancestry", "background"].includes(e.type) || this.attrOk(e)) && (!books || !BOOKED.has(e.type) || bookShown(e, books)) && (!this.traitSel || !e.traits || e.traits.includes(this.traitSel)));
  }

  attrOk(e) {
    const { boosts, flaws } = this.boostInfo(e);
    if ([...this.ui.attrBoost].some(a => !boosts.has(a))) return false;
    if (e.type === "background") return true;   // no flaws there, and no flaw box on that page
    if (this.ui.flaw === "none" && flaws.size) return false;
    if (this.ui.flaw === "has" && !flaws.size) return false;
    return true;
  }

  pickHtml(title, listHtml, { tabs = null, prereq = false, back = null, hint = "", attrs = false, books = false } = {}) {
    const keys = `<div class="rpb-keys">${kbd(["↑", "↓"], t("Keys.Move"))}${kbd(["Enter"], t("Keys.Choose"))}${kbd(["/"], t("Keys.Find"))}${back ? kbd(["Esc"], t("Keys.Back")) : ""}</div>`;
    return `<div class="rpb-pick">
      <div class="rpb-pick-left">
        <div class="rpb-pick-title">${back ? `<button type="button" class="back" data-a="${back}"><i class="fa-solid fa-arrow-left"></i></button>` : ""}<h3>${title}</h3></div>
        ${hint ? `<p class="rpb-hint">${hint}</p>` : ""}
        ${this.filterBarHtml({ tabs, prereq, attrs, books })}
        <div class="rpb-list">${listHtml}</div>${keys}
      </div>
      <div class="rpb-detail">${this.ui.detail ? `<div class="rpb-detail-body" data-uuid="${this.ui.detail}"><p class="rpb-dim"><i class="fa-solid fa-spinner fa-spin"></i></p></div>` : `<p class="rpb-dim">${t("List.PickHint")}</p>`}</div>
    </div>`;
  }

  listRows(entries, { selectedUuid = null, prereqCtx = null, grouped = false } = {}) {
    const all = this.filtered(entries);
    let rows = all.map(e => ({ e, pr: prereqCtx ? prereqState(e, prereqCtx, this.idx) : null, g: grouped ? bookGroup(e) : null }));
    if (prereqCtx && this.ui.onlyMet) rows = rows.filter(r => r.pr.state !== "no");
    if (prereqCtx) rows.sort((a, b) => (a.pr.state === "no") - (b.pr.state === "no"));
    if (grouped) rows.sort((a, b) => a.g.rank - b.g.rank || a.g.group.localeCompare(b.g.group, "en") || a.e.name.localeCompare(b.e.name, game.i18n.lang));
    const total = rows.length;
    rows = rows.slice(0, this.ui.limit);
    let last = null;
    const html = rows.map(({ e, pr, g }) => {
      const head = g && g.group !== last ? `<div class="rpb-group">${esc(g.group || t("List.CoreDeities"))}</div>` : "";
      if (g) last = g.group;
      return head + this.rowHtml(e, { selected: e.uuid === selectedUuid, prereq: pr });
    }).join("");
    const more = total > rows.length ? `<button type="button" class="rpb-more" data-a="more">${t("List.More", { n: total - rows.length })}</button>` : "";
    const hid = this.filtered(entries, { books: null }).length - all.length;
    return (html || `<p class="rpb-dim">${t("List.Empty")}</p>`) + more + `<div class="rpb-count">${t("List.Count", { n: total })}${hid ? ` · ${t("List.BooksHidden", { n: hid })}` : ""}</div>`;
  }

  async setBooks(f) {
    await game.settings.set(MID, "books", bookFilter(f));
    this.refreshBooks();
    this.refreshList();
  }

  refreshBooks() {
    const el = this.element?.querySelector(".rpb-books");
    if (el) el.innerHTML = this.bookFilterHtml();
  }

  /** Re-draw only the list (typing in the search box keeps its focus). */
  refreshList() {
    const el = this.element?.querySelector(".rpb-list");
    if (!el) return this.render();
    el.innerHTML = this.currentListHtml();
  }

  currentListHtml() {
    const plan = this.plan;
    if (this.ui.picker?.kind === "spell") {
      if (!this.idx.spell) { loadSpells().then(() => this.refreshList()); return `<p class="rpb-dim"><i class="fa-solid fa-spinner fa-spin"></i> ${t("Spells.Loading")}</p>`; }
      if (this.ui.picker.grant) return this.grantListHtml(plan);
      const lv = this.ui.picker.level;
      const c = plan.spells?.casting;
      const max = maxSpellRank(lv);
      const cantrip = this.ui.tab === "cantrip";
      const list = this.idx.spell.filter(sp => sp.cantrip === cantrip && (cantrip || sp.level <= max)
        && (this.ui.allTraditions || !c?.tradition || sp.traditions.includes(c.tradition)))
        .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, game.i18n.lang));
      const chosen = new Set(spellsAt(plan, lv).map(r => r.uuid));
      const other = plannedUuids(plan);
      const all = this.filtered(list);
      const rows = all.slice(0, this.ui.limit).map(e => this.rowHtml({ ...e, type: "feat", level: e.cantrip ? "C" : e.level }, { selected: chosen.has(e.uuid), check: this.editable }).replace('class="rpb-row', `class="rpb-row ${other.has(e.uuid) && !chosen.has(e.uuid) ? "elsewhere" : ""}`)).join("");
      const more = all.length > this.ui.limit ? `<button type="button" class="rpb-more" data-a="more">${t("List.More", { n: all.length - this.ui.limit })}</button>` : "";
      return (rows || `<p class="rpb-dim">${t("List.Empty")}</p>`) + more + `<div class="rpb-count">${t("List.Count", { n: all.length })}</div>`;
    }
    if (this.ui.picker?.kind === "choice") {
      const q = this.ui.picker.q;
      const cur = q.options.find(o => o.value === String(this.currentChoice(q) ?? ""));
      return this.listRows(this.choiceEntries(q), { selectedUuid: cur?.uuid ?? null });
    }
    if (this.ui.picker) {
      const slot = this.ui.picker;
      const entries = featsForSlot(this.idx, plan, slot, { tab: this.ui.tab }).sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, game.i18n.lang));
      return this.listRows(entries, { selectedUuid: plan.feats[slot.id]?.uuid, prereqCtx: context(plan, slot.level, this.idx) });
    }
    const step = this.ui.step;
    if (step === "ancestry" && this.ui.sub === "heritage") return this.listRows(this.heritagesFor(plan), { selectedUuid: plan.heritage?.uuid });
    if (step === "ancestry") return this.listRows(this.idx.ancestry, { selectedUuid: plan.ancestry?.uuid, grouped: true });
    if (step === "background") return this.listRows(this.idx.background, { selectedUuid: plan.background?.uuid, grouped: true });
    if (step === "class" && this.ui.sub === "class2" && dualActive()) return this.listRows(this.idx.class.filter(c => c.uuid !== plan.class?.uuid), { selectedUuid: plan.class2?.uuid });
    if (step === "class") return this.listRows(this.idx.class, { selectedUuid: plan.class?.uuid, grouped: true });
    if (step === "deity") return this.listRows(this.idx.deity ?? [], { selectedUuid: plan.deity?.uuid, grouped: true });
    return "";
  }

  /* ---------------- ancestry / heritage / background / class ---------------- */

  /** A sheet plan's note: this is what the sheet has now, and a change goes on it with "apply". */
  sheetNote(plan) {
    return `<p class="rpb-hint">${t(this.mayRemake(plan) ? "Edit.Hint" : "Edit.GmOnly")}</p>`;
  }

  ancestryHtml(plan) {
    const sub = `<div class="rpb-subtabs"><button type="button" class="on">${t("Step.AncestryOnly")}</button>
      <button type="button" data-a="sub" data-sub="heritage" ${plan.ancestry ? "" : "disabled"}>${t("Step.Heritage")}${plan.heritage ? `: ${esc(plan.heritage.name)}` : ""}</button></div>`;
    return sub + this.pickHtml(t("Pick.Ancestry"), this.currentListHtml(), { attrs: true, books: true, hint: this.mayRemake(plan) ? "" : t("Edit.GmOnly") });
  }

  heritagesFor(plan) {
    const anc = entryOf(this.idx, plan.ancestry);
    return this.idx.heritage.filter(h => !h.ancestrySlug || h.ancestrySlug === anc?.slug)
      .sort((a, b) => (a.ancestrySlug ? 0 : 1) - (b.ancestrySlug ? 0 : 1) || a.name.localeCompare(b.name, game.i18n.lang));
  }

  heritageHtml(plan) {
    const sub = `<div class="rpb-subtabs"><button type="button" data-a="sub" data-sub="ancestry">${t("Step.AncestryOnly")}: ${esc(plan.ancestry?.name ?? "")}</button>
      <button type="button" class="on">${t("Step.Heritage")}</button></div>`;
    return sub + this.pickHtml(t("Pick.Heritage"), this.currentListHtml(), { books: true, hint: t("Pick.HeritageHint") });
  }

  abcHtml(plan, kind) {
    if (kind === "class" && dualActive()) return this.classStepHtml(plan);
    return this.pickHtml(t(`Pick.${{ class: "Class", background: "Background", deity: "Deity" }[kind]}`), this.currentListHtml(), { hint: kind === "deity" ? t("Pick.DeityHint") : this.mayRemake(plan) ? "" : t("Edit.GmOnly"), attrs: kind === "background", books: true });
  }

  /** Dual class (Dual Class Items on): the class step has a tab for each class. */
  classStepHtml(plan) {
    const second = this.ui.sub === "class2";
    const sub = `<div class="rpb-subtabs"><button type="button" class="${second ? "" : "on"}" data-a="sub" data-sub="class">${t("Step.Class1")}${plan.class ? `: ${esc(plan.class.name)}` : ""}</button>
      <button type="button" class="${second ? "on" : ""}" data-a="sub" data-sub="class2" ${plan.class ? "" : "disabled"}>${t("Step.Class2")}${plan.class2 ? `: ${esc(plan.class2.name)}` : ""}</button></div>`;
    return sub + this.pickHtml(t(second ? "Pick.Class2" : "Pick.Class"), this.currentListHtml(), { books: true, hint: t(second ? "Dual.Hint" : "Dual.HintFirst") });
  }

  /* ---------------- attributes ---------------- */

  attributesHtml(plan) {
    const idx = this.idx;
    const anc = entryOf(idx, plan.ancestry);
    const bg = entryOf(idx, plan.background);
    const cls = entryOf(idx, plan.class);
    const locked1 = !this.mayRemake(plan);
    const cell = (row, a, { on = false, fixed = false, flaw = false, allowed = true } = {}) =>
      `<td><button type="button" class="b ${on ? "on" : ""} ${fixed ? "fixed" : ""} ${flaw ? "flaw" : ""}" ${(!allowed || fixed || flaw || !this.editable) ? "disabled" : ""}
        data-a="boost" data-row="${row}" data-attr="${a}">${flaw ? "−" : on || fixed ? "+" : ""}</button></td>`;
    const rows = [];
    // ancestry
    if (anc) {
      if (plan.boosts.ancestry.alt) {
        rows.push(`<tr><th>${esc(anc.name)} <small>${t("Attr.AltPicks")}</small></th>${ATTRS.map(a => cell("anc-alt", a, { on: plan.boosts.ancestry.altPicks.includes(a), allowed: !locked1 })).join("")}</tr>`);
      } else {
        const slots = ancestryBoostSlots(anc);
        const fixed = slots.filter(s => s.options.length === 1).map(s => s.options[0]);
        const flaws = ancestryFlaws(anc);
        if (fixed.length || flaws.length) rows.push(`<tr class="sub"><th>${esc(anc.name)} <small>${t("Attr.Fixed")}</small></th>${ATTRS.map(a => cell("x", a, { fixed: fixed.includes(a), flaw: flaws.includes(a) })).join("")}</tr>`);
        for (const s of slots.filter(x => x.options.length > 1)) {
          const pick = plan.boosts.ancestry.slots[s.key];
          const taken = new Set([...fixed, ...Object.entries(plan.boosts.ancestry.slots).filter(([k]) => k !== s.key).map(([, v]) => v)]);
          rows.push(`<tr><th>${esc(anc.name)} <small>${t("Attr.Free")}</small></th>${ATTRS.map(a => cell(`anc-${s.key}`, a, { on: pick === a, allowed: !locked1 && s.options.includes(a) && !taken.has(a) })).join("")}</tr>`);
        }
      }
      if (!locked1) rows.push(`<tr class="opt"><th colspan="7"><label><input type="checkbox" data-a="anc-alt" ${plan.boosts.ancestry.alt ? "checked" : ""}> ${t("Attr.AltToggle")}</label></th></tr>`);
    }
    if (bg) {
      for (const s of backgroundBoostSlots(bg)) {
        const pick = plan.boosts.background[s.key];
        const other = Object.entries(plan.boosts.background).filter(([k]) => k !== s.key).map(([, v]) => v);
        rows.push(`<tr><th>${esc(bg.name)} <small>${s.options.length === 6 ? t("Attr.Free") : t("Attr.OneOf")}</small></th>${ATTRS.map(a => cell(`bg-${s.key}`, a, { on: pick === a, allowed: !locked1 && s.options.includes(a) && !other.includes(a) })).join("")}</tr>`);
      }
    }
    if (cls) {
      const key = keyAttribute(plan, cls);
      const opts1 = keyOptions(plan, cls);
      rows.push(`<tr><th>${esc(cls.name)} <small>${t("Attr.Key")}</small></th>${ATTRS.map(a => cell("class", a, { on: key === a, fixed: opts1.length === 1 && key === a, allowed: !locked1 && opts1.includes(a) })).join("")}</tr>`);
    }
    // Dual class: the second class's key attribute boost (and its class DC).
    const cls2 = secondClass(plan, idx);
    if (cls2) {
      const key2 = keyAttribute2(plan, cls2);
      const opts = keyOptions(plan, cls2);
      rows.push(`<tr><th>${esc(cls2.name)} <small data-tooltip="${esc(t("Attr.Key2Hint"))}">${t("Attr.Key")}</small></th>${ATTRS.map(a => cell("class2", a, { on: key2 === a, fixed: opts.length === 1 && key2 === a, allowed: !locked1 && opts.includes(a) })).join("")}</tr>`);
    }
    const gab = gradualBoosts();
    for (const lv of BOOST_LEVELS) {
      if (gab && lv > 1) {
        // Gradual: one boost a level, picked on each level's page; here, which level took what.
        const list = boostList(plan, lv);
        const at = a => { const i = list.indexOf(a); return i >= 0 ? lv - 3 + i : null; };
        rows.push(`<tr class="gab ${lv - 3 > this.ui.previewLevel ? "future" : ""}"><th>Lv ${lv - 3}–${lv} <small>${t("Attr.Gradual", { n: list.filter(a => ATTRS.includes(a)).length })}</small></th>${ATTRS.map(a => {
          const l = at(a);
          return `<td><button type="button" class="b ${l ? "on" : ""}" data-a="step" data-step="level-${l ?? lv - 3}" data-tooltip="${esc(t("Attr.GradualCell", { level: l ?? lv - 3 }))}">${l ? `<small>${l}</small>` : ""}</button></td>`;
        }).join("")}</tr>`);
        continue;
      }
      const picks = boostList(plan, lv).filter(a => ATTRS.includes(a));
      rows.push(`<tr class="${lv > this.ui.previewLevel ? "future" : ""}"><th>Lv ${lv} <small>${t("Attr.FourFree", { n: picks.length })}</small></th>${ATTRS.map(a => cell(`lv-${lv}`, a, { on: picks.includes(a), allowed: picks.includes(a) || picks.length < 4 })).join("")}</tr>`);
    }
    const res = attributes(plan, this.ui.previewLevel, idx);
    const head = ATTRS.map(a => `<th class="a">${esc(attrLabel(a))}</th>`).join("");
    const total = ATTRS.map(a => `<td class="total ${res.key === a ? "key" : ""}">${signed(res.mods[a])}${res.partial[a] ? `<sup data-tooltip="${esc(t("Attr.Partial"))}">½</sup>` : ""}</td>`).join("");
    return `<div class="rpb-pane">
      <h3>${t("Attr.Title")}</h3>
      ${plan.base === "sheet" ? this.sheetNote(plan) : `<p class="rpb-hint">${t(gab ? "Attr.HintGradual" : "Attr.Hint")}</p>`}
      <table class="rpb-boosts"><thead><tr><th></th>${head}</tr></thead><tbody>${rows.join("")}</tbody>
        <tfoot><tr><th>${t("Attr.Result", { level: this.ui.previewLevel })}</th>${total}</tr></tfoot></table>
    </div>`;
  }

  /* ---------------- skills ---------------- */

  skillsHtml(plan) {
    const idx = this.idx;
    const sheet = plan.base === "sheet";
    const one = levelOneSkills(plan, idx);
    const chosen = new Set(plan.skills.trained ?? []);
    const left = one.free - [...chosen].filter(s => !one.auto.has(s)).length;
    // a sheet plan is audited against the character as it is now (right after a level-up too)
    const live = sheet && this.actor ? refreshSheetPlan(plan, this.actor) : plan;
    const audit = skillAudit(live, idx, sheet ? this.actor : null, sheet ? { ranks: live.sheet?.ranks } : {});
    const ranks = skillRanks(live, this.ui.previewLevel, idx);
    const canExtra = sheet && !!this.actor && this.editable;
    const cap = sheet ? maxRankAt(live.sheet?.level ?? 1) : 0;
    const later = !sheet || this.ui.previewLevel > (live.sheet?.level ?? 1);
    const rows = skillSlugs().map(s => {
      const auto = one.auto.has(s);
      const on = auto || chosen.has(s);
      const canToggle = !sheet && !auto && this.editable && (on || left > 0);
      const a = audit.rows[s];
      const trained = sheet ? a.rank >= 1 : on;
      const now = sheet ? Number(live.sheet?.ranks?.[s] ?? 0) : 0;
      const step = (d, ok) => `<button type="button" data-a="rank" data-skill="${s}" data-to="${now + d}" ${ok && this.editable ? "" : "disabled"} aria-label="${esc(`${skillLabel(s)} ${rankLabel(Math.max(0, Math.min(4, now + d)))}`)}"><i class="fa-solid fa-${d > 0 ? "plus" : "minus"}"></i></button>`;
      const src = a.unknown ? `<span class="q" data-tooltip="${esc(t("Audit.Unknown"))}">?</span>`
        : trained && a.sources.length ? `<span data-tooltip="${esc(a.sources.join("<br>"))}">${esc(a.sources[0])}</span>` : "";
      const badge = a.outside ? `<span class="rpb-xbadge" data-tooltip="${esc(a.records.map(r => [extraLine(r), r.note].filter(Boolean).join(" · ")).join("<br>"))}">${t("Extra.Badge")}</span>` : "";
      const fix = canExtra && a.fix ? `<button type="button" class="rpb-xbtn" data-a="extra-row" data-skill="${s}" data-from="${a.fix.from}" data-to="${a.fix.to}" data-tooltip="${esc(t("Extra.BtnHint"))}">${t("Extra.Btn")}</button>` : "";
      return `<tr class="${trained ? "trained" : ""} ${a.unknown || a.over ? "warn" : ""}">
        <td class="nm">${esc(skillLabel(s))}</td>
        ${sheet ? `<td class="rkset r${now} ${s in (live.skills.ranks ?? {}) ? "chg" : ""}">${step(-1, now > (auto ? 1 : 0))}<span>${esc(rankLabel(now))}</span>${step(1, now < cap)}</td>` : `<td><button type="button" class="t ${on ? "on" : ""} ${auto ? "auto" : ""}" data-a="skill" data-skill="${s}" ${canToggle ? "" : "disabled"}
              data-tooltip="${esc(auto ? t("Skills.Auto") : "")}">${on ? "✔" : ""}</button></td>`}
        <td class="src">${src}${badge}</td>
        ${later ? `<td class="rk r${ranks[s]}">${esc(rankLabel(ranks[s]))}</td>` : ""}
        <td class="fx">${fix}</td></tr>`;
    }).join("");
    const lores = one.lores.length ? `<p class="rpb-hint"><b>${t("Skills.Lores")}</b> ${one.lores.map(esc).join(", ")}</p>` : "";
    return `<div class="rpb-pane">
      <h3>${t(sheet ? "Skills.TitleSheet" : "Skills.Title")}</h3>
      ${sheet ? `<p class="rpb-hint">${t("Edit.SkillHint")}</p>` : `<p class="rpb-hint">${t("Skills.Hint", { n: one.free, left: Math.max(0, left) })}</p>`}
      ${this.auditHtml(audit, { sheet })}
      ${lores}
      <table class="rpb-skills"><thead><tr><th></th><th>${t(sheet ? "Edit.RankNow" : "Skills.Lv1")}</th><th>${t("Audit.Source")}</th>${later ? `<th>${t("Skills.At", { level: this.ui.previewLevel })}</th>` : ""}<th></th></tr></thead><tbody>${rows}</tbody></table>
      ${sheet && this.actor ? this.extrasHtml(canExtra) : ""}
    </div>`;
  }

  /** "Lv L 기준": trainings and skill increases the class and level give, against the sheet (or the picks). */
  auditHtml(a, { sheet = false } = {}) {
    const tag = d => d < 0 ? `<em class="lack">${t("Audit.Lack", { n: -d })}</em>` : d > 0 ? `<em class="over">${t("Audit.Over", { n: d })}</em>` : `<em class="ok">${t("Audit.Ok")}</em>`;
    const cnt = (label, c) => `<span class="cnt ${c.diff < 0 ? "lack" : c.diff > 0 ? "over" : "ok"}">${label} <b>${c.have}/${c.need}</b> ${tag(c.diff)}</span>`;
    const name = s => esc(skillLabel(s));
    const warns = [];
    if (a.lacking.length) warns.push(t("Audit.Lacking", { list: a.lacking.map(name).join(", ") }));
    if (a.over.length) warns.push(t("Audit.Cap", { level: a.level, list: a.over.map(o => t("Audit.CapItem", { skill: name(o.skill), rank: esc(rankLabel(o.rank)), max: esc(rankLabel(o.cap)) })).join(", ") }));
    if (sheet && a.unknown.length) warns.push(t("Audit.UnknownList", { list: a.unknown.map(name).join(", ") }));
    const open = sheet && a.open.length ? `<div class="open">${t("Audit.Open", { list: a.open.map(o => `${esc(o.label)} ${o.n}`).join(" · ") })}</div>` : "";
    return `<div class="rpb-audit">
      <div class="head"><b>${t("Audit.At", { level: a.level })}</b>${cnt(t("Audit.Train"), a.train)}${a.inc.need || a.inc.have ? cnt(t("Audit.Inc"), a.inc) : ""}</div>
      ${a.sources.length ? `<div class="from">${t("Audit.From")} ${a.sources.map(x => `${esc(x.label)} <b>${x.n}</b>`).join(" · ")}</div>` : ""}
      ${open}
      ${warns.length ? `<ul class="warn">${warns.map(w => `<li><i class="fa-solid fa-triangle-exclamation"></i> ${w}</li>`).join("")}</ul>` : ""}
    </div>`;
  }

  /** Ranks recorded as gained outside the build (scenario rewards, RP …). */
  extrasHtml(canEdit) {
    const list = extraSkillsOf(this.actor);
    const items = list.map(r => `<li>${esc([extraLine(r), t("Extra.Badge"), r.note].filter(Boolean).join(" · "))}
      ${canEdit ? `<button type="button" class="x" data-a="extra-del" data-id="${esc(r.id)}" aria-label="${esc(t("Extra.Del"))}" data-tooltip="${esc(t("Extra.Del"))}"><i class="fa-solid fa-xmark"></i></button>` : ""}</li>`).join("");
    return `<div class="rpb-extras">
      ${items ? `<h4>${t("Extra.Title")}</h4><ul>${items}</ul>` : ""}
      ${canEdit ? `<button type="button" data-a="extra-add"><i class="fa-solid fa-plus"></i> ${t("Extra.Add")}</button>` : ""}
    </div>`;
  }

  /** Record a rank gained outside the build (from a row: that skill, prefilled). */
  async recordExtra(prefill = {}) {
    if (!this.actor || !this.editable) return;
    const res = await extraDialog(prefill);
    if (!res) return;
    try {
      await addExtraSkills(this.actor, [res]);
    } catch (err) {
      console.warn(`${MID} | extra skills`, err);
      return ui.notifications.error(err.message ?? String(err));
    }
    this.render();
  }

  /* ---------------- a level ---------------- */

  levelHtml(plan, lv) {
    const idx = this.idx;
    const cls = entryOf(idx, plan.class);
    if (!cls) return `<div class="rpb-pane"><p class="rpb-dim">${t("Level.NeedClass")}</p></div>`;
    const cls2 = secondClass(plan, idx);
    const prog = planProgression(plan, idx);
    const past = plan.base === "sheet" && lv <= (plan.sheet?.level ?? 0);   // on the sheet already
    const lacks = past ? sheetLacks(plan, idx) : null;
    const parts = [];
    // the level's checklist (what is chosen, what is left) and each section's mark: done ✓, to do ○, info
    const todo = [];
    const head = (state, icon, text) => `<h4><span class="st ${state}"><i class="fa-solid ${state === "info" ? icon : "fa-check"}"></i></span><i class="fa-solid ${icon}"></i> ${text}</h4>`;
    // Class features gained here (dual class: the second class's too, marked with its name).
    const feats = [...(cls.items ?? []), ...(lv === 1 ? entryOf(idx, plan.ancestry)?.items ?? [] : [])].filter(i => i.level === lv);
    const feats2 = (cls2?.items ?? []).filter(i => i.level === lv);
    if (feats.length || feats2.length) {
      const btn = (f, tag = "") => `<button type="button" class="rpb-feature ${this.ui.detail === f.uuid ? "peek" : ""}" data-a="peek" data-uuid="${f.uuid}"><img src="${esc(f.img)}" alt=""><span class="fn" data-name-uuid="${f.uuid}">${nameHtml(idx.byUuid.get(f.uuid)?.name ?? f.name)}</span>${tag}</button>`;
      const tag2 = cls2 ? `<small class="rpb-dualtag">${esc(cls2.name)}</small>` : "";
      parts.push(`<section class="rpb-sec">${head("info", "fa-gift", t("Level.Features"))}<div class="rpb-features">${feats.map(f => btn(f)).join("")}${feats2.map(f => btn(f, tag2)).join("")}</div></section>`);
    }
    // Feat slots.
    const slots = slotsAt(prog, lv);
    if (slots.length) {
      const ctx = context(plan, lv, idx);
      for (const s of slots) todo.push([!!plan.feats[s.id], this.groupLabel(s.group, plan)]);
      const all = slots.every(s => plan.feats[s.id]);
      parts.push(`<section class="rpb-sec">${head(all ? "done" : "todo", "fa-star", t("Level.Feats"))}${slots.map(s => {
        const ref = plan.feats[s.id];
        const entry = ref ? (entryOf(idx, { ...ref, type: ref.type ?? "feat" }) ?? ref) : null;
        const pr = entry?.prereqs ? prereqState(entry, ctx, idx) : null;
        return `<div class="rpb-slot ${ref ? "filled" : ""}">
          <span class="grp"><i class="fa-solid ${GROUP_ICON[s.group]}"></i> ${esc(this.groupLabel(s.group, plan))}</span>
          ${ref ? `<button type="button" class="feat ${this.ui.detail === ref.uuid ? "peek" : ""}" data-a="peek" data-uuid="${ref.uuid}"><img src="${esc(ref.img)}" alt=""> <span class="fn">${nameHtml(entry?.name ?? ref.name, entry?.original)}</span>
              ${pr && pr.state !== "ok" ? `<span class="pr ${pr.state}" data-tooltip="${esc(pr.parts.map(p => `${p.ok === true ? "✔" : p.ok === false ? "✖" : "?"} ${p.text}`).join("<br>"))}">${pr.state === "no" ? "✖" : "?"}</span>` : ""}</button>`
            : `<span class="empty">${t("Level.Empty")}</span>`}
          ${this.editable ? `<button type="button" class="pick" data-a="slot" data-slot="${s.id}">${ref ? t("Level.Change") : t("Level.Choose")}</button>
            ${ref && (!past || edited(plan, s.id)) ? `<button type="button" class="clear" data-a="slot-clear" data-slot="${s.id}" data-tooltip="${esc(t(past ? "Edit.Drop" : "Level.Clear"))}"><i class="fa-solid fa-${past ? "rotate-left" : "xmark"}"></i></button>` : ""}` : ""}
        </div>`;
      }).join("")}</section>`);
    }
    // Skill increase.
    const toSkills = `<p class="rpb-hint">${t("Edit.SkillsThere")} <button type="button" class="rpb-golink" data-a="step" data-step="skills">${t("Step.Skills")} <i class="fa-solid fa-arrow-right"></i></button></p>`;
    if (past && lv > 1 && prog.skillIncrease.includes(lv) && !plan.skills.increases[lv] && !lacks.inc) {
      parts.push(`<section class="rpb-sec">${head("done", INC_ICON, t("Level.Increase"))}${toSkills}</section>`);
    } else if (lv > 1 && prog.skillIncrease.includes(lv)) {
      const before = skillRanks(plan, lv - 1, idx);
      const cap = maxRankAt(lv);
      const cur = plan.skills.increases[lv] ?? "";
      const grid = skillSlugs().map(s => {
        const r = before[s];
        const ok = r < cap && this.editable;
        const selected = cur === s;
        const next = Math.min(r + 1, cap);
        const label = `${skillLabel(s)}: ${rankLabel(r)}${r < cap ? ` → ${rankLabel(next)}` : ""}`;
        return `<button type="button" class="${selected ? "on" : ""}" data-a="increase-pick" data-level="${lv}" data-skill="${s}" ${this.editable && (ok || selected) ? "" : "disabled"}
          aria-pressed="${selected}" aria-label="${esc(label)}" data-tooltip="${esc(label)}" data-rutz-tip-delay="1000">
          <b>${esc(skillLabel(s))}</b><span class="rpb-rank-lights" aria-hidden="true"><span class="rpb-rank-light r${r}"></span>${r < cap ? `<span class="rpb-rank-arrow">→</span><span class="rpb-rank-light r${next} ${selected ? "" : "preview"}"></span>` : ""}</span></button>`;
      }).join("");
      todo.push([!!cur, t("Level.Increase")]);
      parts.push(`<section class="rpb-sec rpb-increase">${head(cur ? "done" : "todo", INC_ICON, t("Level.Increase"))}
        <div class="rpb-skillgrid">${grid}</div>
        <p class="rpb-hint">${t("Level.IncreaseHint", { rank: rankLabel(cap) })}</p></section>`);
    }
    // Extra trained skill from a raised Intelligence.
    if (intBonusLevels(plan, idx).includes(lv) && !(past && !plan.skills.extra?.[lv] && !lacks.train)) {
      const ranks = skillRanks(plan, lv, idx);
      const cur = plan.skills.extra?.[lv] ?? "";
      const grid = skillSlugs().filter(s => ranks[s] === 0 || s === cur).map(s => `<button type="button" class="${cur === s ? "on" : ""}" data-a="extra-pick" data-level="${lv}" data-skill="${s}" ${this.editable ? "" : "disabled"}><b>${esc(skillLabel(s))}</b></button>`).join("");
      todo.push([!!cur, t("Level.IntShort")]);
      parts.push(`<section class="rpb-sec">${head(cur ? "done" : "todo", "fa-brain", t("Level.IntSkill"))}
        <div class="rpb-skillgrid">${grid}</div></section>`);
    }
    // Boosts.
    if (prog.boosts.includes(lv) && gradualBoosts() && boostGroupAt(lv) > 1) {
      // Gradual Ability Boosts: this level's one boost; no attribute twice in the same group of four levels.
      const g = boostGroupAt(lv);
      const k = boostIndexAt(lv);
      const list = boostList(plan, g);
      const mine = ATTRS.includes(list[k]) ? list[k] : null;
      const elsewhere = a => { const i = list.indexOf(a); return i >= 0 && i !== k ? g - 3 + i : null; };
      const before = attributes(plan, lv - 1, idx).mods;
      const after = attributes(plan, lv, idx);
      todo.push([!!mine, t("List.Boost")]);
      parts.push(`<section class="rpb-sec rpb-boost-sec">${head(mine ? "done" : "todo", BOOST_ICON, t("Level.BoostGradual", { n: mine ? 1 : 0 }))}<div class="rpb-boostrow">${ATTRS.map(a => {
        const other = elsewhere(a);
        const tip = other ? t("Level.BoostTakenAt", { level: other }) : `${attrLabel(a)} ${signed(before[a])} → ${signed(after.mods[a])}${after.partial[a] ? " (½)" : ""}`;
        return `<button type="button" class="${mine === a ? "on" : ""} ${other ? "taken" : ""}" data-a="boost" data-row="gab-${lv}" data-attr="${a}" ${!this.editable || other ? "disabled" : ""}
          data-tooltip="${esc(tip)}">
          <span class="nm"><b>${esc(attrLabel(a))}</b><em>${other ? `<small>Lv ${other}</small>` : signed(after.mods[a])}</em></span>${this.boostPips(before[a], after.mods[a], !!after.partial[a], mine === a)}</button>`;
      }).join("")}</div>
        <p class="rpb-hint">${t("Level.BoostGradualHint", { from: g - 3, to: g })}</p></section>`);
    } else if (prog.boosts.includes(lv)) {
      const picks = boostList(plan, lv).filter(a => ATTRS.includes(a));
      const before = attributes(plan, lv - 1, idx).mods;
      const after = attributes(plan, lv, idx);
      todo.push([picks.length >= 4, picks.length >= 4 ? t("List.Boost") : t("Level.BoostsLeft", { n: 4 - picks.length })]);
      parts.push(`<section class="rpb-sec rpb-boost-sec">${head(picks.length >= 4 ? "done" : "todo", BOOST_ICON, t("Level.Boosts", { n: picks.length }))}<div class="rpb-boostrow">${ATTRS.map(a =>
        `<button type="button" class="${picks.includes(a) ? "on" : ""}" data-a="boost" data-row="lv-${lv}" data-attr="${a}" ${!this.editable || (!picks.includes(a) && picks.length >= 4) ? "disabled" : ""}
          data-tooltip="${esc(`${attrLabel(a)} ${signed(before[a])} → ${signed(after.mods[a])}${after.partial[a] ? " (½)" : ""}`)}">
          <span class="nm"><b>${esc(attrLabel(a))}</b><em>${signed(after.mods[a])}</em></span>${this.boostPips(before[a], after.mods[a], !!after.partial[a], picks.includes(a))}</button>`).join("")}</div>
        <p class="rpb-hint">${t("Level.BoostHint")}</p></section>`);
    }
    const caster = plan.spells?.casting?.tradition || this.casterSlug(plan);
    if (caster) parts.push(this.spellSectionHtml(plan, lv));
    if (!parts.length) parts.push(`<p class="rpb-dim">${t("Level.Nothing")}</p>`);
    // no spellcasting: innate spells (and focus spells) the level's feats grant still show, with their picks
    if (!caster) parts.push(`<div class="rpb-classspells" data-level="${lv}" data-head="1"></div>`);
    // Apply.
    let actions = "";
    if (this.actor && plan.base === "sheet" && this.actor.isOwner) {
      const cur = this.actor.level;
      if (lv === cur + 1 && (game.user.isGM || setting("allowLevelUp", true))) {
        actions = `<div class="rpb-actions"><button type="button" class="primary" data-a="apply" data-mode="next"><i class="fa-solid fa-angles-up"></i> ${t("Level.RaiseApply", { level: lv })}</button></div>`;
      }
    }
    const sub = past ? `<span class="sub">${t("Edit.OnSheet")}</span>`
      : plan.base === "sheet" && plan.sheet ? `<span class="sub">${t("Level.SubPlan", { level: plan.sheet.level })}</span>` : "";
    const sum = todo.length ? `<div class="rpb-lvsum">${todo.map(([ok, text]) => `<span class="${ok ? "ok" : "open"}"><i class="fa-${ok ? "solid fa-check" : "regular fa-circle"}"></i> ${esc(text)}</span>`).join("")}</div>` : "";
    return `<div class="rpb-level">
      <div class="rpb-level-main">
        <h3><span class="big">Lv ${lv}</span> ${sub}</h3>
        ${sum}
        ${parts.join("")}
        ${actions}
      </div>
      <div class="rpb-detail">${this.ui.detail ? `<div class="rpb-detail-body" data-uuid="${this.ui.detail}"></div>` : `<p class="rpb-dim">${t("Level.DetailHint")}</p>`}</div>
    </div>`;
  }

  /** The class (slug) the plan casts with, if its spells follow a known table. */
  casterSlug(plan) {
    const slug = casterClassOf(plan, this.idx)?.slug;
    return hasTable(slug) ? slug : null;
  }

  /** Planned spells of a level, cantrips and ranked spells apart. */
  splitSpells(plan, lv) {
    const list = spellsAt(plan, lv).map((r, i) => ({ r, i }));
    return { cantrips: list.filter(x => isCantripRef(x.r, this.idx)), spells: list.filter(x => !isCantripRef(x.r, this.idx)) };
  }

  spellChips(list, lv) {
    return list.map(({ r, i }) => `<span class="rpb-spellchip"><button type="button" class="nm" data-a="peek" data-uuid="${r.uuid}"><img src="${esc(r.img)}" alt="">${esc(r.name)}${!r.cantrip && r.level ? `<small>${r.level}</small>` : ""}</button>
      ${this.editable ? `<button type="button" class="x" data-a="spell-del" data-level="${lv}" data-i="${i}" aria-label="${esc(t("Level.Clear"))}"><i class="fa-solid fa-xmark"></i></button>` : ""}</span>`).join("");
  }

  /** Badges for a level's cantrips and ranked spells; per-level "any 2" spells may include cantrips (setting). */
  needBadges(need, cantrips, spells) {
    if (!need || need.mode === "list") return { c: "", s: "" };
    if (need.any && setting("levelCantrips", true)) {
      const extraC = Math.max(0, cantrips - need.cantrips);
      return { c: need.cantrips ? this.countBadge(Math.min(cantrips, need.cantrips), need.cantrips) : "", s: `${this.countBadge(spells + extraC, need.spells)}<small class="rpb-dim"> ${t("Spells.AnyInclCantrip")}</small>` };
    }
    return { c: this.countBadge(cantrips, need.cantrips), s: this.countBadge(spells, need.spells) };
  }

  /** "3 / 5" with a colour for done / short / over. */
  countBadge(have, need) {
    if (!need && !have) return "";
    const cls = have === need ? "ok" : have < need ? "short" : "over";
    return `<span class="rpb-need ${cls}">${have} / ${need}</span>`;
  }

  /** An attribute as a row of squares: filled up to the modifier, the new one lit, a half square for a partial boost. */
  boostPips(before, after, partial, on) {
    const n = Math.max(5, after + (partial ? 1 : 0), before);
    let html = "";
    for (let i = 1; i <= n; i++) {
      const cls = i <= Math.min(before, after) ? "f" : i <= after ? "new" : partial && i === after + 1 ? (on ? "half new" : "half") : "";
      html += `<i class="${cls}"></i>`;
    }
    const neg = after < 0 ? `<span class="neg">${after}</span>` : "";
    return `<span class="pips">${neg}${html}</span>`;
  }

  spellSectionHtml(plan, lv) {
    const slug = this.casterSlug(plan);
    const need = slug ? learnCount(slug, lv) : null;
    const { cantrips, spells } = this.splitSpells(plan, lv);
    const slots = slug ? tableSlotsAt(slug, lv) : null;
    const add = kind => this.editable ? `<button type="button" class="pick" data-a="spell-pick" data-level="${lv}" data-kind="${kind}"><i class="fa-solid fa-plus"></i> ${t(kind === "cantrip" ? "Spells.AddCantrip" : "Spells.AddSpell")}</button>` : "";
    const listMode = need?.mode === "list";
    return `<section class="rpb-spellsec"><h4><i class="fa-solid fa-wand-sparkles"></i> ${t("Spells.AtLevel", { rank: maxSpellRank(lv) })}</h4>
      ${need ? `<p class="rpb-learn"><b>${t("Spells.LearnHere")}</b> ${esc(learnText(need))}${need.note ? ` <i class="fa-solid fa-circle-info" data-tooltip="${esc(t(need.note))}"></i>` : ""}</p>` : ""}
      ${slots ? `<p class="rpb-slots"><b>${t("Spells.PerDay")}</b> ${esc(slotsText(slots))}${slots.extra ? ` <i class="fa-solid fa-circle-info" data-tooltip="${esc(t(slots.extra))}"></i>` : ""}</p>` : ""}
      ${listMode && !cantrips.length && !spells.length ? `<p class="rpb-hint">${t("Spells.ListHint")}</p>` : ""}
      <div class="rpb-spellrow"><span class="lab">${t("Spells.Cantrips")} ${this.needBadges(need, cantrips.length, spells.length).c}</span>
        <div class="rpb-spellchips">${this.spellChips(cantrips, lv) || `<span class="rpb-dim">—</span>`}</div>${add("cantrip")}</div>
      <div class="rpb-spellrow"><span class="lab">${t("Spells.RankedSpells")} ${this.needBadges(need, cantrips.length, spells.length).s}</span>
        <div class="rpb-spellchips">${this.spellChips(spells, lv) || `<span class="rpb-dim">—</span>`}</div>${add("spell")}</div>
      <div class="rpb-classspells" data-level="${lv}"></div></section>`;
  }

  spellsHtml(plan) {
    const c = plan.spells?.casting;
    const def = casterDefaults(plan, this.idx);
    const dis = this.editable ? "" : "disabled";
    const slug = this.casterSlug(plan);
    const trad = `<select data-a="cast-tradition" ${dis}><option value="">${t("Spells.NoCasting")}</option>${TRADITIONS.map(x => `<option value="${x}" ${c?.tradition === x ? "selected" : ""}>${esc(traditionLabel(x))}</option>`).join("")}</select>`;
    const mode = `<select data-a="cast-mode" ${dis}>${["prepared", "spontaneous"].map(x => `<option value="${x}" ${c?.mode === x ? "selected" : ""}>${esc(kindLabel(x))}</option>`).join("")}</select>`;
    const attr = `<select data-a="cast-attr" ${dis}>${ATTRS.map(a => `<option value="${a}" ${c?.attr === a ? "selected" : ""}>${esc(attrLabel(a))}</option>`).join("")}</select>`;
    const rows = [];
    for (let lv = 1; lv <= MAX_LEVEL; lv++) {
      const { cantrips, spells } = this.splitSpells(plan, lv);
      const need = slug ? learnCount(slug, lv) : null;
      const slots = slug ? tableSlotsAt(slug, lv) : null;
      const listMode = need?.mode === "list";
      const chip = list => list.map(({ r }) => `<span class="sp" data-a="peek" data-uuid="${r.uuid}">${esc(r.name)}</span>`).join("");
      rows.push(`<tr><th>Lv ${lv}<small>${t("Spells.MaxRank", { rank: maxSpellRank(lv) })}</small></th>
        <td class="slots">${slots ? `<small data-tooltip="${esc(slotsText(slots))}">${esc(slotsText(slots, true))}</small>` : ""}</td>
        <td class="need">${need ? `<small>${esc(learnText(need))}</small>` : ""}</td>
        <td><div class="cell">${this.needBadges(need, cantrips.length, spells.length).c}${chip(cantrips) || (need?.cantrips ? "" : `<span class="rpb-dim">—</span>`)}</div></td>
        <td><div class="cell">${this.needBadges(need, cantrips.length, spells.length).s}${chip(spells) || (need?.spells ? "" : `<span class="rpb-dim">—</span>`)}</div></td>
        <td>${c?.tradition && this.editable ? `<button type="button" data-a="step" data-step="level-${lv}" data-tooltip="${esc(t("Spells.GoLevel", { level: lv }))}"><i class="fa-solid fa-pen"></i></button>` : ""}</td></tr>`);
    }
    const learn = slug ? learnCount(slug, 1) : null;
    return `<div class="rpb-pane">
      <h3>${t("Spells.Title")} ${slug ? `<button type="button" class="rpb-setup" data-a="spell-setup"><i class="fa-solid fa-hat-wizard"></i> ${t("Setup.Button")}</button>` : ""}
        ${this.actor?.isOwner ? `<button type="button" class="rpb-setup" data-a="spell-resync" data-tooltip="${esc(t("Spells.ResyncHint"))}"><i class="fa-solid fa-rotate"></i> ${t("Spells.Resync")}</button>` : ""}</h3>
      <p class="rpb-hint">${t("Spells.Hint")}</p>
      <div class="rpb-casting"><label>${t("Spells.Tradition")} ${trad}</label><label>${t("Spells.Mode")} ${mode}</label><label>${t("Spells.Attr")} ${attr}</label>
        ${def && this.editable ? `<button type="button" data-a="cast-default"><i class="fa-solid fa-rotate"></i> ${t("Spells.Default", { what: def.tradition ? traditionLabel(def.tradition) : kindLabel(def.mode) })}</button>` : ""}</div>
      ${def && !def.tradition ? `<p class="rpb-hint">${t("Spells.SubclassHint")}</p>` : ""}
      ${plan.class ? homebrewBoxHtml(entryOf(this.idx, plan.class), { editable: this.editable, casting: c }) : ""}
      ${secondClass(plan, this.idx) ? homebrewBoxHtml(secondClass(plan, this.idx), { editable: this.editable, casting: c }) : ""}
      ${learn ? `<p class="rpb-learn big"><i class="fa-solid fa-book"></i> ${t(`Spells.Mode_${learn.mode}`)}</p>` : ""}
      <div class="rpb-classspells" data-level="${this.planLevel(plan)}" data-wide="1"></div>
      ${c?.tradition ? `<table class="rpb-spelltable"><thead><tr><th></th><th>${t("Spells.PerDay")}</th><th>${t("Spells.LearnHere")}</th><th>${t("Spells.Cantrips")}</th><th>${t("Spells.RankedSpells")}</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>` : `<p class="rpb-dim">${t("Spells.NoCastingHint")}</p>`}
    </div>`;
  }

  /** Spells the class gives by itself (focus spells, granted spells), from its features, subclass picks and planned feats. */
  async fillClassSpells() {
    const holders = this.element?.querySelectorAll(".rpb-classspells") ?? [];
    if (!holders.length || !this.plan) return;
    for (const el of holders) {
      const lv = Number(el.dataset.level) || 1;
      let found;
      try { found = await planSpells(this.plan, this.idx, lv); } catch (err) { console.warn(`${MID} | class spells`, err); continue; }
      if (!el.isConnected) continue;
      this.rememberGrants(found);
      el.innerHTML = this.classSpellsHtml(found, lv, el.dataset.wide === "1", { head: el.dataset.head === "1" });
    }
  }

  /** Grants seen in the last fill, by key (the spell picker and the option buttons read them). */
  rememberGrants(found) {
    this._grants ??= new Map();
    for (const g of [...(found.innate ?? []), ...(found.choices ?? []), ...(found.archetypes ?? []).flatMap(a => a.choices)]) this._grants.set(g.key, g);
  }

  classSpellsHtml(found, lv, wide = false, { head = false, live = true } = {}) {
    const chip = d => `<span class="rpb-spellchip fixed"><button type="button" class="nm" data-a="peek" data-uuid="${d.uuid}"><img src="${esc(d.img)}" alt="">${esc(d.name)}</button></span>`;
    const parts = [];
    // a domain's spell (nothing to choose) shows as a plain focus spell
    const choices = (found.choices ?? []).filter(c => !c.fixed);
    // one focus pool for the class's and the archetypes' focus spells (PF2e counts them all, up to 3)
    const pool = Math.min(3, [...found.focus, ...(found.archetypes ?? []).flatMap(a => a.focus)].filter(d => !(d.system?.traits?.value ?? []).includes("cantrip")).length || 1);
    let poolShown = false;
    if (found.focus.length || choices.some(c => c.kind === "focus")) {
      poolShown = true;
      const picked = new Set(choices.flatMap(c => c.picked.map(d => d.uuid)));
      parts.push(`<div class="rpb-spellrow"><span class="lab"><i class="fa-solid fa-sun"></i> ${t("Spells.FocusSpells")} <small>${t("Spells.FocusPool", { n: pool })}</small></span><div class="rpb-spellchips">${found.focus.filter(d => !picked.has(d.uuid)).map(chip).join("")}</div></div>`);
    }
    for (const c of choices.filter(x => x.kind === "focus")) parts.push(this.choiceRowHtml(c, "fa-sun", t("Spells.FocusSpells"), live));
    if (found.main.length) {
      const picked = new Set(choices.flatMap(c => c.picked.map(d => d.uuid)));
      const rest = found.main.filter(d => !picked.has(d.uuid));
      if (rest.length) parts.push(`<div class="rpb-spellrow"><span class="lab"><i class="fa-solid fa-gift"></i> ${t("Spells.Granted")}</span><div class="rpb-spellchips">${rest.map(chip).join("")}</div></div>`);
    }
    for (const c of choices.filter(x => x.kind === "main")) parts.push(this.choiceRowHtml(c, "fa-gift", t("Spells.Granted"), live));
    // an archetype's focus spells (its own tradition), and its choices
    for (const a of found.archetypes ?? []) {
      const ch = a.choices.filter(c => !c.fixed);
      const picked = new Set(ch.flatMap(c => c.picked.map(d => d.uuid)));
      const rest = a.focus.filter(d => !picked.has(d.uuid));
      const trad = a.tradition ? ` · ${esc(traditionLabel(a.tradition))}` : "";
      const poolText = poolShown ? "" : ` · ${t("Spells.FocusPool", { n: pool })}`;
      poolShown = true;
      if (rest.length) parts.push(`<div class="rpb-spellrow"><span class="lab"><i class="fa-solid fa-sun"></i> ${t("Spells.FocusSpells")}${trad} <small>${esc(a.name)}${poolText}</small></span><div class="rpb-spellchips">${rest.map(chip).join("")}</div></div>`);
      for (const c of ch) parts.push(this.choiceRowHtml(c, "fa-sun", t("Spells.FocusSpells"), live));
    }
    // innate spells: all up to the level in the spells step, those gained at this level on a level's page
    for (const g of (found.innate ?? []).filter(x => wide || x.level === lv)) parts.push(this.innateRowHtml(g, lv, live));
    if (!parts.length) return wide ? `<p class="rpb-dim">${t("Spells.NoClassSpells")}</p>` : "";
    const box = `<div class="rpb-classbox">${wide ? `<h5>${t("Spells.ClassGives", { level: lv })}</h5>` : ""}${parts.join("")}
      ${found.tradition && !this.plan.spells?.casting?.tradition ? `<button type="button" data-a="cast-found" data-trad="${found.tradition}"><i class="fa-solid fa-check"></i> ${t("Spells.UseTradition", { tradition: traditionLabel(found.tradition) })}</button>` : ""}</div>`;
    // a level's page without spellcasting: a section of its own, only when there is something in it
    return head ? `<section class="rpb-spellsec"><h4><i class="fa-solid fa-wand-sparkles"></i> ${t("Step.Spells")}</h4>${box}</section>` : box;
  }

  /** "Your choice of A or B": the options as buttons, the pick lit. */
  choiceRowHtml(c, icon, label, live = true) {
    const on = new Set(c.picked.map(d => d.uuid));
    const opts = c.options.map(d => live && this.editable
      ? `<button type="button" class="rpb-grantopt ${on.has(d.uuid) ? "on" : ""}" data-a="grant-opt" data-key="${esc(c.key)}" data-uuid="${d.uuid}" data-tooltip="${esc(t(on.has(d.uuid) ? "Spells.Untick" : "Spells.PickThis"))}"><img src="${esc(d.img)}" alt="">${esc(d.name)}</button>`
      : `<span class="rpb-spellchip fixed ${on.has(d.uuid) ? "" : "rpb-dim"}"><button type="button" class="nm" data-a="peek" data-uuid="${d.uuid}"><img src="${esc(d.img)}" alt="">${esc(d.name)}</button></span>`).join("");
    return `<div class="rpb-spellrow rpb-grant"><span class="lab"><i class="fa-solid ${icon}"></i> ${label} <small>${esc(c.holder?.name ?? "")} · ${this.countBadge(c.picked.length, c.count)}</small></span><div class="rpb-spellchips">${opts}</div></div>`;
  }

  /** One feat's innate spells: given ones, or the pick (from a list or a few named spells). */
  innateRowHtml(g, lv, live = true) {
    const uses = n => (n ? ` <small>${esc(t("Spells.PerDayN", { n }))}</small>` : "");
    const rank = r => (r ? ` <small>${esc(t("Spells.RankShort", { rank: r }))}</small>` : "");
    const tradText = g.traditions.map(traditionLabel).join(" / ");
    const cantripDoc = d => (d.system?.traits?.value ?? []).includes("cantrip");
    const usesOf = d => (cantripDoc(d) ? 0 : g.uses || 1);
    let body = "";
    let action = "";
    if (g.type === "fixed") {
      body = g.spells.map(({ doc, rank: r }) => `<span class="rpb-spellchip fixed"><button type="button" class="nm" data-a="peek" data-uuid="${doc.uuid}"><img src="${esc(doc.img)}" alt="">${esc(doc.name)}${rank(r)}${uses(usesOf(doc))}</button></span>`).join("");
    } else if (g.type === "options") {
      const on = new Set(g.spells.map(x => x.doc.uuid));
      body = g.options.map(d => live && this.editable
        ? `<button type="button" class="rpb-grantopt ${on.has(d.uuid) ? "on" : ""}" data-a="grant-opt" data-key="${esc(g.key)}" data-uuid="${d.uuid}" data-tooltip="${esc(t(on.has(d.uuid) ? "Spells.Untick" : "Spells.PickThis"))}"><img src="${esc(d.img)}" alt="">${esc(d.name)}${rank(g.rank)}</button>`
        : `<span class="rpb-spellchip fixed ${on.has(d.uuid) ? "" : "rpb-dim"}"><button type="button" class="nm" data-a="peek" data-uuid="${d.uuid}"><img src="${esc(d.img)}" alt="">${esc(d.name)}</button></span>`).join("");
    } else {
      body = g.picked.slice(0, g.count).map(r => `<span class="rpb-spellchip"><button type="button" class="nm" data-a="peek" data-uuid="${r.uuid}"><img src="${esc(r.img)}" alt="">${esc(r.name)}${!g.cantrip && g.rank && !g.orLower ? rank(g.rank) : ""}${uses(r.cantrip ? 0 : g.uses || 1)}</button>
        ${live && this.editable ? `<button type="button" class="x" data-a="grant-del" data-key="${esc(g.key)}" data-uuid="${r.uuid}" aria-label="${esc(t("Level.Clear"))}"><i class="fa-solid fa-xmark"></i></button>` : ""}</span>`).join("") || `<span class="rpb-dim">—</span>`;
      if (live && this.editable) action = `<button type="button" class="pick" data-a="grant-pick" data-key="${esc(g.key)}" data-level="${g.level ?? lv}"><i class="fa-solid fa-plus"></i> ${t(g.cantrip ? "Spells.AddCantrip" : "Spells.AddSpell")}</button>`;
    }
    const count = g.type === "fixed" ? "" : ` · ${this.countBadge(g.type === "list" ? Math.min(g.picked.length, g.count) : g.spells.length, g.count)}`;
    return `<div class="rpb-spellrow rpb-grant"><span class="lab"><i class="fa-solid fa-hand-sparkles"></i> ${t("Spells.Innate")}${tradText ? ` · ${esc(tradText)}` : ""} <small>${esc(g.holder?.name ?? "")}${count}</small></span><div class="rpb-spellchips">${body}</div>${action}</div>`;
  }

  /** The spell list for a grant's pick: its tradition(s), cantrips or the rank it allows. */
  grantListHtml(plan) {
    const g = this._grants?.get(this.ui.picker.grant);
    if (!g) return `<p class="rpb-dim">${t("List.Empty")}</p>`;
    const chosen = new Set((plan.spells?.grants?.[g.key] ?? []).map(r => r.uuid));
    const list = this.idx.spell.filter(sp => (g.cantrip ? sp.cantrip : !sp.cantrip && sp.level <= (g.rank ?? 1))
      && (this.ui.allTraditions || sp.traditions.some(tr => g.traditions.includes(tr))) && (!g.common || sp.rarity === "common"))
      .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, game.i18n.lang));
    const all = this.filtered(list);
    const rows = all.slice(0, this.ui.limit).map(e => this.rowHtml({ ...e, type: "feat", level: e.cantrip ? "C" : e.level }, { selected: chosen.has(e.uuid), check: this.editable })).join("");
    const more = all.length > this.ui.limit ? `<button type="button" class="rpb-more" data-a="more">${t("List.More", { n: all.length - this.ui.limit })}</button>` : "";
    return (rows || `<p class="rpb-dim">${t("List.Empty")}</p>`) + more + `<div class="rpb-count">${t("List.Count", { n: all.length })}</div>`;
  }

  /** A grant's pick in or out (only as many as it allows: a new one takes the oldest one's place). */
  toggleGrant(key, uuid) {
    const g = this._grants?.get(key);
    if (!g || !this.editable) return;
    const e = this.idx.byUuid.get(uuid);
    const doc = [...(g.options ?? [])].find(d => d.uuid === uuid);
    const ref = e ? refOf(e) : doc ? { uuid: doc.uuid, name: doc.name, img: doc.img, slug: doc.system?.slug ?? null, level: Number(doc.system?.level?.value ?? 1) || 1, cantrip: (doc.system?.traits?.value ?? []).includes("cantrip") } : null;
    if (!ref) return;
    this.mutate(p => {
      p.spells.grants ??= {};
      const list = (p.spells.grants[key] ??= []);
      const i = list.findIndex(r => r.uuid === uuid);
      if (i >= 0) list.splice(i, 1);
      else { list.push(ref); while (list.length > (g.count || 1)) list.shift(); }
      if (!list.length) delete p.spells.grants[key];
    });
  }

  /** A class whose tradition comes from its subclass (witch patron, sorcerer bloodline): take it from the pick. */
  async syncTradition() {
    const plan = this.plan;
    const def = plan && casterDefaults(plan, this.idx);
    if (!def || def.tradition || !this.editable) return;
    const found = await planSpells(plan, this.idx, this.planLevel(plan)).catch(() => null);
    const trad = found?.tradition;
    if (!trad || plan.spells?.casting?.tradition === trad) return;
    this.mutate(p => { p.spells.casting = { tradition: trad, mode: p.spells.casting?.mode ?? def.mode, attr: p.spells.casting?.attr ?? def.attr }; });
  }

  /** After a class is chosen (and its subclass questions answered): what the class casts and what to choose. */
  async spellSetup() {
    const plan = this.plan;
    const slug = plan && this.casterSlug(plan);
    if (!slug) return;
    const level = this.planLevel(plan);
    const found = await planSpells(plan, this.idx, level).catch(() => ({ focus: [], main: [], tradition: null }));
    const def = casterDefaults(plan, this.idx);
    const trad = plan.spells?.casting?.tradition ?? def?.tradition ?? found.tradition;
    const l1 = learnCount(slug, 1);
    const s1 = tableSlotsAt(slug, level);
    let learnedTotal = { cantrips: 0, spells: 0 };
    for (let lv = 1; lv <= level; lv++) { const n = learnCount(slug, lv); learnedTotal.cantrips += n.cantrips; learnedTotal.spells += n.spells; }
    const prepared = s1.ranks.reduce((a, b) => a + b, 0);
    const how = l1.mode === "book" ? t("Setup.Book", { c: learnedTotal.cantrips, s: learnedTotal.spells, pc: s1.cantrips, ps: prepared })
      : l1.mode === "rep" ? t("Setup.Rep", { c: learnedTotal.cantrips, s: learnedTotal.spells })
        : t("Setup.List", { pc: s1.cantrips, ps: prepared });
    const content = `<div class="rpb-setup-body">
      <p><b>${esc(casterClassOf(plan, this.idx)?.name ?? plan.class?.name ?? "")}</b> · ${trad ? esc(traditionLabel(trad)) : t("Setup.NoTradition")} · ${esc(kindLabel(def?.mode ?? "prepared"))} · ${esc(attrLabel(def?.attr ?? "int"))} · Lv ${level}</p>
      <p class="how"><i class="fa-solid fa-book-open"></i> ${how}</p>
      <p><b>${t("Spells.PerDay")}</b> ${esc(slotsText(s1))}</p>
      ${s1.extra ? `<p class="rpb-hint">${t(s1.extra)}</p>` : ""}
      ${l1.note ? `<p class="rpb-hint">${t(l1.note)}</p>` : ""}
      ${this.classSpellsHtml(found, level, true, { live: false })}
      <p class="rpb-hint">${t("Setup.FeatHint")}</p></div>`;
    const go = await rpbDialog.wait({
      window: { title: t("Setup.Title") }, position: { width: 560 }, classes: ["rpb-setup-dialog"], content, rejectClose: false,
      buttons: [{ action: "go", label: t("Setup.Go"), icon: "fa-solid fa-wand-sparkles", default: true }, { action: "later", label: t("Setup.Later") }],
      render: (_ev, dialog) => {
        const root = dialog?.element ?? dialog;
        root?.addEventListener?.("click", async ev => {
          const b = ev.target.closest?.("[data-a=peek]");
          if (b) { ev.preventDefault(); (await fromUuid(b.dataset.uuid))?.sheet?.render(true); }
        });
      }
    }).catch(() => null);
    if (trad && !plan.spells?.casting?.tradition && def) this.mutate(p => { p.spells.casting = { tradition: trad, mode: def.mode, attr: def.attr }; }, { rerender: false });
    if (go === "go") { this.ui.step = "spells"; this.ui.picker = null; this.ui.detail = null; this._sameView = false; }
    this.render();
  }

  spellPickerHtml(plan) {
    if (this.ui.picker.grant) {
      const g = this._grants?.get(this.ui.picker.grant);
      const n = (plan.spells?.grants?.[this.ui.picker.grant] ?? []).length;
      const what = g?.cantrip ? t("Spells.Cantrips") : t("Spells.MaxRank", { rank: g?.rank ?? 1 });
      const hint = `${esc((g?.traditions ?? []).map(traditionLabel).join(" / "))} · ${esc(what)}`;
      const html = this.pickHtml(`${esc(g?.holder?.name ?? "")} · ${t("Spells.Innate")} ${this.countBadge(n, g?.count ?? 1)}`, this.currentListHtml(), { back: "picker-close", hint });
      return html.replace('<div class="opts">', `<div class="opts"><label><input type="checkbox" data-a="f-alltrad" ${this.ui.allTraditions ? "checked" : ""}> ${t("Spells.AllTraditions")}</label>`);
    }
    const lv = this.ui.picker.level;
    const tabs = [["cantrip", t("Spells.Cantrips")], ["spell", t("Spells.Spells", { rank: maxSpellRank(lv) })]];
    const slug = this.casterSlug(plan);
    const need = slug ? learnCount(slug, lv) : null;
    const { cantrips, spells } = this.splitSpells(plan, lv);
    const nb = this.needBadges(need, cantrips.length, spells.length);
    const counts = need && need.mode !== "list" ? ` ${nb.c ? `${nb.c} ${t("Spells.Cantrips")} · ` : ""}${nb.s} ${t("Spells.RankedSpells")}` : "";
    const hint = need ? `${t("Spells.LearnHere")} ${esc(learnText(need))}. ${t("Spells.PickHint")}` : t("Spells.PickHint");
    const html = this.pickHtml(`${t("Spells.PickTitleShort", { level: lv })}${counts}`, this.currentListHtml(), { tabs, back: "picker-close", hint });
    return html.replace('<div class="opts">', `<div class="opts"><label><input type="checkbox" data-a="f-alltrad" ${this.ui.allTraditions ? "checked" : ""}> ${t("Spells.AllTraditions")}</label>`);
  }

  /** A ChoiceSet's options (patron, muse, bloodline …) as a list with the usual detail panel. */
  choicePickerHtml(plan) {
    const pk = this.ui.picker;
    void plan;
    return this.pickHtml(`${esc(pk.q.holder?.name ?? "")} · ${esc(pk.q.label)}`, this.currentListHtml(), { back: "picker-close", hint: t("Choice.PickHint") });
  }

  choiceEntries(q) {
    return q.options.filter(o => o.uuid).map(o => {
      const e = this.idx.byUuid.get(o.uuid);
      return { uuid: o.uuid, name: o.label, img: o.img ?? e?.img ?? "icons/svg/item-bag.svg", type: "choice", original: e?.original ?? "",
        rarity: e?.rarity ?? "common", remaster: e?.remaster ?? true, traits: e?.traits ?? [], search: norm(`${o.label} ${e?.original ?? ""}`), level: e?.level ?? 0 };
    });
  }

  currentChoice(q) {
    const p = this.plan;
    const picks = picksOf(p, q.holder.key);
    return picks?.[q.rule] ?? q.value;
  }

  featPickerHtml(plan) {
    const slot = this.ui.picker;
    const classy = slot.group === "class" || slot.group === "class2";
    const tabs = classy ? [["class", slot.group === "class2" ? (plan.class2?.name ?? t("Tab.Class")) : t("Tab.Class")], ["archetype", t("Tab.Archetype")]]
      : slot.group === "general" ? [["all", t("Tab.All")], ["general", t("Tab.General")], ["skill", t("Tab.Skill")]] : null;
    const title = `<span class="crumb">Lv ${slot.level}</span>${esc(this.groupLabel(slot.group, plan))}`;
    return this.pickHtml(title, this.currentListHtml(), { tabs, prereq: true, books: true, back: "picker-close", hint: classy && this.ui.tab === "archetype" ? t("Pick.ArchetypeHint") : "" });
  }

  /** "Class feat", or — dual class — "Class feat (Fighter)" / "Class feat (Wizard)". */
  groupLabel(group, plan) {
    if (group === "class2") return t("Group.class2", { name: plan.class2?.name ?? "" });
    if (group === "class" && dualActive() && plan.class2) return t("Group.class1", { name: plan.class?.name ?? "" });
    return t(`Group.${group}`);
  }

  /* ---------------- overview ---------------- */

  overviewHtml(plan) {
    const idx = this.idx;
    const isNew = !this.actor;
    const meta = plan.meta ?? {};
    const open = openItems(plan, this.ui.previewLevel, idx);
    const openHtml = open.length
      ? `<ul class="rpb-open">${open.slice(0, 12).map(o => `<li><button type="button" data-a="step" data-step="${o.step}">${t(`Open.${o.key.includes("-") ? "slot" : o.key}`, { level: o.level, group: o.key.includes("-") ? this.groupLabel(o.key.split("-")[0], plan) : "" })}</button></li>`).join("")}${open.length > 12 ? `<li>…</li>` : ""}</ul>`
      : `<p class="rpb-ok"><i class="fa-solid fa-check"></i> ${t("Overview.AllSet", { level: this.ui.previewLevel })}</p>`;
    const users = game.user.isGM ? game.users.filter(u => !u.isGM).map(u => `<option value="${u.id}" ${meta.userId === u.id ? "selected" : ""}>${esc(u.name)}</option>`).join("") : "";
    const ident = isNew ? `
      <div class="rpb-ident">
        <div class="pics">
          <button type="button" class="pic" data-a="upload" data-kind="portrait" data-tooltip="${esc(canUpload() ? t("Overview.UploadHint") : t("Create.NoUpload"))}">
            ${meta.img ? `<img src="${esc(meta.img)}" alt="">` : `<i class="fa-solid fa-image-portrait"></i>`}<small>${t("Overview.Portrait")}</small></button>
          <button type="button" class="pic token" data-a="upload" data-kind="token" data-tooltip="${esc(t("Overview.TokenHint"))}">
            ${meta.tokenImg || meta.img ? `<img src="${esc(meta.tokenImg || meta.img)}" alt="">` : `<i class="fa-solid fa-circle-user"></i>`}<small>${t("Overview.Token")}</small></button>
        </div>
        <div class="fields">
          <label>${t("Overview.CharName")}<input type="text" data-a="char-name" value="${esc(meta.charName ?? "")}" placeholder="${esc(t("Create.DefaultName"))}"></label>
          <label class="inline"><input type="checkbox" data-a="ring" ${meta.ring !== false ? "checked" : ""}> ${t("Overview.Ring")}</label>
          ${game.user.isGM ? `<label>${t("Overview.ForUser")}<select data-a="for-user"><option value="">${esc(game.user.name)} (GM)</option>${users}</select></label>` : ""}
          <input type="file" accept="image/*" class="rpb-file" hidden>
        </div>
      </div>` : "";
    const keys = ["ancestry", "heritage", "background", "class", ...(dualActive() && (plan.class2 || plan.base !== "sheet") ? ["class2"] : []), "deity"];
    const stepOf = k => (k === "heritage" ? "ancestry" : k === "class2" ? "class" : k);
    const subOf = k => (k === "class2" ? ` data-sub="class2"` : "");
    const abc = keys.map(k => plan[k]
      ? `<button type="button" class="rpb-card" data-a="step" data-step="${stepOf(k)}"${subOf(k)}><img src="${esc(plan[k].img)}" alt=""><div><small>${t(`Step.${STEP_KEY[k]}`)}</small><b>${nameHtml(plan[k].name)}</b></div></button>`
      : `<button type="button" class="rpb-card empty" data-a="step" data-step="${stepOf(k)}"${subOf(k)}><i class="fa-solid fa-plus"></i><div><small>${t(`Step.${STEP_KEY[k]}`)}</small><b>${t("Overview.NotChosen")}</b></div></button>`).join("");
    let action = "";
    if (isNew) {
      const ready = !openItems(plan, 1, idx).length;
      const allowed = canCreateMore(game.user) || game.user.isGM;
      action = `<button type="button" class="primary big" data-a="create" ${ready && allowed ? "" : "disabled"}><i class="fa-solid fa-user-plus"></i> ${t("Overview.Create")}</button>
        <p class="rpb-hint">${!allowed ? t("Create.Limit", { n: setting("charactersPerPlayer", 1) }) : ready ? t("Overview.CreateHint", { level: setting("startLevel", 1) }) : t("Overview.CreateNeed")}</p>`;
    } else if (plan.base === "sheet" && this.actor.isOwner) {
      action = `<button type="button" class="primary" data-a="apply" data-mode="current"><i class="fa-solid fa-wand-magic-sparkles"></i> ${t("Overview.ApplyCurrent", { level: this.actor.level })}</button>
        ${game.user.isGM || setting("allowLevelUp", true) ? `<button type="button" data-a="apply" data-mode="next"><i class="fa-solid fa-angles-up"></i> ${t("Level.RaiseApply", { level: this.actor.level + 1 })}</button>` : ""}
        ${activePlanId(this.actor) !== plan.id ? `<button type="button" data-a="plan-active"><i class="fa-solid fa-star"></i> ${t("Plan.MakeActive")}</button>` : `<p class="rpb-hint"><i class="fa-solid fa-star"></i> ${t("Plan.ActiveHint")}</p>`}`;
    } else if (plan.base === "free" && this.actor?.isOwner) {
      const may = game.user.isGM || setting("allowRebuild", true);
      const ready = !openItems(plan, 1, idx).length;
      action = blankSheet(this.actor) ? `<button type="button" class="primary big" data-a="rebuild" ${ready ? "" : "disabled"}><i class="fa-solid fa-user-plus"></i> ${t("Plan.Fill", { level: this.actor.level })}</button>
        <p class="rpb-hint">${ready ? t("Plan.FillHint") : t("Overview.CreateNeed")}</p>` : `${may ? `<button type="button" class="primary" data-a="rebuild"><i class="fa-solid fa-wand-magic-sparkles"></i> ${t("Plan.Rebuild", { level: this.actor.level })}</button>` : ""}
        <button type="button" data-a="free-convert" data-tooltip="${esc(t("Plan.ConvertHint"))}"><i class="fa-solid fa-user-pen"></i> ${t("Plan.Convert")}</button>
        <p class="rpb-hint">${t("Plan.FreeNote")}</p>`;
    }
    return `<div class="rpb-overview">
      <div class="col">
        <h3 class="rpb-page-title"><i class="fa-solid ${STEP_ICON.overview}"></i> ${t("Step.Overview")}</h3>
        <label class="rpb-planname">${t("Overview.PlanName")}<input type="text" data-a="plan-name" value="${esc(plan.name ?? "")}" ${this.editable ? "" : "disabled"}></label>
        ${ident}
        <div class="rpb-cards">${abc}</div>
        <h4>${t("Overview.Open")}</h4>${openHtml}
        <label class="rpb-notes">${t("Overview.Notes")}<textarea data-a="notes" rows="3" ${this.editable ? "" : "disabled"}>${esc(plan.notes ?? "")}</textarea></label>
        <div class="rpb-actions">${action}
          <button type="button" data-a="plan-share"><i class="fa-solid fa-share-nodes"></i> ${t("Share.Button")}</button>
          ${this.actor && this.editable && this.plans.length > 1 ? `<button type="button" class="danger" data-a="plan-del"><i class="fa-solid fa-trash"></i> ${t("Plan.Delete")}</button>` : ""}</div>
      </div>
      <div class="col">
        <h4>${t("Overview.Stats", { level: this.ui.previewLevel })}</h4>
        <div class="rpb-stats" data-level="${this.ui.previewLevel}"><p class="rpb-dim"><i class="fa-solid fa-spinner fa-spin"></i> ${t("Overview.Computing")}</p></div>
      </div>
    </div>`;
  }

  /* ---------------- async fills ---------------- */

  async fillStats() {
    const el = this.element?.querySelector(".rpb-stats");
    const plan = this.plan;
    if (!el || !plan) return;
    if (!plan.class || !plan.ancestry) { el.innerHTML = `<p class="rpb-dim">${t("Overview.StatsNeed")}</p>`; return; }
    const level = this.ui.previewLevel;
    const stats = await previewStats(plan, level, plan.base === "sheet" ? this.actor : null);
    if (!el.isConnected || Number(el.dataset.level) !== level) return;
    el.innerHTML = statsHtml(stats);
  }

  /** Names shown from data that only has the English name (class features …): read the (translated) documents. */
  async fillNames() {
    for (const el of this.element?.querySelectorAll("[data-name-uuid]") ?? []) {
      const doc = await getDoc(el.dataset.nameUuid);
      if (doc?.name && el.isConnected) el.innerHTML = nameHtml(doc.name);
    }
  }

  async fillDetail() {
    const body = this.element?.querySelector(".rpb-detail-body");
    if (!body) return;
    const uuid = body.dataset.uuid;
    const html = await this.detailHtml(uuid);
    if (body.isConnected && body.dataset.uuid === uuid) body.innerHTML = html;
  }

  async detailHtml(uuid) {
    const plan = this.plan;
    const doc = await getDoc(uuid);
    const e = this.idx.byUuid.get(uuid);
    if (!doc) return `<p class="rpb-dim">${t("Detail.Missing")}</p>`;
    let desc = this.detailCache.get(uuid);
    if (desc === undefined) {
      desc = await enrich(doc.system?.description?.value ?? "", { relativeTo: doc });
      this.detailCache.set(uuid, desc);
    }
    const s = doc.system ?? {};
    const traits = (s.traits?.value ?? []).map(tr => `<span class="trait">${esc(traitLabel(tr))}</span>`).join("");
    const rar = s.traits?.rarity && s.traits.rarity !== "common" ? `<span class="trait rar ${s.traits.rarity}">${esc(rarityLabel(s.traits.rarity))}</span>` : "";
    const facts = [];
    if (doc.type === "ancestry") {
      facts.push([t("Detail.HP"), s.hp], [t("Detail.Speed"), s.speed], [t("Detail.Size"), game.i18n.localize(CONFIG.PF2E.actorSizes?.[s.size] ?? s.size ?? "")]);
      const boosts = Object.values(s.boosts ?? {}).filter(b => b?.value?.length).map(b => b.value.length === 1 ? attrLabel(b.value[0]) : t("Detail.FreeBoost"));
      facts.push([t("Detail.Boosts"), boosts.join(", ")]);
      const flaws = Object.values(s.flaws ?? {}).filter(b => b?.value?.length === 1).map(b => attrLabel(b.value[0]));
      if (flaws.length) facts.push([t("Detail.Flaws"), flaws.join(", ")]);
    } else if (doc.type === "class") {
      facts.push([t("Detail.HPLevel"), s.hp], [t("Detail.Key"), (s.keyAbility?.value ?? []).map(attrLabel).join(" / ")],
        [t("Detail.Skills"), t("Detail.SkillsCount", { n: s.trainedSkills?.additional ?? 0 })],
        [t("Detail.Perception"), rankLabel(s.perception)],
        [t("Detail.Saves"), ["fortitude", "reflex", "will"].map(k => `${game.i18n.localize(CONFIG.PF2E.saves?.[k] ?? k)} ${rankLabel(s.savingThrows?.[k])}`).join(" · ")]);
    } else if (doc.type === "background") {
      const boosts = Object.values(s.boosts ?? {}).filter(b => b?.value?.length).map(b => b.value.length >= 6 ? t("Detail.FreeBoost") : b.value.map(attrLabel).join("/"));
      facts.push([t("Detail.Boosts"), boosts.join(", ")], [t("Detail.Skills"), [...(s.trainedSkills?.value ?? []).map(skillLabel), ...(s.trainedSkills?.lore ?? [])].join(", ")]);
      const featNames = Object.values(s.items ?? {}).map(i => i.name).filter(Boolean);
      if (featNames.length) facts.push([t("Detail.Feat"), featNames.join(", ")]);
    } else if (doc.type === "spell") {
      facts.push([t("Detail.Level"), (s.traits?.value ?? []).includes("cantrip") ? t("Spells.Cantrip") : s.level?.value],
        [t("Spells.Tradition"), (s.traits?.traditions ?? []).map(traditionLabel).join(", ")]);
    } else if (doc.type === "feat") {
      facts.push([t("Detail.Level"), s.level?.value ?? ""]);
      if (s.prerequisites?.value?.length) {
        const slot = this.ui.picker;
        const ctx = context(plan, slot?.level ?? this.ui.previewLevel, this.idx);
        const pr = prereqState(e ?? { prereqs: s.prerequisites.value.map(p => p.value) }, ctx, this.idx);
        facts.push([t("Detail.Prereq"), pr.parts.map(p => `<span class="pq ${p.ok === true ? "ok" : p.ok === false ? "no" : "unk"}">${p.ok === true ? "✔" : p.ok === false ? "✖" : "?"} ${esc(p.text)}</span>`).join("")]);
      }
    }
    const factHtml = facts.filter(f => f[1] !== undefined && f[1] !== null && f[1] !== "").map(([k, v]) => `<div class="fact"><span>${esc(k)}</span><b>${typeof v === "string" && v.includes("<span") ? v : esc(v)}</b></div>`).join("");
    const chosenHere = this.isChosen(uuid);
    const choices = chosenHere ? await this.choicesHtml(doc, plan, uuid) : "";
    const canChoose = this.canChooseNow(uuid);
    const nav = chosenHere && canChoose ? this.nextButtons() : "";
    // the keys for the list beside the button; a line over the name says where it goes (a feat slot) or what it is
    const keyhint = canChoose && !chosenHere && this.element?.querySelector(".rpb-list") ? `<span class="keyhint">${kbd(["Enter"], t("Keys.Choose"))}${kbd(["Space"], t("Keys.Peek"))}</span>` : "";
    const kicker = this.kickerOf(doc);
    const button = canChoose ? (chosenHere
      ? (this.ui.picker?.kind === "spell" ? `<button type="button" class="primary" data-a="choose" data-uuid="${uuid}"><i class="fa-solid fa-minus"></i> ${t("Spells.Remove")}</button>${nav}` : `<button type="button" class="primary" disabled><i class="fa-solid fa-check"></i> ${t("Detail.Chosen")}</button>${nav}`)
      : `<button type="button" class="primary" data-a="choose" data-uuid="${uuid}"><i class="fa-solid fa-check"></i> ${t("Detail.Choose")}</button>`) : "";
    return `<header><img src="${esc(doc.img)}" alt=""><div>${kicker ? `<div class="kicker">${esc(kicker)}</div>` : ""}<h3>${nameHtml(doc.name, e?.original)} ${doc.type === "feat" && e?.action ? glyph(e.action) : ""}</h3>
        <div class="traits">${alignmentHtml(doc)}${rar}${traits}</div></div></header>
      <div class="rpb-choose">${button}${keyhint}<button type="button" class="rpb-tochat" data-a="to-chat" data-uuid="${uuid}" data-tooltip="${esc(t("Detail.ToChatHint"))}"><i class="fa-solid fa-comment-dots"></i> ${t("Detail.ToChat")}</button></div>
      ${factHtml ? `<div class="facts">${factHtml}</div>` : ""}
      ${choices}
      <div class="desc">${desc || `<p class="rpb-dim">${t("Detail.NoDesc")}</p>`}</div>
      ${e?.source ? `<p class="src">${esc(e.source)}</p>` : ""}`;
  }

  /** The line over a detail's name: the slot it is for ("Class feat · Lv 4 slot"), or on a level's page what it is and the level. */
  kickerOf(doc) {
    const slot = this.ui.picker;
    if (slot && !slot.kind && slot.group) return t("Detail.Kicker", { group: this.groupLabel(slot.group, this.plan), level: slot.level });
    const step = this.ui.step ?? "";
    if (slot || !step.startsWith("level-")) return "";
    const cat = doc.type === "feat" ? CONFIG.PF2E?.featCategories?.[doc.system?.category] : null;
    const what = cat ? game.i18n.localize(cat) : "";
    return what ? `${what} · Lv ${step.slice(6)}` : `Lv ${step.slice(6)}`;
  }

  /** Show the GM (and the table) what this is: a small card in chat with a link to the item. */
  async toChat(uuid) {
    const doc = await getDoc(uuid);
    if (!doc) return;
    const e = this.idx.byUuid.get(uuid);
    const s = doc.system ?? {};
    const traits = (s.traits?.value ?? []).map(tr => `<span>${esc(traitLabel(tr))}</span>`).join("");
    const slot = this.ui.picker && this.ui.picker.kind !== "spell" ? `${t(`Group.${this.ui.picker.group}`)} · Lv ${this.ui.picker.level}` : "";
    const plan = this.plan;
    const who = this.actor?.name ?? plan?.meta?.name ?? plan?.name ?? game.user.name;
    const level = doc.type === "spell" ? ((s.traits?.value ?? []).includes("cantrip") ? t("Spells.Cantrip") : `${t("Detail.Level")} ${s.level?.value ?? ""}`)
      : s.level?.value !== undefined ? `${t("Detail.Level")} ${s.level.value}` : "";
    const content = `<div class="rpb-chat-card">
      <header><img src="${esc(doc.img)}" alt=""><div><h3>@UUID[${doc.uuid}]{${esc(doc.name)}}</h3><small>${esc([game.i18n.localize(CONFIG.Item?.typeLabels?.[doc.type] ?? doc.type), level].filter(Boolean).join(" · "))}${e?.original && !doc.name.includes(e.original) ? ` · ${esc(e.original)}` : ""}</small></div></header>
      <p class="who"><i class="fa-solid fa-compass-drafting"></i> ${esc(t("Detail.ToChatWho", { name: who }))}${slot ? ` — ${esc(slot)}` : ""}</p>
      ${traits ? `<div class="tags">${traits}</div>` : ""}
      ${s.prerequisites?.value?.length ? `<p><b>${t("Detail.Prereq")}</b> ${esc(s.prerequisites.value.map(p => p.value ?? p).join("; "))}</p>` : ""}
      <div class="desc">${s.description?.value ?? ""}</div></div>`;
    await ChatMessage.create({ speaker: this.actor ? ChatMessage.getSpeaker({ actor: this.actor }) : ChatMessage.getSpeaker(), content });
  }

  /** The item's questions (and its class features'): answered here, so PF2e need not ask later. */
  async choicesHtml(doc, plan, key) {
    const level = this.planLevel(plan);
    const qs = await questionsOf(await questionHolders(doc, this.idx, MAX_LEVEL, key, plan), plan, level, this.idx);
    if (!qs.length) return "";
    const rows = [];
    let later = 0;
    let group = null;
    for (const q of qs) {
      if (!q.options) { later++; continue; }
      if (q.holder.key !== group) {
        group = q.holder.key;
        if (q.holder.doc !== doc) rows.push(`<h5 class="rpb-qhead">${q.holder.level > 1 ? `<span class="lv">Lv ${q.holder.level}</span>` : ""}${esc(q.holder.name)}</h5>`);
      }
      const has = q.options.some(o => o.value === String(q.value));
      if (q.options.some(o => o.uuid)) {
        const qid = `${q.holder.key}|${q.rule}`;
        this._choiceQs.set(qid, q);
        const cur = q.options.find(o => o.value === String(q.value));
        rows.push(`<div class="choice pickable"><span>${esc(q.label)}</span>
          <button type="button" class="rpb-choicebtn ${cur ? "set" : ""}" data-a="choice-open" data-q="${esc(qid)}" ${this.editable ? "" : "disabled"}>
            ${cur?.img ? `<img src="${esc(cur.img)}" alt="">` : `<i class="fa-solid fa-list-ul"></i>`}<b>${esc(cur?.label ?? (q.value ? String(q.value) : t("Choice.Pick")))}</b>
            <small>${t("Choice.Browse", { n: q.options.length })}</small></button>
          ${cur?.uuid ? `<button type="button" class="rpb-choiceinfo" data-a="peek-open" data-uuid="${esc(cur.uuid)}" data-tooltip="${esc(t("Choice.OpenSheet"))}"><i class="fa-solid fa-up-right-from-square"></i></button>` : ""}</div>`);
        continue;
      }
      rows.push(`<label class="choice">${esc(q.label)}<select data-a="choice" data-uuid="${esc(q.holder.key)}" data-slug="${esc(q.holder.slug ?? "")}" data-rule="${q.rule}" ${this.editable ? "" : "disabled"}>
        <option value="">${t("Detail.ChoiceLater")}</option>${q.value && !has ? `<option value="${esc(q.value)}" selected>${esc(q.value)}</option>` : ""}${q.options.map(o => `<option value="${esc(o.value)}" ${String(q.value) === o.value ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select></label>`);
    }
    return `<div class="rpb-choices"><h4>${t("Detail.Choices")}</h4>${rows.join("")}${later ? `<p class="rpb-hint">${t("Detail.ChoiceAsk", { n: later })}</p>` : ""}</div>`;
  }

  /** The level the plan is made for (creation: the start level; a character: its level). */
  planLevel(plan) {
    return Math.max(1, plan?.sheet?.level ?? this.actor?.level ?? (Number(setting("startLevel", 1)) || 1));
  }

  /** After a choice: on to the next step, or back to the summary (or the level, in a feat list). */
  nextButtons() {
    if (this.ui.picker?.kind === "choice" || this.ui.picker?.grant) return `<button type="button" data-a="picker-close"><i class="fa-solid fa-arrow-left"></i> ${t("Choice.Back")}</button>`;
    if (this.ui.picker?.kind === "spell") return `<button type="button" data-a="picker-close"><i class="fa-solid fa-arrow-left"></i> ${t("Nav.BackLevel", { level: this.ui.picker.level })}</button>`;
    if (this.ui.picker) return `<button type="button" data-a="picker-close"><i class="fa-solid fa-arrow-left"></i> ${t("Nav.BackLevel", { level: this.ui.picker.level })}</button>`;
    const step = this.ui.step;
    const next = step === "ancestry" && this.ui.sub !== "heritage" ? "heritage" : NEXT[step];
    const label = next === "heritage" ? t("Step.Heritage") : next?.startsWith("level-") ? "Lv 1" : t(`Step.${{ background: "Background", class: "Class", deity: "Deity", attributes: "Attributes", skills: "Skills" }[next] ?? "Overview"}`);
    return `${next ? `<button type="button" data-a="${next === "heritage" ? "sub" : "step"}" data-${next === "heritage" ? "sub" : "step"}="${next}"><i class="fa-solid fa-arrow-right"></i> ${t("Nav.Next", { step: label })}</button>` : ""}
      <button type="button" data-a="step" data-step="overview"><i class="fa-solid fa-scroll"></i> ${t("Nav.Summary")}</button>`;
  }

  isChosen(uuid) {
    const p = this.plan;
    if (!p) return false;
    if ([p.ancestry, p.heritage, p.background, p.class, p.class2, p.deity].some(r => r?.uuid === uuid)) return true;
    if (this.ui.picker?.kind === "spell" && this.ui.picker.grant) return (p.spells?.grants?.[this.ui.picker.grant] ?? []).some(r => r.uuid === uuid);
    if (this.ui.picker?.kind === "spell") return spellsAt(p, this.ui.picker.level).some(r => r.uuid === uuid);
    if (this.ui.picker?.kind === "choice") {
      const q = this.ui.picker.q;
      return q.options.some(o => o.uuid === uuid && o.value === String(this.currentChoice(q) ?? ""));
    }
    if (this.ui.picker) return p.feats[this.ui.picker.id]?.uuid === uuid;
    return Object.values(p.feats).some(r => r?.uuid === uuid);
  }

  canChooseNow(uuid) {
    if (!this.editable) return false;
    if (this.ui.picker?.kind === "choice") return this.ui.picker.q.options.some(o => o.uuid === uuid);
    const e = this.idx.byUuid.get(uuid);
    if (!e) return false;
    if (setting("hideLegacy", false) && e.remaster === false && !this.isChosen(uuid)) return false;
    if (!variantAllowed(e) && !this.isChosen(uuid)) return false;
    const plan = this.plan;
    if (this.ui.picker?.kind === "spell") return e.type === "spell";
    if (this.ui.picker) return e.type === "feat";
    const step = this.ui.step;
    if (step !== "deity" && !this.mayRemake(plan)) return false;
    return (step === "ancestry" && ((this.ui.sub === "heritage" && e.type === "heritage") || (this.ui.sub !== "heritage" && e.type === "ancestry")))
      || (step === "background" && e.type === "background") || (step === "class" && e.type === "class" && (this.ui.sub !== "class2" || (dualActive() && uuid !== plan.class?.uuid))) || (step === "deity" && e.type === "deity");
  }

  /* ---------------- choosing ---------------- */

  /** The spell list's checkbox: in or out at this level, the details panel stays where it is. */
  tickSpell(uuid) {
    if (this.ui.picker?.kind !== "spell" || !this.editable) return;
    const e = this.idx.byUuid.get(uuid);
    if (!e || !this.canChooseNow(uuid)) { this.peek(uuid); return; }
    if (this.ui.picker.grant) return this.toggleGrant(this.ui.picker.grant, uuid);
    const lv = this.ui.picker.level;
    this.mutate(p => {
      const list = (p.spells.byLevel[lv] ??= []);
      const i = list.findIndex(r => r.uuid === uuid);
      if (i >= 0) list.splice(i, 1); else list.push(refOf(e));
    });
  }

  choose(uuid) {
    if (this.ui.picker?.kind === "choice") {
      const { q, prev } = this.ui.picker;
      const o = q.options.find(x => x.uuid === uuid);
      if (!o || !this.editable) return;
      this.mutate(p => { setPick(p, q.holder.key, q.rule, o.value, q.holder.slug); }, { rerender: false });
      Object.assign(this.ui, prev);
      this._sameView = false;
      this.render();
      return this.syncTradition();
    }
    const e = this.idx.byUuid.get(uuid);
    if (!e || !this.canChooseNow(uuid)) { this.peek(uuid); return; }
    this.ui.detail = uuid;
    if (this.ui.picker?.kind === "spell" && this.ui.picker.grant) return this.toggleGrant(this.ui.picker.grant, uuid);
    if (this.ui.picker?.kind === "spell") {
      const lv = this.ui.picker.level;
      return this.mutate(p => {
        const list = (p.spells.byLevel[lv] ??= []);
        const i = list.findIndex(r => r.uuid === uuid);
        if (i >= 0) list.splice(i, 1); else list.push(refOf(e));
      });
    }
    if (this.ui.picker) {
      const slot = this.ui.picker;
      this.mutate(p => { p.feats[slot.id] = refOf(e); });
      return this.askChoices(uuid);
    }
    if (e.type === "ancestry") {
      this.mutate(p => {
        if (p.ancestry?.uuid !== uuid) { p.heritage = null; p.boosts.ancestry = { alt: false, slots: {}, altPicks: [] }; }
        p.ancestry = refOf(e);
      }, { rerender: false });
      this.ui.sub = "heritage";
      this.ui.search = "";
      this.ui.detail = null;
      return this.render();
    }
    if (e.type === "heritage") { this.mutate(p => { p.heritage = refOf(e); }); return this.askChoices(uuid); }
    if (e.type === "background") { this.mutate(p => { if (p.background?.uuid !== uuid) p.boosts.background = {}; p.background = refOf(e); }); return this.askChoices(uuid); }
    if (e.type === "class" && this.ui.step === "class" && this.ui.sub === "class2" && dualActive()) {
      const isNew = this.plan.class2?.uuid !== uuid;
      this.mutate(p => {
        if (p.class2?.uuid !== uuid) {
          p.boosts.classKey2 = null;
          for (const k of Object.keys(p.feats)) if (k.startsWith("class2-")) delete p.feats[k];
        }
        p.class2 = refOf(e);
        // The spells follow the second class when only it casts.
        const d = casterDefaults(p, this.idx);
        if (d && !p.spells.casting?.tradition && d.tradition) p.spells.casting = { tradition: d.tradition, mode: d.mode, attr: d.attr };
      });
      return this.askChoices(uuid).then(() => { if (isNew && casterClassOf(this.plan, this.idx)?.uuid === uuid) return this.spellSetup(); });
    }
    if (e.type === "class") {
      const isNew = this.plan.class?.uuid !== uuid;
      this.mutate(p => {
        const changed = p.class?.uuid !== uuid;
        if (changed) p.boosts.classKey = null;
        p.class = refOf(e);
        if (p.class2?.uuid === uuid) { p.class2 = null; p.boosts.classKey2 = null; }
        // A caster: how it casts is known from the class (tradition left open when a subclass decides it).
        if (changed) {
          const d = casterDefaults(p, this.idx);
          p.spells.casting = d ? { tradition: d.tradition, mode: d.mode, attr: d.attr } : null;
          if (p.spells.casting && !p.spells.casting.tradition) p.spells.casting = null;
        }
      });
      return this.askChoices(uuid).then(() => { if (isNew && this.casterSlug(this.plan)) return this.spellSetup(); });
    }
    if (e.type === "deity") return this.mutate(p => { p.deity = p.deity?.uuid === uuid ? null : refOf(e); });
  }

  /** The item asks questions (its class features too, up to the plan's level): ask them now, in a small window. */
  async askChoices(uuid, round = 0, asked = new Set()) {
    const doc = await getDoc(uuid);
    const plan = this.plan;
    if (!doc || !plan) return;
    const level = this.planLevel(plan);
    // Answers can open new questions (a kineticist's gate → its element → that element's impulses): ask those in a next round.
    const qs = (await questionsOf(await questionHolders(doc, this.idx, level, uuid, plan), plan, level, this.idx))
      .filter(q => q.options?.length && (q.value === undefined || q.value === "") && !asked.has(`${q.holder.key}|${q.rule}`));
    if (!qs.length) return;
    for (const q of qs) asked.add(`${q.holder.key}|${q.rule}`);
    let group = null;
    const content = `<p>${t("Ask.Body", { name: esc(doc.name) })}</p>${qs.map((q, n) => {
      const head = q.holder.key !== group && q.holder.doc !== doc ? `<h5 class="rpb-qhead">${esc(q.holder.name)}</h5>` : "";
      group = q.holder.key;
      const items = q.options.some(o => o.uuid);
      return `${head}<label class="rpb-ask">${esc(q.label)}
      <select name="q${n}" ${items ? `data-peek="q${n}"` : ""}><option value="">${t("Detail.ChoiceLater")}</option>${q.options.map(o => `<option value="${esc(o.value)}" ${o.uuid ? `data-uuid="${esc(o.uuid)}"` : ""}>${esc(o.label)}</option>`).join("")}</select></label>
      ${items ? `<div class="rpb-ask-peek" data-for="q${n}"><p class="rpb-dim">${t("Choice.AskPeek")}</p></div>` : ""}`;
    }).join("")}`;
    const showPeek = async sel => {
      const box = sel.closest("form, .window-content")?.querySelector(`.rpb-ask-peek[data-for="${sel.name}"]`);
      const uuid = sel.selectedOptions[0]?.dataset.uuid;
      if (!box) return;
      if (!uuid) { box.innerHTML = `<p class="rpb-dim">${t("Choice.AskPeek")}</p>`; return; }
      const doc = await getDoc(uuid);
      const desc = doc ? await enrich(doc.system?.description?.value ?? "", { relativeTo: doc }) : "";
      if (sel.selectedOptions[0]?.dataset.uuid !== uuid) return;
      box.innerHTML = `<header><img src="${esc(doc?.img ?? "")}" alt=""><b>${esc(doc?.name ?? "")}</b>
        <button type="button" data-open="${esc(uuid)}" data-tooltip="${esc(t("Choice.OpenSheet"))}"><i class="fa-solid fa-up-right-from-square"></i></button></header><div class="desc">${desc}</div>`;
    };
    const answers = await rpbDialog.prompt({
      window: { title: t("Ask.Title"), resizable: true },
      position: { width: qs.some(q => q.options.some(o => o.uuid)) ? 640 : 420 },
      classes: ["rpb-ask-dialog"],
      content,
      render: (_ev, dialog) => {
        const root = dialog?.element ?? dialog;
        root?.addEventListener?.("change", ev => { if (ev.target.matches?.("select[data-peek]")) showPeek(ev.target); });
        root?.addEventListener?.("click", async ev => {
          const b = ev.target.closest?.("[data-open]");
          if (b) { ev.preventDefault(); (await fromUuid(b.dataset.open))?.sheet?.render(true); }
        });
      },
      ok: { label: t("Common.Ok"), callback: (_ev, button) => qs.map((_q, n) => button.form?.elements?.[`q${n}`]?.value ?? "") },
      rejectClose: false
    }).catch(() => null);
    if (!answers) return;
    this.mutate(p => {
      qs.forEach((q, n) => { if (answers[n]) setPick(p, q.holder.key, q.rule, answers[n], q.holder.slug); });
    });
    await this.syncTradition();
    if (round < 3 && answers.some(Boolean)) return this.askChoices(uuid, round + 1, asked);
  }

  /** What is still open, and which fixed questions were left for PF2e to ask. */
  async pendingList(plan, upTo) {
    const lines = openItems(plan, upTo, this.idx).map(o => t(`Open.${o.key.includes("-") ? "slot" : o.key}`, { level: o.level, group: o.key.includes("-") ? this.groupLabel(o.key.split("-")[0], plan) : "" }));
    const refs = [plan.ancestry, plan.heritage, plan.background, plan.class, dualActive() ? plan.class2 : null, plan.deity, ...Object.entries(plan.feats).filter(([sl]) => slotLevel(sl) <= upTo).map(([, r]) => r)].filter(Boolean);
    let asks = 0;
    for (const ref of refs) {
      const doc = await getDoc(ref.uuid);
      const qs = await questionsOf(await questionHolders(doc, this.idx, upTo, ref.uuid, plan), plan, upTo, this.idx);
      asks += qs.filter(q => q.value === undefined || q.value === "").length;
    }
    return { lines, asks };
  }

  peek(uuid) {
    this.ui.detail = uuid;
    for (const el of this.element.querySelectorAll(".rpb-row.peek, .rpb-feature.peek, .rpb-slot .feat.peek")) el.classList.remove("peek");
    this.element.querySelector(`.rpb-row[data-uuid="${CSS.escape(uuid)}"]`)?.classList.add("peek");
    for (const el of this.element.querySelectorAll(`:is(.rpb-feature, .rpb-slot .feat)[data-uuid="${CSS.escape(uuid)}"]`)) el.classList.add("peek");
    let holder = this.element.querySelector(".rpb-detail");
    if (!holder) return this.render();
    holder.innerHTML = `<div class="rpb-detail-body" data-uuid="${uuid}"><p class="rpb-dim"><i class="fa-solid fa-spinner fa-spin"></i></p></div>`;
    holder.scrollTop = 0;
    this.fillDetail();
  }

  toggleBoost(row, a) {
    this.mutate(p => {
      const b = p.boosts;
      if (row === "anc-alt") {
        const list = b.ancestry.altPicks;
        const i = list.indexOf(a);
        if (i >= 0) list.splice(i, 1); else if (list.length < 2) list.push(a);
      } else if (row.startsWith("anc-")) {
        const k = row.slice(4);
        b.ancestry.slots[k] = b.ancestry.slots[k] === a ? undefined : a;
        if (!b.ancestry.slots[k]) delete b.ancestry.slots[k];
      } else if (row.startsWith("bg-")) {
        const k = row.slice(3);
        if (b.background[k] === a) delete b.background[k]; else b.background[k] = a;
      } else if (row === "class") {
        b.classKey = b.classKey === a ? null : a;
      } else if (row === "class2") {
        b.classKey2 = b.classKey2 === a ? null : a;
      } else if (row.startsWith("gab-")) {
        // Gradual: the boost of one level sits at its place in the group's list.
        const lv = Number(row.slice(4));
        const g = boostGroupAt(lv);
        const k = boostIndexAt(lv);
        if (!g || k === null) return;
        const list = (b.levels[g] ??= []);
        while (list.length < k) list.push(null);
        if (list[k] === a) list[k] = null;
        else if (!list.some((x, i) => i !== k && x === a)) list[k] = a;
        while (list.length && !ATTRS.includes(list[list.length - 1])) list.pop();
      } else if (row.startsWith("lv-")) {
        const lv = row.slice(3);
        const list = (b.levels[lv] ??= []).filter(x => ATTRS.includes(x));
        b.levels[lv] = list;
        const i = list.indexOf(a);
        if (i >= 0) list.splice(i, 1); else if (list.length < 4) list.push(a);
      }
    });
  }

  /* ---------------- events ---------------- */

  async onClick(ev) {
    const el = ev.target.closest("[data-a]");
    if (!el || el.disabled) return;
    const a = el.dataset.a;
    if (["search", "f-met", "f-legacy", "f-rarity", "f-boost", "f-flaw", "f-book", "f-general", "f-apl", "f-trait", "anc-alt", "ring", "plan-name", "char-name", "notes", "increase", "extra", "choice", "preview-level", "for-user", "f-alltrad", "cast-tradition", "cast-mode", "cast-attr"].includes(a)) return;
    ev.preventDefault();
    switch (a) {
      case "step":
        this.ui.step = el.dataset.step;
        this.ui.picker = null;
        this.ui.detail = null;
        this.ui.search = "";
        this.ui.limit = 200;
        if (this.ui.step === "ancestry") this.ui.sub = this.plan?.ancestry && !this.plan?.heritage ? "heritage" : "ancestry";
        if (this.ui.step === "class") this.ui.sub = el.dataset.sub === "class2" ? "class2" : "class";
        // what is chosen there, shown beside the list
        this.ui.detail = this.plan?.[["ancestry", "class"].includes(this.ui.step) ? this.ui.sub : this.ui.step]?.uuid ?? null;
        if (this.ui.step.startsWith("level-")) this.ui.previewLevel = Math.max(this.ui.previewLevel, Number(this.ui.step.slice(6)));
        this._sameView = false;
        return this.render();
      case "sub":
        this.ui.sub = el.dataset.sub;
        this.ui.detail = null;
        this.ui.search = "";
        this._sameView = false;
        return this.render();
      case "plan":
        this.ui.planId = el.dataset.id;
        this.ui.picker = null;
        this.ui.detail = null;
        return this.render();
      case "plan-menu": return this.planMenu();
      case "plan-share": return this.sharePlan();
      case "who": {
        const pick = await pickCharacter({ current: this.actor });
        return pick ? this.switchTo(pick === "new" ? null : pick) : null;
      }
      case "who-new": return this.switchTo(null);
      case "free-convert": return this.convertFree();
      case "rebuild": return this.rebuild();
      case "plan-del": return this.deletePlan();
      case "plan-active":
        await this.actor.setFlag(MID, "activePlan", this.plan.id);
        return this.render();
      case "compare": return openCompare(this.actor, this.plans, this.ui.previewLevel);
      case "familiar": return (await import("./familiar.mjs")).openFamiliar(this.actor);
      case "peek": return this.peek(el.dataset.uuid);
      case "choose": return this.choose(el.dataset.uuid);
      case "check": return this.tickSpell(el.dataset.uuid);
      case "to-chat": return this.toChat(el.dataset.uuid);
      case "edits-drop": {
        this.plans = this.plans.map(p => (p === this.plan ? { ...dropEdits(p, this.actor), updated: Date.now() } : p));
        this.saveSoon();
        return this.render();
      }
      case "rank":
        return this.mutate(p => { const to = Number(el.dataset.to); p.skills.ranks[el.dataset.skill] = to; if (p.sheet?.ranks) p.sheet.ranks[el.dataset.skill] = to; });
      case "slot": {
        const id = el.dataset.slot;
        this.ui.picker = { id, group: id.split("-")[0], level: slotLevel(id) };
        this.ui.tab = ["class", "class2"].includes(this.ui.picker.group) ? "class" : this.ui.picker.group === "general" ? "all" : null;
        this.ui.detail = this.plan.feats[id]?.uuid ?? null;
        this.ui.search = "";
        this.ui.limit = 200;
        this._sameView = false;
        return this.render();
      }
      case "slot-clear": return this.mutate(p => { delete p.feats[el.dataset.slot]; });
      case "choice-open": {
        const q = this._choiceQs.get(el.dataset.q);
        if (!q) return;
        const prev = { picker: this.ui.picker, detail: this.ui.detail, tab: this.ui.tab, search: this.ui.search, limit: this.ui.limit };
        const cur = q.options.find(o => o.value === String(this.currentChoice(q) ?? ""));
        this.ui.picker = { kind: "choice", id: "choice", q, prev };
        this.ui.detail = cur?.uuid ?? q.options.find(o => o.uuid)?.uuid ?? null;
        this.ui.tab = null; this.ui.search = ""; this.ui.limit = 500; this._sameView = false;
        return this.render();
      }
      case "peek-open": {
        const doc = await fromUuid(el.dataset.uuid);
        return doc?.sheet?.render(true);
      }
      case "picker-close":
        if (this.ui.picker?.kind === "choice") {
          Object.assign(this.ui, this.ui.picker.prev);
          this._sameView = false;
          return this.render();
        }
        this.ui.picker = null;
        this.ui.detail = null;
        this._sameView = false;
        return this.render();
      case "f-apopen": this.ui.apOpen = !this.ui.apOpen; return this.refreshBooks();
      case "f-apall": {
        const f = this.books, here = apLines(this.bookEntries).map(([l]) => l);
        f.aps = el.dataset.v ? [...new Set([...f.aps, ...here])] : f.aps.filter(l => !here.includes(l));
        return this.setBooks(f);
      }
      case "tab":
        this.ui.tab = el.dataset.tab;
        this.ui.limit = 200;
        return this.render();
      case "more":
        this.ui.limit += 300;
        return this.refreshList();
      case "boost": return this.toggleBoost(el.dataset.row, el.dataset.attr);
      case "extra-row": return this.recordExtra({ skill: el.dataset.skill, from: Number(el.dataset.from) || 0, to: Number(el.dataset.to) || 1, fixed: true });
      case "extra-add": return this.recordExtra({});
      case "extra-del":
        if (!this.actor || !this.editable) return;
        await removeExtraSkill(this.actor, el.dataset.id);
        return this.render();
      case "skill":
        return this.mutate(p => {
          const s = el.dataset.skill;
          const set = new Set(p.skills.trained);
          if (set.has(s)) set.delete(s); else set.add(s);
          p.skills.trained = [...set];
        });
      case "upload": return this.pickImage(el.dataset.kind);
      case "spell-pick":
        this.ui.picker = { kind: "spell", id: `spell-${el.dataset.level}`, level: Number(el.dataset.level) };
        this.ui.tab = el.dataset.kind ?? (Number(el.dataset.level) === 1 && !spellsAt(this.plan, 1).length ? "cantrip" : "spell");
        this.ui.detail = null; this.ui.search = ""; this.ui.limit = 200; this._sameView = false;
        return this.render();
      case "spell-setup": return this.spellSetup();
      case "grant-pick": {
        const key = el.dataset.key;
        if (!this._grants?.has(key)) return;
        this.ui.picker = { kind: "spell", grant: key, id: `grant-${key}`, level: Number(el.dataset.level) || 1 };
        this.ui.tab = null; this.ui.detail = null; this.ui.search = ""; this.ui.limit = 200; this._sameView = false;
        return this.render();
      }
      case "grant-opt": return this.toggleGrant(el.dataset.key, el.dataset.uuid);
      case "grant-del": return this.mutate(p => {
        const list = p.spells.grants?.[el.dataset.key];
        if (!list) return;
        p.spells.grants[el.dataset.key] = list.filter(r => r.uuid !== el.dataset.uuid);
        if (!p.spells.grants[el.dataset.key].length) delete p.spells.grants[el.dataset.key];
      });
      case "hb-cast": {
        const entry = this.idx.byUuid.get(el.dataset.uuid) ?? entryOf(this.idx, this.plan?.class);
        if (!(await editHomebrewCasting(entry, this.idx))) return;
        const d = casterDefaults(this.plan, this.idx);
        if (d && this.editable && !this.plan.spells?.casting?.tradition && d.tradition) {
          return this.mutate(p => { p.spells.casting = { tradition: d.tradition, mode: d.mode, attr: d.attr }; });
        }
        return this.render();
      }
      case "spell-resync": {
        const { syncActorClassSpells } = await import("../class-spells.mjs");
        const done = await syncActorClassSpells(this.actor, { manual: true });
        return ui.notifications.info(done.length ? t("Spells.Resynced", { list: done.join(", ") }) : t("Spells.ResyncNone"));
      }
      case "cast-found": {
        const d = casterDefaults(this.plan, this.idx);
        return this.mutate(p => { p.spells.casting = { tradition: el.dataset.trad, mode: d?.mode ?? p.spells.casting?.mode ?? "prepared", attr: d?.attr ?? p.spells.casting?.attr ?? "int" }; });
      }
      case "spell-del": return this.mutate(p => { p.spells.byLevel[el.dataset.level]?.splice(Number(el.dataset.i), 1); });
      case "cast-default": { const d = casterDefaults(this.plan, this.idx); return this.mutate(p => { p.spells.casting = { tradition: d.tradition ?? p.spells.casting?.tradition ?? null, mode: d.mode, attr: d.attr }; }); }
      case "increase-pick":
        return this.mutate(p => { const lv = el.dataset.level; if (p.skills.increases[lv] === el.dataset.skill) delete p.skills.increases[lv]; else p.skills.increases[lv] = el.dataset.skill; });
      case "extra-pick":
        return this.mutate(p => { const lv = el.dataset.level; if (p.skills.extra[lv] === el.dataset.skill) delete p.skills.extra[lv]; else p.skills.extra[lv] = el.dataset.skill; });
      case "create": return this.create();
      case "apply": return this.apply(el.dataset.mode);
    }
  }

  onInput(ev) {
    const el = ev.target;
    const a = el.dataset?.a;
    if (a === "search") {
      this.ui.search = el.value;
      this.ui.limit = 200;
      this.searchSoon();
    } else if (a === "plan-name") {
      this.mutate(p => { p.name = el.value; }, { rerender: false });
    } else if (a === "char-name") {
      this.mutate(p => { p.meta = { ...(p.meta ?? {}), charName: el.value }; }, { rerender: false });
    } else if (a === "notes") {
      this.mutate(p => { p.notes = el.value; }, { rerender: false });
    }
  }

  onChange(ev) {
    const el = ev.target;
    const a = el.dataset?.a;
    switch (a) {
      case "f-met": this.ui.onlyMet = el.checked; return this.refreshList();
      case "f-legacy": this.ui.legacy = !setting("hideLegacy", false) && el.checked; return this.refreshList();
      case "f-alltrad": this.ui.allTraditions = el.checked; return this.refreshList();
      case "cast-tradition": case "cast-mode": case "cast-attr":
        return this.mutate(p => {
          const def = casterDefaults(p, this.idx);
          const c = (p.spells.casting ??= { tradition: null, mode: def?.mode ?? "prepared", attr: def?.attr ?? "int" });
          c[{ "cast-tradition": "tradition", "cast-mode": "mode", "cast-attr": "attr" }[a]] = el.value || null;
          if (!c.tradition) p.spells.casting = null;
        });
      case "f-boost":
        if (el.checked) this.ui.attrBoost.add(el.dataset.attr); else this.ui.attrBoost.delete(el.dataset.attr);
        el.closest(".chip")?.classList.toggle("on", el.checked);
        return this.refreshList();
      case "f-flaw":
        this.ui.flaw = el.value;
        return this.refreshList();
      case "f-book": {
        const f = this.books;
        f.off = el.checked ? f.off.filter(k => k !== el.dataset.k) : [...new Set([...f.off, el.dataset.k])];
        return this.setBooks(f);
      }
      case "f-general": return this.setBooks({ ...this.books, general: el.checked });
      case "f-apl": {
        const f = this.books;
        f.aps = el.checked ? [...new Set([...f.aps, el.dataset.k])] : f.aps.filter(l => l !== el.dataset.k);
        return this.setBooks(f);
      }
      case "f-trait": this.ui.trait = { id: this.ui.picker?.id, v: el.value }; return this.refreshList();
      case "f-rarity":
        if (el.checked) this.ui.rarity.add(el.dataset.r); else this.ui.rarity.delete(el.dataset.r);
        el.closest(".chip")?.classList.toggle("on", el.checked);
        return this.refreshList();
      case "anc-alt": return this.mutate(p => { p.boosts.ancestry.alt = el.checked; });
      case "ring": return this.mutate(p => { p.meta = { ...(p.meta ?? {}), ring: el.checked }; }, { rerender: false });
      case "for-user": return this.mutate(p => { p.meta = { ...(p.meta ?? {}), userId: el.value || game.user.id }; }, { rerender: false });
      case "increase": return this.mutate(p => { if (el.value) p.skills.increases[el.dataset.level] = el.value; else delete p.skills.increases[el.dataset.level]; });
      case "extra": return this.mutate(p => { if (el.value) p.skills.extra[el.dataset.level] = el.value; else delete p.skills.extra[el.dataset.level]; });
      case "choice":
        this.mutate(p => {
          setPick(p, el.dataset.uuid, el.dataset.rule, el.value, el.dataset.slug || null);
        });
        return this.syncTradition();
      case "preview-level":
        this.ui.previewLevel = Number(el.value) || 1;
        return this.render();
    }
  }

  /* ---------------- plans ---------------- */

  async planMenu() {
    // From the sheet, a build from scratch (applied later by rebuilding the character), or a copy.
    const kinds = [["sheet", t("Plan.NewSheet"), "fa-user-pen"], ["free", t("Plan.NewFree"), "fa-flask"], ["copy", t("Plan.NewCopy"), "fa-copy"]];
    const choice = await rpbDialog.wait({
      window: { title: t("Plan.AddTitle") },
      content: `<p>${t("Plan.AddBody")}</p>`,
      buttons: kinds.map(([k, l, i]) => ({ action: k, label: l, icon: `fa-solid ${i}` })),
      rejectClose: false
    }).catch(() => null);
    if (!choice) return;
    const n = this.plans.length + 1;
    let plan;
    if (choice === "sheet") plan = planFromActor(this.actor, t("Plan.NumName", { n }));
    else if (choice === "free") plan = newPlan(t("Plan.FreeName", { n }), "free");
    else plan = clonePlan(this.plan, `${this.plan.name} (2)`);
    this.plans.push(plan);
    this.ui.planId = plan.id;
    this.ui.step = plan.base === "free" ? "ancestry" : "overview";
    await this.save();
    this.render();
  }

  async sharePlan() {
    const plan = this.plan;
    if (!plan) return;
    const acts = [["file", t("Share.File"), "fa-file-export"], ["code", t("Share.Code"), "fa-copy"]];
    if (this.editable) acts.push(["open", t("Share.Open"), "fa-file-import"], ["paste", t("Share.Paste"), "fa-paste"]);
    const choice = await rpbDialog.wait({
      window: { title: t("Share.Title") }, content: `<p>${t("Share.Body")}</p>`,
      buttons: acts.map(([k, l, i]) => ({ action: k, label: l, icon: `fa-solid ${i}` })), rejectClose: false
    }).catch(() => null);
    if (!choice) return;
    if (choice === "file") {
      const name = `${(plan.name || "build").replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "build"}.json`;
      return (foundry.utils.saveDataToFile ?? globalThis.saveDataToFile)(JSON.stringify(exportBuild(plan), null, 2), "application/json", name);
    }
    if (choice === "code") {
      const code = await buildCode(exportBuild(plan));
      try { await (game.clipboard?.copyPlainText?.(code) ?? navigator.clipboard.writeText(code)); ui.notifications.info(t("Share.Copied")); }
      catch { await rpbDialog.prompt({ window: { title: t("Share.Code") }, content: `<textarea rows="6" style="width:100%" readonly>${esc(code)}</textarea>`, rejectClose: false }).catch(() => null); }
      return;
    }
    let data = null;
    if (choice === "open") data = await pickFile();
    else {
      const text = await rpbDialog.prompt({
        window: { title: t("Share.Paste") }, content: `<textarea name="code" rows="6" style="width:100%" placeholder="RPB1.…"></textarea>`,
        ok: { label: t("Share.Import"), callback: (_e, b) => b.form.elements.code.value }, rejectClose: false
      }).catch(() => null);
      if (!text) return;
      data = await readCode(text);
      if (!data) { try { data = JSON.parse(text); } catch { data = null; } }
    }
    const fresh = importBuild(data);
    if (!fresh) return ui.notifications.warn(t("Share.Bad"));
    if (!fresh.name) fresh.name = t("Plan.FreeName", { n: this.plans.length + 1 });
    if (this.actor) {
      if (this.plans.length >= maxPlans()) return ui.notifications.warn(t("Share.Full", { n: maxPlans() }));
      this.plans.push(fresh);
    } else {
      const ok = await rpbDialog.confirm({ window: { title: t("Share.Title") }, content: `<p>${t("Share.Replace")}</p>`, rejectClose: false }).catch(() => false);
      if (!ok) return;
      this.plans = [fresh];
    }
    this.ui.planId = fresh.id;
    this.ui.step = "overview";
    await this.save();
    ui.notifications.info(t("Share.Imported", { name: fresh.name }));
    this.render();
  }

  /** A build from scratch → one that continues from the sheet; its picks for later levels are kept. */
  async convertFree() {
    const plan = this.plan;
    if (plan?.base !== "free" || !this.actor) return;
    const ok = await rpbDialog.confirm({ window: { title: t("Plan.Convert") }, content: `<p>${t("Plan.ConvertAsk", { name: esc(plan.name) })}</p>`, rejectClose: false }).catch(() => false);
    if (!ok) return;
    const fresh = toSheetPlan(plan, this.actor);
    this.plans = this.plans.map(p => (p.id === plan.id ? fresh : p));
    this.ui.step = "overview";
    await this.save();
    ui.notifications.info(t("Plan.Converted", { name: fresh.name }));
    this.render();
  }

  /** A build from scratch put on this character: the old build comes off, this one goes on up to the sheet's level. */
  async rebuild() {
    const actor = this.actor;
    const plan = this.plan;
    const blank = blankSheet(actor);   // an empty sheet is filled, not made over: no permission needed and nothing to lose
    if (!actor?.isOwner || plan?.base !== "free" || !(game.user.isGM || blank || setting("allowRebuild", true))) return;
    const level = actor.level;
    const loss = rebuildLoss(actor);
    const ok = await rpbDialog.confirm({
      window: { title: blank ? t("Overview.Create") : t("Plan.RebuildTitle", { name: plan.name }) },
      content: `${blank ? `<p>${t("Create.Confirm", { name: esc(actor.name), level })}</p>` : `<p>${t("Plan.RebuildBody", { actor: `<b>${esc(actor.name)}</b>`, level })}</p>
        <p><b>${t("Plan.RebuildLose")}:</b> ${esc(t("Plan.RebuildLoseList", { abc: loss.abc.join(", ") || "—", feats: loss.feats, spells: loss.spells }))}</p>
        <p class="hint">${t("Plan.RebuildKeep")}</p>`}${pendingHtml(await this.pendingList(plan, level))}<p class="hint">${t("Apply.Prompts")}</p>`,
      rejectClose: false
    }).catch(() => false);
    if (!ok) return;
    try {
      const done = await applyRebuild(actor, plan, { level, progress: msg => ui.notifications.info(msg) });
      ui.notifications.info(blank ? t("Create.Done", { name: actor.name }) : t("Plan.RebuildDone", { name: actor.name, n: done.length }));
      if (blank) actor.sheet?.render(true);
      this.plans = plansOf(actor).map(p => refreshSheetPlan(p, actor));
      this.ui.planId = plan.id;
      this.ui.step = "overview";
      this.render();
    } catch (err) {
      console.error(`${MID} | rebuild`, err);
      ui.notifications.error(`${t("Apply.Failed")} ${err.message ?? err}`);
    }
  }

  async deletePlan() {
    const plan = this.plan;
    const ok = await rpbDialog.confirm({ window: { title: t("Plan.Delete") }, content: `<p>${t("Plan.DeleteBody", { name: esc(plan.name) })}</p>`, rejectClose: false }).catch(() => false);
    if (!ok) return;
    this.plans = this.plans.filter(p => p.id !== plan.id);
    this.ui.planId = this.plans[0]?.id ?? null;
    await savePlans(this.actor, this.plans, activePlanId(this.actor) === plan.id ? this.ui.planId : undefined);
    this.render();
  }

  /* ---------------- pictures, creating, applying ---------------- */

  pickImage(kind) {
    if (!canUpload()) return ui.notifications.warn(t("Create.NoUpload"));
    const input = this.element.querySelector(".rpb-file");
    if (!input) return;
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      try {
        ui.notifications.info(t("Create.Uploading"));
        const path = await uploadImage(file, { kind, name: this.plan.meta?.charName || this.plan.name || game.user.name });
        this.mutate(p => { p.meta = { ...(p.meta ?? {}), [kind === "token" ? "tokenImg" : "img"]: path }; });
      } catch (err) {
        ui.notifications.error(`${t("Create.UploadFailed")} ${err.message ?? err}`);
      }
    };
    input.click();
  }

  async create() {
    const plan = this.plan;
    const meta = plan.meta ?? {};
    const level = Math.max(1, Math.min(20, Number(setting("startLevel", 1)) || 1));
    const name = meta.charName || t("Create.DefaultName");
    const pend = await this.pendingList(plan, level);
    const ok = await rpbDialog.confirm({
      window: { title: t("Overview.Create") },
      content: `<p>${t("Create.Confirm", { name: esc(name), level })}</p>${pendingHtml(pend)}`,
      rejectClose: false
    }).catch(() => false);
    if (!ok) return;
    try {
      ui.notifications.info(t("Create.Working"));
      const actor = await requestActor({ name, img: meta.img || null, tokenImg: meta.tokenImg || null, ring: meta.ring !== false, userId: meta.userId || game.user.id });
      await applyCreation(actor, plan, { level, progress: msg => ui.notifications.info(msg) });
      await clearDraft();   // the next "new" starts empty (a GM's too, after making one for a player)
      ui.notifications.info(t("Create.Done", { name: actor.name }));
      this.close();
      actor.sheet?.render(true);
    } catch (err) {
      console.error(`${MID} | create`, err);
      ui.notifications.error(`${t("Create.Failed")} ${err.message ?? err}`);
    }
  }

  async apply(mode) {
    const actor = this.actor;
    const plan = this.plan;
    if (!actor?.isOwner || plan.base !== "sheet") return;
    const upTo = mode === "next" ? actor.level + 1 : actor.level;
    if (upTo > 20) return;
    const pending = await pendingUpTo(actor, plan, upTo);
    const list = [
      ...(mode === "next" ? [t("Apply.Raised", { level: upTo })] : []),
      ...pending.swaps.map(x => `${x.key === "pick" ? t("Detail.Choices") : this.partLabel(x.key, plan)}: ${x.from === x.to ? t("Edit.Other", { name: x.to }) : `${x.from ?? t("Edit.None")} → ${x.to ?? t("Edit.None")}`}`),
      ...pending.boosts.map(lv => t("Apply.Boosts", { level: lv })),
      ...pending.skills.map(s => t("Apply.Skill", { skill: skillLabel(s.slug), rank: rankLabel(s.to) })),
      ...pending.feats.map(f => {
        const r = (pending.replace ?? []).find(x => x.slot === f.slot);
        return `${t(`Group.${f.slot.split("-")[0]}`)} Lv ${slotLevel(f.slot)}: ${r ? `${r.from} → ` : ""}${f.name}`;
      }),
      ...(pending.spells ?? []).map(r => `${t("Spells.One")}: ${r.name}`),
      ...(pending.grants ?? []).map(n => `${t("Spells.One")}: ${n}`)
    ];
    const full = pending.skipped?.length ? t("Apply.SkillsFull", { skills: [...new Set(pending.skipped.map(s => skillLabel(s.skill)))].join(", ") }) : "";
    if (!list.length) return full ? ui.notifications.warn(full) : ui.notifications.info(t("Apply.Nothing"));
    const ok = await rpbDialog.confirm({
      window: { title: t("Apply.Title", { level: upTo }) },
      content: `<p>${t(pending.swaps.length || pending.replace.length || pending.skills.some(s => s.to < s.from) ? "Edit.Body" : "Apply.Body")}</p><ul>${list.map(x => `<li>${esc(x)}</li>`).join("")}</ul>${pending.swaps.some(x => x.key === "class" && x.from !== x.to && x.from) ? `<p class="hint">${t("Edit.ClassKeeps")}</p>` : ""}${pendingHtml(await this.pendingList(plan, upTo))}${full ? `<p class="hint">${esc(full)}</p>` : ""}<p class="hint">${t("Apply.Prompts")}</p>`,
      rejectClose: false
    }).catch(() => false);
    if (!ok) return;
    try {
      const done = await applyUpTo(actor, plan, upTo, { raiseLevel: mode === "next" });
      ui.notifications.info(t("Apply.Done", { n: done.length }));
      this.plans = plansOf(actor).map(p => refreshSheetPlan(p, actor));
      this.ui.previewLevel = Math.max(this.ui.previewLevel, actor.level);
      this.render();
    } catch (err) {
      console.error(`${MID} | apply`, err);
      ui.notifications.error(`${t("Apply.Failed")} ${err.message ?? err}`);
    }
  }
}

/** The window title's name part ("— 카르둔") a shade quieter. Foundry writes the title as plain text: done again after each render. */
function dressTitle(root) {
  const h = root?.querySelector?.(".window-header .window-title");
  if (!h || h.querySelector(".rpb-ttl-sub")) return;
  const text = h.textContent ?? "";
  const i = text.indexOf(" — ");
  if (i <= 0) return;
  const sub = h.ownerDocument.createElement("small");
  sub.className = "rpb-ttl-sub";
  sub.textContent = text.slice(i + 1);
  h.textContent = `${text.slice(0, i)} `;
  h.append(sub);
}

function pendingHtml({ lines, asks }) {
  if (!lines.length && !asks) return "";
  return `<div class="rpb-pending"><b><i class="fa-solid fa-triangle-exclamation"></i> ${t("Pending.Title")}</b>
    ${lines.length ? `<ul>${lines.map(l => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}
    ${asks ? `<p>${t("Pending.Asks", { n: asks })}</p>` : ""}<p class="hint">${t("Pending.Hint")}</p></div>`;
}

/* ---------------- stats block (overview and compare) ---------------- */

export function statsHtml(st) {
  if (!st) return "";
  if (st.error) return `<p class="rpb-dim">${t("Overview.StatsError")} <small>${esc(st.error)}</small></p>`;
  const rank = r => (r ? `<small class="rk r${r}">${esc(rankLabel(r).slice(0, 2))}</small>` : "");
  const line = (label, v, r) => `<div class="stat"><span>${esc(label)}</span><b>${esc(v)}</b>${rank(r)}</div>`;
  const saves = ["fortitude", "reflex", "will"].map(k => line(game.i18n.localize(CONFIG.PF2E.saves?.[k] ?? k), signed(st.saves[k]?.mod ?? 0), st.saves[k]?.rank)).join("");
  const attrs = ATTRS.map(a => `<div class="attr"><small data-tooltip="${esc(attrLabel(a))}">${esc(attrLabel(a))}</small><b>${signed(st.attrs[a])}</b></div>`).join("");
  const skills = skillSlugs().filter(s => (st.skills[s]?.rank ?? 0) > 0).map(s => `<span class="sk r${st.skills[s].rank}">${esc(skillLabel(s))} <em>${signed(st.skills[s].mod)}</em></span>`).join("");
  return `<div class="rpb-statgrid">
      ${line(t("Stat.HP"), st.hp)}${line(t("Stat.AC"), st.ac)}${line(game.i18n.localize("PF2E.PerceptionLabel"), signed(st.perception?.mod ?? 0), st.perception?.rank)}
      ${saves}${st.classDC ? line(t("Stat.ClassDC"), st.classDC) : ""}${st.speed ? line(t("Stat.Speed"), st.speed) : ""}
    </div>
    <div class="rpb-attrs">${attrs}</div>
    <div class="rpb-skillchips">${skills}</div>
    <p class="rpb-hint">${t("Stat.Note")}</p>`;
}

let open = new Map();
/** The character changed (sheet, items, records): its open builder draws again. */
export function actorChanged(actor) {
  const app = open.get(actor?.id);
  if (app?.actor === actor) app.followSheet();
}

/** Draw open builders again — with fresh lists when the index was read again (packs or world items changed). */
export async function refreshBuilders() {
  for (const app of open.values()) {
    if (!app.rendered) continue;
    if (app.idx && cachedIndex() !== app.idx) {
      try { app.idx = await loadIndex(); } catch (err) { console.warn(`${MID} | reload`, err); }
    }
    app.render();
  }
}

function alignmentHtml(entry) {
  const alignment = entry.deityAlignment ?? deityAlignment(entry);
  return alignment ? `<span class="rpb-alignment ${alignment.axis}" data-tooltip="${esc(t("DeityAlignment.Hint", { alignment: alignment.code }))}">${esc(t(`DeityAlignment.${alignment.axis}`))}</span>` : "";
}

function divineHtml(e) {
  if (e.type !== "deity") return "";
  const font = (e.font ?? []).map(f => `<span class="rpb-alignment ${f === "heal" ? "good" : "evil"}">${esc(t(`Deity.Font.${f}`))}</span>`).join("");
  const s = e.sanctification;
  return font + (s?.what?.length ? `<span class="rpb-alignment neutral">${esc(s.what.map(w => traitLabel(w)).join("·"))}${s.modal === "must" ? ` ${esc(t("Deity.Must"))}` : ""}</span>` : "");
}

export function openBuilder(actor = null, { position = null } = {}) {
  const key = actor?.id ?? "new";
  const existing = open.get(key);
  if (existing?.rendered) { existing.bringToFront?.(); return existing; }
  const app = new BuilderApp({ actor, position });
  open.set(key, app);
  app.render(true);
  return app;
}
