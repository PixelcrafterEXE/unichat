// View-once media (#115): what the Hub stores, shows, opens once and never lets out. Fake connector only, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "./hub.js";
import { MemoryStore, mergeMessage, messageSearchText } from "./store.js";
import { mediaRefs } from "./mediajob.js";
import { attachmentIds } from "./backup.js";
import { NO_CAPABILITIES, type Capabilities, type Connector, type CoreEvent, type OutgoingMessage, type ProviderFactory } from "./provider.js";
import { viewOnceForUi, viewOnceLabel, viewOnceSafe, type Chat, type Message } from "./model.js";

class Fake implements Connector {
  emit: (e: CoreEvent) => void = () => {};
  opened: string[] = []; downloaded: string[] = []; sent: OutgoingMessage[] = [];
  constructor(public capabilities: Capabilities) {}
  async start(emit: (e: CoreEvent) => void) { this.emit = emit; }
  async stop() {} async logout() {} async submitLogin() {}
  async spaces() { return []; }
  async chats(): Promise<Chat[]> { return [{ id: "ann", accountId: "x", provider: "fake", kind: "dm", name: "Ann" }]; }
  async history(): Promise<Message[]> { return []; }
  async members() { return []; }
  async downloadAttachment(_c: string, m: string, a: string) { this.downloaded.push(`${m}/${a}`); return { data: new Uint8Array([1, 2, 3]), mime: "image/jpeg" }; }
  async openViewOnce(_c: string, m: string, a: string) { this.opened.push(`${m}/${a}`); return { data: new Uint8Array([7, 7, 7]), mime: "image/jpeg" }; }
  async send(chatId: string, m: OutgoingMessage): Promise<Message> {
    this.sent.push(m);
    return { id: "out" + this.sent.length, chatId, sender: "Me", senderId: "me", text: m.text, time: new Date().toISOString(), fromMe: true, status: "sent",
      attachments: m.attachments?.map((x, i) => ({ id: "s" + i, kind: x.kind, mime: x.mime })) };
  }
}
const CAPS: Capabilities = { ...NO_CAPABILITIES, attachments: true, viewOnce: true, viewOnceSend: true };

function setup(caps: Capabilities = CAPS) {
  const dir = mkdtempSync(join(tmpdir(), "hub-vo-"));
  const conns: Fake[] = [];
  const factories: ProviderFactory[] = [{ name: "fake", displayName: "fake", login: "qr", capabilities: caps, create: () => { const c = new Fake(caps); conns.push(c); return c; } }];
  const store = new MemoryStore();
  const hub = new Hub(dir, factories, store, { extras: { markReadGapMs: 0, mediaGapMs: 0 } });
  const events: [string, any][] = []; hub.subscribe((e, d) => { events.push([e, d]); });
  const call = (m: string, p?: unknown) => hub.call(m, p) as Promise<any>;
  const add = async () => { const a = await call("addAccount", { provider: "fake" }); conns.at(-1)!.emit({ type: "account", data: { id: a.id, state: "connected" } }); return a.id as string; };
  return { hub, store, conns, call, add, events, media: (hub as any).media, done: () => { void hub.shutdown(); rmSync(dir, { recursive: true, force: true }); } };
}
const VO = (o: Partial<Message> = {}): Message => ({ id: "vo1", chatId: "ann", sender: "Ann", senderId: "ann", text: "for your eyes only", time: new Date().toISOString(), fromMe: false, viewOnce: true,
  attachments: [{ id: "a0", kind: "image", mime: "image/jpeg", thumbnailDataUrl: "data:image/jpeg;base64,AAAA", width: 10, height: 10 }], ...o });

