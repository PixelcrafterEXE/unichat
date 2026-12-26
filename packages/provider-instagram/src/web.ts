// Thin client for the requests instagram.com's own web page makes, with the session of a sign-in the user did on the real page (see README).
// Rules: one request at a time, paced like a person; rate limits pause everything; no error text or debug line ever contains cookies, tokens,
// ids of people, message text or response bodies; the session is sent to www.instagram.com only.
import { igFetch, type HttpResponse } from "./http.js";
import { OPS, providedValue, scanScript, type Op, type OpName } from "./ops.js";

export const DEFAULT_BASE = "https://www.instagram.com";
const APP_ID = "936619743392459"; // instagram.com's public web app id
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;
/** The server can only be redirected to a loopback address (offline tests), never to a foreign host. */
export function endpoint(): string {
  const v = process.env.UNIMSG_IG_BASE; if (!v) return DEFAULT_BASE;
  try { if (LOOPBACK.test(new URL(v).hostname)) return v.replace(/\/$/, ""); } catch { /* ignore */ }
  return DEFAULT_BASE;
}
/** Media and avatars are fetched only from Instagram's CDNs (or the loopback fake), never with the session. */
export function cdnAllowed(url: string): boolean {
  try { const u = new URL(url); return (u.protocol === "https:" && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(u.hostname)) || (u.protocol === "http:" && LOOPBACK.test(u.hostname) && !!process.env.UNIMSG_IG_BASE); } catch { return false; }
}
const scriptAllowed = (url: string) => { try { const u = new URL(url); return (u.protocol === "https:" && u.hostname === "static.cdninstagram.com") || (u.protocol === "http:" && LOOPBACK.test(u.hostname) && !!process.env.UNIMSG_IG_BASE); } catch { return false; } };
export const dbg = (line: string) => { if (process.env.UNIMSG_DEBUG === "1") process.stderr.write(`[ig] ${line}\n`); };

export type IgErrorKind = "auth" | "challenge" | "rate" | "blocked" | "network" | "outdated" | "http";
export class IgError extends Error {
  readonly kind: IgErrorKind; readonly retryAfterMs?: number;
  constructor(message: string, kind: IgErrorKind, retryAfterMs?: number) { super(message); this.name = "IgError"; this.kind = kind; if (retryAfterMs) this.retryAfterMs = retryAfterMs; }
}

/** Cookies worth keeping; everything else a page sets stays out. */
export const COOKIES = ["sessionid", "ds_user_id", "csrftoken", "mid", "ig_did", "datr", "rur"];
export interface Session { cookies: Record<string, string>; ua: string }
/** The session out of what a sign-in window (JSON) or a pasted cookie header gives; undefined when it is not a signed-in session. */
export function parseSession(raw: string, ua: string): Session | undefined {
  let all: Record<string, unknown> = {};
  try { const j = JSON.parse(raw); if (j && typeof j === "object" && !Array.isArray(j)) all = j; } catch { for (const p of raw.split(/;\s*/)) { const i = p.indexOf("="); if (i > 0) all[p.slice(0, i).trim()] = p.slice(i + 1).trim(); } }
  const cookies: Record<string, string> = {};
  for (const n of COOKIES) { const v = all[n]; if (typeof v === "string" && v && v.length < 4096 && !/[;\r\n]/.test(v)) cookies[n] = v; }
  if (!cookies.sessionid || !/^\d+$/.test(cookies.ds_user_id ?? "") || !cookies.csrftoken) return undefined;
  return { cookies, ua: /^[\x20-\x7e]{20,400}$/.test(ua) ? ua : "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" };
}

interface Tokens { dtsg: string; lsd: string; rev: string; hsi: string; actor: string; at: number; html: string }
export interface WebOpts { session: Session; paceMs: number; saved?: Record<string, Op>; onSession(): void; onIds(ids: Record<string, Op>): void; onBlocked(ms: number): void }
const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
const TOKEN_MS = 6 * 3600_000, DISCOVER_MS = 12 * 3600_000;

export class WebClient {
  private base = endpoint(); private chain: Promise<unknown> = Promise.resolve(); private last = 0; private tok?: Tokens; private blockedUntil = 0; private discoveredAt = 0;
  private ids: Record<string, Op>; private o: WebOpts;
  constructor(o: WebOpts) { this.o = o; this.ids = { ...OPS, ...o.saved }; }
  get userId() { return this.o.session.cookies.ds_user_id!; }

