// Instagram direct messages of a personal account, through the requests of Instagram's own web page (UNOFFICIAL, see README).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Capabilities, Chat, Connector, Contact, CoreEvent, HistoryQuery, Message, OutgoingMessage, ProviderFactory } from "@unimsg/core";
import { COOKIES, IgError, WebClient, parseSession, type Session } from "./web.js";
import { UNSEND_OP, type Op } from "./ops.js";
import { contact, edges, isoMs, mapMessage, mapThread, marks, POST_REF, reactions, type Marks, type MediaRef, type Person } from "./map.js";

export const CAPABILITIES: Capabilities = {
  spaces: false, reactions: true, edits: false, deletes: true, replies: true, attachments: false, typing: false, readReceipts: true, receiptDetails: true, markRead: true, backfill: true, avatars: true, e2ee: false,
  voiceNotes: false, location: false, contactCards: false, polls: false, events: false, startChat: false, createGroup: false, manageMembers: false, renameChat: false, leaveChat: false, block: false, profile: {}, privacy: false, refreshChat: false, sync: false,
};
const SESSION_FILE = "instagram-session.json", IDS_FILE = "instagram-ids.json", STATE_FILE = "instagram-sync.json";
const WARNING = "Unofficial: Instagram doesn't allow third-party clients, so your account could be restricted or banned. Consider a second account. You sign in on Instagram's own page; UniChat never sees your password and keeps only the session on this device.";
const PACE_MS = () => Number(process.env.UNIMSG_IG_PACE_MS ?? 1500), POLL_MS = () => Number(process.env.UNIMSG_IG_POLL_MS ?? 45_000);
const OLD_FILES = ["instagram-device.json"]; // of the former app-style client
const bound = (m: { size: number; keys(): IterableIterator<string>; delete(k: string): unknown }, n: number) => { while (m.size > n) m.delete(m.keys().next().value as string); };
/** Message ids Instagram's clients make up: milliseconds in the high bits, the rest random. */
const offlineId = () => ((BigInt(Date.now()) << 22n) | BigInt(randomBytes(4).readUInt32BE() & 0x3fffff)).toString();

class InstagramConnector implements Connector {
  readonly capabilities = CAPABILITIES;
  private emit: (e: CoreEvent) => void = () => {};
  private session?: Session; private web?: WebClient; private me = "";
  private people = new Map<string, Person>(); private threads = new Map<string, { chat: Chat; key: string; people: Person[] }>();
  private media = new Map<string, MediaRef>(); private cursors = new Map<string, string>(); private seen = new Map<string, string>(); // `chat|message` -> its reactions
  // my messages not yet seen by everyone (`chat|message` -> time) and the others' "seen up to" marks per chat: both kept in STATE_FILE,
  // so what was read while UniChat was off still turns into receipts
  private mine = new Map<string, number>(); private marks = new Map<string, Marks>(); private dirty = false;
  private known = new Map<string, { at: number; me: boolean }>(); // `chat|message` -> when, mine? (to tell a message unsent elsewhere)
  private lastTs: Record<string, number> = {}; private fresh = true;
  private stopped = true; private loopId = 0; private wake?: () => void; private promptN = 0; private lastState = "";
  private accountId: string; private dataDir: string;
  constructor(accountId: string, dataDir: string) { this.accountId = accountId; this.dataDir = dataDir; }

