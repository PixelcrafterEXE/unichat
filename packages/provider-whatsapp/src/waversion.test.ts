// WhatsApp refuses outdated client versions with 405 at login: the newest known version is used (waversion.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { pickVersion, type WaVersion } from "./waversion.js";

const src = (web?: WaVersion, baileys?: WaVersion) => ({ web: async () => web, baileys: async () => baileys });

test("WhatsApp Web's own version wins over Baileys' lagging one (the 2026-12-01 405s)", async () => {
  assert.deepEqual(await pickVersion(undefined, src([2, 3000, 1056665813], [2, 3000, 1043857760])), { version: [2, 3000, 1056665813], from: "web" });
});

test("the last version that connected is used when the sources can't be read or are older; nothing at all leaves Baileys' default", async () => {
  assert.deepEqual(await pickVersion([2, 3000, 1050000000], src(undefined, undefined)), { version: [2, 3000, 1050000000], from: "saved" });
  assert.deepEqual(await pickVersion([2, 3000, 1050000000], src(undefined, [2, 3000, 1043857760])), { version: [2, 3000, 1050000000], from: "saved" });
  assert.deepEqual(await pickVersion([2, 3000, 1050000000], src([2, 3000, 1050000000])), { version: [2, 3000, 1050000000], from: "web" }, "equal: the live source is named");
  assert.equal(await pickVersion(undefined, src()), undefined);
  assert.equal(await pickVersion(["x"], src()), undefined, "a broken saved value is ignored");
});
