// View-once media (#115): opened once (VIEWED receipt + ViewOnceOpen sync), opened on the phone, my own not kept. Fakes only, no network.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { IdentityKeyPair } from "@signalapp/libsignal-client";
import type { CoreEvent, Message } from "@unimsg/core";
import { ContentCodec, ReceiptType, type Content } from "../protocol/codec.js";
import { SignalClient } from "../service/client.js";
import { Inbound } from "../service/inbound.js";

const ME = "22222222-2222-4222-8222-222222222222";
const A = "11111111-1111-4111-8111-111111111111";

async function setup(readReceipts = true) {
  const client = new SignalClient({ accountId: "acc", dataDir: mkdtempSync(join(tmpdir(), "unimsg-signal-vo-")) });
  await client.store.load();
  client.store.setAccount({ aci: ME, deviceId: 2, password: "pw", registrationId: 5, aciIdentity: Buffer.from(IdentityKeyPair.generate().serialize()).toString("base64"), readReceipts, linkedAt: 0 });
  const events: CoreEvent[] = [];
  const priv = client as unknown as Record<string, unknown> & { makeInbound(): void; emit: (e: CoreEvent) => void; fetchAttachment: unknown };
  priv.emit = (e) => events.push(e);
  priv.makeInbound(); priv.chatConn = {};
  const calls: { aci: string; content: Content; mode: string }[] = [];
  priv.sender = { deliver: async (aci: string, content: Content, _t: number, mode: string) => { calls.push({ aci, content, mode }); }, deps: {} };
  const fetched: string[] = [];
  priv.fetchAttachment = async (ref: { cdnKey?: string }) => { fetched.push(ref.cdnKey ?? ""); return new Uint8Array([9, 9]); };
  client.store.data.contacts[A] = { aci: A, name: "Alice" };
  client.store.upsertChat({ id: A, kind: "dm" });
  const inb = (client as unknown as { inbound: Inbound }).inbound;
  const ptr = { cdnKey: "vo", cdnNumber: 3, key: randomBytes(64), size: 10, contentType: "image/jpeg" };
  return { client, events, calls, fetched, inb, ptr };
}
const msgs = (ev: CoreEvent[]) => ev.filter((e): e is Extract<CoreEvent, { type: "message" }> => e.type === "message").map((e) => e.data as Message);

test("open once: fetches the media, forgets its key, VIEWED receipt to the sender and ViewOnceOpen to my devices; a second open fails", async () => {
  const h = await setup();
  await h.inb.handle({ senderAci: A, senderDevice: 1, sealed: false, content: { dataMessage: { timestamp: 1_700_000_000_001, isViewOnce: true, attachments: [h.ptr] } } }, 1_700_000_000_001);
  const m = msgs(h.events).at(-1)!;
  assert.equal(m.viewOnce, true); assert.equal(m.text, "");
  const att = m.attachments![0]!.id;
  const r = await h.client.openViewOnce(m.id, att);
  assert.deepEqual([...r.data], [9, 9]); assert.equal(r.mime, "image/jpeg"); assert.deepEqual(h.fetched, ["vo"]);
  assert.equal(h.client.store.data.attachments[att], undefined);
  const receipt = h.calls.find((c) => c.mode === "message")!;
  assert.equal(receipt.aci, A); assert.equal(receipt.content.receiptMessage!.type, ReceiptType.VIEWED); assert.deepEqual(receipt.content.receiptMessage!.timestamp, [1_700_000_000_001]);
  const sync = h.calls.find((c) => c.mode === "sync")!;
  assert.equal(sync.aci, ME); assert.deepEqual(sync.content.syncMessage!.viewOnceOpen, { senderAci: A, timestamp: 1_700_000_000_001 });
  const rt = ContentCodec.decode(ContentCodec.encode(sync.content)).syncMessage!.viewOnceOpen!; // the wire field exists
  assert.equal(rt.senderAci, A); assert.equal(Number(rt.timestamp), 1_700_000_000_001);
  await assert.rejects(h.client.openViewOnce(m.id, att), /on your phone/);
  assert.equal(h.fetched.length, 1);
});

test("read receipts off: no VIEWED receipt, but my own devices still learn it was opened", async () => {
  const h = await setup(false);
  await h.inb.handle({ senderAci: A, senderDevice: 1, sealed: false, content: { dataMessage: { timestamp: 1_700_000_000_002, isViewOnce: true, attachments: [h.ptr] } } }, 1_700_000_000_002);
  const m = msgs(h.events).at(-1)!;
  await h.client.openViewOnce(m.id, m.attachments![0]!.id);
  assert.equal(h.calls.filter((c) => c.mode === "message").length, 0);
  assert.equal(h.calls.filter((c) => c.mode === "sync").length, 1);
});

test("opened on the phone (SyncMessage.ViewOnceOpen): message-update viewOnceOpened, key forgotten; a normal attachment is never opened this way", async () => {
  const h = await setup();
  await h.inb.handle({ senderAci: A, senderDevice: 1, sealed: false, content: { dataMessage: { timestamp: 1_700_000_000_003, isViewOnce: true, attachments: [h.ptr] } } }, 1_700_000_000_003);
  const m = msgs(h.events).at(-1)!;
  await h.inb.handle({ senderAci: ME, senderDevice: 1, sealed: false, content: { syncMessage: { viewOnceOpen: { senderAci: A, timestamp: 1_700_000_000_003 } } } }, 1_700_000_000_500);
  const up = h.events.find((e) => e.type === "message-update")!;
  assert.deepEqual(up.data, { chatId: A, messageId: m.id, patch: { viewOnceOpened: new Date(1_700_000_000_500).toISOString() } });
  assert.equal(h.client.store.data.attachments[m.attachments![0]!.id], undefined);
  await assert.rejects(h.client.openViewOnce(m.id, m.attachments![0]!.id), /on your phone/);
  await h.inb.handle({ senderAci: A, senderDevice: 1, sealed: false, content: { dataMessage: { timestamp: 1_700_000_000_004, attachments: [h.ptr] } } }, 1_700_000_000_004);
  const plain = msgs(h.events).at(-1)!;
  await assert.rejects(h.client.openViewOnce(plain.id, plain.attachments![0]!.id), /on your phone/);
});

test("my own view-once (sent from the phone) keeps no media key", async () => {
  const h = await setup();
  await h.inb.handle({ senderAci: ME, senderDevice: 1, sealed: false, content: { syncMessage: { sent: { destinationServiceId: A, timestamp: 1_700_000_000_005, message: { timestamp: 1_700_000_000_005, isViewOnce: true, attachments: [h.ptr] } } } } }, 1_700_000_000_005);
  const m = msgs(h.events).at(-1)!;
  assert.equal(m.fromMe, true); assert.equal(m.viewOnce, true);
  assert.equal(h.client.store.data.attachments[m.attachments![0]!.id], undefined);
});

test("send view-once: only one photo or video, no caption", async () => {
  const h = await setup();
  const pic = { kind: "image" as const, mime: "image/jpeg", data: new Uint8Array(10) };
  await assert.rejects(h.client.send(A, { text: "", viewOnce: true, attachments: [pic, pic] }), /one photo or video/);
  await assert.rejects(h.client.send(A, { text: "", viewOnce: true, attachments: [{ ...pic, kind: "file" }] }), /one photo or video/);
  await assert.rejects(h.client.send(A, { text: "look", viewOnce: true, attachments: [pic] }), /no caption/);
  assert.equal(h.calls.length, 0);
});