  private slot<T>(f: () => Promise<T>): Promise<T> {
    const run = async () => { const wait = this.last + this.o.paceMs * (1 + Math.random()) - Date.now(); if (wait > 0) await sleep(wait); try { return await f(); } finally { this.last = Date.now(); } };
    const p = this.chain.then(run, run); this.chain = p.catch(() => undefined); return p;
  }
  private cookieHeader() { return Object.entries(this.o.session.cookies).map(([k, v]) => `${k}=${v}`).join("; "); }
  private learn(res: HttpResponse) {
    let changed = false;
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const m = /^([a-z_]+)=([^;]*)/i.exec(c); if (!m || !COOKIES.includes(m[1]!)) continue;
      const v = m[2]!.replace(/^"|"$/g, "");
      if ((m[1] === "sessionid" || m[1] === "ds_user_id") && !v) throw new IgError("Instagram ended this session.", "auth");
      if (v && this.o.session.cookies[m[1]!] !== v) { this.o.session.cookies[m[1]!] = v; changed = true; }
    }
    if (changed) this.o.onSession();
  }
  private block(ms: number) { this.blockedUntil = Date.now() + ms; this.o.onBlocked(ms); }
  private guard() { const left = this.blockedUntil - Date.now(); if (left > 0) throw new IgError(`Instagram asked to slow down. Try again in about ${Math.ceil(left / 60000)} min.`, "rate", left); }

  private async fetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: string }): Promise<HttpResponse> {
    let res: HttpResponse; const t = Date.now();
    try { res = await igFetch(this.base + path, { method: init.method ?? "GET", redirect: "manual", signal: AbortSignal.timeout(30_000), ...(init.body !== undefined ? { body: init.body } : {}),
      headers: { "User-Agent": this.o.session.ua, Cookie: this.cookieHeader(), "Accept-Language": "en-US,en;q=0.9", "Accept-Encoding": "gzip, deflate, br", ...init.headers } }); }
    catch { dbg(`${init.method ?? "GET"} ${path.split("?")[0]} network-error`); throw new IgError("Could not reach Instagram. Check the network connection.", "network"); }
    dbg(`${init.method ?? "GET"} ${path.split("?")[0]} ${res.status} ${Date.now() - t}ms`);
    const to = res.headers.get("location") ?? "";
    if (res.status >= 300 && res.status < 400) {
      if (/\/(challenge|checkpoint|accounts\/suspended)/.test(to)) throw new IgError("Instagram wants to verify that it is really you.", "challenge");
      throw new IgError(/\/accounts\/login/.test(to) ? "Instagram no longer accepts this session." : "Instagram redirected the request.", /\/accounts\/login/.test(to) ? "auth" : "http");
    }
    if (res.status === 429) { const ra = Number(res.headers.get("retry-after")); const ms = ra > 0 ? ra * 1000 : 5 * 60_000; this.block(ms); throw new IgError("Instagram is rate limiting this client.", "rate", ms); }
    if (res.status === 401) throw new IgError("Instagram no longer accepts this session.", "auth");
    this.learn(res);
    return res;
  }
  /** The tokens every request needs, from the page itself. */
  private async tokens(force = false): Promise<Tokens> {
    if (this.tok && !force && Date.now() - this.tok.at < TOKEN_MS) return this.tok;
    const res = await this.fetch("/direct/inbox/", { headers: { Accept: "text/html", "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none" } });
    const h = await res.text(), g = (re: RegExp) => re.exec(h)?.[1] ?? "";
    const dtsg = g(/"DTSG(?:Initial|Init)Data",\[\],\{"token":"([^"]+)"/), lsd = g(/"LSD",\[\],\{"token":"([^"]+)"/);
    if (!dtsg || !lsd) throw new IgError(/not-logged-in/.test(h.slice(0, 2000)) ? "Instagram no longer accepts this session." : `Instagram's page looks different than expected (HTTP ${res.status}).`, /not-logged-in/.test(h.slice(0, 2000)) ? "auth" : "http");
    this.tok = { dtsg, lsd, rev: g(/"client_revision":(\d+)/), hsi: g(/"hsi":"(\d+)"/), actor: g(/"actorID":"(\d+)"/) || "0", at: Date.now(), html: h };
    return this.tok;
  }

  /** One of the web client's requests. Renews tokens once, and looks up new request ids once when Instagram no longer knows ours. */
  gql<T = any>(name: OpName, variables: Record<string, unknown>): Promise<T> {
    return this.slot(async () => {
      this.guard();
      for (let attempt = 0; ; attempt++) {
        const r = await this.once<T>(name, variables);
        if ("data" in r) return r.data;
        if (r.why === "stale" && attempt === 0) { await this.tokens(true); continue; }
        if (r.why === "outdated" && attempt <= 1 && (await this.discover(name))) continue;
        if (r.why === "outdated" && !this.ids[name]!.id) throw new IgError("UniChat could not find Instagram's request for this, so it is not possible yet.", "outdated");
        if (r.why === "outdated") throw new IgError("Instagram changed its web client, so this does not work until UniChat is updated.", "outdated");
        throw new IgError("Instagram refused the request.", "http");
      }
    });
  }
  private async once<T>(name: OpName, variables: Record<string, unknown>): Promise<{ data: T } | { why: "stale" | "outdated" | "failed" }> {
    const op = this.ids[name]!; if (!op.id) return { why: "outdated" }; // not known yet: nothing to send
    const t = await this.tokens();
    const form = { av: t.actor, __d: "www", __user: "0", __a: "1", __req: "1", dpr: "1", __ccg: "GOOD", __rev: t.rev, __hsi: t.hsi, __comet_req: "7", fb_dtsg: t.dtsg, jazoest: "2" + [...t.dtsg].reduce((n, c) => n + c.charCodeAt(0), 0), lsd: t.lsd, __spin_r: t.rev, __spin_b: "trunk", __spin_t: String(Math.floor(t.at / 1000)),
      fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: name, server_timestamps: "true", variables: JSON.stringify({ ...variables, ...Object.fromEntries(op.provided.map((p) => [p, providedValue(p)])) }), doc_id: op.id };
    const res = await this.fetch("/api/graphql", { method: "POST", body: new URLSearchParams(form).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded", "X-IG-App-ID": APP_ID, "X-CSRFToken": this.o.session.cookies.csrftoken!, "X-FB-Friendly-Name": name, "X-FB-LSD": t.lsd, "X-ASBD-ID": "359341", Origin: this.base, Referer: this.base + "/direct/inbox/", "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin" } });
    let j: any; try { j = JSON.parse((await res.text()).replace(/^for \(;;\);/, "").split("\n")[0]!); } catch { /* not JSON */ }
    if (j?.data && Object.values(j.data).some((v) => v !== null) ) return { data: j.data as T };
    const errs = (Array.isArray(j?.errors) ? j.errors : []) as { code?: number; message?: string }[], code = Number(j?.error ?? errs[0]?.code ?? 0), msg = errs.map((e) => String(e.message ?? "")).join(" ") + " " + String(j?.errorSummary ?? "");
    dbg(`${name} failed code=${code}`);
    if (/checkpoint|challenge_required/i.test(msg)) throw new IgError("Instagram wants to verify that it is really you.", "challenge");
    if (code === 1357001 || /login_required|not logged in/i.test(msg)) throw new IgError("Instagram no longer accepts this session.", "auth");
    if (code === 1675004 || code === 368 || /rate limit|temporarily blocked|feedback_required/i.test(msg)) { this.block(30 * 60_000); throw new IgError("Instagram temporarily restricted this action. UniChat pauses for 30 minutes.", "blocked", 30 * 60_000); }
    if (/missing_required_variable|document with ID|was not found|persisted query/i.test(msg)) return { why: "outdated" };
    if (code === 1357004 || code === 1357005 || res.status === 400 || res.status === 403) return { why: "stale" };
    return { why: "failed" };
  }

  /** Reads the current request ids from instagram.com's own scripts (public files, fetched without the session). At most twice a day: it is many MB.
   *  Requests with no id of our own (unverified, see ops.ts) are only searched for until found when `want` is one of them. */
  private async discover(want?: OpName): Promise<boolean> {
    if (Date.now() - this.discoveredAt < DISCOVER_MS) return false;
    this.discoveredAt = Date.now();
    const html = (await this.tokens(true)).html.replace(/\\\//g, "/"), found = new Map<string, Op>();
    const urls = [...new Set([...html.matchAll(/https?:\/\/[a-z0-9.:]+\/rsrc\.php\/[^"'\\\s<>]+?\.js[^"'\\\s<>]*/g)].map((m) => m[0].replace(/&amp;/g, "&")))].filter(scriptAllowed).slice(0, 1000);
    const done = () => Object.entries(OPS).every(([n, o]) => (!o.id && n !== want) || (found.get(n)?.id && (!o.provided.length || found.get(n)!.provided.length)));
    for (let i = 0; i < urls.length && !done(); i += 4) await Promise.all(urls.slice(i, i + 4).map(async (u) => { try { const r = await igFetch(u, { headers: { "User-Agent": this.o.session.ua, "Accept-Encoding": "gzip, br" }, redirect: "error", signal: AbortSignal.timeout(40_000) }); if (r.ok) scanScript(await r.text(), found); } catch { /* the next one */ } }));
    let changed = false;
    for (const [n, f] of found) { const cur = this.ids[n]!; const next = { id: f.id || cur.id, provided: f.provided.length ? f.provided : cur.provided }; if (JSON.stringify(next) !== JSON.stringify(cur)) { this.ids[n] = next; changed = true; } }
    dbg(`discover: ${urls.length} scripts, ${found.size} requests, changed=${changed}`);
    if (changed) this.o.onIds(Object.fromEntries(Object.keys(OPS).map((n) => [n, this.ids[n]!])));
    return changed;
  }

  /** The playable/full media of a post or reel by its id (what instagram.com loads when a post is opened): the best video, else the largest picture.
   *  `child`: the picture/video of a carousel that was shared. */
  async postMedia(id: string, child?: string): Promise<{ url: string; mime: string } | undefined> {
    if (!/^\d{5,25}$/.test(id)) return undefined;
    return this.slot(async () => {
      this.guard();
      const res = await this.fetch(`/api/v1/media/${id}/info/`, { headers: { Accept: "*/*", "X-IG-App-ID": APP_ID, "X-CSRFToken": this.o.session.cookies.csrftoken!, "X-IG-WWW-Claim": "0", "X-Requested-With": "XMLHttpRequest", Referer: this.base + "/", "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin" } });
      let j: any; try { j = JSON.parse(await res.text()); } catch { /* not JSON */ }
      if (res.status === 400 || res.status === 404 || /not found or unavailable/i.test(String(j?.message ?? ""))) throw new IgError("This post is no longer available (deleted, or the account is private).", "http");
      if (!res.ok) throw new IgError(`Instagram did not give the post (HTTP ${res.status}).`, "http");
      return bestMedia(j?.items?.[0], child);
    });
  }

  async logout(): Promise<void> {
    await this.slot(() => this.fetch("/api/v1/web/accounts/logout/ajax/", { method: "POST", body: new URLSearchParams({ one_tap_app_login: "0", user_id: this.userId }).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded", "X-IG-App-ID": APP_ID, "X-CSRFToken": this.o.session.cookies.csrftoken!, Origin: this.base, Referer: this.base + "/" } }));
  }
  async download(url: string): Promise<{ data: Uint8Array; mime: string }> {
    if (!cdnAllowed(url)) throw new IgError("Refusing to download from an unexpected host.", "http");
    let r: HttpResponse;
    try { r = await igFetch(url, { headers: { "User-Agent": this.o.session.ua }, redirect: "error", signal: AbortSignal.timeout(60_000) }); } catch { throw new IgError("Could not download the file.", "network"); }
    if (!r.ok) throw new IgError(`Download failed (HTTP ${r.status}).`, "http");
    return { data: new Uint8Array(await r.arrayBuffer()), mime: (r.headers.get("content-type") ?? "application/octet-stream").split(";")[0]! };
  }
}

/** The best video (largest) of a media item, else its largest picture; for a carousel the shared child, else the first. CDN addresses only. */
export function bestMedia(item: any, child?: string): { url: string; mime: string } | undefined {
  if (!item || typeof item !== "object") return undefined;
  const kids = Array.isArray(item.carousel_media) ? item.carousel_media : [];
  if (kids.length) item = (child && kids.find((k: any) => String(k?.id ?? "").includes(child) || String(k?.pk ?? "") === child)) || kids[0];
  const big = (list: unknown) => (Array.isArray(list) ? list : []).filter((v: any) => typeof v?.url === "string" && cdnAllowed(v.url)).sort((a: any, b: any) => (Number(b.width) || 0) * (Number(b.height) || 0) - (Number(a.width) || 0) * (Number(a.height) || 0))[0] as { url: string } | undefined;
  const v = big(item.video_versions); if (v) return { url: v.url, mime: "video/mp4" };
  const p = big(item.image_versions2?.candidates); if (p) return { url: p.url, mime: "image/jpeg" };
  return undefined;
}
