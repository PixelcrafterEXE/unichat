// When a media file does not decrypt (issue #35: older group pictures): look at the file itself instead of only at the cipher's "bad decrypt".
// A WhatsApp media file is AES-256-CBC ciphertext + the first 10 bytes of HMAC-SHA256(macKey, iv + ciphertext); iv / cipherKey / macKey come from
// the media key by HKDF with an info string per kind of media. So the MAC says for certain whether a key (and kind) belongs to a file:
//   fits    -> decrypt here, also when the kind differs from the message's or the message's other address holds the right file
//   no fit  -> the file is not the one this key was made for; counted for the event log (never content, names or addresses)
import { createDecipheriv, createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { AttDesc } from "./store.js";

const KINDS = ["Image", "Video", "Audio", "Document", "Image Thumbnail", "Video Thumbnail", "Document Thumbnail", "Link Thumbnail", "History"] as const;
export type MediaKind = (typeof KINDS)[number];
const OWN: Record<AttDesc["type"], MediaKind> = { image: "Image", sticker: "Image", video: "Video", audio: "Audio", document: "Document" };
export const MEDIA_HOST = "https://mmg.whatsapp.net";
const MAX = 120 << 20;

function keys(mediaKey: Buffer, kind: MediaKind) { const k = Buffer.from(hkdfSync("sha256", mediaKey, Buffer.alloc(32), `WhatsApp ${kind} Keys`, 112)); return { iv: k.subarray(0, 16), cipher: k.subarray(16, 48), mac: k.subarray(48, 80) }; }
/** The kind of media whose keys fit this file (its own kind first), or undefined. */
export function fits(file: Uint8Array, mediaKey: Buffer, type: AttDesc["type"]): MediaKind | undefined {
  if (file.length < 26) return undefined;
  const body = file.subarray(0, file.length - 10), tag = file.subarray(file.length - 10);
  return [OWN[type], ...KINDS.filter((k) => k !== OWN[type])].find((k) => { const x = keys(mediaKey, k); return timingSafeEqual(createHmac("sha256", x.mac).update(x.iv).update(body).digest().subarray(0, 10), tag); });
}
export function decryptAs(file: Uint8Array, mediaKey: Buffer, kind: MediaKind): Uint8Array {
  const x = keys(mediaKey, kind), d = createDecipheriv("aes-256-cbc", x.cipher, x.iv); return new Uint8Array(Buffer.concat([d.update(file.subarray(0, file.length - 10)), d.final()]));
}
/** Where a message's file can be: its path (what the phone's re-upload renews) and the address in the message, which may differ. WhatsApp's media host only. */
export function addresses(d: Pick<AttDesc, "directPath" | "url">): string[] {
  const out = [d.directPath?.startsWith("/") ? MEDIA_HOST + d.directPath : "", d.url?.startsWith(MEDIA_HOST + "/") ? d.url : ""].filter(Boolean);
  return [...new Set(out)];
}
export interface MediaReport { files: { status: number; bytes: number; whole: boolean; hash?: boolean; kind?: MediaKind }[]; keyBytes: number; sameAddress: boolean }
export type Fetcher = (url: string) => Promise<{ status: number; data: Uint8Array }>;
export const fetchFile: Fetcher = async (url) => {
  const r = await fetch(url, { headers: { Origin: "https://web.whatsapp.com" }, redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (Number(r.headers.get("content-length") ?? 0) > MAX) throw new Error("too large");
  return { status: r.status, data: r.ok ? new Uint8Array(await r.arrayBuffer()) : new Uint8Array() };
};
/** Tries every address: the decrypted file if the key fits one of them, and always what was found. */
export async function rescue(d: AttDesc, get: Fetcher = fetchFile): Promise<{ data?: Uint8Array; report: MediaReport }> {
  const key = Buffer.from(d.mediaKey, "base64"), list = addresses(d), report: MediaReport = { files: [], keyBytes: key.length, sameAddress: list.length < 2 };
  for (const url of list) {
    let f: { status: number; data: Uint8Array }; try { f = await get(url); } catch { report.files.push({ status: 0, bytes: 0, whole: false }); continue; }
    const kind = f.data.length ? fits(f.data, key, d.type) : undefined;
    report.files.push({ status: f.status, bytes: f.data.length, whole: f.data.length % 16 === 10, ...(d.encSha && f.data.length ? { hash: createHash("sha256").update(f.data).digest("base64") === d.encSha } : {}), ...(kind ? { kind } : {}) });
    if (kind) { try { return { data: decryptAs(f.data, key, kind), report }; } catch { /* the MAC fits but the padding does not: damaged */ } }
  }
  return { report };
}
