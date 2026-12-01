// node --test (via tsx): old WhatsApp placeholders are shown as given up (#117).   cd apps/ui && npx tsx --test src/waiting.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { withOldWaitingGivenUp } from "./waiting";
import type { Message } from "./types";

const now = Date.parse("2026-12-01T12:00:00Z");
const m = (id: string, text: string, time: string): Message => ({ id, chatId: "wa:x", sender: "A", senderId: "a", text, time, fromMe: true });
test("a 'Waiting' placeholder older than 3 days says it was not decrypted; newer ones, other texts and other networks stay", () => {
  const W = "Waiting for this message. Your phone is being asked to send it again.";
  const ms = [m("old", W, "2026-11-20T10:00:00Z"), m("new", W, "2026-11-30T10:00:00Z"), m("text", "hello", "2026-11-01T10:00:00Z")];
  const out = withOldWaitingGivenUp(ms, () => "whatsapp", now);
  assert.match(out[0]!.text, /couldn't be decrypted/); assert.equal(out[0]!.card?.title, "Message not decrypted");
  assert.equal(out[1], ms[1]); assert.equal(out[2], ms[2]);
  assert.equal(withOldWaitingGivenUp(ms, () => "signal", now)[0], ms[0]);
  const plain = [m("a", "hi", "2026-11-01T10:00:00Z")]; assert.equal(withOldWaitingGivenUp(plain, () => "whatsapp", now), plain, "nothing to do: same array");
});

import { placeholderNotice } from "./waiting";
test("WhatsApp placeholders become notices naming whose message it is; other messages and networks are left alone", () => {
  const wa = () => "whatsapp";
  const gave = { ...m("g", "This message couldn't be decrypted. Open WhatsApp on your phone to read it.", "2026-11-20T10:00:00Z"), fromMe: false, sender: "Tom" };
  assert.match(placeholderNotice(gave, wa)!, /^A message from Tom couldn't be decrypted/);
  assert.match(placeholderNotice({ ...m("w", "Waiting for this message. Your phone is being asked to send it again.", "2026-11-30T10:00:00Z") }, wa)!, /^Your message is still on its way/);
  assert.equal(placeholderNotice(m("t", "hello", "2026-11-30T10:00:00Z"), wa), undefined);
  assert.equal(placeholderNotice(gave, () => "signal"), undefined);
});
