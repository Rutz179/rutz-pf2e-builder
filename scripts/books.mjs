/*
 * Which kind of book an entry is from, read from its publication title (PF2e's own data has no such field): "lost" (Lost Omens), "society" (Pathfinder Society),
 * "ap" (Adventure Paths with their player's guides, stand-alone adventures, one-shots and comics; line = which one) or "book" (rulebooks and anything else: homebrew, other publishers).
 */

/** Adventure Path volumes that are only numbered in the data ("Pathfinder #150: Broken Promises"): [first, last, line]. */
const VOLUMES = [
  [145, 150, "Age of Ashes"], [151, 156, "Extinction Curse"], [157, 162, "Agents of Edgewatch"], [163, 165, "Abomination Vaults"], [166, 168, "Fists of the Ruby Phoenix"],
  [169, 174, "Strength of Thousands"], [175, 177, "Quest for the Frozen Flame"], [178, 180, "Outlaws of Alkenstar"], [181, 186, "Blood Lords"], [187, 189, "Gatewalkers"],
  [190, 192, "Stolen Fate"], [193, 195, "Sky King's Tomb"], [196, 199, "Season of Ghosts"], [200, 200, "Seven Dooms for Sandpoint"], [201, 203, "Wardens of Wildwood"],
  [204, 206, "Curtain Call"], [207, 209, "Triumph of the Tusk"], [210, 212, "Spore War"], [213, 215, "Shades of Blood"], [216, 218, "Myth-Speaker"], [219, 220, "Revenge of the Runelords"]
];
/** Lines whose title alone doesn't say "adventure" (hardcovers), and one spelled wrong in PF2e's data. */
const TITLES = ["Kingmaker", "The Dead God's Hand", "Claws of the Tyrant", "Hellbreakers", "Hell's Destiny", "Bastion of Blasphemies", "Vaultlines"];
const FIX = { vautlines: "Vaultlines" };
const flat = s => s.toLowerCase().replace(/’/g, "'");
const LINES = new Map([...VOLUMES.map(v => v[2]), ...TITLES].map(n => [flat(n), n]));
/** One spelling per line ("Triumph of The Tusk" is "Triumph of the Tusk"). */
const lineName = s => { const n = s.trim(); return LINES.get(flat(n)) ?? FIX[flat(n)] ?? n; };

export const BOOK_KINDS = ["book", "lost", "society"];
const memo = new Map();

/** A publication title → { kind, line } (line only for "ap"). */
export function bookOf(title) {
  const key = String(title ?? "");
  let out = memo.get(key);
  if (!out) memo.set(key, out = read(key));
  return out;
}

function read(title) {
  const ap = line => ({ kind: "ap", line: lineName(line) });
  const s = title.trim().replace(/^(Pathfinder|Starfinder)\s+/i, "").replace(/\s*\((Remastered)\)$/i, "").replace(/\s+Hardcover Compilation$/i, "");
  if (/^Lost Omens\b/i.test(s)) return { kind: "lost", line: null };
  if (/\bSociety\b|^Organized Play\b/i.test(s)) return { kind: "society", line: null };
  let m;
  if ((m = /^(.+?)\s+Player['’]s Guide$/i.exec(s)) && flat(m[1]) !== "advanced") return ap(m[1]);   // (the Advanced Player's Guide is a rulebook)
  if ((m = /^(?:Adventure Path\s+)?#(\d+)(?::\s*(.+))?$/i.exec(s))) {
    const n = Number(m[1]), v = VOLUMES.find(([a, b]) => n >= a && n <= b);
    return ap(v ? v[2] : `#${n}${m[2] ? ` ${m[2]}` : ""}`);
  }
  if ((m = /^(?:Adventure(?: Path)?|One-Shot(?:\s+#\d+)?):\s*(.+)$/i.exec(s))) return ap(m[1]);
  if ((m = /^(.+?)\s+#\d+$/.exec(s))) return ap(m[1]);   // a comic's issue
  if (LINES.has(flat(s))) return ap(s);
  return { kind: "book", line: null };
}

/** The adventure lines among these entries: [[line, how many]], by name. */
export function apLines(entries) {
  const n = new Map();
  for (const e of entries ?? []) { const b = bookOf(e.source); if (b.kind === "ap") n.set(b.line, (n.get(b.line) ?? 0) + 1); }
  return [...n].sort((a, b) => a[0].replace(/^The /, "").localeCompare(b[0].replace(/^The /, ""), "en"));
}

/** A stored filter made whole: { off: kinds not shown, general: what isn't from an adventure, aps: adventure lines shown }. */
export function bookFilter(v) {
  const one = typeof v?.ap === "string" && !["all", "none"].includes(v.ap) ? [v.ap] : [];
  return { off: Array.isArray(v?.off) ? v.off.filter(k => BOOK_KINDS.includes(k)) : [], general: v?.general !== false, aps: Array.isArray(v?.aps) ? v.aps.filter(l => typeof l === "string") : one };
}

/** Does this entry show under the filter? */
export function bookShown(e, f) {
  const b = bookOf(e.source);
  return b.kind === "ap" ? f.aps.includes(b.line) : f.general && !f.off.includes(b.kind);
}

const CORE_BOOKS = ["Pathfinder Player Core", "Pathfinder Player Core 2", "Pathfinder GM Core"];
const CORE_DEITIES = new Set("abadar,arazni,asmodeus,calistria,cayden-cailean,desna,erastil,gorum,gozreh,iomedae,irori,lamashtu,nethys,norgorber,pharasma,rovagug,sarenrae,shelyn,torag,urgathoa,zon-kuthon".split(","));
const KIND_RANK = { book: 10, lost: 20, society: 30, ap: 40 };

/** Where an entry sorts in a list grouped by book: the core deities (group ""), the core rulebooks, other rulebooks, Lost Omens, Society, adventures. */
export function bookGroup(e) {
  if (e.type === "deity" && CORE_DEITIES.has(e.slug)) return { rank: -1, group: "" };
  const i = CORE_BOOKS.indexOf(e.source);
  return { rank: i >= 0 ? i : KIND_RANK[bookOf(e.source).kind], group: e.source || "" };
}
