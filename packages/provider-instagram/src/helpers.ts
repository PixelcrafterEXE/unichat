import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreEvent } from "@unimsg/core";
import { ANNA, BEN, FakeIG, ME } from "./fake-server.js";

export async function waitFor(f: () => boolean, ms = 8000, what = "condition") { const t = Date.now(); while (Date.now() - t < ms && !f()) await new Promise((r) => setTimeout(r, 15)); if (!f()) throw new Error("timeout waiting for " + what); }
export const COOKIE = { sessionid: "SESSION-SECRET", ds_user_id: "1900", csrftoken: "CSRF-SECRET" };
export async function setup(factory: { create(o: { accountId: string; dataDir: string }): any }, o: { noSession?: boolean; dir?: string; fake?: FakeIG; prep?: (f: FakeIG) => void } = {}) {
  const fake = o.fake ?? new FakeIG(); if (!o.fake) await fake.start();
  const t = Date.now() - 3600_000;
  if (!fake.threads.length) fake.threads = [
    { id: "500", key: "340282366841710300949128000000000000001", title: "Anna Fake", users: [ANNA], read: { [ME]: t, [ANNA]: t + 5 }, msgs: [...Array.from({ length: 45 }, (_, i) => ({ id: `mid.a${i}`, from: i % 2 ? ME : ANNA, ts: t - (45 - i) * 1000, text: `old ${i}` })), { id: "mid.new", from: ANNA, ts: t + 1000, text: "unread one" }] },
    { id: "501", key: "340282366841710300949128000000000000002", group: true, title: "Climbing", users: [ANNA, BEN], muted: true, read: { [ME]: t }, msgs: [{ id: "mid.g1", from: BEN, ts: t - 9000, text: "hi all" }] }];
  o.prep?.(fake);
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "ig-"));
  Object.assign(process.env, { UNIMSG_IG_BASE: fake.url, UNIMSG_IG_PACE_MS: "0", UNIMSG_IG_POLL_MS: "60" });
  const ev: CoreEvent[] = [], conn = factory.create({ accountId: "acc", dataDir: dir });
  if (!o.noSession) writeFileSync(join(dir, "instagram-session.json"), JSON.stringify({ cookies: COOKIE, ua: "Mozilla/5.0 (X11; Linux x86_64) Test" }), { mode: 0o600 });
  await conn.start((e: CoreEvent) => ev.push(e));
  const of = (t: string) => ev.filter((e) => e.type === t).map((e) => e.data as any), state = () => of("account").at(-1)?.state as string;
  return { fake, dir, ev, conn, of, state, connected: () => state() === "connected", close: async () => { await conn.stop(); await fake.close(); } };
}
