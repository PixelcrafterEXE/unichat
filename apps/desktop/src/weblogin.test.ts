import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebLogin, hostAllowed, plainUa, type Cookie, type LoginWindow, type WebPrompt } from "./weblogin.js";

const P: WebPrompt = { accountId: "a", promptId: "p", kind: "web", title: "t", url: "https://www.example.org/login", hosts: ["example.org"], cookieUrl: "https://www.example.org/", cookies: ["sid", "uid", "extra"], needed: ["sid", "uid"], consent: "I agree" };
function make(p: WebPrompt = P, submit?: () => void) {
  const sent: any[] = [], log: string[] = [], opened: ((u: string) => boolean)[] = []; let jar: Cookie[] = [], store: Record<string, string> = {}, closed = false, cb = () => {};
  const win: LoginWindow = { load: async (u) => { log.push("load " + u); }, cookies: async () => jar, storage: async (_u, keys) => Object.fromEntries(Object.entries(store).filter(([k]) => keys.includes(k))), ua: "UA", closed: () => closed, onClosed: (f) => { cb = f; }, close: async () => { closed = true; log.push("close"); } };
  const run = createWebLogin({ prompts: async () => [p], submit: async (...x) => { submit?.(); sent.push(x); }, open: (_p, allowed) => { opened.push(allowed); return win; }, everyMs: 5 });
  return { run, sent, log, opened, set: (j: Cookie[]) => { jar = j; }, keep: (s: Record<string, string>) => { store = s; }, userCloses: () => { closed = true; cb(); } };
}
const REQ = { accountId: "a", promptId: "p", consent: true };

test("waits for the needed cookies, hands over only the named ones, closes the window", async () => {
  const t = make(); const r = t.run(REQ); await new Promise((x) => setTimeout(x, 20)); assert.equal(t.sent.length, 0);
  t.set([{ name: "sid", value: "1" }]); await new Promise((x) => setTimeout(x, 20)); assert.equal(t.sent.length, 0);
  t.set([{ name: "sid", value: "1" }, { name: "uid", value: "2" }, { name: "tracker", value: "x" }]);
  assert.deepEqual(await r, { ok: true }); assert.deepEqual(t.sent, [["a", "p", { cookies: JSON.stringify({ sid: "1", uid: "2" }), ua: "UA", consent: "true" }]]); assert.deepEqual(t.log, ["load https://www.example.org/login", "close"]);
});
test("closing the window cancels; no consent, unknown prompt, foreign address: nothing opens", async () => {
  const t = make(); const r = t.run(REQ); await new Promise((x) => setTimeout(x, 10)); t.userCloses(); assert.deepEqual(await r, { ok: false, canceled: true }); assert.equal(t.sent.length, 0);
  for (const [p, q] of [[P, { ...REQ, consent: false }], [P, { ...REQ, promptId: "x" }], [{ ...P, url: "https://evil.example/" }, REQ], [{ ...P, url: "http://www.example.org/" }, REQ], [P, null]] as const) { const u = make(p as WebPrompt); assert.equal((await u.run(q)).ok, false); assert.deepEqual(u.log, []); }
});
test("a refused session is reported; one window at a time", async () => {
  const t = make(P, () => { throw new Error("not signed in"); }); t.set([{ name: "sid", value: "1" }, { name: "uid", value: "2" }]); assert.deepEqual(await t.run(REQ), { ok: false, error: "not signed in" });
  const u = make(); const a = u.run(REQ); await new Promise((x) => setTimeout(x, 10)); assert.match((await u.run(REQ)).error!, /already open/); u.userCloses(); await a;
});
test("a session in the page's storage (Discord) counts; only the named keys are sent", async () => {
  const t = make({ ...P, cookies: [], needed: ["token"], storage: ["token"] }); const r = t.run(REQ); await new Promise((x) => setTimeout(x, 20)); assert.equal(t.sent.length, 0);
  t.keep({ token: '"abc"', other: "x" }); assert.deepEqual(await r, { ok: true });
  assert.deepEqual(t.sent, [["a", "p", { cookies: "{}", storage: JSON.stringify({ token: '"abc"' }), ua: "UA", consent: "true" }]]);
});
test("anyHost lets single sign-on pages load, still https only", async () => {
  const t = make({ ...P, anyHost: true }); const r = t.run(REQ); await new Promise((x) => setTimeout(x, 10));
  assert.ok(t.opened[0]!("https://idp.university.example/saml")); assert.ok(!t.opened[0]!("http://idp.university.example/")); t.userCloses(); await r;
  const u = make(); const q = u.run(REQ); await new Promise((x) => setTimeout(x, 10)); assert.ok(!u.opened[0]!("https://idp.university.example/saml")); u.userCloses(); await q;
});
test("hosts and the browser name", () => {
  assert.ok(hostAllowed("https://a.example.org/x", ["example.org"])); assert.ok(!hostAllowed("https://example.org.evil.com/", ["example.org"])); assert.ok(!hostAllowed("https://notexample.org/", ["example.org"])); assert.ok(!hostAllowed("file:///etc/passwd", ["example.org"]));
  assert.equal(plainUa("Mozilla/5.0 (X11) AppleWebKit/537.36 unichat-desktop/0.1.2 Chrome/140.0.0.0 Electron/45.3.1 Safari/537.36"), "Mozilla/5.0 (X11) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36");
});
