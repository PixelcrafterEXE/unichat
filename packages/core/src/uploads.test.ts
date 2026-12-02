import test from "node:test";
import assert from "node:assert/strict";
import { Uploads } from "./uploads.js";

const b64 = (s: string) => Buffer.from(s).toString("base64");
test("a file in pieces becomes the bytes of its attachment, once; other attachments stay as they are", () => {
  const u = new Uploads(), { id } = u.call("uploadStart") as { id: string };
  u.call("uploadChunk", { id, dataBase64: b64("hello ") }); assert.deepEqual(u.call("uploadChunk", { id, dataBase64: b64("world") }), { bytes: 11 });
  const p = u.resolve({ text: "x", attachments: [{ kind: "file", name: "a", uploadId: id }, { kind: "file", name: "b", dataBase64: b64("inline") }] });
  assert.equal(p.attachments[0].data.toString(), "hello world"); assert.equal(p.attachments[0].uploadId, undefined); assert.deepEqual(p.attachments[1], { kind: "file", name: "b", dataBase64: b64("inline") });
  assert.throws(() => u.resolve({ attachments: [{ uploadId: id }] }), /expired/);
});
test("`data` from outside is dropped; unknown, discarded and idle uploads are refused", () => {
  let t = 0; const u = new Uploads(() => t);
  assert.equal(u.resolve({ attachments: [{ data: { evil: 1 }, dataBase64: "" }] }).attachments[0].data, undefined);
  assert.throws(() => u.call("uploadChunk", { id: "nope", dataBase64: "" }), /expired/);
  const a = (u.call("uploadStart") as any).id; u.call("uploadDiscard", { id: a }); assert.throws(() => u.resolve({ attachments: [{ uploadId: a }] }), /expired/);
  const b = (u.call("uploadStart") as any).id; t = 11 * 60_000; u.call("uploadStart"); assert.throws(() => u.call("uploadChunk", { id: b, dataBase64: "" }), /expired/);
  assert.deepEqual(u.resolve({ text: "no files" }), { text: "no files" });
});
test("limits: one piece, and how many at once", () => {
  const u = new Uploads(), { id } = u.call("uploadStart") as { id: string };
  assert.throws(() => u.call("uploadChunk", { id, dataBase64: Buffer.alloc(17 << 20).toString("base64") }), /too large/);
  for (let i = 0; i < 64; i++) u.call("uploadStart"); assert.throws(() => u.call("uploadStart"), /Too many/);
});