  // ---------------------------------------------------------------- lifecycle
  async start(emit: (e: CoreEvent) => void): Promise<void> {
    this.emit = (e) => { try { emit(e); } catch { /* handlers must not break us */ } };
    this.stopped = false; this.lastState = "";
    for (const f of OLD_FILES) rmSync(join(this.dataDir, f), { force: true });
    const s = this.read<Session>(SESSION_FILE), ok = s && parseSession(JSON.stringify(s.cookies ?? {}), String(s.ua ?? ""));
    const st = this.read<{ lastTs: Record<string, number>; marks?: Record<string, Marks>; mine?: [string, number][] }>(STATE_FILE); this.lastTs = st?.lastTs ?? {}; this.fresh = !st;
    this.marks = new Map(Object.entries(st?.marks ?? {})); this.mine = new Map(Array.isArray(st?.mine) ? st.mine.filter((x) => typeof x?.[0] === "string" && typeof x[1] === "number") : []);
    if (!ok) { this.state("needs-login"); this.prompt(); return; }
    this.begin(ok);
  }
  async stop(): Promise<void> { this.stopped = true; this.loopId++; this.wake?.(); }
  async logout(): Promise<void> {
    const web = this.web; await this.stop(); this.wipe(); this.session = undefined; this.web = undefined;
    if (web) { try { await web.logout(); } catch { throw new Error("You were signed out here, but Instagram did not confirm it. To be sure, end the session in the Instagram app under Accounts Center > Where you're logged in."); } }
  }
  private begin(s: Session) {
    this.session = s; this.state("connecting");
    this.web = new WebClient({ session: s, paceMs: PACE_MS(), saved: this.read<Record<string, Op>>(IDS_FILE), onSession: () => this.save(SESSION_FILE, s), onIds: (i) => this.save(IDS_FILE, i),
      onBlocked: (ms) => this.emit({ type: "error", data: { id: this.accountId, code: "rate-limited", message: `Instagram asked this client to slow down; pausing for about ${Math.ceil(ms / 60000)} min.`, fatal: false } }) });
    void this.loop(++this.loopId);
  }
  private state(state: "connecting" | "needs-login" | "connected" | "disconnected", detail?: string) { const k = state + (detail ?? ""); if (k === this.lastState) return; this.lastState = k; this.emit({ type: "account", data: { id: this.accountId, state, ...(detail ? { detail } : {}) } }); }

  // ---------------------------------------------------------------- files (the session is a secret: private, atomic, never logged)
  private read<T>(n: string): T | undefined { try { const f = join(this.dataDir, n); return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : undefined; } catch { return undefined; } }
  private save(n: string, v: unknown) { try { mkdirSync(this.dataDir, { recursive: true, mode: 0o700 }); const f = join(this.dataDir, n), t = f + ".tmp"; writeFileSync(t, JSON.stringify(v), { mode: 0o600 }); chmodSync(t, 0o600); renameSync(t, f); } catch { /* a full disk must not end the session */ } }
  private wipe() { for (const n of [SESSION_FILE, STATE_FILE]) rmSync(join(this.dataDir, n), { force: true }); this.lastTs = {}; this.fresh = true; this.mine.clear(); this.marks.clear(); this.threads.clear(); this.people.clear(); this.media.clear(); this.seen.clear(); this.cursors.clear(); this.known.clear(); }

  // ---------------------------------------------------------------- sign-in
  private prompt(error?: string) {
    this.emit({ type: "login", data: { accountId: this.accountId, promptId: `web-${++this.promptN}`, kind: "web", title: "Sign in to Instagram", url: "https://www.instagram.com/accounts/login/", hosts: ["instagram.com", "facebook.com", "meta.com"], cookieUrl: "https://www.instagram.com/", cookies: COOKIES, needed: ["sessionid", "ds_user_id", "csrftoken"],
      warning: { severity: "danger", text: WARNING }, consent: "I understand this is unofficial and may risk my account", ...(error ? { error } : {}) } });
  }
  private signedOut(msg: string) { this.loopId++; this.wake?.(); this.wipe(); this.session = undefined; this.web = undefined; this.state("needs-login", msg); this.prompt(msg); }
  async submitLogin(_id: string, v: Record<string, string>): Promise<void> {
    if (v.consent !== "true") throw new Error("Please tick the box to confirm you understand the risks of this unofficial login.");
    const s = parseSession(String(v.cookies ?? ""), String(v.ua ?? ""));
    if (!s) throw new Error("That is not a signed-in Instagram session. Finish signing in on Instagram's page first.");
    this.save(SESSION_FILE, s); this.fresh = true; this.begin(s);
  }

