// View-once media (#115): mapped as view-once (not as an ordinary picture), opened once with a "played" receipt, opened on the phone,
// my own and keyless ones not openable, sent with viewOnce. Offline fixtures, no network, no WhatsApp account.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { proto } from "@whiskeysockets/baileys";
import type { CoreEvent, Message } from "@unimsg/core";
import { extract, hasViewOnceWrapper } from "./map.js";

const { default: factory, viewOnceReceiptType } = await import("./index.js");

/* eslint-disable @typescript-eslint/no-explicit-any */
function setup() {
  const d = mkdtempSync(join(tmpdir(), "wa-vo-"));
  const c = factory.create({ accountId: "t", dataDir: d });
  const p = c as any;
  const events: CoreEvent[] = [];
  p.emit = (e: CoreEvent) => events.push(e);
  p.auth = { creds: { me: { id: "491700000000:3@s.whatsapp.net", lid: "9000:3@lid" } } };
  p.opened = true;
  const dl: unknown[] = [];
  p.downloader = async (info: any) => { dl.push(info.directPath); return (async function* () { yield Buffer.from("SECRET"); })(); };
  const receipts: unknown[][] = []; const handlers: Record<string, (a: any) => void> = {};
  let privacy = { readreceipts: "all" };
  p.sock = {
    ev: { on: (n: string, h: (a: any) => void) => { handlers[n] = h; } },
    sendReceipt: async (...a: unknown[]) => { receipts.push(a); },
    fetchPrivacySettings: async () => privacy,
  };
  p.wire(p.sock);
  return { c, p, events, dl, receipts, handlers, setPrivacy: (v: string) => { privacy = { readreceipts: v }; }, done: () => { p.store.discard(); rmSync(d, { recursive: true, force: true }); } };
}
const DM = "4930@s.whatsapp.net", G = "120363@g.us";
const img = (o: object = {}) => ({ mimetype: "image/jpeg", mediaKey: randomBytes(32), directPath: "/vo/path", caption: "only once", jpegThumbnail: new Uint8Array([1, 2, 3]), ...o });
const vo = (id: string, o: { fromMe?: boolean; inner?: object; wrapper?: "viewOnceMessage" | "viewOnceMessageV2" | "viewOnceMessageV2Extension"; chat?: string; participant?: string } = {}) => ({
  key: { remoteJid: o.chat ?? DM, id, fromMe: !!o.fromMe, ...(o.participant ? { participant: o.participant } : {}) }, messageTimestamp: 10,
  message: { [o.wrapper ?? "viewOnceMessageV2"]: { message: { imageMessage: img(o.inner) } } },
});
const msgs = (ev: CoreEvent[]) => ev.filter((e): e is Extract<CoreEvent, { type: "message" }> => e.type === "message").map((e) => e.data as Message);

test("map: every view-once wrapper and the media's own flag mark it view-once; no thumbnail or waveform travels", () => {
  for (const w of ["viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension"] as const) {
    const raw = vo("x", { wrapper: w }).message as any;
    assert.equal(hasViewOnceWrapper(raw), true, w);
    const e = extract(raw)!; assert.equal(e.viewOnce, true, w); assert.equal(e.attachment!.att.thumbnailDataUrl, undefined);
  }
  const flagged = extract({ imageMessage: { ...img(), viewOnce: true } } as any)!; // Baileys already removed the wrapper
  assert.equal(flagged.viewOnce, true); assert.equal(flagged.attachment!.att.thumbnailDataUrl, undefined);
  const voice = extract({ viewOnceMessageV2: { message: { audioMessage: { mimetype: "audio/ogg", ptt: true, mediaKey: randomBytes(32), directPath: "/v", waveform: new Uint8Array([5, 6]) } } } } as any)!;
  assert.equal(voice.viewOnce, true); assert.equal(voice.attachment!.att.kind, "voice"); assert.equal(voice.attachment!.att.waveform, undefined);
  const normal = extract({ imageMessage: img() } as any)!;
  assert.equal(normal.viewOnce, undefined); assert.ok(normal.attachment!.att.thumbnailDataUrl);
  assert.equal(hasViewOnceWrapper({ ephemeralMessage: { message: { viewOnceMessage: { message: { imageMessage: img() } } } } } as any), true);
});

