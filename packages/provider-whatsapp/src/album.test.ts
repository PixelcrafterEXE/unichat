// WhatsApp albums (#125): pictures sent together are one message, each keeps its WhatsApp id. Offline: fake socket, no account.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proto } from "@whiskeysockets/baileys";
import type { CoreEvent, Message } from "@unimsg/core";
import factory from "./index.js";
import { albumOf, albumText, openAlbumChild, sortParts } from "./album.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Priv = {
  emit: (e: CoreEvent) => void; store: import("./store.js").Store; sock?: any; opened: boolean; auth: unknown; mediaGen: any; albumSend: boolean;
  intake(w: object, live: boolean): Message | undefined; wire(s: unknown): void;
};
const PEER = "4915111@s.whatsapp.net", G = "120363@g.us", ANN = "4915222@s.whatsapp.net", BOB = "4915333@s.whatsapp.net";
const MEDIA_ALBUM = proto.MessageAssociation.AssociationType.MEDIA_ALBUM;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wa-album-"));
  const c = factory.create({ accountId: "t", dataDir: dir });
  const p = c as unknown as Priv;
  const events: CoreEvent[] = [];
  p.emit = (e) => events.push(e);
  p.auth = { creds: { me: { id: "491700000000:3@s.whatsapp.net", lid: "9000:3@lid" } } };
  const sent: { jid: string; content: any; opts: any }[] = [], relayed: { jid: string; msg: any; opts: any }[] = [], read: any[] = [];
  const handlers: Record<string, (a: any) => void> = {};
  p.opened = true;
  p.sock = {
    ev: { on: (n: string, h: (a: any) => void) => { handlers[n] = h; } },
    sendMessage: async (jid: string, content: any, opts?: any) => { sent.push({ jid, content, opts }); return { key: { remoteJid: jid, id: `S${sent.length}`, fromMe: true }, messageTimestamp: 9, message: { conversation: "x" }, status: 1 }; },
    relayMessage: async (jid: string, msg: any, opts: any) => { relayed.push({ jid, msg, opts }); return opts.messageId; },
    readMessages: async (keys: any[]) => { read.push(...keys); },
    waUploadToServer: async () => ({ mediaUrl: "u", directPath: "/d" }),
    presenceSubscribe: async () => {},
  };
  p.wire(p.sock);
  return { c, p, events, sent, relayed, read, handlers, done: () => { p.store.discard(); rmSync(dir, { recursive: true, force: true }); } };
}

const assoc = (parent: string, remote = PEER, index?: number) => ({ messageAssociation: { associationType: MEDIA_ALBUM, parentMessageKey: { remoteJid: remote, id: parent, fromMe: false }, ...(index != null ? { messageIndex: index } : {}) } });
const pic = (id: string, parent: string, ts: number, o: { caption?: string; index?: number; remote?: string; from?: string; ctx?: object } = {}) => ({
  key: { remoteJid: o.remote ?? PEER, id, fromMe: false, ...(o.from ? { participant: o.from } : {}) }, messageTimestamp: ts,
  message: {
    imageMessage: { mimetype: "image/jpeg", mediaKey: new Uint8Array(32).fill(1), directPath: `/m/${id}`, ...(o.caption ? { caption: o.caption } : {}), ...(o.ctx ? { contextInfo: o.ctx } : {}) },
    messageContextInfo: assoc(parent, o.remote ?? PEER, o.index),
  },
});
const head = (id: string, ts: number, ctx?: object, remote = PEER, from?: string) => ({
  key: { remoteJid: remote, id, fromMe: false, ...(from ? { participant: from } : {}) }, messageTimestamp: ts,
  message: { albumMessage: { expectedImageCount: 3, ...(ctx ? { contextInfo: ctx } : {}) } },
});
const ids = (m?: Message) => m?.attachments?.map((a) => a.id);
const msgs = (ev: CoreEvent[]) => ev.filter((e) => e.type === "message");
const updates = (ev: CoreEvent[]) => ev.filter((e): e is Extract<CoreEvent, { type: "message-update" }> => e.type === "message-update");

