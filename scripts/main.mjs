import { MID, esc, setting, t } from "./util.mjs";
import { installCalmTooltips } from "./tips.mjs";
import { loadIndex, invalidateIndex, worldItemChanged } from "./data.mjs";
import { activePlanId, plansOf, refreshSheetPlan } from "./plan.mjs";
import { pendingUpTo } from "./apply.mjs";
import { canCreateMore, charactersFor, initSocket } from "./create.mjs";
import { maybeRecommend } from "./translation.mjs";
import { actorChanged, openBuilder, refreshBuilders } from "./ui/builder.mjs";
import { installExtraSkills } from "./extra-skills.mjs";
import { rpbDialog } from "./ui/dialog.mjs";
import { openCompare } from "./ui/compare.mjs";
import { openFamiliar } from "./ui/familiar.mjs";
import { pickCharacter } from "./ui/characters.mjs";
import { forgetQueryIndex, installChoiceHooks } from "./choices.mjs";
import { syncActorClassSpells, withSpellLock } from "./class-spells.mjs";
import { dropGranted } from "./innate.mjs";
import { registerSettingsMenu } from "./settings-sections.mjs";
import { followScheme, refreshLooks, wear } from "./look.mjs";

/* Rutz's PF2e Character Builder, entry point. Opens from the Actors sidebar, the character sheet's header, the Rutz PF2e HUD's bar or game.rutzBuilder.open(actor); a player without a character is offered it at login; a level-up posts a card with a button to apply the plan. */

