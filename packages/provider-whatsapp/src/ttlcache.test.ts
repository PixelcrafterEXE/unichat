// node --test: the cache that replaces Baileys' default node-cache (no size statistics, same get / set / del / flushAll contract).
import test from "node:test";
import assert from "node:assert/strict";
import { TtlCache } from "./ttlcache.js";

test("get / set / del / flushAll, entries expire after the ttl, values are not copied", () => {
  let t = 0; const c = new TtlCache(1000, 100, () => t), v = { a: 1 };
  c.set("k", v); assert.equal(c.get("k"), v); c.del("k"); assert.equal(c.get("k"), undefined);
  c.set("k", v); t = 999; assert.equal(c.get("k"), v); t = 1000; assert.equal(c.get("k"), undefined);
  c.set("a", 1); c.set("b", 2); c.flushAll(); assert.equal(c.size, 0);
});
test("bounded: beyond max the oldest go first; a rewrite counts as new", () => {
  const c = new TtlCache(60_000, 3); for (const k of ["a", "b", "c"]) c.set(k, k); c.set("a", "a2"); c.set("d", "d");
  assert.deepEqual(["a", "b", "c", "d"].map((k) => c.get(k)), ["a2", undefined, "c", "d"]);
});
test("big session-like values cost nothing to store (no size walk)", () => {
  const big = { chains: Array.from({ length: 2000 }, (_, i) => ({ key: Buffer.alloc(32, i), msgs: Array.from({ length: 20 }, (_, j) => ({ j, k: Buffer.alloc(32) })) })) };
  const c = new TtlCache(60_000), t0 = performance.now(); for (let i = 0; i < 2000; i++) c.set("s" + (i % 50), big);
  assert.ok(performance.now() - t0 < 50, "2000 writes of a large object stay well under 50 ms");
});
