// Attachments that the UI hands over in pieces instead of one big base64 string inside `send` (issue #119: on a phone the WebView held
// a photo several times over, as a file, as base64 and as the request, and was killed for memory). uploadStart -> id, uploadChunk*, then
// `send` with {uploadId}. Kept in memory until it is sent, discarded or idle for 10 minutes.
import { randomUUID } from "node:crypto";

const IDLE_MS = 10 * 60_000, MAX_TOTAL = 512 << 20, MAX_OPEN = 64, MAX_CHUNK = 16 << 20;
export class Uploads {
  static readonly methods = new Set(["uploadStart", "uploadChunk", "uploadDiscard"]);
  private open = new Map<string, { parts: Buffer[]; bytes: number; at: number }>();
  constructor(private now: () => number = Date.now) {}

  call(method: string, p: any = {}): unknown {
    this.sweep();
    switch (method) {
      case "uploadStart": { if (this.open.size >= MAX_OPEN) throw new Error("Too many files at once."); const id = randomUUID(); this.open.set(id, { parts: [], bytes: 0, at: this.now() }); return { id }; }
      case "uploadChunk": {
        const u = this.open.get(String(p.id)); if (!u) throw new Error("This upload has expired. Send the file again.");
        const b = Buffer.from(String(p.dataBase64 ?? ""), "base64");
        if (b.length > MAX_CHUNK || this.total() + b.length > MAX_TOTAL) { this.open.delete(String(p.id)); throw new Error("These files are too large to send at once."); }
        u.parts.push(b); u.bytes += b.length; u.at = this.now(); return { bytes: u.bytes };
      }
      case "uploadDiscard": this.open.delete(String(p.id)); return {};
    }
    throw new Error("unknown upload method " + method);
  }
  /** `send` params with every {uploadId} replaced by its bytes (`data`); the uploads are used up. A `data` field from outside is never accepted. */
  resolve(p: any): any {
    if (!Array.isArray(p?.attachments)) return p;
    return { ...p, attachments: p.attachments.map(({ uploadId, data: _ignored, ...a }: any) => {
      if (uploadId === undefined) return a;
      const u = this.open.get(String(uploadId)); if (!u) throw new Error("This upload has expired. Send the file again.");
      this.open.delete(String(uploadId));
      return { ...a, data: u.parts.length === 1 ? u.parts[0] : Buffer.concat(u.parts, u.bytes) };
    }) };
  }
  private total() { let n = 0; for (const u of this.open.values()) n += u.bytes; return n; }
  private sweep() { const t = this.now(); for (const [id, u] of this.open) if (t - u.at > IDLE_MS) this.open.delete(id); }
}