  // ---------------------------------------------------------------- polling
  private async loop(id: number) {
    let fails = 0;
    while (!this.stopped && id === this.loopId) {
      let wait = POLL_MS() * (0.75 + Math.random() * 0.5);
      try { await this.poll(); fails = 0; this.state("connected"); }
      catch (e) {
        if (this.stopped || id !== this.loopId) return;
        const k = e instanceof IgError ? e.kind : "http";
        if (k === "auth") return this.signedOut("Your Instagram session expired or was ended. Please sign in again.");
        if (k === "challenge") return this.signedOut("Instagram wants to verify that it is you. Confirm it in the Instagram app or website, then sign in again.");
        fails++; this.state("disconnected", k === "network" ? "offline" : e instanceof IgError ? e.message : "Instagram unavailable");
        wait = Math.max(e instanceof IgError ? e.retryAfterMs ?? 0 : 0, process.env.UNIMSG_IG_POLL_MS ? wait : Math.min(15 * 60_000, 30_000 * 2 ** Math.min(fails, 5)));
      }
      await new Promise<void>((ok) => { const t = setTimeout(ok, wait); t.unref?.(); this.wake = () => { clearTimeout(t); ok(); }; });
    }
  }
  private need(): WebClient { if (!this.web) throw new Error("Sign in to Instagram first."); return this.web; }
  private async inbox() {
    const d = await this.need().gql<any>("PolarisDirectInboxQuery", { device_id_for_iris_subscription: randomUUID() });
    const list = edges(d?.get_slide_mailbox_for_iris_subscription?.threads_by_folder);
    if (!d?.get_slide_mailbox_for_iris_subscription) throw new IgError("Instagram's inbox looks different than expected.", "outdated");
    const out: { id: string; at: number; node: any }[] = [];
    for (const e of list) { const t = mapThread(e.node, this.accountId); if (!t) continue; if (t.me) this.me = t.me; for (const p of t.people) this.people.set(p.fbid, p); this.threads.set(t.chat.id, t); out.push({ id: t.chat.id, at: Date.parse(t.chat.lastMessageAt ?? "") || 0, node: e.node }); }
    bound(this.people, 5000);
    return out;
  }
  private async poll() {
    const first = this.fresh, list = await this.inbox(); let changed = first;
    for (const t of list) this.receipts(t.id, t.node.as_ig_direct_thread?.slide_read_receipts);
    // the first time only remember where each chat stands: opening a chat loads its messages
    const news = list.filter((t) => t.at > (this.lastTs[t.id] ?? 0));
    if (first) for (const t of news) this.lastTs[t.id] = t.at;
    else for (const t of news.slice(0, 5)) { // the list carries short forms only: the chat itself has the full messages
      changed = true; const since = this.lastTs[t.id] ?? 0;
      for (const n of (await this.thread(t.id)).nodes.reverse()) this.deliver(t.id, n, since);
      this.lastTs[t.id] = t.at;
    }
    if (changed || this.dirty) { this.fresh = false; this.saveState(); } if (changed) this.emit({ type: "chats-changed", data: {} });
  }
  private saveState() { this.dirty = false; this.save(STATE_FILE, { lastTs: this.lastTs, marks: Object.fromEntries(this.marks), mine: [...this.mine] }); }
  private deliver(chatId: string, n: any, since: number) {
    const r = this.map(chatId, n); if (!r) return;
    const k = `${chatId}|${r.message.id}`, rx = JSON.stringify(r.message.reactions ?? []), old = this.seen.get(k); this.remember(chatId, r, rx);
    if (old !== undefined) { if (old !== rx) this.emit({ type: "message-update", data: { chatId, messageId: r.message.id, patch: { reactions: r.message.reactions ?? [] } } }); return; }
    const at = Date.parse(r.message.time); if (at <= since) return;
    this.emit({ type: "message", data: Date.now() - at > 15 * 60_000 ? { ...r.message, historical: true } : r.message });
  }
  private remember(chatId: string, r: { message: Message; media: Map<string, MediaRef> }, rx = JSON.stringify(r.message.reactions ?? [])) {
    this.seen.set(`${chatId}|${r.message.id}`, rx); bound(this.seen, 10_000);
    this.known.set(`${chatId}|${r.message.id}`, { at: Date.parse(r.message.time), me: r.message.fromMe }); bound(this.known, 10_000);
    for (const [a, m] of r.media) this.media.set(`${chatId}|${r.message.id}|${a}`, m); bound(this.media, 5000);
    if (r.message.fromMe) this.mark(chatId, r.message.id, Date.parse(r.message.time));
  }
  private map(chatId: string, n: any) { return mapMessage(n, chatId, this.me, this.people, this.marks.get(chatId)); }
  private mark(chatId: string, id: string, at: number) { const k = `${chatId}|${id}`; if (!at || this.mine.get(k) === at) return; this.mine.set(k, at); bound(this.mine, 2000); this.dirty = true; }
  /** "Seen up to" marks of the others: a read receipt for each of my messages they passed since last time (also across restarts, as both are kept).
   *  The mapping covers messages loaded later; my messages everyone has seen are forgotten. Instagram's own client shows "Seen" from the same marks,
   *  but whether the thread query carries them as the inbox does, and that they move as someone reads, was only tried against the fake. */
  private receipts(chatId: string, list: any) {
    const now = marks(list), old = this.marks.get(chatId) ?? {}, next = { ...old };
    for (const [by, to] of Object.entries(now)) {
      const from = old[by] ?? 0; if (by === this.me || to <= from) continue; next[by] = to; this.dirty = true;
      for (const [m, at] of this.mine) if (m.startsWith(chatId + "|") && at > from && at <= to) this.emit({ type: "receipt", data: { chatId, messageId: m.slice(chatId.length + 1), status: "read", by, ...(isoMs(to) ? { at: isoMs(to)! } : {}) } });
    }
    this.marks.set(chatId, next); bound(this.marks, 2000);
    const others = this.threads.get(chatId)?.people.filter((p) => p.fbid !== this.me), low = others?.length ? Math.min(...others.map((p) => next[p.fbid] ?? 0)) : 0;
    if (low) for (const [m, at] of this.mine) if (m.startsWith(chatId + "|") && at <= low) { this.mine.delete(m); this.dirty = true; }
  }