test("viewOnceSafe: the caption leaves `text`, no inline preview, nothing left once opened / my own / deleted; other messages untouched", () => {
  const s = viewOnceSafe(VO());
  assert.equal(s.text, ""); assert.equal(s.viewOnceCaption, "for your eyes only"); assert.equal(s.viewOnceKind, "image");
  assert.equal(s.attachments![0]!.thumbnailDataUrl, undefined); assert.equal(s.attachments![0]!.width, 10);
  assert.deepEqual(viewOnceSafe(s), s, "idempotent");
  for (const o of [{ viewOnceOpened: "2026-01-01T00:00:00.000Z" }, { fromMe: true }, { deleted: true }]) {
    const x = viewOnceSafe(VO(o)); assert.equal(x.attachments, undefined); assert.equal(x.viewOnceCaption, undefined); assert.equal(x.text, ""); assert.equal(x.viewOnceKind, "image");
  }
  assert.equal(viewOnceSafe(VO({ text: "[View-once media - open it in Signal on your phone]" })).viewOnceCaption, undefined, "old stand-in text is dropped, not a caption");
  assert.equal(viewOnceForUi(VO()).viewOnceCaption, undefined, "the UI never gets the caption");
  const plain: Message = { ...VO(), viewOnce: undefined }; assert.equal(viewOnceSafe(plain), plain);
  assert.equal(viewOnceLabel("video"), "View once video"); assert.equal(viewOnceLabel(undefined), "View once media");
});

test("archive: never searchable, no media refs for jobs or backups, an opened message stays opened when a copy is delivered again", () => {
  assert.equal(messageSearchText(viewOnceSafe(VO())), "");
  assert.deepEqual(mediaRefs(VO()), []); assert.deepEqual(attachmentIds(VO()), []);
  const opened = mergeMessage(viewOnceSafe(VO()), { ...VO(), viewOnceOpened: "2026-01-02T00:00:00.000Z" } as Message);
  const again = mergeMessage(opened, VO());
  assert.equal(again.viewOnceOpened, "2026-01-02T00:00:00.000Z"); assert.equal(again.attachments, undefined); assert.equal(again.viewOnceCaption, undefined); assert.equal(again.text, "");
  const s = new MemoryStore(); s.putMessages([VO()]); s.patchMessage("ann", "vo1", { viewOnceOpened: "2026-01-03T00:00:00.000Z" });
  assert.equal(s.getMessage("ann", "vo1")!.attachments, undefined, "a patch that opens it drops the media");
  s.putMessages([VO()]); assert.equal(s.getMessage("ann", "vo1")!.attachments, undefined);
});

test("hub: shown as view-once without caption or preview, never through `attachment`, not in shared media / search / export; opened once, never cached", async () => {
  const t = setup(); const acc = await t.add(); const c = t.conns[0]!, chat = `${acc}:ann`;
  c.emit({ type: "message", data: VO() });
  const ev = t.events.find(([e]) => e === "message")![1] as Message;
  assert.equal(ev.viewOnce, true); assert.equal(ev.text, ""); assert.equal(ev.viewOnceCaption, undefined); assert.equal(ev.attachments![0]!.thumbnailDataUrl, undefined);
  const hist = (await t.call("history", { chatId: chat, local: true }) as Message[]).find((x) => x.id === "vo1")!; // (the "linked" marker may sort first)
  assert.equal(hist.viewOnceCaption, undefined); assert.equal(hist.attachments!.length, 1);
  await assert.rejects(t.call("attachment", { chatId: chat, messageId: "vo1", attachmentId: "a0" }), /own viewer/);
  assert.deepEqual(c.downloaded, []);
  assert.equal((await t.call("chatMedia", { chatId: chat })).messages.length, 0);
  assert.equal((await t.call("searchAll", { query: "eyes" })).total, 0);
  await assert.rejects(t.call("forward", { message: ev, toChatId: chat }), /cannot be forwarded/);
  const doc = await t.call("exportChat", { chat, format: "html" });
  const html = Buffer.from(doc.dataBase64, "base64").toString();
  assert.match(html, /View once photo/); assert.doesNotMatch(html, /eyes only/);

  const r = await t.call("openViewOnce", { chatId: chat, messageId: "vo1" });
  assert.deepEqual([...Buffer.from(r.dataBase64, "base64")], [7, 7, 7]); assert.equal(r.caption, "for your eyes only"); assert.equal(r.kind, "image");
  assert.deepEqual(c.opened, ["vo1/a0"]);
  assert.equal(t.media.has(acc, `${chat}|vo1|a0`), false, "the bytes never enter the media cache");
  const st = t.store.getMessage(chat, "vo1")!;
  assert.ok(st.viewOnceOpened); assert.equal(st.attachments, undefined); assert.equal(st.viewOnceCaption, undefined);
  const up = t.events.find(([e, d]) => e === "message-update" && d.patch.viewOnceOpened)![1];
  assert.deepEqual([up.chatId, up.patch.attachments, up.patch.text], [chat, [], ""]);
  await assert.rejects(t.call("openViewOnce", { chatId: chat, messageId: "vo1" }), /already opened/);
  c.emit({ type: "message", data: { ...VO(), id: "vo1" } }); // a history replay of the same message
  assert.equal(t.store.getMessage(chat, "vo1")!.attachments, undefined);
  assert.equal(c.opened.length, 1);
  t.done();
});

