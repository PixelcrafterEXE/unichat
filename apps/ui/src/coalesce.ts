// Reloads that events trigger (sync status, moved accounts, verification state) must not pile up: on a phone a burst of sync-progress or
// account events turned into hundreds of identical backend calls waiting at once, and every other call (opening a chat) waited behind them.
/** At most one call of `f` at a time; calls meanwhile become ONE more call, made `gapMs` after the running one ended. */
export function coalesce(f: () => Promise<unknown> | unknown, gapMs = 1000): () => void {
  let running = false, again = false, timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    running = true; again = false;
    try { await f(); } catch { /* the caller handles its own errors */ }
    running = false;
    if (again && !timer) timer = setTimeout(() => { timer = undefined; void run(); }, gapMs);
  };
  return () => { if (running || timer) { again = true; return; } void run(); };
}
