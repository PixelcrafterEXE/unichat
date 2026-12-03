// node --test (via tsx): a WhatsApp picture saved as standard + HD copy is shown once.   cd apps/ui && npx tsx --test src/hdpairs.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { withoutHdTwins } from "./hdpairs";
import { hdTwinsToHide } from "../../../packages/core/src/hdpairs";
import type { Message } from "./types";

const wa = () => "whatsapp";
const pic = (id: string, sec: number, w: number, h: number, thumb: boolean, x: Partial<Message> = {}): Message => ({ id, chatId: "wa:x", sender: "M", senderId: "m", text: "", time: new Date(Date.parse("2026-12-02T13:20:18Z") + sec * 1000).toISOString(), fromMe: false,
  attachments: [{ id: "a0", kind: "image", mime: "image/jpeg", width: w, height: h, ...(thumb ? { thumbnailDataUrl: "data:," } : {}) }], ...x }) as Message;
const ids = (ms: Message[]) => withoutHdTwins(ms, wa).map((m) => m.id);

test("the standard picture is hidden, the HD one stays; other networks and lists without a pair are untouched", () => {
  const ms = [pic("sd", 0, 1200, 1600, true, { text: "look" }), pic("hd", 6, 3000, 4000, false, { text: "look" })];
  assert.deepEqual(ids(ms), ["hd"]);
  assert.equal(withoutHdTwins(ms, () => "signal"), ms);
  const one = [ms[0]!]; assert.equal(withoutHdTwins(one, wa), one);
});
test("a reaction, a pin or a reply keeps the standard one and hides the HD copy", () => {
  const hd = pic("hd", 5, 3000, 4000, false);
  assert.deepEqual(ids([pic("sd", 0, 1200, 1600, true, { reactions: [{ emoji: "x", senderIds: ["a"] }] }), hd]), ["sd"]);
  assert.deepEqual(ids([pic("sd", 0, 1200, 1600, true, { pinned: true }), hd]), ["sd"]);
  assert.deepEqual(ids([pic("sd", 0, 1200, 1600, true), hd, { ...pic("r", 60, 1, 1, true), attachments: undefined, replyTo: { messageId: "sd" } } as Message]), ["sd", "r"]);
});
test("two real pictures are never merged", () => {
  const sd = pic("sd", 0, 1200, 1600, true);
  for (const other of [pic("o", 5, 1200, 1600, false), pic("o", 5, 3000, 4000, true), pic("o", 5, 4000, 3000, false), pic("o", 40, 3000, 4000, false), pic("o", 5, 3000, 4000, false, { text: "another" }), pic("o", 5, 3000, 4000, false, { senderId: "z" }), pic("o", 5, 3000, 4000, false, { fromMe: true })])
    assert.deepEqual(ids([sd, other]), ["sd", "o"]);
  assert.deepEqual(ids([sd, pic("sd2", 2, 1200, 1600, true), pic("h1", 5, 3000, 4000, false), pic("h2", 7, 3000, 4000, false)]), ["h1", "h2"], "two pairs in a row");
});
test("the shared media uses the same rule (core hdTwinsToHide); a reply outside the list counts when given as `quoted`", () => {
  const sd = pic("sd", 0, 1200, 1600, true), hd = pic("hd", 5, 3000, 4000, false), isWa = () => true;
  assert.deepEqual([...hdTwinsToHide([sd, hd], isWa)], [sd]);
  assert.deepEqual([...hdTwinsToHide([sd, hd], isWa, new Set(["sd"]))], [hd]);
  assert.deepEqual([...hdTwinsToHide([sd, hd], () => false)], []);
});
