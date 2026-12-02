#!/usr/bin/env node
// The native SQLite add-on (android/app/src/main/cpp/sqlite-addon.cpp) and the engine around it (src/sqlite-shim.ts), on this machine:
// compiles the add-on for the host's Node (same SQLite source and options as CMakeLists.txt), then runs it through the shim, including the
// move of a database written by the sql.js engine. Needs a C/C++ compiler and Node's headers; without them it says so and does nothing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "unimsg-native-sqlite-"));
const inc = [join(dirname(dirname(process.execPath)), "include/node"), "/usr/include/node", join(root, "android/app/libnode/include/node")].find((d) => existsSync(join(d, "node_api.h")));
const cc = ["cc", "gcc", "clang"].find((c) => !spawnSync(c, ["--version"]).error), cxx = ["c++", "g++", "clang++"].find((c) => !spawnSync(c, ["--version"]).error);
if (!inc || !cc || !cxx || process.platform !== "linux") { console.log("native SQLite test SKIPPED: " + (!inc ? "no Node headers (node_api.h)" : process.platform !== "linux" ? "linux only" : "no C/C++ compiler")); process.exit(0); }
const src = realpathSync(join(root, "node_modules/better-sqlite3/deps/sqlite3"));
const cmake = readFileSync(join(root, "android/app/src/main/cpp/CMakeLists.txt"), "utf8");
const defs = /target_compile_definitions\(unimsg_sqlite PRIVATE ([^)]*)\)/.exec(cmake)[1].trim().split(/\s+/).map((d) => "-D" + d);
const so = join(work, "unimsg_sqlite.node");
execFileSync(cc, ["-c", "-O1", "-fPIC", "-fvisibility=hidden", ...defs, join(src, "sqlite3.c"), "-o", join(work, "s.o")]);
execFileSync(cxx, ["-std=c++17", "-Wall", "-Wextra", "-Werror", "-O1", "-fPIC", "-shared", "-fvisibility=hidden", "-I" + inc, "-I" + src, join(root, "android/app/src/main/cpp/sqlite-addon.cpp"), join(work, "s.o"), "-o", so]);

