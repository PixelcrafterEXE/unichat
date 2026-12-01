import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiagLog } from "./diag.js";

test("diag log: one line per entry, floods folded into a repeat count, long texts cut, rotation at the size limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "diag-")); let now = 1_000_000;
  const d = new DiagLog(dir, { now: () => now, maxBytes: 2000 });
  d.log("account", { account: "wa-1", state: "disconnected", detail: "Error 405" });
  for (let i = 0; i < 5; i++) d.log("call-failed", { method: "attachment", error: `MSPhone is offline (${1000 + i})` }); // same signature: digits folded
  now += 61_000; d.log("call-failed", { method: "attachment", error: "MSPhone is offline (1009)" });
  d.log("connector-error", { error: "x".repeat(1000) });
  const t = d.tail();
  assert.deepEqual(t.map((e) => e.kind), ["account", "call-failed", "call-failed", "connector-error"]);
  assert.equal(t[2]!.repeat, 4, "the 4 suppressed ones are counted on the next line");
  assert.equal((t[3]!.error as string).length, 300);
  for (let i = 0; i < 40; i++) { now += 61_000; d.log("crash", { n: i, error: "boom " + "y".repeat(100) }); }
  assert.ok(existsSync(d.file + ".1") && statSync(d.file).size <= 2400, "rotated");
  assert.ok(d.tail(1000).length > 10);
  rmSync(dir, { recursive: true, force: true });
});
