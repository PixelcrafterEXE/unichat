// A small expiring cache for Baileys' CacheStore slots (signal keys, user devices, message retries, call offers, placeholder resends).
// Baileys' default, @cacheable/node-cache, estimates the size of every value it stores for its statistics (roughSizeOfObject, a full
// walk of the object); with Signal sessions that was about a fifth of the backend's CPU time on a phone (profile 2026-12-05), and the
// event loop stalled for half a second every few seconds. This one keeps no statistics. Same contract: get / set / del / flushAll.
import type { CacheStore } from "@whiskeysockets/baileys";

export class TtlCache implements CacheStore {
  private m = new Map<string, { v: unknown; until: number }>();
  /** ttlMs: as Baileys' defaults (5 min for keys and devices, 1 h for retries); max: oldest entries go first beyond it */
  constructor(private ttlMs: number, private max = 20_000, private now: () => number = Date.now) {}
  get<T>(key: string): T | undefined {
    const e = this.m.get(key); if (!e) return undefined;
    if (e.until <= this.now()) { this.m.delete(key); return undefined; }
    return e.v as T;
  }
  set<T>(key: string, value: T): void {
    this.m.delete(key); this.m.set(key, { v: value, until: this.now() + this.ttlMs });
    if (this.m.size > this.max) { const now = this.now(); for (const [k, e] of this.m) { if (this.m.size <= this.max && e.until > now) break; this.m.delete(k); } }
  }
  del(key: string): void { this.m.delete(key); }
  flushAll(): void { this.m.clear(); }
  get size() { return this.m.size; }
}