test("hub: opened on the phone arrives as a patch and removes the media; my own and phone-only ones cannot be opened; no capability, no open", async () => {
  const t = setup(); const acc = await t.add(); const c = t.conns[0]!, chat = `${acc}:ann`;
  c.emit({ type: "message", data: VO() });
  t.media.put(acc, `${chat}|vo1|a0`, { data: new Uint8Array([1]), mime: "image/jpeg" }); // should never be there: the safety net removes it anyway
  c.emit({ type: "message-update", data: { chatId: "ann", messageId: "vo1", patch: { viewOnceOpened: "2026-02-01T00:00:00.000Z" } } });
  assert.equal(t.store.getMessage(chat, "vo1")!.attachments, undefined); assert.equal(t.media.has(acc, `${chat}|vo1|a0`), false);
  await assert.rejects(t.call("openViewOnce", { chatId: chat, messageId: "vo1" }), /already opened/);
  c.emit({ type: "message", data: VO({ id: "mine", fromMe: true }) });
  assert.equal(t.store.getMessage(chat, "mine")!.attachments, undefined);
  await assert.rejects(t.call("openViewOnce", { chatId: chat, messageId: "mine" }), /You sent/);
  c.emit({ type: "message", data: VO({ id: "phoneonly", attachments: undefined, viewOnceKind: "video" }) });
  await assert.rejects(t.call("openViewOnce", { chatId: chat, messageId: "phoneonly" }), /on your phone/);
  t.done();
  const t2 = setup({ ...CAPS, viewOnce: false }); const acc2 = await t2.add(); t2.conns[0]!.emit({ type: "message", data: VO() });
  await assert.rejects(t2.call("openViewOnce", { chatId: `${acc2}:ann`, messageId: "vo1" }), /on your phone/);
  assert.deepEqual(t2.conns[0]!.opened, []);
  t2.done();
});

test("hub: sending view-once needs the capability and one photo or video; the sent copy keeps no media", async () => {
  const pic = { kind: "image", mime: "image/jpeg", dataBase64: Buffer.from([1, 2]).toString("base64") };
  const t = setup(); const acc = await t.add(); const chat = `${acc}:ann`;
  await assert.rejects(t.call("send", { chatId: chat, text: "", viewOnce: true, attachments: [pic, pic] }), /one photo or video/);
  await assert.rejects(t.call("send", { chatId: chat, text: "", viewOnce: true }), /one photo or video/);
  const m = await t.call("send", { chatId: chat, text: "hi", viewOnce: true, attachments: [pic] });
  assert.equal(t.conns[0]!.sent[0]!.viewOnce, true);
  assert.equal(m.viewOnce, true); assert.equal(m.viewOnceKind, "image"); assert.equal(m.attachments, undefined); assert.equal(m.text, "");
  assert.equal(t.store.getMessage(chat, m.id)!.attachments, undefined);
  t.done();
  const t2 = setup({ ...CAPS, viewOnceSend: false }); const acc2 = await t2.add();
  await assert.rejects(t2.call("send", { chatId: `${acc2}:ann`, text: "", viewOnce: true, attachments: [pic] }), /cannot send view-once/);
  assert.equal(t2.conns[0]!.sent.length, 0);
  t2.done();
});
