import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createFileOpener, PREFIX, runsWhenOpened, safeName } from "./openfile.js";

function make(f: { name?: string; mime?: string; err?: string } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "openfile-test-")), opened: string[] = [], loads: unknown[] = [];
  const o = createFileOpener({ tmp: () => tmp, platform: "linux", load: async (r) => { loads.push(r); return { dataBase64: Buffer.from("hello").toString("base64"), mime: f.mime ?? "application/pdf", name: f.name }; }, openPath: async (p) => { opened.push(p); return f.err ?? ""; } });
  return { o, tmp, opened, loads };
}
const REQ = { chatId: "a:c", messageId: "m", attachmentId: "a0" };

test("opens a read-only copy in a private temp folder, keeps the name; cleanup removes it", async () => {
  const { o, tmp, opened, loads } = make();
  assert.deepEqual(await o.open({ ...REQ, name: "../../Bericht März.pdf" }), { ok: true });
  assert.deepEqual(loads, [{ ...REQ, urgent: true }]);
  const p = opened[0]!; assert.ok(p.startsWith(join(tmp, PREFIX))); assert.equal(basename(p), "Bericht März.pdf"); assert.equal(readFileSync(p, "utf8"), "hello");
  assert.equal(statSync(p).mode & 0o777, 0o400); assert.equal(statSync(join(p, "../..")).mode & 0o777, 0o700);
  assert.deepEqual(await o.open({ ...REQ, name: "Bericht März.pdf" }), { ok: true }); assert.notEqual(opened[1], p, "the same file again is a new copy");
  o.cleanup(); assert.ok(!existsSync(p));
});
test("programs and scripts are refused, also when only the network's name shows it; nothing is opened", async () => {
  for (const name of ["x.exe", "X.Desktop", "a.pdf.sh", "a.exe. ", "run.JAR", "a.lnk"]) { const { o, opened, loads } = make(); assert.match((await o.open({ ...REQ, name })).error!, /program or script/); assert.equal(opened.length + loads.length, 0, name); }
  const { o, opened } = make({ name: "evil.bat" }); assert.equal((await o.open(REQ)).ok, false); assert.equal(opened.length, 0);
  assert.ok(!runsWhenOpened("report.pdf") && !runsWhenOpened("noext"));
});
test("names: no paths, control or direction characters; an extension from the type when there is none", () => {
  assert.equal(safeName("C:\\x\\a.txt"), "a.txt"); assert.equal(safeName(".bashrc"), "bashrc"); assert.equal(safeName("a\u202efdp.exe"), "a_fdp.exe");
  assert.equal(safeName(undefined, "application/pdf"), "attachment.pdf"); assert.equal(safeName("CON.txt"), "_CON.txt");
  const long = safeName("x".repeat(300) + ".docx"); assert.ok(long.length <= 120 && long.endsWith(".docx"));
});
test("bad requests and a system without a program for it", async () => {
  assert.equal((await make().o.open({ chatId: "a" })).ok, false); assert.equal((await make().o.open(null)).ok, false);
  assert.match((await make({ err: "no app" }).o.open({ ...REQ, name: "a.pdf" })).error!, /no app/);
});
test("sweep removes leftovers of earlier runs, not the current ones, other folders or links", async () => {
  const { o, tmp, opened } = make(); await o.open({ ...REQ, name: "a.pdf" });
  mkdirSync(join(tmp, PREFIX + "old")); writeFileSync(join(tmp, PREFIX + "old", "f"), "x"); mkdirSync(join(tmp, "other")); symlinkSync(join(tmp, "other"), join(tmp, PREFIX + "link"));
  o.sweep();
  assert.ok(!existsSync(join(tmp, PREFIX + "old")) && existsSync(join(tmp, "other")) && existsSync(join(tmp, PREFIX + "link")) && existsSync(opened[0]!));
});
