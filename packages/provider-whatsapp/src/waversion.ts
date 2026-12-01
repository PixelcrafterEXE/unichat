// Which WhatsApp Web version to announce when connecting.
//
// WhatsApp refuses clients whose version it considers too old with "Connection Failure" (405) right at login, and it raises that
// minimum on its own schedule. Baileys' bundled default and the "latest" it publishes on GitHub lag behind (on 2026-12-01 both said
// 2.3000.1043857760 while WhatsApp Web ran 2.3000.1056665813, and every connect failed with 405). So the version WhatsApp Web itself
// runs is asked first; Baileys' published one and the last version that connected are fallbacks, and the newest of them wins.
import { fetchLatestBaileysVersion, fetchLatestWaWebVersion } from "@whiskeysockets/baileys";

export type WaVersion = [number, number, number];

const valid = (v: unknown): v is WaVersion => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isInteger(n) && n >= 0);
/** Newer of two versions (element by element). */
export const newer = (a: WaVersion, b: WaVersion): WaVersion => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]! ? a : b; return a; };

export interface VersionSources {
  /** WhatsApp Web's own current version (web.whatsapp.com/sw.js); undefined when it could not be read */
  web(): Promise<WaVersion | undefined>;
  /** the version Baileys publishes on GitHub; undefined when it could not be read */
  baileys(): Promise<WaVersion | undefined>;
}

const TIMEOUT_MS = 10_000;
export const liveSources: VersionSources = {
  async web() { try { const r = await fetchLatestWaWebVersion({ timeout: TIMEOUT_MS }); return r.isLatest && valid(r.version) ? (r.version as WaVersion) : undefined; } catch { return undefined; } },
  async baileys() { try { const r = await fetchLatestBaileysVersion({ timeout: TIMEOUT_MS }); return r.isLatest && valid(r.version) ? (r.version as WaVersion) : undefined; } catch { return undefined; } },
};

/**
 * The version to connect with and where it came from: the newest of WhatsApp Web's, Baileys' published one and the last one that
 * connected (`known`). Undefined only when none is available: Baileys then uses its bundled default.
 */
export async function pickVersion(known: unknown, src: VersionSources = liveSources): Promise<{ version: WaVersion; from: "web" | "baileys" | "saved" } | undefined> {
  const [web, baileys] = await Promise.all([src.web(), src.baileys()]);
  const cands: { version: WaVersion; from: "web" | "baileys" | "saved" }[] = [];
  if (web) cands.push({ version: web, from: "web" });
  if (baileys) cands.push({ version: baileys, from: "baileys" });
  if (valid(known)) cands.push({ version: known, from: "saved" });
  return cands.reduce<(typeof cands)[number] | undefined>((best, c) => (!best || newer(c.version, best.version) === c.version && c.version.join(".") !== best.version.join(".") ? c : best), undefined);
}
