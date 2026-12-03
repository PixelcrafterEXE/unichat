import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "./hub.js";
import { MemoryStore, type StoredAccount } from "./store.js";
import { NO_CAPABILITIES, type Connector, type CoreEvent, type ProviderFactory } from "./provider.js";
import type { Chat, Message } from "./model.js";

// #130: an account added without a name gets the name its messenger knows after sign-in; a name the user set is kept.
class Fake implements Connector {
  capabilities = NO_CAPABILITIES; emit: (e: CoreEvent) => void = () => {}; id = "";
  constructor(public name?: string) {}
  async start(emit: (e: CoreEvent) => void) { this.emit = emit; }
  async stop() {} async logout() {} async submitLogin() {}
  async spaces() { return []; }
  async chats(): Promise<Chat[]> { return []; }
  async history(): Promise<Message[]> { return []; }
  async members() { return []; }
  async downloadAttachment(): Promise<never> { throw new Error("n/a"); }
  async send(): Promise<Message> { throw new Error("n/a"); }
}
class Named extends Fake { accountName() { return this.name; } } // Fake itself has no hook

/** Counts label writes, like the sync store does before it queues an "ac" row. */
class CountingStore extends MemoryStore {
  labelWrites = 0;
  override putAccount(a: StoredAccount) { const pre = this.listAccounts().find((x) => x.id === a.id); if (pre && pre.label !== a.label) this.labelWrites++; super.putAccount(a); }
}

function setup(store = new CountingStore()) {
  const dir = mkdtempSync(join(tmpdir(), "hub-acname-")), conns: Fake[] = [];
  let next: string | undefined = "@neo";
  const factories: ProviderFactory[] = [
    { name: "fake", displayName: "Fake", login: "qr", capabilities: NO_CAPABILITIES, create: (o) => { const c = new Named(next); c.id = o.accountId; conns.push(c); return c; } },
    { name: "plain", displayName: "Plain", login: "qr", capabilities: NO_CAPABILITIES, create: (o) => { const c = new Fake(); c.id = o.accountId; conns.push(c); return c; } },
  ];
  const hub = new Hub(dir, factories, store);
  const call = (m: string, p?: unknown) => hub.call(m, p) as Promise<any>;
  const label = async (id: string) => ((await call("accounts")) as { id: string; label: string }[]).find((a) => a.id === id)!.label;
  const stored = (id: string) => store.listAccounts().find((a) => a.id === id)!.label;
  return { dir, hub, store, conns, call, label, stored, setNext: (n: string | undefined) => { next = n; }, done: async () => { await hub.shutdown(); rmSync(dir, { recursive: true, force: true }); } };
}
const connected = (c: Fake, id: string) => c.emit({ type: "account", data: { id, state: "connected" } });

test("account name: the messenger's handle replaces the id after sign-in, once; reconnects write nothing", async () => {
  const t = setup();
  try {
    const a = await t.call("addAccount", { provider: "fake" });
    assert.equal(a.label, a.id, "no name before sign-in");
    connected(t.conns[0]!, a.id);
    assert.equal(await t.label(a.id), "@neo"); assert.equal(t.stored(a.id), "@neo");
    const n = t.store.labelWrites;
    connected(t.conns[0]!, a.id); t.conns[0]!.emit({ type: "chats-changed", data: {} });
    assert.equal(t.store.labelWrites, n, "same name: no write, so no sync row");
    t.conns[0]!.name = "@other"; connected(t.conns[0]!, a.id);
    assert.equal(await t.label(a.id), "@neo", "a name once given is not chased (it may have been the user's choice since)");
  } finally { await t.done(); }
});

test("account name: messenger name as fallback, upgraded once the connector knows the handle", async () => {
  const t = setup();
  try {
    t.setNext(undefined);
    const a = await t.call("addAccount", { provider: "fake" });
    connected(t.conns[0]!, a.id);
    assert.equal(await t.label(a.id), "Fake", "nothing known yet: the messenger's name");
    t.conns[0]!.name = "  +1 555\n0100 "; t.conns[0]!.emit({ type: "chats-changed", data: {} });
    assert.equal(await t.label(a.id), "+1 555 0100", "learnt later (e.g. with the chat list): whitespace folded");
    const b = await t.call("addAccount", { provider: "plain" });
    connected(t.conns[1]!, b.id);
    assert.equal(await t.label(b.id), "Plain", "connector without the hook: messenger name");
  } finally { await t.done(); }
});

test("account name: a name the user set is never replaced (before or after sign-in, or synced from another device)", async () => {
  const t = setup();
  try {
    const a = await t.call("addAccount", { provider: "fake", label: "Work" });
    connected(t.conns[0]!, a.id);
    assert.equal(await t.label(a.id), "Work");
    const b = await t.call("addAccount", { provider: "fake" });
    await t.call("renameAccount", { accountId: b.id, label: "Private" });
    connected(t.conns[1]!, b.id);
    assert.equal(await t.label(b.id), "Private");
    // another device renamed it: the sync store writes the row and the hub reloads
    const c = await t.call("addAccount", { provider: "fake" });
    t.store.putAccount({ id: c.id, provider: "fake", label: "Family", status: "active" }); await t.hub.reloadFromStore({ search: false });
    assert.equal(await t.label(c.id), "Family", "synced rename reaches the in-memory list");
    connected(t.conns[2]!, c.id);
    assert.equal(t.stored(c.id), "Family"); assert.equal(await t.label(c.id), "Family");
  } finally { await t.done(); }
});

test("account name: an existing account still labelled by its id is named at its next sign-in", async () => {
  const store = new CountingStore();
  store.putAccount({ id: "fake-0001", provider: "fake", label: "fake-0001", status: "active" });
  store.putAccount({ id: "fake-0002", provider: "fake", label: "Kept", status: "active" });
  const t = setup(store);
  try {
    await t.hub.init();
    assert.equal(await t.label("fake-0001"), "fake-0001");
    for (const c of t.conns) connected(c, c.id);
    assert.equal(await t.label("fake-0001"), "@neo"); assert.equal(t.stored("fake-0001"), "@neo");
    assert.equal(await t.label("fake-0002"), "Kept");
  } finally { await t.done(); }
});