await build({ entryPoints: [join(root, "src/sqlite-shim.ts")], outfile: join(work, "shim.mjs"), bundle: true, format: "esm", platform: "node", external: ["sql.js"], logLevel: "silent",
  banner: { js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);` } });
await build({ entryPoints: [join(root, "node_modules/sql.js/dist/sql-wasm.js")], outfile: join(work, "node_modules/sql.js/index.cjs"), bundle: true, format: "cjs", platform: "node", logLevel: "silent" });
writeFileSync(join(work, "node_modules/sql.js/package.json"), JSON.stringify({ name: "sql.js", main: "index.cjs" }));
copyFileSync(join(root, "node_modules/sql.js/dist/sql-wasm.wasm"), join(work, "sql-wasm.wasm"));
process.env.UNIMSG_SQLITE_NODE = so; process.env.UNIMSG_SQLJS_FLUSH_MS = "50";
const load = async (engine) => { process.env.UNIMSG_SQLITE = engine; const m = await import(pathToFileURL(join(work, "shim.mjs")).href + "?" + engine + Math.random()); await m.prepareSqlite(); return m; };
const ok = (m) => console.log("  ok  " + m);
const native = await load("native");
let n = 0; const file = () => join(work, `db${++n}.sqlite`);
const throws = (f, re) => assert.throws(f, re);

{ // values, results, errors
  const db = new native.DatabaseSync(file()); db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t(id INTEGER PRIMARY KEY, a, b)");
  const big = new Uint8Array(70000).map((_, i) => i), ins = db.prepare("INSERT INTO t(a,b) VALUES(?,?)");
  assert.deepEqual(ins.run("Grüße 🙂\u0000x", 1.5), { changes: 1, lastInsertRowid: 1 });
  ins.run(Buffer.from(big), null); ins.run(2 ** 40, 12n); ins.run(new Uint8Array(0), undefined); ins.run(big.subarray(10, 13), -0.25);
  const r = db.prepare("SELECT * FROM t ORDER BY id").all();
  assert.equal(r[0].a, "Grüße 🙂\u0000x"); assert.equal(r[0].b, 1.5); assert.deepEqual(Buffer.from(r[1].a), Buffer.from(big)); assert.equal(r[1].b, null); assert.equal(r[2].a, 2 ** 40); assert.equal(r[2].b, 12); assert.equal(r[3].a.length, 0); assert.equal(r[3].b, null); assert.deepEqual([...r[4].a], [10, 11, 12]); assert.equal(r[4].b, -0.25);
  assert.equal(db.prepare("SELECT count(*) c FROM t").get().c, 5); assert.equal(db.prepare("SELECT 1 x WHERE 0").get(), undefined); assert.deepEqual([...db.prepare("SELECT id FROM t WHERE id>?").iterate(3)].map((x) => x.id), [4, 5]);
  assert.equal(db.prepare("DELETE FROM t WHERE id>?").run(3).changes, 2); assert.equal(db.prepare("PRAGMA table_info(t)").all().length, 3);
  throws(() => db.prepare("SELECT nope FROM t").all(), /no such column/); throws(() => db.exec("SELEC 1"), /syntax/); throws(() => db.prepare("INSERT INTO t(id) VALUES(?)").run(1), /UNIQUE/); throws(() => db.prepare("SELECT ?").all({}), /cannot bind parameter 1/); throws(() => db.prepare("SELECT ?").all(1, 2), /cannot bind parameter 2/); throws(() => db.prepare("").all(), /empty/);
  db.exec("BEGIN"); db.prepare("DELETE FROM t").run(); db.exec("ROLLBACK"); assert.equal(db.prepare("SELECT count(*) c FROM t").get().c, 3);
  db.exec("CREATE TABLE many(i)"); db.exec("BEGIN"); for (let i = 0; i < 20000; i++) db.prepare("INSERT INTO many VALUES(?)").run(i); db.exec("COMMIT"); assert.equal(db.prepare("SELECT i FROM many").all().length, 20000);
  db.close(); throws(() => db.exec("SELECT 1"), /not open/); throws(() => db.prepare("SELECT 1").all(), /not open/); ok("values, results, errors, transactions, close");
}
const written = async () => { // a database as the sql.js engine leaves it
  const f = file(), js = await load("sqljs"), db = new js.DatabaseSync(f); db.exec("PRAGMA journal_mode = WAL"); db.exec("CREATE TABLE t(a)"); for (let i = 0; i < 500; i++) db.prepare("INSERT INTO t VALUES(?)").run("row" + i + "x".repeat(100)); db.close(); return f;
};
const count = (f) => { const db = new native.DatabaseSync(f); try { db.exec("PRAGMA journal_mode = WAL"); return db.prepare("SELECT count(*) c FROM t").get().c; } finally { db.close(); } };
{ const f = await written(); assert.equal(count(f), 500); ok("a sql.js database opens natively with everything in it");
  const db = new native.DatabaseSync(f); db.exec("PRAGMA journal_mode = WAL"); db.prepare("INSERT INTO t VALUES('new')").run(); // not closed: like a hard kill, the row is in the -wal
  assert.ok(statSync(f + "-wal").size > 0); copyFileSync(f, f + ".k"); copyFileSync(f + "-wal", f + ".k-wal"); assert.equal(count(f + ".k"), 501); ok("a change survives a kill right after it (WAL recovery)");
  const js = await load("sqljs"); throws(() => new js.DatabaseSync(f), /native SQLite engine/); db.close(); ok("sql.js refuses a file the native engine uses"); }
{ const f = await written(), b = f + ".bak"; copyFileSync(f, b); writeFileSync(f, readFileSync(f).subarray(0, 5000)); writeFileSync(f + "-wal", "stale"); assert.equal(count(f), 500); assert.ok(readdirSync(work).some((x) => x.startsWith(f.split("/").pop() + ".corrupt-")) && existsSync(b)); ok("a damaged main file: restored from .bak, damaged one and its stale WAL set aside, .bak kept"); }
{ const f = await written(); const d = readFileSync(f); d.fill(0xab, 4096 * 2, 4096 * 6); writeFileSync(f, d); throws(() => count(f), /malformed/); assert.equal(statSync(f).size % 4096, 0); ok("damage in the middle: the read fails with an error, the file stays"); }
{ const f = await written(); const d = readFileSync(f); d.fill(0xab, 100, 4096); writeFileSync(f, d); throws(() => new native.DatabaseSync(f), /corrupt and no usable backup/); assert.ok(readdirSync(work).some((x) => x.startsWith(f.split("/").pop() + ".corrupt-"))); ok("damaged and no backup: refuses to start, keeps the file"); }
{ const f = await written(); copyFileSync(f, f + ".tmp"); rmSync(f); assert.equal(count(f), 500); ok("main missing between two renames: the complete .tmp is taken"); }
{ const f = file(), auto = await load("auto"); const e = process.getBuiltinModule?.("node:sqlite") ? "node" : "native"; const db = new auto.DatabaseSync(f); db.exec("CREATE TABLE x(a)"); db.close(); ok("auto picks " + e); }
rmSync(work, { recursive: true, force: true });
console.log("NATIVE SQLITE TEST PASSED");
