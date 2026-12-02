// node --test (via tsx): a binary QR code (Matrix verification) comes back byte for byte from the scanner's decoder.   cd apps/ui && npx tsx --test src/qrBytes.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import { qrPath } from "./qrBytes";

test("all byte values survive drawing and scanning", () => {
  const bytes = Uint8Array.from([...Buffer.from("MATRIX"), 2, 1, 0, 0, ...Array.from({ length: 110 }, (_, i) => (i * 37 + 200) & 255)]);
  const { size, path } = qrPath(bytes), k = 6, quiet = 4, side = (size + 2 * quiet) * k, px = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1/g)) for (let y = (+m[2]! + quiet) * k; y < (+m[2]! + quiet + 1) * k; y++) for (let x = (+m[1]! + quiet) * k; x < (+m[1]! + quiet + +m[3]!) * k; x++) px.set([0, 0, 0, 255], (y * side + x) * 4);
  assert.deepEqual(jsQR(px, side, side)?.binaryData.map(Number), [...bytes]);
});