  // ---------------------------------------------------------------- read
  /** Account list name: my @username, once a thread listed me among its people (the session itself only carries a numeric id). */
  accountName() { const u = this.me ? this.people.get(this.me)?.username : undefined; return u ? "@" + u : undefined; }
  async spaces() { return []; }
  async chats(): Promise<Chat[]> { if (!this.threads.size) await this.inbox(); return [...this.threads.values()].map((t) => t.chat); }
  /** A page of a chat, newest first as Instagram sends it. */
  private async thread(chatId: string, after?: string): Promise<{ nodes: any[]; more: boolean }> {
    const d = after ? await this.need().gql<any>("IGDMessageListOffMsysQuery", { after, before: null, first: 20, last: null, newer_than_message_id: null, older_than_message_id: null, id: chatId })
      : await this.need().gql<any>("IGDThreadDetailQuery", { min_uq_seq_id: null, thread_fbid: chatId });
    const th = (Object.values(d ?? {}).find((v: any) => v?.as_ig_direct_thread) as any)?.as_ig_direct_thread; if (!th) throw new IgError("Instagram did not return this conversation.", "http");
    if (th.viewer?.interop_messaging_user_fbid) this.me = String(th.viewer.interop_messaging_user_fbid);
    const list = edges(th.slide_messages); for (const e of list) if (typeof e.cursor === "string") this.cursors.set(`${chatId}|${e.node.message_id ?? e.node.id}`, e.cursor); bound(this.cursors, 10_000);
    for (const e of list) { const u = e.node.sender?.user_dict, f = String(e.node.sender_fbid ?? ""); if (u && f && !this.people.has(f)) this.people.set(f, { fbid: f, name: u.full_name || u.username || "Instagram user", ...(u.username ? { username: u.username } : {}), ...(u.profile_pic_url ? { pic: u.profile_pic_url } : {}) }); }
    for (const e of list) if (String(e.node.sender_fbid) === this.me) this.mark(chatId, String(e.node.message_id ?? e.node.id), Number(e.node.timestamp_ms)); // (not "seen": poll() still has to deliver them)
    this.receipts(chatId, th.slide_read_receipts);
    const nodes = list.map((e) => e.node), more = th.slide_messages?.page_info?.has_next_page === true; this.gone(chatId, nodes, more);
    return { nodes, more };
  }
  /** An unsent message (by anyone, also from another device) is simply no longer listed: one known between the oldest and the newest of a page
   *  Instagram returned, but not on it, is shown as deleted. Only judged inside the page, so a message just sent that Instagram does not list yet stays. */
  private gone(chatId: string, nodes: any[], more: boolean) {
    const ts = nodes.map((n) => Number(n?.timestamp_ms)).filter((n) => Number.isFinite(n) && n > 0); if (!ts.length) return;
    const hi = Math.max(...ts), lo = more ? Math.min(...ts) : -Infinity, ids = new Set(nodes.map((n) => String(n.message_id ?? n.id))), p = chatId + "|";
    for (const [k, v] of this.known) if (k.startsWith(p) && v.at > lo && v.at < hi && !ids.has(k.slice(p.length))) this.dropped(chatId, k.slice(p.length));
  }
  private dropped(chatId: string, messageId: string) {
    const k = `${chatId}|${messageId}`; this.known.delete(k); this.seen.delete(k); this.mine.delete(k);
    for (const m of this.media.keys()) if (m.startsWith(k + "|")) this.media.delete(m);
    this.emit({ type: "message-update", data: { chatId, messageId, patch: { deleted: true, text: "" } } });
  }
  async history(chatId: string, q: HistoryQuery): Promise<Message[]> {
    const want = Math.max(1, Math.min(q.limit, 60)), out: Message[] = []; let after = q.beforeMessageId ? this.cursors.get(`${chatId}|${q.beforeMessageId}`) : undefined;
    let skip = q.beforeMessageId && !after ? q.beforeMessageId : undefined; // no position known (after a restart): walk down from the newest, bounded
    for (let page = 0; page < (skip ? 8 : 4) && out.length < want; page++) {
      const t = await this.thread(chatId, after); if (!t.nodes.length) break;
      for (const n of t.nodes) {
        const id = String(n.message_id ?? n.id); if (skip) { if (id === skip) skip = undefined; continue; }
        const r = this.map(chatId, n); if (!r) continue; this.remember(chatId, r); out.push(r.message);
      }
      const end = t.nodes[t.nodes.length - 1]; after = this.cursors.get(`${chatId}|${end.message_id ?? end.id}`); if (!t.more || !after) break;
    }
    return out.slice(0, want).reverse();
  }
  async members(chatId: string): Promise<Contact[]> {
    if (!this.threads.has(chatId)) await this.inbox();
    const t = this.threads.get(chatId); return [{ id: this.me, name: "Me" }, ...(t?.people ?? []).filter((p) => p.fbid !== this.me).map(contact)];
  }
  async downloadAttachment(chatId: string, messageId: string, attachmentId: string) {
    const k = `${chatId}|${messageId}|${attachmentId}`; let ref = this.media.get(k); const c = this.cursors.get(`${chatId}|${messageId}`);
    const again = async () => { this.media.delete(k); for (const n of (await this.thread(chatId)).nodes) { const r = this.map(chatId, n); if (r) this.remember(chatId, r); } return this.media.get(k); };
    if (!ref) ref = await again();
    if (!ref) throw new Error(c ? "This file's address has expired. Open the chat again and retry." : "This attachment is no longer available from Instagram.");
    if (ref.url.startsWith(POST_REF)) { // a shared reel: its video comes from the post's media info
      const [id, child] = ref.url.slice(POST_REF.length).split("/"), got = await this.need().postMedia(id!, child);
      if (!got) throw new Error("Instagram gave no playable video for this post.");
      const d = await this.need().download(got.url); return { data: d.data, mime: d.mime.startsWith("video/") || d.mime.startsWith("image/") ? d.mime : got.mime };
    }
    try { const d = await this.need().download(ref.url); return { data: d.data, mime: d.mime.startsWith("application/") ? ref.mime : d.mime }; }
    catch (e) { const r2 = e instanceof IgError && e.kind === "http" ? await again() : undefined; if (!r2 || r2.url === ref.url) throw e; const d = await this.need().download(r2.url); return { data: d.data, mime: d.mime }; } // addresses expire: take the current one
  }
  async avatar(target: { kind: "chat" | "space" | "contact"; id: string }) {
    const t = target.kind === "chat" ? this.threads.get(target.id) : undefined, others = t?.people.filter((p) => p.fbid !== this.me);
    const url = target.kind === "contact" ? this.people.get(target.id)?.pic : t && t.chat.kind === "dm" ? others?.[0]?.pic : undefined; if (!url || !this.web) return undefined;
    try { const d = await this.web.download(url); return d.mime.startsWith("image/") ? d : undefined; } catch { return undefined; }
  }

