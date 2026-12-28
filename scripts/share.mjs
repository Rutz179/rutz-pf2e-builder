import { MID } from "./util.mjs";
import { clonePlan, normalizePlan } from "./plan.mjs";

export const BUILD_FORMAT = "rutz-pf2e-build";

export function exportBuild(plan) {
  const { id, sheet, edits, base, updated, ...rest } = foundry.utils.deepClone(plan);
  return { format: BUILD_FORMAT, version: 1, system: game.system.version, module: game.modules.get(MID)?.version ?? "", name: plan.name ?? "", plan: rest };
}

export function importBuild(data, name) {
  if (data?.format !== BUILD_FORMAT || !data.plan || typeof data.plan !== "object") return null;
  return clonePlan(normalizePlan({ ...data.plan, base: "free", sheet: null, edits: [] }), name ?? data.plan.name ?? data.name ?? "");
}

const toB64 = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const fromB64 = text => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function buildCode(data) {
  const raw = new TextEncoder().encode(JSON.stringify(data));
  try { return `RPB1.${toB64(await pipe(raw, new CompressionStream("deflate-raw")))}`; } catch { return `RPB0.${toB64(raw)}`; }
}

export async function readCode(text) {
  const m = /RPB([01])\.([A-Za-z0-9_-]+)/.exec(String(text ?? "").replace(/\s+/g, ""));
  if (!m) return null;
  try {
    const bytes = fromB64(m[2]);
    return JSON.parse(new TextDecoder().decode(m[1] === "1" ? await pipe(bytes, new DecompressionStream("deflate-raw")) : bytes));
  } catch { return null; }
}

export function pickFile() {
  return new Promise(resolve => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: ".json,application/json" });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try { resolve(JSON.parse(await file.text())); } catch { resolve(null); }
    });
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}
