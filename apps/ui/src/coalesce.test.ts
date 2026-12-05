// node --test (via tsx): bursts of reload requests become at most one running call plus one follow-up.
import test from "node:test";
import assert from "node:assert/strict";
import { coalesce } from "./coalesce";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
test("a burst makes one call now and one after the gap, never two at once", async () => {
  let calls = 0, inFlight = 0, most = 0;
  const go = coalesce(async () => { calls++; inFlight++; most = Math.max(most, inFlight); await sleep(30); inFlight--; }, 20);
  for (let i = 0; i < 500; i++) go();
  await sleep(150);
  assert.equal(calls, 2); assert.equal(most, 1);
  go(); await sleep(60); assert.equal(calls, 3, "a quiet time later it runs again at once");
});
test("a failing call does not block later ones", async () => {
  let calls = 0; const go = coalesce(async () => { calls++; throw new Error("x"); }, 5);
  go(); await sleep(10); go(); await sleep(10); assert.equal(calls, 2);
});
