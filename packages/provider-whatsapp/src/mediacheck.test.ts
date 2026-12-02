import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { addresses, decryptAs, fits, MEDIA_HOST, rescue, type MediaKind } from "./mediacheck.js";
import type { AttDesc } from "./store.js";

const seal = (plain: Buffer, mediaKey: Buffer, kind: MediaKind) => { const k = Buffer.from(hkdfSync("sha256", mediaKey, Buffer.alloc(32), `WhatsApp ${kind} Keys`, 112)), c = createCipheriv("aes-256-cbc", k.subarray(16, 48), k.subarray(0, 16)), enc = Buffer.concat([c.update(plain), c.final()]); return Buffer.concat([enc, createHmac("sha256", k.subarray(48, 80)).update(k.subarray(0, 16)).update(enc).digest().subarray(0, 10)]); };
const KEY = randomBytes(32), PLAIN = randomBytes(5000), desc = (x: Partial<AttDesc> = {}): AttDesc => ({ type: "image", mime: "image/jpeg", mediaKey: KEY.toString("base64"), directPath: "/v/a.enc", ...x });
const server = (files: Record<string, Buffer | number>) => async (u: string) => { const f = files[u]; return typeof f === "number" || !f ? { status: (f as number) ?? 404, data: new Uint8Array() } : { status: 200, data: new Uint8Array(f) }; };

test("the MAC tells which kind of media a key fits, and that it does not", () => {
  assert.equal(fits(seal(PLAIN, KEY, "Image"), KEY, "image"), "Image"); assert.equal(fits(seal(PLAIN, KEY, "Document"), KEY, "image"), "Document"); assert.equal(fits(seal(PLAIN, KEY, "Image"), randomBytes(32), "image"), undefined); assert.equal(fits(new Uint8Array(5), KEY, "image"), undefined);
  assert.deepEqual(Buffer.from(decryptAs(seal(PLAIN, KEY, "Video"), KEY, "Video")), PLAIN);
});
test("rescue: another kind, or the other address of the message, gives the file", async () => {
  const a = await rescue(desc(), server({ [MEDIA_HOST + "/v/a.enc"]: seal(PLAIN, KEY, "Video") })); assert.deepEqual(Buffer.from(a.data!), PLAIN); assert.equal(a.report.files[0]!.kind, "Video");
  const b = await rescue(desc({ url: MEDIA_HOST + "/v/b.enc" }), server({ [MEDIA_HOST + "/v/a.enc"]: seal(randomBytes(900), randomBytes(32), "Image"), [MEDIA_HOST + "/v/b.enc"]: seal(PLAIN, KEY, "Image") })); assert.deepEqual(Buffer.from(b.data!), PLAIN); assert.deepEqual(b.report.files.map((f) => f.kind), [undefined, "Image"]);
});
test("no fit: no data, and a report without addresses or content that says whether the file is the one the message describes", async () => {
  const foreign = seal(PLAIN, randomBytes(32), "Image"), right = createHash("sha256").update(foreign).digest("base64");
  const r = await rescue(desc({ encSha: right }), server({ [MEDIA_HOST + "/v/a.enc"]: foreign })); assert.equal(r.data, undefined); assert.deepEqual(r.report, { files: [{ status: 200, bytes: foreign.length, whole: true, hash: true }], keyBytes: 32, sameAddress: true });
  assert.equal((await rescue(desc({ encSha: "x" }), server({ [MEDIA_HOST + "/v/a.enc"]: foreign }))).report.files[0]!.hash, false); assert.equal((await rescue(desc(), server({}))).report.files[0]!.status, 404);
  assert.equal((await rescue(desc(), async () => { throw new Error("x"); })).report.files[0]!.status, 0);
});
test("only WhatsApp's media host is asked", () => { assert.deepEqual(addresses({ directPath: "/v/a", url: "https://evil.example/a" }), [MEDIA_HOST + "/v/a"]); assert.deepEqual(addresses({ directPath: "evil.example/a", url: MEDIA_HOST + ".evil.example/a" }), []); assert.deepEqual(addresses({ directPath: "/v/a", url: MEDIA_HOST + "/v/a" }).length, 1); });