function registerSettings() {
  // Every setting is config: false: the builder's own settings window (settings-sections.mjs) shows them.
  const s = (key, data) => game.settings.register(MID, key, { config: false, scope: "world", ...data });
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  // — players & permissions
  s("charactersPerPlayer", { name: t("Settings.PerPlayer"), hint: t("Settings.PerPlayerHint"), type: Number, default: 1, range: { min: 0, max: 10, step: 1 } });
  s("ownership", {
    name: t("Settings.Ownership"), hint: t("Settings.OwnershipHint"), type: String, default: "world",
    choices: { world: t("Settings.OwnWorld"), NONE: t("Settings.OwnNone"), LIMITED: t("Settings.OwnLimited"), OBSERVER: t("Settings.OwnObserver"), OWNER: t("Settings.OwnOwner") }
  });
  s("promptNewPlayers", { name: t("Settings.PromptNew"), hint: t("Settings.PromptNewHint"), type: Boolean, default: true });
  s("allowLevelUp", { name: t("Settings.AllowLevelUp"), hint: t("Settings.AllowLevelUpHint"), type: Boolean, default: true });
  s("allowRebuild", { name: t("Settings.AllowRebuild"), hint: t("Settings.AllowRebuildHint"), type: Boolean, default: true });
  // — new characters
  s("startLevel", { name: t("Settings.StartLevel"), type: Number, default: 1, range: { min: 1, max: 20, step: 1 } });
  s("folder", { name: t("Settings.Folder"), hint: t("Settings.FolderHint"), type: String, default: "" });
  s("imageFolder", { name: t("Settings.ImageFolder"), hint: t("Settings.ImageFolderHint"), type: String, default: "" });
  // — what the lists show
  s("rarityLimit", { name: t("Settings.Rarity"), hint: t("Settings.RarityHint"), type: String, default: "all", choices: { all: t("Settings.RarityAll"), uncommon: t("Settings.RarityUncommon"), common: t("Settings.RarityCommon") } });
  s("hideLegacy", { name: t("Settings.HideLegacy"), hint: t("Settings.HideLegacyHint"), type: Boolean, default: false,
    onChange: refreshBuilders });
  s("tidyChoices", { name: t("Settings.TidyChoices"), hint: t("Settings.TidyChoicesHint"), type: Boolean, default: true });
  // — plans & level-up
  s("maxPlans", { name: t("Settings.MaxPlans"), type: Number, default: 5, range: { min: 1, max: 10, step: 1 } });
  s("levelUpCard", { name: t("Settings.LevelUpCard"), hint: t("Settings.LevelUpCardHint"), type: Boolean, default: true });
  // — spells, with the table rules for daily slots (the builder raises slots only — a number set by hand stays)
  s("levelCantrips", { name: t("Settings.LevelCantrips"), hint: t("Settings.LevelCantripsHint"), type: Boolean, default: true });
  s("autoClassSpells", { name: t("Settings.AutoClassSpells"), hint: t("Settings.AutoClassSpellsHint"), type: Boolean, default: true });
  s("slotClassBonus", { name: t("Settings.SlotClassBonus"), hint: t("Settings.SlotClassBonusHint"), type: Number, default: 0, range: { min: 0, max: 4, step: 1 }, onChange: refreshBuilders });
  s("slotArchetype", { name: t("Settings.SlotArchetype"), hint: t("Settings.SlotArchetypeHint"), type: String, default: "0",
    choices: { 0: t("Settings.SlotArchetypeOff"), 1: t("Settings.SlotArchetypeN", { n: 1 }), 2: t("Settings.SlotArchetypeN", { n: 2 }), 3: t("Settings.SlotArchetypeN", { n: 3 }), 4: t("Settings.SlotArchetypeN", { n: 4 }) } });
  s("slotStrays", { name: t("Settings.SlotStrays"), hint: t("Settings.SlotStraysHint"), type: Boolean, default: true });
  // — compendiums & translation (the pack chooser opens from a button in the settings window)
  //  A legacy typed pack list (comma-separated) is still read; the pack chooser shows it as ticks and clears it on save.
  game.settings.register(MID, "packs", { name: t("Settings.Packs"), hint: t("Settings.PacksHint"), scope: "world", config: false, type: String, default: "", onChange: () => { invalidateIndex(); forgetQueryIndex(); } });
  s("translationModule", { name: t("Settings.TrModule"), hint: t("Settings.TrModuleHint"), type: String, default: "" });
  s("translationUrl", { name: t("Settings.TrUrl"), hint: t("Settings.TrUrlHint"), type: String, default: "" });
  // — not shown
  game.settings.register(MID, "packRules", { scope: "world", config: false, type: Object, default: { include: [], exclude: [] } });
  game.settings.register(MID, "homebrewCasting", { scope: "world", config: false, type: Object, default: {}, onChange: () => refreshBuilders() });
  game.settings.register(MID, "worldItems", { scope: "world", config: false, type: String, default: "all",
    onChange: () => { invalidateIndex(); refreshBuilders(); } });
  game.settings.register(MID, "translationNoticeSeen", { scope: "client", config: false, type: Boolean, default: false });
  game.settings.register(MID, "books", { scope: "client", config: false, type: Object, default: {} });   // the background list's book filter (books.mjs)
  game.settings.register(MID, "theme", { scope: "client", config: false, type: String, default: "", onChange: () => refreshLooks() });   // the palette button (ui/theme-menu.mjs)
  // (20261219: the look and tone settings of 12-14 are gone; look.mjs themeNow() still starts from what a computer kept of them)
  void L;
}

/* ---------------- where it opens from ---------------- */

function targetFor(user = game.user) {
  const controlled = canvas?.tokens?.controlled?.[0]?.actor;
  if (controlled?.type === "character" && controlled.isOwner) return controlled;
  if (user.character?.type === "character") return user.character;
  return null;
}

