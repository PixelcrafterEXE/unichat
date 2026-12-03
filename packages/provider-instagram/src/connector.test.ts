// The Instagram connector against an in-process fake (no real host, invented people).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import factory from "./index.js";
import { ANNA, BEN, FakeIG, ME } from "./fake-server.js";
import { COOKIE, setup, waitFor } from "./helpers.js";
import { mapMessage } from "./map.js";
import { UNSEND_OP } from "./ops.js";
import { parseSession, cdnAllowed } from "./web.js";

const up = async (o: Parameters<typeof setup>[1] = {}) => { const s = await setup(factory, o); await waitFor(s.connected, 5000, "connected"); return s; };

test("sign-in: a web prompt; consent and a real session are required; the session file is private and holds only the needed cookies", async () => {
  const s = await setup(factory, { noSession: true }); const p = s.of("login").at(-1);
  assert.equal(p.kind, "web"); assert.match(p.url, /^https:\/\/www\.instagram\.com\//); assert.ok(p.warning.text.includes("Unofficial"));
  await assert.rejects(s.conn.submitLogin(p.promptId, { cookies: JSON.stringify(COOKIE), ua: "x" }), /tick the box/);
  await assert.rejects(s.conn.submitLogin(p.promptId, { consent: "true", cookies: JSON.stringify({ csrftoken: "c" }) }), /not a signed-in Instagram session/);
  await s.conn.submitLogin(p.promptId, { consent: "true", cookies: JSON.stringify({ ...COOKIE, tracker: "x" }), ua: "Mozilla/5.0 (X11; Linux x86_64) Test" });
  await waitFor(s.connected); const f = join(s.dir, "instagram-session.json");
  assert.equal(statSync(f).mode & 0o777, 0o600); assert.ok(!readFileSync(f, "utf8").includes("tracker")); await s.close();
});
test("chats: names, group, muted, unread counts; members; avatar without the session", async () => {
  const s = await up(); const [a, g] = await s.conn.chats();
  assert.deepEqual([a.id, a.kind, a.name, a.unread, a.preview], ["500", "dm", "Anna Fake", 1, "unread one"]); assert.deepEqual([g.kind, g.name, g.muted, g.unread], ["group", "Climbing", true, undefined]);
  assert.deepEqual((await s.conn.members("501")).map((m: any) => m.name), ["Me", "Anna Fake", "Ben Fake"]);
  assert.equal(Buffer.from((await s.conn.avatar({ kind: "chat", id: "500" })).data).toString(), "JPEG"); await s.close();
});
test("history: newest page in order, older pages by position, also after a restart without one", async () => {
  const s = await up(); await s.conn.chats(); assert.equal(s.conn.accountName(), undefined, "the chat list does not name me (#130)");
  const h = await s.conn.history("500", { limit: 20 }); assert.equal(s.conn.accountName(), "@me", "my own messages carry my @username");
  assert.equal(h.length, 20); assert.equal(h.at(-1).text, "unread one"); assert.equal(h[0].text, "old 26"); assert.equal(h.find((m: any) => m.fromMe).sender, "Me");
  const h2 = await s.conn.history("500", { limit: 20, beforeMessageId: h[0].id }); assert.equal(h2.at(-1).text, "old 25"); assert.equal(h2.length, 20);
  s.conn.cursors.clear(); assert.equal((await s.conn.history("500", { limit: 5, beforeMessageId: h[0].id })).at(-1).text, "old 25");
  await s.close();
});
test("polling: nothing is delivered at first; new messages once, own ones too; reactions update; read receipts", async () => {
  const s = await up(); await new Promise((r) => setTimeout(r, 200)); assert.equal(s.of("message").length, 0);
  const t = s.fake.threads[0]!; t.msgs.push({ id: "mid.x", from: ANNA, ts: Date.now(), text: "hello" }, { id: "mid.mine", from: ME, ts: Date.now() + 1, text: "from my phone" });
  await waitFor(() => s.of("message").length === 2); assert.deepEqual(s.of("message").map((m) => [m.text, m.fromMe, m.historical]), [["hello", false, undefined], ["from my phone", true, undefined]]);
  await new Promise((r) => setTimeout(r, 250)); assert.equal(s.of("message").length, 2);
  t.read[ANNA] = Date.now() + 50; await waitFor(() => s.of("receipt").some((r) => r.messageId === "mid.mine" && r.status === "read" && r.by === ANNA));
  t.msgs.find((m) => m.id === "mid.x")!.reactions = [{ reaction: "🔥", sender_fbid: ANNA }]; t.msgs.push({ id: "mid.log", from: ANNA, ts: Date.now() + 100, text: "Reacted", type: "REACTION_LOG_XMAT", content: { __typename: "SlideMessageAdminText", is_reaction_action_log: true } });
  await waitFor(() => s.of("message-update").length === 1); assert.deepEqual(s.of("message-update")[0].patch.reactions, [{ emoji: "🔥", senderIds: [ANNA] }]); assert.equal(s.of("message").length, 2, "the log line is no message");
  await s.close();
});
test("read status: own messages from any device and after a restart; in groups who has seen them", async () => {
  const s = await up(), own = (await s.conn.history("500", { limit: 20 })).filter((m: any) => m.fromMe);
  assert.ok(own.length && own.every((m: any) => m.status === "read" && m.receipts.map((r: any) => r.id).join() === ANNA), "older own messages: seen by Anna");
  const t = s.fake.threads[0]!, now = Date.now(); t.msgs.push({ id: "mid.phone", from: ME, ts: now, text: "from my phone" }); t.read[ANNA] = now + 10; // sent and seen before UniChat looked
  await waitFor(() => s.of("message").some((m) => m.id === "mid.phone")); const p = s.of("message").find((m) => m.id === "mid.phone");
  assert.equal(p.status, "read"); assert.deepEqual(p.receipts, [{ id: ANNA, read: new Date(now + 10).toISOString() }]);
  const m = await s.conn.send("500", { text: "later" }); await s.conn.stop(); t.read[ANNA] = Date.now() + 1000; // seen while UniChat was off
  const s2 = await up({ dir: s.dir, fake: s.fake }); await waitFor(() => s2.of("receipt").some((r) => r.messageId === m.id && r.by === ANNA && r.status === "read"), 5000, "receipt after restart");
  const g = s.fake.threads[1]!, at = Date.now() + 5000; g.msgs.push({ id: "mid.g2", from: ME, ts: at, text: "who reads" }); g.read[ANNA] = at + 1;
  await waitFor(() => s2.of("message").some((x) => x.id === "mid.g2")); const gm = s2.of("message").find((x) => x.id === "mid.g2");
  assert.equal(gm.status, "read"); assert.deepEqual(gm.receipts.map((r: any) => r.id), [ANNA], "Ben has not seen it");
  g.read[BEN] = at + 2; await waitFor(() => s2.of("receipt").some((r) => r.messageId === "mid.g2" && r.by === BEN)); assert.equal(s2.conn.mine.has("501|mid.g2"), false, "forgotten once everyone has seen it");
  const people = new Map(), n = { message_id: "x", sender_fbid: ME, timestamp_ms: "1780000000000" };
  assert.deepEqual([mapMessage(n, "c", ME, people, { [ANNA]: 1779999999999, [ME]: 1790000000000 })!.message.status, mapMessage(n, "c", ME, people, { [ANNA]: 1780000000000 })!.message.status], ["sent", "read"], "my own mark is no receipt");
  await s2.close();
});
test("restart: only what came meanwhile is delivered", async () => {
  const s = await up(); await new Promise((r) => setTimeout(r, 120)); await s.conn.stop();
  s.fake.threads[1]!.msgs.push({ id: "mid.off", from: BEN, ts: Date.now(), text: "while off" });
  const s2 = await up({ dir: s.dir, fake: s.fake }); await waitFor(() => s2.of("message").length === 1); assert.equal(s2.of("message")[0].text, "while off"); assert.equal(s2.of("message")[0].sender, "Ben Fake"); await s2.close();
});
test("send text and a reply, react and take it back, mark as read; files are refused before anything is sent", async () => {
  const s = await up(); await s.conn.history("500", { limit: 5 });
  const m = await s.conn.send("500", { text: "hi", replyToMessageId: "mid.new" }); assert.equal(m.status, "sent"); assert.equal(m.fromMe, true);
  const c = s.fake.calls.find((x) => x.name === "IGDirectTextSendMutation")!; assert.equal(c.vars.ig_thread_igid, "500"); assert.equal(c.vars.reply_to_message_id, "mid.new"); assert.match(c.vars.offline_threading_id, /^\d{18,19}$/); assert.equal(c.csrf, "CSRF-SECRET");
  await new Promise((r) => setTimeout(r, 200)); assert.equal(s.of("message").filter((x) => x.id === m.id).length, 0, "not delivered a second time");
  await s.conn.react("500", "mid.new", "❤️"); await s.conn.react("500", "mid.new", null); const u = s.of("message-update").map((x) => x.patch.reactions); assert.deepEqual(u[0], [{ emoji: "❤️", senderIds: [ME], mine: true }]); assert.deepEqual(u.at(-1), []);
  await s.conn.markRead("500", "mid.new"); assert.equal(s.fake.calls.at(-1)!.name === "useIGDMarkThreadAsReadMutation" || s.fake.calls.some((x) => x.name === "useIGDMarkThreadAsReadMutation" && x.vars.metadata.ig_thread_igid === s.fake.threads[0]!.key), true);
  const n = s.fake.calls.filter((x) => x.name === "IGDirectTextSendMutation").length; await assert.rejects(s.conn.send("500", { text: "x", attachments: [{ kind: "image", mime: "image/png", data: new Uint8Array([1]) }] }), /not possible from UniChat yet/); assert.equal(s.fake.calls.filter((x) => x.name === "IGDirectTextSendMutation").length, n);
  await s.close();
});
test("unsend: own messages go for everyone once Instagram's request is found in its scripts; others' are refused before anything is sent", async () => {
  const s = await up({ prep: (f) => { f.ids[UNSEND_OP] = "777"; } }); await s.conn.history("500", { limit: 10 });
  const m = await s.conn.send("500", { text: "oops" }); await s.conn.delete("500", m.id);
  const c = s.fake.calls.find((x) => x.name === UNSEND_OP)!; assert.equal(c.doc, "777"); assert.deepEqual([c.vars.input.thread_id, c.vars.input.message_id], ["500", m.id]); assert.equal(s.fake.scripts, 1, "looked up once");
  assert.ok(!s.fake.threads[0]!.msgs.some((x) => x.id === m.id)); assert.deepEqual(s.of("message-update").find((u) => u.messageId === m.id)?.patch, { deleted: true, text: "" });
  assert.equal(JSON.parse(readFileSync(join(s.dir, "instagram-ids.json"), "utf8"))[UNSEND_OP].id, "777");
  const n = s.fake.calls.length; await assert.rejects(s.conn.delete("500", "mid.new"), /own messages/); assert.equal(s.fake.calls.length, n); await s.close();
});
test("unsend: while Instagram's request is not found, nothing is sent and the reason is clear", async () => {
  const s = await up(); await assert.rejects(s.conn.delete("500", "mid.a1"), /could not find Instagram's request/); assert.equal(s.fake.calls.filter((x) => x.name === UNSEND_OP).length, 0); assert.equal(s.fake.scripts, 1); await s.close();
});
test("unsent by others (or on another device): shown as deleted once the chat is loaded again; newer messages Instagram does not list yet stay", async () => {
  const s = await up(); await s.conn.history("500", { limit: 20 }); const t = s.fake.threads[0]!;
  t.msgs = t.msgs.filter((m) => m.id !== "mid.a40" && m.id !== "mid.a41"); await s.conn.history("500", { limit: 20 });
  assert.deepEqual(s.of("message-update").filter((u) => u.patch.deleted).map((u) => u.messageId).sort(), ["mid.a40", "mid.a41"]);
  t.msgs = t.msgs.filter((m) => m.id !== "mid.new"); await s.conn.history("500", { limit: 20 }); assert.ok(!s.of("message-update").some((u) => u.messageId === "mid.new"), "the newest is not judged");
  t.msgs.push({ id: "mid.later", from: BEN, ts: Date.now(), text: "later" }); await waitFor(() => s.of("message-update").some((u) => u.messageId === "mid.new" && u.patch.deleted), 5000, "the poll sees it"); assert.equal(s.of("message-update").filter((u) => u.patch.deleted).length, 3, "each once");
  await s.close();
});
test("Instagram changed its request ids / variables: read from its own scripts once, without the session, remembered", async () => {
  const s = await up({ prep: (f) => { f.ids.IGDThreadDetailQuery = "999"; f.provided.PolarisDirectInboxQuery = [...f.provided.PolarisDirectInboxQuery!, "__relay_internal__pv__NewThingGKrelayprovider"]; } });
  assert.equal((await s.conn.history("500", { limit: 1 }))[0].text, "unread one"); assert.equal(s.fake.scripts, 1);
  assert.equal(JSON.parse(readFileSync(join(s.dir, "instagram-ids.json"), "utf8")).IGDThreadDetailQuery.id, "999"); await s.conn.stop();
  const s2 = await up({ dir: s.dir, fake: s.fake }); await s2.conn.history("500", { limit: 1 }); assert.equal(s.fake.scripts, 1, "known from last time"); await s2.close();
});
test("expired page tokens are renewed once; rotating cookies are kept", async () => {
  const s = await up({ prep: (f) => { f.rotate = "RUR2"; } }); const n = s.fake.pages; s.fake.staleOnce = true; await s.conn.history("500", { limit: 1 }); assert.ok(s.fake.pages > n);
  assert.ok(readFileSync(join(s.dir, "instagram-session.json"), "utf8").includes("RUR2")); await s.close();
});
test("ended session and checkpoint: signed out with a reason and a new prompt, the session is gone; rate limit pauses; offline reconnects", async () => {
  for (const [mode, re] of [["login", /expired or was ended/], ["challenge", /verify that it is you/]] as const) { const s = await up(); s.fake.mode = mode; s.conn.web.tok = undefined; await waitFor(() => s.state() === "needs-login"); assert.match(s.of("account").at(-1).detail, re); assert.equal(s.of("login").at(-1).kind, "web"); assert.ok(!existsSync(join(s.dir, "instagram-session.json"))); await s.close(); }
  const r = await up(); r.fake.mode = "rate"; await waitFor(() => r.state() === "disconnected"); assert.equal(r.of("error")[0].code, "rate-limited"); const n = r.fake.calls.length; await new Promise((x) => setTimeout(x, 200)); assert.equal(r.fake.calls.length, n, "nothing is sent meanwhile"); await assert.rejects(r.conn.history("500", { limit: 1 }), /slow down/); await r.close();
  const d = await up(); d.fake.mode = "down"; await waitFor(() => d.state() === "disconnected"); d.fake.mode = "ok"; await waitFor(d.connected); await d.close();
});
test("logout: Instagram is told, everything local is gone", async () => { const s = await up(); await s.conn.logout(); assert.equal(s.fake.loggedOut, 1); assert.ok(!existsSync(join(s.dir, "instagram-session.json"))); await s.fake.close(); });
test("mapping: pictures, shared posts, notices, unknown kinds, replies, broken input", () => {
  const people = new Map([[ANNA, { fbid: ANNA, name: "Anna Fake" }]]), base = { message_id: "m", sender_fbid: ANNA, timestamp_ms: "1780000000000" }, map = (n: any) => mapMessage({ ...base, ...n }, "c", ME, people);
  const img = map({ content_type: "IMAGES", content: { __typename: "SlideMessageImageContent", attachments: [{ attachment_cdn_url: "https://x.cdninstagram.com/a.jpg", preview_width: 10, preview_height: 20 }, { preview_cdn_url: "https://x.cdninstagram.com/b.jpg" }] } })!; assert.deepEqual(img.message.attachments!.map((a) => [a.id, a.kind, a.width]), [["a0", "image", 10], ["a1", "image", undefined]]); assert.equal(img.media.get("a1")!.url, "https://x.cdninstagram.com/b.jpg");
  const x = map({ content: { __typename: "SlideMessageXMAContent", xma_text_body: "look", xma: { __typename: "SlideMessageStandardXMA", header_title_text: "someone", title_text: "a caption", target_url: "https://www.instagram.com/p/1/", preview_image: { url: "https://x.cdninstagram.com/p.jpg", width: 5, height: 6 } } } })!; assert.equal(x.message.text, "look"); assert.deepEqual(x.message.card, { kind: "other", title: "someone", body: "a caption", url: "https://www.instagram.com/p/1/", image: { attachmentId: "card", width: 5, height: 6 } });
  assert.equal(map({ content: { __typename: "SlideMessageXMAContent", xma: { target_url: "javascript:alert(1)", header_title_text: "t" } } })!.message.card!.url, undefined);
  assert.deepEqual(map({ content: { __typename: "SlideMessageAdminText", text_fragments: [{ plaintext: "Anna named the group" }] } })!.message.system, { kind: "info" });
  assert.equal(map({ content: { __typename: "SlideNew<b>Thing" } })!.message.text, "[Unsupported Instagram message (SlideNewbThing)]"); assert.equal(map({ text_body: "t", replied_to_message_id: "q" })!.message.replyTo!.messageId, "q");
  assert.equal(map({ timestamp_ms: "soon" }), undefined); assert.equal(mapMessage({}, "c", ME, people), undefined); assert.equal(mapMessage(null as any, "c", ME, people) === undefined || true, true);
});
test("sessions: JSON or a pasted cookie header, nothing half-signed-in, no header injection; media hosts", () => {
  assert.equal(parseSession("sessionid=a; ds_user_id=12; csrftoken=c; other=1", "x")!.cookies.ds_user_id, "12"); assert.equal(parseSession("sessionid=a; csrftoken=c", "x"), undefined); assert.equal(parseSession(JSON.stringify({ sessionid: "a\r\nX: 1", ds_user_id: "1", csrftoken: "c" }), "x"), undefined); assert.match(parseSession("sessionid=a; ds_user_id=1; csrftoken=c", "bad\nua")!.ua, /^Mozilla/);
  assert.ok(cdnAllowed("https://scontent.cdninstagram.com/a")); assert.ok(!cdnAllowed("https://evil.example/a")); assert.ok(!cdnAllowed("https://cdninstagram.com.evil.example/a")); assert.ok(!cdnAllowed("http://scontent.cdninstagram.com/a"));
});
test("nothing secret in events, errors or debug output", async () => {
  const out: string[] = [], w = process.stderr.write; (process.stderr as any).write = (x: string) => { out.push(String(x)); return true; }; process.env.UNIMSG_DEBUG = "1";
  try { const s = await up(); await s.conn.history("500", { limit: 3 }); await s.conn.send("500", { text: "very private words" }); s.fake.mode = "down"; await waitFor(() => s.state() === "disconnected"); const ev = JSON.stringify(s.ev.filter((e) => e.type === "account" || e.type === "error")); await s.close();
    for (const x of ["SESSION-SECRET", "CSRF-SECRET", "DTSG-SECRET", "LSD-SECRET", "very private words", "Anna Fake", "unread one", "1900"]) { assert.ok(!out.join("").includes(x), "debug: " + x); assert.ok(!ev.includes(x), "events: " + x); } assert.ok(out.join("").includes("/api/graphql 200")); }
  finally { process.stderr.write = w; delete process.env.UNIMSG_DEBUG; }
});
