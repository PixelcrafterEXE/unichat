// Verification between two real devices of one account against the throwaway Synapse (QR code, my devices, emojis).   lab/run.sh lab/verification.e2e.ts
import test from "node:test";
import assert from "node:assert/strict";
import { Actor, PASS, sleep, until } from "./harness.js";

const a = new Actor("alice", "lab-a"), b = new Actor("alice", "lab-b"), c = new Actor("alice", "lab-c");
const last = (x: Actor, id?: string) => x.of("verification", (d) => !id || d.id === id).at(-1);
const conn = (x: Actor) => x.conn as any;
/** `from` asks device `to`; both end up ready. */
async function ready(from: Actor, to: Actor) {
  const mark = to.mark();
  const { id } = await conn(from).verificationStart({ deviceId: to.sdk.getDeviceId() });
  const inc = await until(() => to.of("verification", (d) => d.phase === "incoming", mark).at(-1), "request arrives", 30_000);
  await conn(to).verificationAction(inc.id, "accept");
  return { id, inc: inc.id as string };
}

test("device A sets up verification with the password and is verified; B and C sign in and are not", async () => {
  await a.login();
  const r = await conn(a).verificationSetup({ password: PASS("alice") }); assert.match(r.recoveryKey, /^Es/);
  await until(async () => (await conn(a).verificationStatus()).state === "verified", "A verified");
  await b.login(); await c.login();
  assert.equal((await conn(b).verificationStatus()).state, "unverified");
  const all = await until(async () => { const x = await conn(a).verificationDevices(); return x.filter((d: any) => d.encrypted).length === 3 && x; }, "three devices"); // plus the session that created the account: no encryption
  const l = all.filter((d: any) => d.encrypted);
  assert.equal(l[0].current, true); assert.deepEqual(l.map((d: any) => d.verified), [true, false, false]); assert.ok(l.every((d: any) => d.name === "UniChat")); assert.ok(all.filter((d: any) => !d.encrypted).every((d: any) => !d.verified));
  console.log("devices:", JSON.stringify(l.map((d: any) => [d.name, d.current, d.verified, !!d.lastSeen])));
});

test("QR: A asks B, both offer codes, A scans B's code, B confirms: B is verified", async () => {
  await sleep(1500);
  const { id, inc } = await ready(a, b);
  await until(() => last(a, id)?.phase === "choose", "A offers the choice", 20_000); await until(() => last(b, inc)?.phase === "choose", "B offers the choice", 20_000);
  console.log("A qr:", !!last(a, id).qr, "scan:", last(a, id).canScan, "| B qr:", !!last(b, inc).qr, "scan:", last(b, inc).canScan, "| other:", last(a, id).other.name);
  assert.ok(last(b, inc).qr && last(a, id).canScan); assert.equal(Buffer.from(last(b, inc).qr, "base64").subarray(0, 6).toString(), "MATRIX"); assert.equal(last(a, id).other.name, "UniChat");
  await assert.rejects(conn(a).verificationAction(id, "scan", Buffer.from("MATRIX-not-a-code").toString("base64")), /does not belong/);
  await conn(a).verificationAction(id, "scan", last(b, inc).qr);
  await until(() => last(b, inc)?.phase === "scanned", "B asks whether A shows success", 20_000);
  await conn(b).verificationAction(inc, "confirm");
  await until(() => last(a, id)?.phase === "done" && last(b, inc)?.phase === "done", "both done", 30_000);
  await until(async () => (await conn(b).verificationStatus()).state === "verified", "B is verified", 30_000);
  await until(async () => (await conn(a).verificationDevices()).filter((d: any) => d.verified).length === 2, "A's list shows it", 20_000);
});

test("emojis instead of the code: A asks C, A compares emojis, both confirm: C is verified", async () => {
  const { id, inc } = await ready(a, c);
  await until(() => last(a, id)?.phase === "choose", "choice", 20_000);
  await conn(a).verificationAction(id, "emoji");
  await until(() => last(a, id)?.phase === "sas" && last(c, inc)?.phase === "sas", "emojis on both", 30_000);
  assert.deepEqual(last(a, id).emoji, last(c, inc).emoji);
  await Promise.all([conn(a).verificationAction(id, "confirm"), conn(c).verificationAction(inc, "confirm")]);
  await until(() => last(a, id)?.phase === "done" && last(c, inc)?.phase === "done", "both done", 30_000);
  await until(async () => (await conn(c).verificationStatus()).state === "verified", "C is verified", 30_000);
});

test("cleanup", async () => { for (const x of [a, b, c]) { await x.stop(); x.cleanup(); } });
