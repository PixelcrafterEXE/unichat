import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { marshal, serveOnBus, sessionBusPath, splitSignature, unmarshal, variant } from "./dbus.js";
import { BUS_NAME, buildIndex, createSearchProvider, OBJECT_PATH, roundPicture, searchChats, type SearchSnapshot } from "./search-provider.js";

const snap: SearchSnapshot = {
  providers: [{ name: "whatsapp", displayName: "WhatsApp" }, { name: "discord", displayName: "Discord" }], spaces: [{ id: "s1", name: "Work" }],
  chats: [
    { id: "a", name: "José Müller", kind: "dm", provider: "whatsapp", lastMessageAt: "2026-01-02" },
    { id: "b", name: "general", kind: "channel", provider: "discord", spaceId: "s1", lastMessageAt: "2026-01-03" },
    { id: "c", name: "Team José", kind: "group", provider: "whatsapp", lastMessageAt: "2026-01-09" },
    { id: "d", name: "Josefine", kind: "dm", provider: "whatsapp", lastMessageAt: "2026-01-01" },
    { id: "e", name: "Josef old", kind: "dm", provider: "whatsapp", lastMessageAt: "2026-01-10", archived: true },
    { id: "f", name: "José Müller", kind: "dm", provider: "whatsapp", mergedInto: "x" },
  ] };

test("search: accents and case do not matter, best match first, archived last, a merged member is not listed", () => {
  const ix = buildIndex(snap);
  assert.deepEqual(searchChats(ix, ["JOSE"]), ["a", "d", "c", "e"]);
  assert.deepEqual(searchChats(ix, ["work", "gen"]), ["b"]);
  assert.deepEqual(searchChats(ix, ["whatsapp"]), []); // where a chat is does not find it alone
  assert.deepEqual(searchChats(ix, ["jose", "nobody"]), []);
  assert.deepEqual(searchChats(ix, [" "]), []);
  assert.equal(ix.find((e) => e.id === "b")!.description, "Discord · Work");
});

test("D-Bus values survive a round trip", () => {
  assert.deepEqual(splitSignature("sa{sv}(ib)u"), ["s", "a{sv}", "(ib)", "u"]);
  assert.throws(() => splitSignature("(s"));
  const v = [["ä", ""], [["k", variant("(ibay)", [-5, true, [1, 2, 3]])]], [], 7];
  assert.deepEqual(unmarshal("asa{sv}a(su)u", marshal("asa{sv}a(su)u", v)), v);
  assert.throws(() => unmarshal("s", Buffer.from([9, 0, 0, 0, 65])));
});

test("the session bus address", () => {
  assert.equal(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: "tcp:host=x;unix:path=/run/a%20b,guid=1" }), "/run/a b");
  assert.equal(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: "unix:abstract=/tmp/x" }), "\0/tmp/x");
  assert.equal(sessionBusPath({ XDG_RUNTIME_DIR: "/run/user/1" }), "/run/user/1/bus");
  assert.equal(sessionBusPath({}), undefined);
});

test("a picture is cut to a circle", () => {
  const r = roundPicture({ width: 8, height: 8, data: new Uint8Array(256).fill(255) });
  assert.equal(r.data[3], 0); assert.equal(r.data[(4 * 8 + 4) * 4 + 3], 255);
});

const haveBus = ["dbus-daemon", "gdbus"].every((c) => !spawnSync(c, ["--version"]).error);
test("over a real bus: search, details, open; a second instance does not take over", { skip: !haveBus }, async () => {
  const daemon = spawn("dbus-daemon", ["--session", "--nofork", "--print-address"], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    const address = await new Promise<string>((r) => daemon.stdout.once("data", (b) => r(String(b).trim())));
    const opened: string[] = [], bus = sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: address })!;
    const service = createSearchProvider({ snapshot: async () => snap, openChat: (id) => opened.push(id), openSearch: (q) => opened.push("search " + q),
      picture: async (id) => id === "a" ? { width: 2, height: 1, data: new Uint8Array(8).fill(9) } : undefined });
    const s = await serveOnBus(bus, service);
    const call = async (m: string, ...args: string[]) => (await promisify(execFile)("gdbus", ["call", "--session", "--dest", BUS_NAME, "--object-path", OBJECT_PATH, "--method", m, ...args], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: address } })).stdout.trim();
    const P = "org.gnome.Shell.SearchProvider2.";
    assert.equal(await call(P + "GetInitialResultSet", "['jose']"), "(['a', 'd', 'c', 'e'],)");
    assert.equal(await call(P + "GetSubsearchResultSet", "['a']", "['team']"), "(['c'],)");
    const metas = await call(P + "GetResultMetas", "['a', 'b', 'gone']");
    assert.match(metas, /'name': <'José Müller'>, 'description': <'WhatsApp'>, 'icon-data': <\(2, 1, 8, true, 8, 4, \[byte 0x09/);
    assert.match(metas, /'gicon': <'system-users-symbolic'>/); assert.doesNotMatch(metas, /gone/);
    await call(P + "ActivateResult", "a", "['jose']", "uint32 1"); await call(P + "ActivateResult", "unknown", "['x']", "uint32 1"); await call(P + "LaunchSearch", "['two', 'words']", "uint32 1");
    assert.deepEqual(opened, ["a", "search two words"]);
    await assert.rejects(call(P + "Nope"), /UnknownMethod/);
    await assert.rejects(serveOnBus(bus, service), /taken/);
    s.close();
  } finally { daemon.kill(); }
});