  // ---------------------------------------------------------------- write
  async send(chatId: string, msg: OutgoingMessage): Promise<Message> {
    if (msg.attachments?.length) throw new Error("Sending files to Instagram is not possible from UniChat yet.");
    if (!msg.text.trim()) throw new Error("There is nothing to send.");
    const d = await this.need().gql<any>("IGDirectTextSendMutation", { ig_thread_igid: chatId, offline_threading_id: offlineId(), recipient_igids: null, replied_to_client_context: null, replied_to_item_id: null, reply_to_message_id: msg.replyToMessageId ?? null, sampled: null, text: { sensitive_string_value: msg.text }, mentions: [], mentioned_user_ids: [], commands: null, forwarded_from_thread_id: null, is_forwarded_from_own_message: null, send_attribution: "igd_web_chat_tab:in_thread" });
    const r = d?.xig_direct_text_send_with_slide_messaging_response, id = r?.message_id ?? r?.id; if (!id) throw new Error("Instagram did not confirm the message. Check the chat before you send it again.");
    const m: Message = { id: String(id), chatId, accountId: this.accountId, sender: "Me", senderId: this.me, text: msg.text, time: isoMs(r.timestamp_ms) ?? new Date().toISOString(), fromMe: true, status: "sent", ...(msg.replyToMessageId ? { replyTo: { messageId: msg.replyToMessageId } } : {}) };
    this.remember(chatId, { message: m, media: new Map() }); const at = Date.parse(m.time); if (at > (this.lastTs[chatId] ?? 0)) this.lastTs[chatId] = at;
    if (!this.fresh) this.saveState(); // remembered even if UniChat is closed before the next poll
    return m;
  }
  async react(chatId: string, messageId: string, emoji: string | null): Promise<void> {
    const d = await this.need().gql<any>("IGDirectReactionSendMutation", { input: { emoji: emoji ?? "", item_id: "", message_id: messageId, reaction_status: emoji ? "created" : "deleted", thread_id: chatId } });
    if (d?.xig_direct_reaction_send_with_slide_messaging_response?.success === false) throw new Error("Instagram did not accept the reaction.");
    const list = (JSON.parse(this.seen.get(`${chatId}|${messageId}`) ?? "[]") as ReturnType<typeof reactions>).map((r) => ({ ...r, senderIds: r.senderIds.filter((x) => x !== this.me), mine: false })).filter((r) => r.senderIds.length);
    if (emoji) { const x = list.find((r) => r.emoji === emoji); if (x) { x.senderIds.push(this.me); x.mine = true; } else list.push({ emoji, senderIds: [this.me], mine: true }); }
    const out = list.map(({ mine, ...r }) => ({ ...r, ...(mine ? { mine } : {}) }));
    this.seen.set(`${chatId}|${messageId}`, JSON.stringify(out)); this.emit({ type: "message-update", data: { chatId, messageId, patch: { reactions: out } } });
  }
  /** Unsend: gone for everyone (Instagram has no "delete for me"). Request as mautrix-meta sends it, see UNSEND_OP in ops.ts. */
  async delete(chatId: string, messageId: string): Promise<void> {
    if (this.known.get(`${chatId}|${messageId}`)?.me === false) throw new Error("Only your own messages can be unsent on Instagram.");
    if (!this.threads.has(chatId)) await this.inbox();
    const key = this.threads.get(chatId)?.key; if (!key) throw new Error("Instagram did not list this chat; open it once and try again.");
    const d = await this.need().gql<any>(UNSEND_OP, { message_id: messageId, send_data: { thread_id: key } }); // the chat's thread_id (its "key"), not the thread_fbid we use as chat id: as instagram.com sends it
    if (d?.direct_unsend_message !== true) throw new Error("Instagram did not unsend the message.");
    this.dropped(chatId, messageId);
  }
  async markRead(chatId: string, upToMessageId: string): Promise<void> {
    if (!this.threads.has(chatId)) await this.inbox();
    const t = this.threads.get(chatId); if (!t) return;
    await this.need().gql("useIGDMarkThreadAsReadMutation", { metadata: { ig_thread_igid: t.key }, data: { item_id: "", message_id: upToMessageId } });
    delete t.chat.unread; delete t.chat.unreadApprox;
  }
}

const factory: ProviderFactory = { name: "instagram", displayName: "Instagram", login: "form", capabilities: CAPABILITIES, create: ({ accountId, dataDir }) => new InstagramConnector(accountId, dataDir) };
export default factory;
