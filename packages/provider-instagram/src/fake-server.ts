// In-process stand-in for the few instagram.com pages and requests we use. 127.0.0.1 only; invented people; shapes as recorded (see map.ts).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { OPS, UNSEND_OP } from "./ops.js";

export interface FakeMsg { id: string; from: string; ts: number; text?: string; content?: any; type?: string; reactions?: { reaction: string; sender_fbid: string }[]; replyTo?: string }
export const ME = "900", ANNA = "901", BEN = "902";
const NAMES: Record<string, string> = { [ME]: "Me Myself", [ANNA]: "Anna Fake", [BEN]: "Ben Fake" };
export class FakeIG {
  private srv!: Server; url = ""; calls: { name: string; doc: string; vars: any; cookie: string; csrf: string }[] = []; pages = 0; scripts = 0; loggedOut = 0; mediaInfo: { id: string; csrf: string; app: string }[] = [];
  session = "SESSION-SECRET"; mode: "ok" | "login" | "challenge" | "rate" | "down" = "ok"; ids: Record<string, string> = Object.fromEntries(Object.entries(OPS).map(([n, o]) => [n, o.id]));
  provided: Record<string, string[]> = Object.fromEntries(Object.entries(OPS).map(([n, o]) => [n, o.provided])); staleOnce = false; rotate?: string;
  threads: { id: string; key: string; group?: boolean; title: string; users: string[]; msgs: FakeMsg[]; read: Record<string, number>; muted?: boolean }[] = [];
  async start() { this.srv = createServer((q, s) => void this.on(q, s)); await new Promise<void>((ok) => this.srv.listen(0, "127.0.0.1", ok)); this.url = `http://127.0.0.1:${(this.srv.address() as AddressInfo).port}`; }
  async close() { await new Promise<void>((ok) => { this.srv.closeAllConnections?.(); this.srv.close(() => ok()); }); }
  user(f: string) { return { id: "1" + f, interop_messaging_user_fbid: f, full_name: NAMES[f], username: NAMES[f]!.split(" ")[0]!.toLowerCase(), profile_pic_url: `${this.url}/pic/${f}.jpg` }; }
  node(t: FakeIG["threads"][0], m: FakeMsg, full: boolean) {
    const content = m.content ?? { __typename: "SlideMessageText", text_body: m.text ?? "" };
    return { id: m.id, message_id: full ? m.id : undefined, sender_fbid: m.from, timestamp_ms: String(m.ts), content_type: m.type ?? "TEXT", text_body: m.text ?? "", igd_snippet: m.text ?? "", __typename: "SlideMessage", content: full ? content : { __typename: content.__typename, text_body: content.text_body },
      ...(full ? { reactions: m.reactions ?? [], sender: { id: m.from, name: NAMES[m.from], user_dict: this.user(m.from) }, ...(m.replyTo ? { replied_to_message_id: m.replyTo, replied_to_message: { message_id: m.replyTo, sender: { name: "Anna Fake" }, text_body: "quoted" } } : {}) } : {}) };
  }
  private page(t: FakeIG["threads"][0], after: string | undefined, n: number, full: boolean) {
    const list = [...t.msgs].sort((a, b) => b.ts - a.ts), from = after ? list.findIndex((m) => "cur-" + m.id === after) + 1 : 0, part = list.slice(from, from + n);
    return { edges: part.map((m) => ({ node: this.node(t, m, full), cursor: "cur-" + m.id })), page_info: { end_cursor: part.length ? "cur-" + part.at(-1)!.id : null, has_next_page: from + n < list.length } };
  }
  private receipts(t: FakeIG["threads"][0]) { return Object.entries(t.read).map(([f, ts]) => ({ participant_fbid: f, watermark_timestamp_ms: String(ts) })); }
  private async on(q: IncomingMessage, s: ServerResponse) {
    let body = ""; for await (const c of q) body += c; const path = q.url!.split("?")[0]!, cookie = String(q.headers.cookie ?? ""), json = (o: unknown, code = 200) => { s.statusCode = code; s.setHeader("content-type", "text/javascript"); s.end("for (;;);" + JSON.stringify(o)); };
    if (path.startsWith("/pic/") || path.startsWith("/media/")) { if (cookie) { s.statusCode = 500; return void s.end("the session must not be sent to the CDN"); } if (path.includes("expired")) { s.statusCode = 403; return void s.end(); } s.setHeader("content-type", "image/jpeg"); return void s.end("JPEG"); }
    if (path.startsWith("/rsrc.php/")) { if (cookie) { s.statusCode = 500; return void s.end(); } this.scripts++; return void s.end(Object.entries(this.ids).map(([n, id]) => `__d("${n}_instagramRelayOperation",[],(function(t,n,r,o,a,i,l,s){a.exports="${id}"}),null);__d("${n}$Parameters",[],(function(){return{params:{id:b("${n}_instagramRelayOperation"),metadata:{},name:"${n}",providedVariables:{${(this.provided[n] ?? []).map((p) => `${p}:b("x")`).join(",")}}}}}),null);`).join("\n")); }
    if (this.mode === "rate") { s.statusCode = 429; s.setHeader("retry-after", "60"); return void s.end(); }
    if (this.mode === "down") { s.statusCode = 500; return void s.end("<html>"); }
    if (this.mode === "challenge") { s.statusCode = 302; s.setHeader("location", "/challenge/?next=/direct/inbox/"); return void s.end(); }
    if (this.mode === "login" || !cookie.includes("sessionid=" + this.session)) { s.statusCode = 302; s.setHeader("location", "/accounts/login/?next=/direct/inbox/"); return void s.end(); }
    if (path === "/direct/inbox/") { this.pages++; if (this.rotate) { s.setHeader("set-cookie", [`rur="${this.rotate}"; Path=/`, "unrelated=x"]); } return void s.end(`<html>"DTSGInitialData",[],{"token":"DTSG-SECRET"} "LSD",[],{"token":"LSD-SECRET"} "client_revision":123 "hsi":"456" "actorID":"789" <script src="${this.url.replace(/\//g, "\\/")}\\/rsrc.php\\/v3\\/a.js?_nc_x=1">`); }
    if (path === "/api/v1/web/accounts/logout/ajax/") { this.loggedOut++; return json({ status: "ok" }); }
    if (path.startsWith("/api/v1/media/")) { // a post's media info (shared reels): the session and the CSRF token are required, as on the real page
      const id = path.split("/")[4]!; this.mediaInfo.push({ id, csrf: String(q.headers["x-csrftoken"] ?? ""), app: String(q.headers["x-ig-app-id"] ?? "") }); s.setHeader("content-type", "application/json");
      if (id === "4040404") { s.statusCode = 400; return void s.end(JSON.stringify({ message: "Media not found or unavailable", status: "fail" })); }
      return void s.end(JSON.stringify({ items: [{ id: id + "_1", video_versions: [{ url: `${this.url}/media/reel-small.mp4`, width: 320, height: 568 }, { url: `${this.url}/media/reel-big.mp4`, width: 720, height: 1280 }, { url: "https://evil.example/x.mp4", width: 9999, height: 9999 }], image_versions2: { candidates: [{ url: `${this.url}/media/reel.jpg`, width: 720, height: 1280 }] } }], status: "ok" }));
    }
    if (path !== "/api/graphql") { s.statusCode = 404; return void s.end(); }
    const f = Object.fromEntries(new URLSearchParams(body)), name = f.fb_api_req_friendly_name!, v = JSON.parse(f.variables!);
    this.calls.push({ name, doc: f.doc_id!, vars: v, cookie, csrf: String(q.headers["x-csrftoken"] ?? "") });
    if (this.staleOnce) { this.staleOnce = false; return json({ error: 1357004, errorSummary: "Sorry, something went wrong" }); }
    if (f.doc_id !== this.ids[name]) return json({ errors: [{ message: `The GraphQL document with ID ${f.doc_id} was not found.`, code: 1675002 }] });
    if ((this.provided[name] ?? []).some((p) => !(p in v))) return json({ errors: [{ message: "A server error missing_required_variable_value occured.", code: 1675012, severity: "CRITICAL" }] });
    const th = (id: string) => this.threads.find((t) => t.id === id);
    if (name === "PolarisDirectInboxQuery") return json({ data: { get_slide_mailbox_for_iris_subscription: { __typename: "SlideMailbox", threads_by_folder: { edges: [...this.threads].sort((a, b) => Math.max(...b.msgs.map((m) => m.ts), 0) - Math.max(...a.msgs.map((m) => m.ts), 0)).map((t) => ({ cursor: "c", node: { id: t.id, __typename: "SlideThread", as_ig_direct_thread: { id: t.id, thread_fbid: t.id, thread_id: t.key, thread_title: t.title, is_group: !!t.group, is_muted: !!t.muted, last_activity_timestamp_ms: String(Math.max(...t.msgs.map((m) => m.ts), 0)), users: t.users.map((u) => this.user(u)), viewer: { id: "1" + ME, interop_messaging_user_fbid: ME }, slide_read_receipts: this.receipts(t), slide_messages: this.page(t, undefined, 5, false) } } })), page_info: { has_next_page: false } } } } });
    if (name === "IGDThreadDetailQuery") { const t = th(v.thread_fbid); return json({ data: { get_slide_thread_nullable: t ? { id: t.id, as_ig_direct_thread: { id: t.id, viewer: { interop_messaging_user_fbid: ME }, slide_read_receipts: this.receipts(t), slide_messages: this.page(t, undefined, 20, true) } } : null } }); }
    if (name === "IGDMessageListOffMsysQuery") { const t = th(v.id)!; return json({ data: { fetch__SlideThread: { id: t.id, as_ig_direct_thread: { id: t.id, slide_messages: this.page(t, v.after, v.first, true) } } } }); }
    if (name === "IGDirectTextSendMutation") { const t = th(v.ig_thread_igid)!, m: FakeMsg = { id: "mid.sent" + t.msgs.length, from: ME, ts: Date.now(), text: v.text.sensitive_string_value, ...(v.reply_to_message_id ? { replyTo: v.reply_to_message_id } : {}) }; t.msgs.push(m); return json({ data: { xig_direct_text_send_with_slide_messaging_response: { message_id: m.id, id: m.id, timestamp_ms: String(m.ts) } } }); }
    if (name === "IGDirectReactionSendMutation") { const m = th(v.input.thread_id)!.msgs.find((x) => x.id === v.input.message_id)!; m.reactions = (m.reactions ?? []).filter((r) => r.sender_fbid !== ME); if (v.input.reaction_status === "created") m.reactions.push({ reaction: v.input.emoji, sender_fbid: ME }); return json({ data: { xig_direct_reaction_send_with_slide_messaging_response: { success: true } } }); }
    if (name === UNSEND_OP) { const t = this.threads.find((x) => x.key === v.send_data.thread_id); if (!t) return json({ errors: [{ message: "no such thread" }] }); const i = t.msgs.findIndex((x) => x.id === v.message_id); if (i < 0 || t.msgs[i]!.from !== ME) return json({ data: { direct_unsend_message: false } }); t.msgs.splice(i, 1); return json({ data: { direct_unsend_message: true } }); } // as recorded on instagram.com (2026-12-03): thread_id is the thread's key, not its fbid
    if (name === "useIGDMarkThreadAsReadMutation") { const t = this.threads.find((x) => x.key === v.metadata.ig_thread_igid)!; t.read[ME] = Date.now(); return json({ data: { xig_direct_item_seen_mutation_with_slide_messaging_response: { __typename: "XFBSlideReadReceipt" } } }); }
    json({ errors: [{ message: "unknown" }] });
  }
}