function directoryButton(app, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  const header = root?.querySelector(".header-actions, .directory-header .action-buttons");
  if (!header || header.querySelector(".rpb-dir")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "rpb-dir";
  const making = !targetFor() && canCreateMore() && (game.user.isGM || !charactersFor().length);
  btn.innerHTML = `<i class="fa-solid fa-compass-drafting"></i> ${esc(making ? t("Dir.Create") : t("Dir.Builder"))}`;
  btn.addEventListener("click", ev => {
    ev.preventDefault();
    openFromDirectory();
  });
  placeDirButton(header, btn, 1);
}

/** The Actors list's button: the selected token's or the assigned character; else, with more than one way to go (several characters, or one and room for another), ask which. */
async function openFromDirectory() {
  const mine = targetFor();
  if (mine || game.user.isGM) return openBuilder(mine);
  const list = charactersFor();
  if (!list.length) return openBuilder(null);
  if (list.length === 1 && !canCreateMore()) return openBuilder(list[0]);
  const pick = await pickCharacter();
  if (pick) openBuilder(pick === "new" ? null : pick);
}

/** Rutz modules' buttons over the Actors list share one row (two side by side, one alone full width); each module adds the same row, so load order doesn't matter. */
function placeDirButton(header, btn, order) {
  let row = header.querySelector(":scope > .rutz-dir-row");
  if (!row) {
    row = document.createElement("div");
    row.className = "rutz-dir-row";
    header.appendChild(row);
  }
  btn.style.order = String(order);
  row.appendChild(btn);
}

function sheetButtonV1(sheet, buttons) {
  const actor = sheet.actor ?? sheet.document;
  if (actor?.type === "familiar" && (actor.isOwner || game.user.isGM)) {
    buttons.unshift({ label: t("Fam.Short"), class: "rpb-fam-open", icon: "fa-solid fa-feather fa-fw", onclick: () => openFamiliar(actor) });
    return;
  }
  if (actor?.type !== "character" || !(actor.isOwner || game.user.isGM)) return;
  buttons.unshift({ label: t("Sheet.Button"), class: "rpb-sheet-btn", icon: "fa-solid fa-compass-drafting fa-fw", onclick: () => openBuilder(actor) });
}

function sheetButtonV2(app, controls) {
  const actor = app.document ?? app.actor;
  if (actor?.documentName === "Actor" && actor.type === "familiar" && (actor.isOwner || game.user.isGM) && !controls.some(c => c.action === "rpbFam")) {
    controls.unshift({ icon: "fa-solid fa-feather fa-fw", label: t("Fam.Short"), action: "rpbFam", onClick: () => openFamiliar(actor) });
    app.options.actions ??= {};
    app.options.actions.rpbFam ??= () => openFamiliar(actor);
    return;
  }
  if (actor?.documentName !== "Actor" || actor.type !== "character" || !(actor.isOwner || game.user.isGM)) return;
  if (controls.some(c => c.action === "rpbOpen")) return;
  controls.unshift({ icon: "fa-solid fa-compass-drafting fa-fw", label: t("Sheet.Button"), action: "rpbOpen", onClick: () => openBuilder(actor) });
  app.options.actions ??= {};
  app.options.actions.rpbOpen ??= () => openBuilder(actor);
}

/* ---------------- level-up card ---------------- */

const levelBefore = new Map();

function onPreUpdateActor(actor, changed) {
  const lv = foundry.utils.getProperty(changed, "system.details.level.value");
  if (lv !== undefined) levelBefore.set(actor.id, actor.level);
}

async function onUpdateActor(actor, changed, options, userId) {
  if (userId !== game.user.id || options?.rpbApply || actor.type !== "character") return;
  const lv = foundry.utils.getProperty(changed, "system.details.level.value");
  const before = levelBefore.get(actor.id);
  levelBefore.delete(actor.id);
  if (lv === undefined || before === undefined || lv <= before || setting("levelUpCard", true) === false) return;
  const plans = plansOf(actor);
  const plan = plans.find(p => p.id === activePlanId(actor)) ?? plans.find(p => p.base === "sheet");
  if (!plan) return;
  await loadIndex();
  const fresh = refreshSheetPlan(plan, actor);
  const pending = await pendingUpTo(actor, fresh, actor.level);
  if (pending.empty) return;
  const owners = game.users.filter(u => actor.testUserPermission(u, "OWNER")).map(u => u.id);
  const items = [
    ...pending.boosts.map(l => t("Apply.Boosts", { level: l })),
    ...pending.skills.map(s => `${game.i18n.localize(CONFIG.PF2E.skills?.[s.slug]?.label ?? s.slug)} → ${game.i18n.localize(`PF2E.ProficiencyLevel${s.to}`)}`),
    ...pending.feats.map(f => f.name),
    ...(pending.spells ?? []).map(r => `${t("Spells.One")}: ${r.name}`),
    ...(pending.grants ?? []).map(n => `${t("Spells.One")}: ${n}`)
  ];
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    whisper: owners,
    content: `<div class="rpb-card-msg"><header><i class="fa-solid fa-angles-up"></i> ${t("Card.Title", { name: esc(actor.name), level: actor.level })}</header>
      <p>${t("Card.Body", { plan: esc(fresh.name) })}</p><ul>${items.map(i => `<li>${esc(i)}</li>`).join("")}</ul>
      <div class="btns"><button type="button" data-rpb="apply" data-actor="${actor.uuid}"><i class="fa-solid fa-wand-magic-sparkles"></i> ${t("Card.Apply")}</button>
      <button type="button" data-rpb="open" data-actor="${actor.uuid}"><i class="fa-solid fa-compass-drafting"></i> ${t("Card.Open")}</button></div></div>`,
    flags: { [MID]: { levelUp: { actor: actor.uuid, level: actor.level } } }
  });
}