test("album helpers: association, wrapped child, order, text", () => {
  assert.deepEqual(albumOf({ imageMessage: {}, messageContextInfo: assoc("P", PEER, 2) }), { parentId: "P", index: 2 });
  assert.equal(albumOf({ conversation: "x", messageContextInfo: assoc("P") }), undefined); // only pictures / videos
  assert.equal(albumOf({ imageMessage: {}, messageContextInfo: { messageAssociation: { associationType: 10, parentMessageKey: { id: "P" } } } }), undefined); // HD copy, not an album
  const w = openAlbumChild({ associatedChildMessage: { message: { videoMessage: {} } }, messageContextInfo: assoc("P") });
  assert.ok(w?.videoMessage && albumOf(w)?.parentId === "P");
  assert.equal(openAlbumChild({ associatedChildMessage: { message: { videoMessage: {} } } }), undefined);
  const parts = sortParts([{ id: "c", att: "c", ts: 1 }, { id: "b", att: "b", ts: 5, i: 1 }, { id: "a", att: "a", ts: 9, i: 0 }]);
  assert.deepEqual(parts.map((x) => x.id), ["a", "b", "c"]);
  assert.equal(albumText([{ id: "a", att: "a", ts: 1 }, { id: "b", att: "b", ts: 1, text: "hi" }, { id: "c", att: "c", ts: 1, text: " " }]), "hi");
});

test("receive: parent first, then its pictures: ONE message (parent's id) with every picture, the quote and the caption", async () => {
  const { c, p, events, done } = setup();
  try {
    p.intake({ key: { remoteJid: PEER, id: "q0", fromMe: true }, messageTimestamp: 1, message: { conversation: "orig" } }, false);
    events.length = 0;
    p.intake(head("AL", 5, { stanzaId: "q0", participant: "491700000000@s.whatsapp.net", quotedMessage: { conversation: "orig" } }), true);
    p.intake(pic("C1", "AL", 5, { caption: "look" }), true);
    p.intake(pic("C2", "AL", 5), true);
    p.intake(pic("C3", "AL", 6), true);
    assert.deepEqual(msgs(events).map((e) => e.type === "message" && e.data.id), ["AL"]); // one message, not three
    assert.deepEqual(updates(events).map((e) => [e.data.messageId, e.data.patch.attachments?.length]), [["AL", 2], ["AL", 3]]);
    const s = p.store.find(PEER, "AL")!;
    assert.deepEqual(ids(s.m), ["C1", "C2", "C3"]);
    assert.equal(s.m.text, "look");
    assert.equal(s.m.replyTo?.messageId, "q0");
    assert.equal(p.store.find(PEER, "C2"), s); // a picture's WhatsApp id finds the album
    assert.deepEqual((await c.history(PEER, { limit: 10 })).map((m) => m.id), ["q0", "AL"]);
    assert.equal(p.store.data.chats[PEER]?.unread, 1); // one arrival
    const asked: string[] = [];
    (p as any).downloader = async (m: { directPath?: string }) => { asked.push(m.directPath ?? ""); return (async function* () { yield Buffer.from([7]); })(); };
    const f = await c.downloadAttachment!(PEER, "AL", "C2"); // each picture downloads with its own media key and path
    assert.deepEqual([asked, Array.from(f.data)], [["/m/C2"], [7]]);
  } finally { done(); }
});

test("receive: out of order and late parent; WhatsApp's index orders; re-deliveries add nothing", () => {
  const { p, events, done } = setup();
  try {
    p.intake(pic("C3", "AL", 7, { index: 2 }), true);
    p.intake(pic("C1", "AL", 9, { index: 0, caption: "first" }), true);
    p.intake(head("AL", 5, { stanzaId: "q9" }), true);
    p.intake(pic("C2", "AL", 8, { index: 1, caption: "second" }), true);
    p.intake(pic("C1", "AL", 9, { index: 0, caption: "first" }), false);
    const s = p.store.find(PEER, "AL")!;
    assert.deepEqual(ids(s.m), ["C1", "C2", "C3"]);
    assert.equal(s.m.text, "first\nsecond");
    assert.equal(s.m.replyTo?.messageId, "q9"); // stored for later reads (the Hub has no patch for a quote)
    assert.equal(s.head, true);
    assert.equal(msgs(events).length, 1);
    assert.equal(updates(events).length, 2);
  } finally { done(); }
});

