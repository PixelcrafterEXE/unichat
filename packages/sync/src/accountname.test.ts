// #130: the name an account gets after sign-in reaches the other device, and a rename made there is never replaced or bounced back.
import test from "node:test";
import assert from "node:assert/strict";
import { NO_CAPABILITIES, type Connector, type CoreEvent, type ProviderFactory } from "@unimsg/core";
import { node, pairUp, until } from "./testkit.js";

const emits = new Map<string, (e: CoreEvent) => void>();
const named: ProviderFactory = { name: "named", displayName: "Named", login: "qr", capabilities: NO_CAPABILITIES, create: ({ accountId }) => ({
  capabilities: NO_CAPABILITIES, async start(emit: (e: CoreEvent) => void) { emits.set(accountId, emit); }, async stop() {}, async logout() {}, async submitLogin() {},
  accountName: () => "@neo",
  async spaces() { return []; }, async chats() { return []; }, async history() { return []; }, async members() { return []; },
  async downloadAttachment() { return { data: new Uint8Array(), mime: "x" }; }, async send() { throw new Error("n/a"); } }) as unknown as Connector };

test("account name from sign-in replicates; a rename on the other device wins and does not ping-pong", async () => {
  const A = await node("A", "memory", undefined, undefined, undefined, { factories: [named] }), B = await node("B", "memory", undefined, undefined, undefined, { factories: [named] });
  await pairUp(A, B);
  const label = async (n: typeof A, id: string) => ((await n.call("accounts")) as { id: string; label: string }[]).find((a) => a.id === id)?.label;
  const a = await A.call("addAccount", { provider: "named" });
  const connect = () => emits.get(a.id)!({ type: "account", data: { id: a.id, state: "connected" } });
  connect();
  assert.equal(await label(A, a.id), "@neo");
  await until(async () => (await label(B, a.id)) === "@neo", "the name reaches B (store and account list)");
  await B.call("renameAccount", { accountId: a.id, label: "Work" });
  await until(async () => (await label(A, a.id)) === "Work", "B's rename reaches A's account list");
  connect(); // A signs in again: its stored label is the user's now
  await new Promise((r) => setTimeout(r, 600));
  for (const n of [A, B]) { assert.equal(await label(n, a.id), "Work"); assert.equal(n.store.listAccounts().find((x) => x.id === a.id)!.label, "Work"); }
  for (const n of [A, B]) await n.stop();
});