async function quickApply(actor) {
  const app = openBuilder(actor);
  for (let i = 0; i < 100 && !app.idx; i++) await new Promise(r => setTimeout(r, 100));
  const active = activePlanId(actor);
  if (active && app.plans.some(p => p.id === active)) app.ui.planId = active;
  app.ui.step = "overview";
  app.render();
  return app.apply("current");
}

function wireCards(message, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || !message.getFlag?.(MID, "levelUp")) return;
  for (const btn of root.querySelectorAll("[data-rpb]")) {
    const actor = fromUuidSync(btn.dataset.actor);
    if (!actor?.isOwner) { btn.disabled = true; continue; }
    btn.addEventListener("click", ev => {
      ev.preventDefault();
      if (btn.dataset.rpb === "apply") quickApply(actor); else openBuilder(actor);
    });
  }
}

/* ---------------- first login ---------------- */

function offerToNewPlayer() {
  if (game.user.isGM || game.user.character || charactersFor().length || !setting("promptNewPlayers", true) || !canCreateMore()) return;
  setTimeout(async () => {
    const ok = await rpbDialog.confirm({
      window: { title: t("Welcome.Title"), icon: "fa-solid fa-compass-drafting" },
      content: `<p>${t("Welcome.Body")}</p>`,
      yes: { label: t("Welcome.Yes") }, no: { label: t("Welcome.Later") },
      rejectClose: false
    }).catch(() => false);
    if (ok) openBuilder(null);
  }, 2500);
}

/* ---------------- hooks ---------------- */

// Choices with a number in them: translations aren't loaded during init, so they are filled in here.
Hooks.once("i18nInit", () => {
  const conf = game.settings.settings.get(`${MID}.slotArchetype`);
  if (conf) conf.choices = { 0: t("Settings.SlotArchetypeOff"), ...Object.fromEntries([1, 2, 3, 4].map(n => [n, t("Settings.SlotArchetypeN", { n })])) };
});

Hooks.once("init", () => {
  // Another system's world: nothing is set up (the manifest already limits this module to PF2e).
  if (game.system.id !== "pf2e" && game.system.id !== "sf2e") return;
  registerSettings();
  // Foundry's settings list: one button, the builder's settings window
  registerSettingsMenu();
  // skill ranks gained outside the build: records, the live notice and its chat card
  installExtraSkills();
});

