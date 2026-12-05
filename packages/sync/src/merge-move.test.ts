// Merged chats across a device-to-device move (#127): a merge that holds a chat of the moved account must keep its members and settings on both devices.
// Real Hubs (fake providers) paired over loopback (127.0.0.1 only, nothing is scanned or contacted).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_CAPABILITIES, type Chat, type ChatMerge, type Connector, type ProviderFactory } from "@unimsg/core";
import { node, pairUp, until, type Node } from "./testkit.js";

const IG = "instagram-x1", SG = "signal-y1", IG_ANN = `${IG}:ann`, SG_ANN = `${SG}:ann`;
type Ctl = { by: Record<string, { s: number; t: number }> };
const dmOf = (accountId: string): Chat => ({ id: "ann", accountId, provider: accountId.split("-")[0], kind: "dm", name: "Ann", lastMessageAt: "2026-01-01T00:00:00Z" } as Chat);
const mkProvider = (ctl: Ctl, name: string): ProviderFactory => ({ name, displayName: name, login: "qr", capabilities: NO_CAPABILITIES,
  create: ({ accountId }: any) => ({ capabilities: NO_CAPABILITIES,
    async start() { (ctl.by[accountId] ??= { s: 0, t: 0 }).s++; }, async stop() { (ctl.by[accountId] ??= { s: 0, t: 0 }).t++; }, async logout() {}, async submitLogin() {},
    async spaces() { return []; }, async chats() { return [dmOf(accountId)]; }, async history() { return []; }, async members() { return []; },
    async downloadAttachment() { return { data: new Uint8Array(), mime: "x" }; }, async send() { throw new Error("n/a"); } }) as unknown as Connector,
  async importSession(dir: string) { writeFileSync(join(dir, ".resealed"), "1"); } });
type Dev = Node & { ctl: Ctl };
const made: string[] = []; process.on("exit", () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });
async function dev(name: string, ids: string[]): Promise<Dev> {
  const ctl: Ctl = { by: {} }, dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "mm-" + name + "-")); made.push(dir);
  for (const id of ids) { const f = join(dir, "accounts", id, "auth", "creds.json"); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, JSON.stringify({ k: "session-" + id })); }
  const n = await node(name, "memory", dir, ids.length ? (s) => { for (const id of ids) { s.putAccount({ id, provider: id.split("-")[0], label: "Acct " + id, status: "active" }); s.putMessages([{ id: "m-" + id, chatId: `${id}:ann`, sender: "Ann", senderId: "ann", text: "hi from " + id, time: "2026-01-01T00:00:00Z", fromMe: false }]); } } : undefined, undefined,
    { factories: [mkProvider(ctl, "instagram"), mkProvider(ctl, "signal")], opts: { move: { approvalMs: 4000, stepMs: 4000, commitMs: 700, settleMs: 40 } } });
  return Object.assign(n, { ctl });
}
const idOf = (n: Node) => n.svc.status().deviceId as string;
const liveOf = (n: Dev, id: string) => (n.ctl.by[id]?.s ?? 0) > (n.ctl.by[id]?.t ?? 0);
const mergeOn = (n: Node, id: string) => n.store.listMerges().find((m) => m.id === id);
const asking = (n: Node) => (n.svc.status().moves as any[]).find((m) => m.role === "in" && m.state === "asking");
const phase = (n: Node, tid: string) => (n.svc.status().moves as any[]).find((m) => m.tid === tid)?.phase;
const row = async (n: Node, id: string) => ((await n.call("snapshot")).chats as Chat[]).find((c) => c.id === id);
const both = (mg: ChatMerge | undefined) => [...(mg?.members ?? [])].sort();

async function setup() {
  const A = await dev("A", [IG, SG]), B = await dev("B", []);
  await until(async () => !!(await row(A, IG_ANN)) && !!(await row(A, SG_ANN)), "A lists both chats");
  const merged = await A.call("mergeChats", { chatIds: [IG_ANN, SG_ANN], name: "Ann (all)" });
  await A.call("setMergeVia", { mergeId: merged.id, chatId: IG_ANN });
  await pairUp(A, B);
  await until(() => both(mergeOn(B, merged.id)).length === 2 && B.store.listAccounts().some((a) => a.id === IG), "B has the merge and the account");
  return { A, B, M: merged.id as string };
}
async function move(A: Dev, B: Dev, acct: string) {
  const r = await A.call("syncMoveStart", { accountId: acct, deviceId: idOf(B), confirmed: true });
  await until(() => !!asking(B), "B is asked"); await B.call("syncMoveRespond", { transferId: r.transferId, accept: true });
  await until(() => phase(A, r.transferId) === "done" && phase(B, r.transferId) === "done", "move done", 15000);
}
const intact = (n: Node, M: string, what: string) => {
  const mg = mergeOn(n, M);
  assert.deepEqual(both(mg), [IG_ANN, SG_ANN].sort(), what + ": both members kept");
  assert.equal(mg?.name, "Ann (all)", what + ": name kept"); assert.equal(mg?.sendVia, IG_ANN, what + ": send-via kept");
};

test("moving an account keeps the merged chat (members, name, send-via) on both devices", async () => {
  const { A, B, M } = await setup();
  await move(A, B, IG);
  assert.ok(liveOf(B, IG) && !liveOf(A, IG));
  await new Promise((r) => setTimeout(r, 600)); // let the ledger replicate whatever it is going to
  intact(A, M, "source"); intact(B, M, "target");
  for (const n of [A, B]) {
    const r = await row(n, M); assert.ok(r, n.name + ": the merged row is listed");
    assert.deepEqual([...(r!.mergeMembers ?? [])].sort(), [IG_ANN, SG_ANN].sort(), n.name + ": the row shows both members");
  }
});

test("deleting the archive left on the source after a move does not take the chat out of the merge on the device that now holds the account", async () => {
  const { A, B, M } = await setup();
  await move(A, B, IG);
  await A.call("removeAccount", { accountId: IG, deleteData: true });
  await new Promise((r) => setTimeout(r, 900));
  intact(B, M, "target");
  assert.ok(liveOf(B, IG), "the account keeps running on the target");
  assert.equal(B.store.listAccounts().find((a) => a.id === IG)?.status, "active", "and stays active in B's store (it would not start after a restart otherwise)");
  const r = await row(B, M); assert.deepEqual([...(r!.mergeMembers ?? [])].sort(), [IG_ANN, SG_ANN].sort(), "B: the row shows both members");
  assert.equal(r!.mergeSendVia, IG_ANN);
  const a = await row(A, M); assert.deepEqual(a?.mergeMembers, [SG_ANN], "A: the merged row shows what is still here");
});