test("ids: reactions, replies, edits, deletes naming one picture reach the album; reacting / reading / deleting address the pictures", async () => {
  const { c, p, events, sent, read, handlers, done } = setup();
  try {
    p.intake(head("AL", 4), true);
    for (const [i, id] of ["C1", "C2", "C3"].entries()) p.intake(pic(id, "AL", 5, { index: i, ...(i === 0 ? { caption: "cap" } : {}) }), true);
    events.length = 0;
    handlers["messages.reaction"]!([{ key: { remoteJid: PEER, id: "C2", fromMe: false }, reaction: { key: { remoteJid: PEER, fromMe: false }, text: "👍" } }]);
    const r = updates(events).at(-1)!;
    assert.equal(r.data.messageId, "AL");
    assert.equal(r.data.patch.reactions?.[0]?.emoji, "👍");
    const reply = p.intake({ key: { remoteJid: PEER, id: "R1", fromMe: false }, messageTimestamp: 6, message: { extendedTextMessage: { text: "nice", contextInfo: { stanzaId: "C3", participant: PEER } } } }, true);
    assert.equal(reply?.replyTo?.messageId, "AL");
    handlers["messages.update"]!([{ key: { remoteJid: PEER, id: "C1", fromMe: false }, update: { message: { editedMessage: { message: { conversation: "new cap" } } }, messageTimestamp: 7 } }]);
    assert.deepEqual([updates(events).at(-1)!.data.messageId, updates(events).at(-1)!.data.patch.text], ["AL", "new cap"]);
    await c.react!(PEER, "AL", "❤");
    assert.equal(sent.at(-1)!.content.react.key.id, "C1"); // the first picture, a message every client shows
    await c.markRead!(PEER, "R1");
    assert.deepEqual(read.map((k) => k.id), ["C1", "C2", "C3", "AL", "R1"]);
    // deleted for everyone, one picture at a time
    const revoke = (id: string, n: string) => p.intake({ key: { remoteJid: PEER, id: n, fromMe: false }, messageTimestamp: 8, message: { protocolMessage: { type: 0, key: { remoteJid: PEER, id, fromMe: false } } } }, true);
    revoke("C2", "X1");
    assert.deepEqual(ids(p.store.find(PEER, "AL")!.m), ["C1", "C3"]);
    assert.deepEqual(updates(events).at(-1)!.data.patch.attachments?.map((a) => a.id), ["C1", "C3"]);
    revoke("C1", "X2"); revoke("C3", "X3");
    const s = p.store.find(PEER, "AL")!;
    assert.equal(s.m.deleted, true);
    assert.equal(updates(events).at(-1)!.data.messageId, "AL");
    revoke("C2", "X4"); // a repeat: no deleted placeholder of its own
    assert.equal(p.store.data.msgs[PEER]!.filter((x) => x.m.deleted).length, 1);
  } finally { done(); }
});

test("HD copy of one picture of an album replaces that picture only; a repeat or its delete adds nothing", () => {
  const { p, events, done } = setup();
  try {
    p.intake(pic("C1", "AL", 5), true);
    p.intake(pic("C2", "AL", 5), true);
    const hd = (id: string) => ({
      key: { remoteJid: PEER, id, fromMe: false }, messageTimestamp: 6,
      message: { imageMessage: { mimetype: "image/jpeg", mediaKey: new Uint8Array(32).fill(2), directPath: "/hd" }, messageContextInfo: { messageAssociation: { associationType: proto.MessageAssociation.AssociationType.HD_IMAGE_DUAL_UPLOAD, parentMessageKey: { remoteJid: PEER, id: "C2", fromMe: false } } } },
    });
    events.length = 0;
    p.intake(hd("H2"), true);
    const s = p.store.find(PEER, "AL")!;
    assert.deepEqual(ids(s.m), ["C1", "C2.hd"]);
    assert.equal(s.att?.["C2.hd"]?.directPath, "/hd");
    assert.equal(updates(events).at(-1)!.data.messageId, "AL");
    p.intake(hd("H2"), true);
    p.intake({ key: { remoteJid: PEER, id: "X", fromMe: false }, messageTimestamp: 8, message: { protocolMessage: { type: 0, key: { remoteJid: PEER, id: "H2", fromMe: false } } } }, true);
    assert.equal(msgs(events).length, 0);
    assert.equal(p.store.data.msgs[PEER]!.length, 1);
  } finally { done(); }
});

test("wrapped pictures group too; another sender's picture stays its own; a placeholder parent becomes the album", () => {
  const { p, events, done } = setup();
  try {
    p.intake({ key: { remoteJid: G, id: "W1", fromMe: false, participant: ANN }, messageTimestamp: 5, message: { associatedChildMessage: { message: { imageMessage: { mimetype: "image/jpeg", mediaKey: new Uint8Array(32), directPath: "/w1" } } }, messageContextInfo: assoc("GA", G) } }, true);
    p.intake(pic("W2", "GA", 5, { remote: G, from: ANN }), true);
    p.intake(pic("B1", "GA", 5, { remote: G, from: BOB }), true); // names Ann's album, but is Bob's: never mixed in
    assert.deepEqual(ids(p.store.find(G, "GA")!.m), ["W1", "W2"]);
    assert.equal(p.store.find(G, "B1")?.m.id, "B1");
    // the parent did not decrypt at first: its placeholder is filled by the pictures
    p.intake({ key: { remoteJid: G, id: "PA", fromMe: false, participant: ANN }, messageTimestamp: 6, messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT }, true);
    assert.equal(p.store.find(G, "PA")?.waiting, true);
    events.length = 0;
    p.intake(pic("P1", "PA", 6, { remote: G, from: ANN, caption: "here" }), true);
    const s = p.store.find(G, "PA")!;
    assert.equal(s.waiting, undefined);
    assert.deepEqual(ids(s.m), ["P1"]);
    assert.equal(s.m.text, "here");
    assert.equal(msgs(events).length, 1); // re-sent like any placeholder that got its content
  } finally { done(); }
});

