// Messages being sent or failed outlive a reload of the chat.   cd apps/ui && npx tsx --test src/outbox.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { failedId, outboxArrived, outboxPut, sendingLine, withOutbox } from "./outbox";
import type { Message } from "./types";

const T = "2026-12-26T22:17:0";
const m = (id: string, text = "", sec = 0, extra: Partial<Message> = {}): Message => ({ id, chatId: "sig:x", sender: "You", senderId: "me", text, time: `${T}${sec}Z`, fromMe: true, ...extra });
const pic = { attachments: [{ id: "a", kind: "image" as const, mime: "image/png" }] };
const ids = (l: Message[]) => l.map((x) => x.id);

test("a placeholder is shown over any history, at its time, until the real message replaces it", () => {
  let box = outboxPut([], m("pend-1", "", 2, pic));
  assert.deepEqual(ids(withOutbox([], box, ["sig:x"])), ["pend-1"], "history dropped");
  assert.deepEqual(ids(withOutbox([m("a", "a", 1), m("b", "b", 3)], box, ["sig:x"])), ["a", "pend-1", "b"]);
  const other = [m("a")]; assert.equal(withOutbox(other, box, ["sig:y"]), other, "another chat: the same array");
  box = outboxPut(box, m("real", "", 2, pic), "pend-1");
  assert.deepEqual(ids(withOutbox([], box, ["sig:x"])), ["real"], "a history read that began earlier does not hide it");
  assert.deepEqual(ids(withOutbox([m("real", "", 2, pic)], box, ["sig:x"])), ["real"], "once");
});
test("event before the answer: one message, and a late failure does not come back", () => {
  let box = outboxPut(outboxPut([], m("pend-1", "ok")), m("pend-2", "ok", 1));
  box = outboxArrived(box, m("r1", "ok", 1)); assert.deepEqual(ids(box), ["r1", "pend-2"]);
  assert.equal(outboxArrived(box, m("r1", "ok", 1)), box, "the same event again does not retire the second one");
  assert.deepEqual(ids(outboxPut(box, m("r1", "ok", 1), "pend-1")), ["r1", "pend-2"]);
  assert.deepEqual(ids(outboxPut(box, m("local-9", "ok", 5), "pend-1")), ["r1", "pend-2"]);
});
test("old or historical messages with the same text do not retire a placeholder", () => {
  const box = outboxPut([], m("pend-1", "ok"));
  assert.equal(outboxArrived(box, { ...m("old", "ok"), time: "2026-12-26T20:00:00Z" }), box);
  assert.equal(outboxArrived(box, { ...m("h", "ok"), historical: true }), box);
});
test("a failed message stays; only one with an unknown outcome is retired by a late arrival", () => {
  const no = failedId("Network unreachable"), maybe = failedId("the other device did not answer in time (timed out)");
  const a = outboxPut(outboxPut([], m("pend-1", "", 0, pic)), m(no, "", 1, pic), "pend-1"); assert.deepEqual(ids(a), [no]);
  assert.equal(outboxArrived(a, m("r", "", 2, pic)), a);
  assert.deepEqual(ids(outboxArrived([m(maybe, "", 1, pic)], m("r", "", 2, pic))), ["r"]);
});
test("the backend's queue placeholder is left to the job list", () => {
  assert.deepEqual(outboxPut(outboxPut([], m("pend-1", "x")), m("pend-q-7", "x"), "pend-1"), []);
});
test("the line says who sends, when it is slow, and when the account is down there", () => {
  assert.equal(sendingLine(1, "Phone"), "Sending via Phone…"); assert.match(sendingLine(12, "Phone"), /longer than usual/); assert.match(sendingLine(1, "Phone", true), /not connected on Phone/); assert.equal(sendingLine(1), "Sending…");
});
