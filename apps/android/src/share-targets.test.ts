import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SHORTCUTS, MAX_TARGETS, pickShortcuts, pickTargets, type TargetChat } from "./share-targets.js";

const chat = (id: string, day: number, extra: Partial<TargetChat> = {}): TargetChat => ({ id, name: id.toUpperCase(), kind: "dm", lastMessageAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`, ...extra });
const mine = (day: number) => [{ fromMe: true, time: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z` }];

test("the chats you wrote in last, newest first; chats you never wrote in are not offered", async () => {
  const hist: Record<string, any[]> = { a: mine(3), b: mine(9), c: [{ fromMe: false, time: "2026-01-20T00:00:00Z" }, { fromMe: true, system: { kind: "info" }, time: "2026-01-20T00:00:00Z" }] };
  assert.deepEqual(await pickTargets([chat("a", 20), chat("b", 10, { kind: "group" }), chat("c", 21)], "full", async (id) => hist[id] ?? []),
    [{ chatId: "b", name: "B", group: true }, { chatId: "a", name: "A", group: false }]);
});
test("no chat you cannot send to, nothing hidden or archived, never more than the limit, a failing chat is skipped", async () => {
  const bad = [{ archived: true }, { readOnly: true }, { request: true }, { blocked: true }, { offline: "signed-out" }, { provisional: true }, { mergedInto: "x" }, { provider: "mesh" }, { name: "" }];
  assert.deepEqual(await pickTargets(bad.map((x, i) => chat("x" + i, 5, x)), "full", async () => mine(5)), []);
  assert.equal((await pickTargets(Array.from({ length: 20 }, (_, i) => chat("c" + i, i + 1)), "full", async () => mine(5))).length, MAX_TARGETS);
  assert.deepEqual((await pickTargets([chat("a", 2), chat("b", 1)], "full", async (id) => { if (id === "a") throw new Error("x"); return mine(1); })).map((t) => t.chatId), ["b"]);
});
test("hidden notification content: no names outside the app", async () => { assert.deepEqual(await pickTargets([chat("a", 2)], "hidden", async () => mine(1)), []); });
test("launcher search: share targets first, then other recent chats, also read-only ones, up to Android's limit", async () => {
  const list = [chat("a", 1), chat("b", 9, { readOnly: true }), chat("c", 8), chat("d", 10, { archived: true })];
  assert.deepEqual((await pickShortcuts(list, "full", async (id) => (id === "a" ? mine(1) : []))).map((t) => [t.chatId, t.share]), [["a", true], ["b", false], ["c", false]]);
  const many = await pickShortcuts(Array.from({ length: 28 }, (_, i) => chat("c" + i, i + 1)), "full", async () => mine(5));
  assert.equal(many.length, MAX_SHORTCUTS); assert.equal(many.filter((t) => t.share).length, MAX_TARGETS); assert.equal(new Set(many.map((t) => t.chatId)).size, MAX_SHORTCUTS);
  assert.deepEqual(await pickShortcuts(list, "hidden", async () => mine(1)), []);
});