test("send: albums are off by default; several pictures then go out one by one", async () => {
  const { c, p, sent, relayed, done } = setup();
  try { assert.equal(p.albumSend, false); const img = { kind: "image" as const, mime: "image/png", data: new Uint8Array([1]) }; await c.send(PEER, { text: "two", attachments: [img, img] }); assert.equal(relayed.length, 0); assert.equal(sent.length, 2); } finally { done(); }
});

test("send: several pictures with a reply go out as one album (parent + associated pictures) and come back as one message", async () => {
  const { c, p, events, sent, relayed, handlers, done } = setup(); p.albumSend = true;
  try {
    p.mediaGen = async (jid: string, content: any, opts: any) => ({
      key: { remoteJid: jid, id: opts.messageId, fromMe: true }, messageTimestamp: 9,
      message: { [content.video ? "videoMessage" : "imageMessage"]: { mimetype: content.mimetype, mediaKey: new Uint8Array(32), directPath: "/up", ...(content.caption ? { caption: content.caption } : {}), ...(opts.quoted ? { contextInfo: { stanzaId: opts.quoted.key.id } } : {}) } },
    });
    p.intake({ key: { remoteJid: PEER, id: "q1", fromMe: false }, messageTimestamp: 4, message: { conversation: "orig" } }, true);
    events.length = 0;
    const img = (n: number) => ({ kind: "image" as const, mime: "image/png", data: new Uint8Array([n]) });
    const m = await c.send(PEER, { text: "cap", replyToMessageId: "q1", attachments: [img(1), { kind: "video", mime: "video/mp4", data: new Uint8Array([2]) }, img(3)] });
    assert.equal(sent.length, 0);
    assert.equal(relayed.length, 4);
    const parentId = relayed[0]!.opts.messageId;
    assert.deepEqual([relayed[0]!.msg.albumMessage.expectedImageCount, relayed[0]!.msg.albumMessage.expectedVideoCount], [2, 1]);
    assert.equal(relayed[0]!.msg.albumMessage.contextInfo.stanzaId, "q1");
    for (const r of relayed.slice(1)) {
      assert.equal(r.msg.messageContextInfo.messageAssociation.associationType, MEDIA_ALBUM);
      assert.equal(r.msg.messageContextInfo.messageAssociation.parentMessageKey.id, parentId);
    }
    assert.equal(relayed[1]!.msg.imageMessage.caption, "cap");
    assert.equal(relayed[1]!.msg.imageMessage.contextInfo.stanzaId, "q1"); // also on the first picture, for clients that do not group
    assert.equal(relayed[2]!.msg.videoMessage.contextInfo, undefined);
    assert.equal(m.id, parentId);
    assert.deepEqual(ids(m), relayed.slice(1).map((r) => r.opts.messageId));
    assert.equal(m.text, "cap");
    assert.equal(m.replyTo?.messageId, "q1");
    assert.equal(m.fromMe, true);
    assert.equal(msgs(events).length, 0); // returned, not emitted
    // a receipt for one picture is the album's
    handlers["messages.update"]!([{ key: { remoteJid: PEER, id: relayed[2]!.opts.messageId, fromMe: true }, update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK } }]);
    const rc = events.filter((e) => e.type === "receipt").at(-1);
    assert.ok(rc && rc.type === "receipt" && rc.data.messageId === parentId && rc.data.status === "delivered");
    // deleting it deletes every picture and the parent
    await c.delete!(PEER, m.id);
    assert.deepEqual(sent.map((s) => s.content.delete.id), [...relayed.slice(1).map((r) => r.opts.messageId), parentId]);
  } finally { done(); }
});

test("send: one picture, or a picture with a GIF, is not an album", async () => {
  const { c, p, sent, relayed, done } = setup(); p.albumSend = true;
  try {
    await c.send(PEER, { text: "", attachments: [{ kind: "image", mime: "image/png", data: new Uint8Array([1]) }] });
    await c.send(PEER, { text: "", attachments: [{ kind: "image", mime: "image/png", data: new Uint8Array([1]) }, { kind: "video", mime: "video/mp4", data: new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]), gif: true }] });
    assert.equal(relayed.length, 0);
    assert.equal(sent.length, 3);
  } finally { done(); }
});
