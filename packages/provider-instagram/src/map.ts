// Instagram web ("Slide") JSON -> UniChat model. Field names as recorded from a live session (2026-12-02); everything is optional here, because
// Instagram adds and removes fields without notice and an unknown shape must never break a chat.
import type { Attachment, Card, Chat, Contact, Message, Reaction } from "@unimsg/core";

export interface Person { fbid: string; igid?: string; name: string; username?: string; pic?: string }
export interface MediaRef { url: string; mime: string }
const s = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
export const isoMs = (v: unknown): string | undefined => { const n = Number(v); return Number.isFinite(n) && n > 1e11 && n < 1e14 ? new Date(n).toISOString() : undefined; };
const https = (v: unknown) => (/^https?:\/\//i.test(s(v)) ? s(v) : undefined);

export function person(u: any): Person | undefined {
  const fbid = s(u?.interop_messaging_user_fbid); if (!fbid) return undefined;
  return { fbid, ...(s(u.id) ? { igid: s(u.id) } : {}), name: s(u.full_name) || s(u.username) || "Instagram user", ...(s(u.username) ? { username: s(u.username) } : {}), ...(https(u.profile_pic_url) ? { pic: s(u.profile_pic_url) } : {}) };
}
export const contact = (p: Person): Contact => ({ id: p.fbid, name: p.name, ...(p.username ? { handle: "@" + p.username } : {}) });
export const edges = (c: any): any[] => (Array.isArray(c?.edges) ? c.edges.filter((e: any) => e?.node) : []);

/** Not something a person wrote or would want to see: the "X reacted to ..." log lines (the reaction itself is on the message). */
export const isNoise = (n: any) => n?.content_type === "REACTION_LOG_XMAT" || n?.content?.is_reaction_action_log === true;

export function reactions(n: any, me: string): Reaction[] {
  const by = new Map<string, Reaction>();
  for (const r of Array.isArray(n?.reactions) ? n.reactions : []) {
    const emoji = s(r?.reaction), who = s(r?.sender_fbid); if (!emoji || !who) continue;
    const x = by.get(emoji) ?? { emoji, senderIds: [] }; if (!x.senderIds.includes(who)) x.senderIds.push(who); if (who === me) x.mine = true; by.set(emoji, x);
  }
  return [...by.values()];
}

/** "Seen up to" marks of a chat (`slide_read_receipts`, as recorded in the inbox list): fbid -> watermark_timestamp_ms. */
export type Marks = Record<string, number>;
export function marks(list: unknown): Marks {
  const out: Marks = {}; for (const x of Array.isArray(list) ? list : []) { const by = s(x?.participant_fbid), to = Number(x?.watermark_timestamp_ms); if (by && to > 0) out[by] = to; } return out;
}

/** One message; undefined for log noise and things without an id. `read`: the chat's marks, so my messages say who has seen them (also ones sent elsewhere). */
export function mapMessage(n: any, chatId: string, me: string, people: Map<string, Person>, read?: Marks): { message: Message; media: Map<string, MediaRef> } | undefined {
  const id = s(n?.message_id) || s(n?.id), time = isoMs(n?.timestamp_ms); if (!id || !time || isNoise(n)) return undefined;
  const sender = s(n.sender_fbid), fromMe = sender === me, c = n.content ?? {}, type = s(c.__typename), media = new Map<string, MediaRef>();
  const known = people.get(sender), m: Message = { id, chatId, senderId: sender, sender: fromMe ? "Me" : known?.name ?? (s(n.sender?.name) || "Instagram user"), text: s(c.text_body) || s(n.text_body), time, fromMe, ...(fromMe ? { status: "sent" as const } : {}) };
  if (type === "SlideMessageAdminText") {
    m.text = (Array.isArray(c.text_fragments) ? c.text_fragments.map((f: any) => s(f?.plaintext)).join("") : "") || s(n.igd_snippet) || "Chat updated"; m.system = { kind: "info" };
    return { message: m, media };
  }
  const atts: Attachment[] = [];
  for (const a of Array.isArray(c.attachments) ? c.attachments : []) {
    const url = https(a?.attachment_cdn_url) ?? https(a?.attachment_cdn_fallback_url) ?? https(a?.preview_cdn_url); if (!url) continue;
    const kind: Attachment["kind"] = /Video/i.test(type) ? "video" : /Audio|Voice/i.test(type) ? "voice" : /Sticker/i.test(type) ? "sticker" : "image";
    const mime = kind === "video" ? "video/mp4" : kind === "voice" ? "audio/mp4" : "image/jpeg", aid = `a${atts.length}`;
    media.set(aid, { url, mime });
    atts.push({ id: aid, kind, mime, ...(Number(a.preview_width) > 0 ? { width: Number(a.preview_width) } : {}), ...(Number(a.preview_height) > 0 ? { height: Number(a.preview_height) } : {}) });
  }
  if (atts.length) m.attachments = atts;
  const x = c.xma;
  if (type === "SlideMessageXMAContent" || x) {
    m.text = s(c.xma_text_body) || m.text;
    const title = s(x?.header_title_text) || s(x?.title_text).split("\n")[0]!.slice(0, 120) || "Shared content", body = s(x?.header_title_text) ? s(x?.title_text) : "", url = https(x?.target_url), pic = https(x?.preview_image?.url);
    const card: Card = { kind: "other", title, ...(body ? { body: body.slice(0, 600) } : {}), ...(url ? { url } : {}) };
    if (pic) { media.set("card", { url: pic, mime: "image/jpeg" }); card.image = { attachmentId: "card", ...(Number(x.preview_image.width) > 0 ? { width: Number(x.preview_image.width) } : {}), ...(Number(x.preview_image.height) > 0 ? { height: Number(x.preview_image.height) } : {}) }; }
    if (/Placeholder/.test(s(x?.__typename)) && !url && !pic) m.text = m.text || "[This content is no longer available]"; else m.card = card;
  }
  if (!m.text && !m.attachments && !m.card) m.text = s(n.igd_snippet) || `[Unsupported Instagram message (${(type || s(n.content_type) || "unknown").replace(/[^\w]/g, "").slice(0, 60)})]`;
  const rx = reactions(n, me); if (rx.length) m.reactions = rx;
  const rt = n.replied_to_message, rid = s(rt?.message_id) || s(n.replied_to_message_id);
  if (rid) m.replyTo = { messageId: rid, ...(s(rt?.sender?.name) ? { sender: s(rt.sender.name) } : {}), ...(s(rt?.text_body) ? { textPreview: s(rt.text_body).slice(0, 120) } : {}) };
  if (n.igd_is_forwarded === true) m.forwarded = true;
  // Read = someone else's mark reached it (in groups as on the other networks: anyone; the receipts say who). The mark is the best "read at" we have:
  // whether Instagram's watermark is the moment of reading or the time of the last message seen was not observed live.
  const at = Number(n.timestamp_ms), rc = fromMe ? Object.entries(read ?? {}).filter(([by, to]) => by !== me && to >= at).map(([id, to]) => ({ id, read: isoMs(to) ?? time })) : [];
  if (rc.length) { m.status = "read"; m.receipts = rc; }
  return { message: m, media };
}

/** A chat of the inbox list (`node` of threads_by_folder). `me` = my messaging id, which differs from the account id. */
export function mapThread(node: any, accountId: string): { chat: Chat; people: Person[]; me: string; key: string } | undefined {
  const t = node?.as_ig_direct_thread, id = s(node?.id) || s(t?.id); if (!t || !id) return undefined;
  const me = s(t.viewer?.interop_messaging_user_fbid), people = (Array.isArray(t.users) ? t.users : []).map(person).filter(Boolean) as Person[], others = people.filter((p) => p.fbid !== me);
  const msgs = edges(t.slide_messages).map((e) => e.node), newest = msgs.find((n) => !isNoise(n));
  const mark = marks(t.slide_read_receipts)[me] ?? 0;
  const fresh = msgs.filter((n) => s(n.sender_fbid) !== me && !isNoise(n) && n.content?.__typename !== "SlideMessageAdminText" && Number(n.timestamp_ms) > mark).length;
  const group = t.is_group === true, unread = fresh || (t.marked_as_unread === true ? 1 : 0), at = isoMs(t.last_activity_timestamp_ms);
  const chat: Chat = { id, accountId, provider: "instagram", kind: group ? "group" : "dm", name: s(t.thread_title) || others.map((p) => p.name).join(", ") || "Instagram chat",
    ...(at ? { lastMessageAt: at } : {}), ...(newest ? { preview: (s(newest.text_body) || s(newest.igd_snippet)).slice(0, 120) } : {}),
    ...(unread ? { unread, ...(fresh === 0 || fresh >= 5 ? { unreadApprox: true } : {}) } : {}), ...(t.is_muted === true ? { muted: true } : {}),
    ...(!group && others[0]?.pic ? { avatarRev: others[0].pic.split("?")[0]!.slice(-160) } : {}) };
  return { chat, people, me, key: s(t.thread_id) || id };
}