test("incoming view-once: a view-once message, not an ordinary picture; downloadAttachment refuses; opened once with a played receipt", async () => {
  const { c, p, events, dl, receipts, done } = setup();
  try {
    p.intake(vo("V1"), true);
    const m = msgs(events).at(-1)!;
    assert.equal(m.viewOnce, true); assert.equal(m.viewOnceKind, "image"); assert.equal(m.attachments!.length, 1); assert.equal(m.attachments![0]!.thumbnailDataUrl, undefined);
    await assert.rejects(c.downloadAttachment(DM, "V1", "a0"), /one-time viewer/);
    assert.deepEqual(dl, []);
    const r = await c.openViewOnce!(DM, "V1", "a0");
    assert.equal(Buffer.from(r.data).toString(), "SECRET"); assert.deepEqual(dl, ["/vo/path"]);
    assert.deepEqual(receipts, [[DM, undefined, ["V1"], "played"]]);
    const s = p.store.find(DM, "V1");
    assert.equal(s.att, undefined); assert.equal(s.m.attachments, undefined); assert.equal(s.m.text, ""); assert.ok(s.m.viewOnceOpened);
    await assert.rejects(c.openViewOnce!(DM, "V1", "a0"), /on your phone/);
    assert.equal(dl.length, 1);
  } finally { done(); }
});

test("read receipts off: played-self (my devices only); a group view-once names the sender as participant", async () => {
  const { c, p, receipts, setPrivacy, done } = setup();
  try {
    setPrivacy("none");
    p.intake(vo("V2", { chat: G, participant: "4915@s.whatsapp.net" }), true);
    await c.openViewOnce!(G, "V2", "a0");
    assert.deepEqual(receipts, [[G, "4915@s.whatsapp.net", ["V2"], "played-self"]]);
    assert.equal(viewOnceReceiptType({ readreceipts: "all" }), "played"); assert.equal(viewOnceReceiptType(undefined), "played-self");
  } finally { done(); }
});

test("opened on the phone: its played receipt marks the message opened here and drops the media; voice notes are untouched", async () => {
  const { c, p, events, handlers, done } = setup();
  try {
    p.intake(vo("V3"), true);
    p.intake({ key: { remoteJid: DM, id: "N1", fromMe: false }, messageTimestamp: 11, message: { imageMessage: img() } }, true);
    events.length = 0;
    handlers["messages.update"]!([{ key: { remoteJid: DM, id: "V3", fromMe: false }, update: { status: proto.WebMessageInfo.Status.PLAYED } }]);
    handlers["messages.update"]!([{ key: { remoteJid: DM, id: "N1", fromMe: false }, update: { status: proto.WebMessageInfo.Status.PLAYED } }]);
    const ups = events.filter((e) => e.type === "message-update") as any[];
    assert.equal(ups.length, 1); assert.equal(ups[0].data.messageId, "V3"); assert.ok(ups[0].data.patch.viewOnceOpened);
    assert.equal(p.store.find(DM, "V3").att, undefined);
    await assert.rejects(c.openViewOnce!(DM, "V3", "a0"), /on your phone/);
    assert.ok(p.store.find(DM, "N1").att, "an ordinary picture keeps its media");
  } finally { done(); }
});

test("my own view-once and one without a media key: shown as view-once, never openable here", async () => {
  const { c, p, events, done } = setup();
  try {
    p.intake(vo("MINE", { fromMe: true }), true);
    p.intake(vo("NOKEY", { inner: { mediaKey: undefined } }), true);
    for (const id of ["MINE", "NOKEY"]) {
      const m = msgs(events).find((x) => x.id === id)!;
      assert.equal(m.viewOnce, true); assert.equal(m.attachments, undefined); assert.equal(p.store.find(DM, id).att, undefined);
      await assert.rejects(c.openViewOnce!(DM, id, "a0"), /on your phone/);
    }
  } finally { done(); }
});

test("send view-once: the photo goes out with viewOnce; only one photo or video", async () => {
  const { c, p, done } = setup();
  try {
    const sent: any[] = [];
    p.sock.sendMessage = async (jid: string, content: any) => { sent.push(content); return { key: { id: "OUT", remoteJid: jid, fromMe: true }, messageTimestamp: 20, message: { viewOnceMessage: { message: { imageMessage: { mimetype: "image/jpeg", mediaKey: randomBytes(32), directPath: "/o" } } } } }; };
    const pic = { kind: "image" as const, mime: "image/jpeg", data: new Uint8Array([1]) };
    await assert.rejects(c.send(DM, { text: "", viewOnce: true, attachments: [pic, pic] }), /one photo or video/);
    const m = await c.send(DM, { text: "just once", viewOnce: true, attachments: [pic] });
    assert.equal(sent[0].viewOnce, true); assert.equal(sent[0].caption, "just once");
    assert.equal(m.viewOnce, true); assert.equal(m.attachments, undefined); assert.equal(p.store.find(DM, "OUT").att, undefined);
  } finally { done(); }
});
