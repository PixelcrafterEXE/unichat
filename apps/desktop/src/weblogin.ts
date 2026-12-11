// Signing in on a network's own web page (LoginPrompt kind "web", Instagram): a window of its own with its own throw-away cookies.
// The renderer only names the prompt; address, allowed hosts and cookie names come from the connector's pending prompt, and the session goes
// from here straight to the backend, so the page never sees it.
export interface WebPrompt { accountId: string; promptId: string; kind: string; title: string; url: string; hosts: string[]; cookieUrl: string; cookies: string[]; needed: string[]; storage?: string[]; anyHost?: boolean; consent?: string }
export interface Cookie { name: string; value: string }
export interface LoginWindow { load(url: string): Promise<void>; cookies(url: string): Promise<Cookie[]>; storage(url: string, keys: string[]): Promise<Record<string, string>>; ua: string; closed(): boolean; onClosed(f: () => void): void; close(): Promise<void> }
export const hostAllowed = (url: string, hosts: string[]): boolean => { try { const u = new URL(url); return u.protocol === "https:" && hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h)); } catch { return false; } };
/** A normal browser name: the page decides by it which version it serves, and the backend's requests carry the same one. */
export const plainUa = (ua: string) => ua.replace(/ (?:Electron|unichat[\w.-]*)\/\S+/gi, "");

/** Any https page (single sign-on goes through the organisation's own sign-in page). */
const anyHttps = (url: string) => { try { return new URL(url).protocol === "https:"; } catch { return false; } };
/** Run in the sign-in page: the named localStorage values. Some pages (Discord) hide `window.localStorage`; a fresh same-origin frame still has it. */
export const storageScript = (keys: string[]) => `(() => { try { const f = document.createElement("iframe"); f.style.display = "none"; document.documentElement.appendChild(f);
  const ls = f.contentWindow.localStorage, o = {}; for (const k of ${JSON.stringify(keys)}) { const v = ls.getItem(k); if (v) o[k] = v; } f.remove(); return o; } catch { return {}; } })()`;

export function createWebLogin(d: { prompts(): Promise<WebPrompt[]>; submit(accountId: string, promptId: string, values: Record<string, string>): Promise<unknown>; open(p: WebPrompt, allowed: (url: string) => boolean): LoginWindow; everyMs?: number }) {
  let busy = false;
  return async (req: unknown): Promise<{ ok: boolean; canceled?: boolean; error?: string }> => {
    const r = (req ?? {}) as { accountId?: unknown; promptId?: unknown; consent?: unknown };
    const p = (await d.prompts()).find((x) => x.kind === "web" && x.accountId === r.accountId && x.promptId === r.promptId);
    if (!p) return { ok: false, error: "This sign-in has expired. Please start again." };
    if (p.consent && r.consent !== true) return { ok: false, error: `Please tick “${p.consent}” to continue.` };
    if (!hostAllowed(p.url, p.hosts) || !hostAllowed(p.cookieUrl, p.hosts)) return { ok: false, error: "Bad sign-in address." };
    if (busy) return { ok: false, error: "A sign-in window is already open." };
    busy = true;
    const w = d.open(p, (u) => p.anyHost ? anyHttps(u) : hostAllowed(u, p.hosts)), keys = (p.storage ?? []).filter((k) => typeof k === "string" && k);
    try {
      const closed = new Promise<"closed">((ok) => w.onClosed(() => ok("closed")));
      void w.load(p.url).catch(() => { /* the window shows the error */ });
      for (;;) {
        if (w.closed()) return { ok: false, canceled: true };
        const c = await w.cookies(p.cookieUrl).catch(() => [] as Cookie[]), has = new Map(c.map((x) => [x.name, x.value]));
        const st = keys.length ? await w.storage(p.cookieUrl, keys).catch(() => ({} as Record<string, string>)) : {};
        if (p.needed.every((n) => has.get(n) || (keys.includes(n) && typeof st[n] === "string" && st[n]))) {
          await d.submit(p.accountId, p.promptId, { cookies: JSON.stringify(Object.fromEntries(p.cookies.filter((n) => has.get(n)).map((n) => [n, has.get(n)!]))),
            ...(keys.length ? { storage: JSON.stringify(Object.fromEntries(keys.filter((k) => typeof st[k] === "string" && st[k]).map((k) => [k, st[k]!]))) } : {}), ua: w.ua, consent: "true" });
          return { ok: true };
        }
        if ((await Promise.race([closed, new Promise<"tick">((ok) => setTimeout(() => ok("tick"), d.everyMs ?? 1000))])) === "closed") return { ok: false, canceled: true };
      }
    } catch (e) { return { ok: false, error: String((e as Error)?.message ?? e) }; }
    finally { busy = false; await w.close().catch(() => {}); }
  };
}
