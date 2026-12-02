// Event log for monitoring (issue monitoring, see scripts/monitor.mjs): what went wrong on this device, kept across restarts.
//
// <dataDir>/logs/events.jsonl, one JSON object per line: { t, kind, ...fields }. Kinds: account (state changes with the reason),
// connector-error, call-failed (a UI / sync request that threw), job-failed, crash, renderer-gone, stall, memory-peak, media-decrypt-fail.
// Never message content: callers pass ids, states and error texts only, and every string is cut to 300 characters.
// A flood of the same entry (the same kind + signature) is written at most once a minute; the suppressed ones are counted in `repeat`.
// 1 MB per file, one rotation (events.jsonl.1). Writing never throws: a log must not break the app.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export interface DiagEntry { t: string; kind: string; repeat?: number; [k: string]: unknown }

const clip = (v: unknown): unknown => typeof v === "string" ? (v.length > 300 ? v.slice(0, 297) + "..." : v) : typeof v === "number" || typeof v === "boolean" || v == null ? v : clip(String(v));
/** What makes two entries "the same" for flood control: kind + the fields that are not numbers / times. */
const signature = (kind: string, f: Record<string, unknown>) => kind + "|" + Object.entries(f).filter(([, v]) => typeof v === "string" || typeof v === "boolean").map(([k, v]) => `${k}=${String(v).replace(/\d{3,}/g, "#")}`).sort().join("|");

export class DiagLog {
  readonly file: string;
  private seen = new Map<string, { at: number; suppressed: number }>();
  constructor(dataDir: string, private o: { maxBytes?: number; everyMs?: number; now?: () => number } = {}) { this.file = join(dataDir, "logs", "events.jsonl"); }
  private now() { return this.o.now?.() ?? Date.now(); }

  log(kind: string, fields: Record<string, unknown> = {}): void {
    try {
      const f: Record<string, unknown> = {}; for (const [k, v] of Object.entries(fields)) if (v !== undefined) f[k] = clip(v);
      const sig = signature(kind, f), now = this.now(), s = this.seen.get(sig), every = this.o.everyMs ?? 60_000;
      if (s && now - s.at < every) { s.suppressed++; return; }
      // a field named `kind` never replaces the entry's kind
      const e: DiagEntry = { t: new Date(now).toISOString(), ...f, kind, ...(s?.suppressed ? { repeat: s.suppressed } : {}) };
      this.seen.set(sig, { at: now, suppressed: 0 });
      if (this.seen.size > 2000) this.seen.delete(this.seen.keys().next().value!);
      mkdirSync(join(this.file, ".."), { recursive: true });
      try { if (statSync(this.file).size > (this.o.maxBytes ?? 1 << 20)) { rmSync(this.file + ".1", { force: true }); renameSync(this.file, this.file + ".1"); } } catch { /* no file yet */ }
      appendFileSync(this.file, JSON.stringify(e) + "\n", { mode: 0o600 });
    } catch { /* never break the app over a log line */ }
  }

  /** The newest `n` entries, oldest first (both files). */
  tail(n = 500): DiagEntry[] {
    const lines: string[] = [];
    for (const f of [this.file + ".1", this.file]) { try { if (existsSync(f)) lines.push(...readFileSync(f, "utf8").split("\n").filter(Boolean)); } catch { /* unreadable: skip */ } }
    return lines.slice(-n).flatMap((l) => { try { return [JSON.parse(l) as DiagEntry]; } catch { return []; } });
  }
}