Hooks.once("ready", () => {
  if (game.system.id !== "pf2e" && game.system.id !== "sf2e") return;
  installCalmTooltips();
  installChoiceHooks();
  initSocket();
  Hooks.on("renderActorDirectory", directoryButton);
  Hooks.on("getActorSheetHeaderButtons", sheetButtonV1);
  Hooks.on("getHeaderControlsApplicationV2", sheetButtonV2);
  Hooks.on("preUpdateActor", onPreUpdateActor);
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("renderChatMessageHTML", wireCards);
  // the module's chat cards in the builder's face (the chat keeps its own colours)
  Hooks.on("renderChatMessageHTML", (_m, html) => {
    const root = html instanceof HTMLElement ? html : html?.[0];
    for (const el of root?.querySelectorAll?.(".rpb-card-msg, .rpb-chat-card") ?? []) wear(el, { chat: true });
  });
  followScheme();
  // An open builder follows its character (ranks, level, out-of-build records; not its own plan saves).
  Hooks.on("updateActor", (actor, changed) => {
    const f = changed?.flags?.[MID] ?? {};
    if (changed?.system?.skills || changed?.system?.details?.level || changed?.system?.build || "extraSkills" in f) actorChanged(actor);
  });
  const itemChanged = item => { if (item.actor?.type === "character" && ["feat", "ancestry", "heritage", "background", "class", "deity"].includes(item.type)) actorChanged(item.actor); };
  Hooks.on("createItem", itemChanged);
  Hooks.on("deleteItem", itemChanged);
  // Homebrew made or edited in the world's Items tab: the lists read it again (once per burst of edits).
  let relist = null;
  const worldEdit = item => {
    if (!worldItemChanged(item)) return;
    clearTimeout(relist);
    relist = setTimeout(refreshBuilders, 600);
  };
  Hooks.on("createItem", worldEdit);
  Hooks.on("updateItem", worldEdit);
  Hooks.on("deleteItem", worldEdit);
  // Feats, class features and heritages gained on the sheet: their spells too (once per burst of new items).
  const soon = new Map();
  Hooks.on("createItem", (item, _options, userId) => {
    const actor = item.actor;
    if (userId !== game.user.id || !["feat", "heritage"].includes(item.type) || actor?.type !== "character" || !setting("autoClassSpells", true)) return;
    clearTimeout(soon.get(actor.id));
    soon.set(actor.id, setTimeout(async () => {
      soon.delete(actor.id);
      try {
        const done = await syncActorClassSpells(actor);
        if (done.length) ui.notifications.info(t("Spells.Resynced", { list: done.join(", ") }));
      } catch (err) { console.warn(`${MID} | class spells`, err); }
    }, 800));
  });
  // An item taken off the sheet (a feat retrained, a heritage replaced): the spells the builder added for it go too.
  const gone = new Map();
  Hooks.on("deleteItem", (item, _options, userId) => {
    const actor = item.actor;
    if (userId !== game.user.id || !["feat", "heritage", "ancestry", "background"].includes(item.type) || actor?.type !== "character" || !setting("autoClassSpells", true)) return;
    const ids = gone.get(actor.id) ?? { list: [], timer: 0 };
    ids.list.push(item.id);
    clearTimeout(ids.timer);
    ids.timer = setTimeout(() => {
      gone.delete(actor.id);
      withSpellLock(actor, () => dropGranted(actor, ids.list)).catch(err => console.warn(`${MID} | granted spells`, err));
    }, 300);
    gone.set(actor.id, ids);
  });
  ui.actors?.render?.();
  game.rutzBuilder = {
    open: openBuilder,
    familiar: openFamiliar,
    compare: actor => openCompare(actor, plansOf(actor), actor?.level ?? 1),
    quickApply,
    reloadIndex: () => { invalidateIndex(); return loadIndex(); }
  };
  maybeRecommend();
  offerToNewPlayer();
  console.log(`${MID} | ready`);
});
