// WhatsApp sends a picture in HD as two messages: the standard one and, seconds later, the HD copy. The connector folds new ones
// (foldHd), but pairs saved before that are two pictures in the archive. Only one of them is shown; nothing is deleted.
// Used by the conversation view (apps/ui, withoutHdTwins) and by the shared media (HubExtras.chatMedia: gallery, sidebar, counts),
// so both leave out the same copy.
import type { Message } from "./model.js";

/** the HD copy follows the standard one by at most this long (and at most 6 messages) */
export const HD_GAP_MS = 30_000;
/** how many messages back from an HD copy its standard one is looked for */
export const HD_LOOKBACK = 6;
const picture = (m: Message) => (!m.deleted && !m.system && !m.replyTo && m.attachments?.length === 1 && m.attachments[0]!.kind === "image" ? m.attachments[0] : undefined);

/**
 * The copies to leave out of `ms` (conversation order: oldest first). The standard one is hidden, unless something refers to it
 * (a reaction, a pin, a reply): then the HD copy is. `quoted` = ids of messages something replies to (default: the replies in `ms`).
 * Deliberately narrow: same sender and caption, at most 30 s apart, same shape, the second much larger and without a preview.
 * A decision only looks at older messages (and `quoted`), so a slice of a chat with 6 older messages of context decides like the whole chat.
 */
export function hdTwinsToHide(ms: readonly Message[], isWhatsApp: (chatId: string) => boolean, quoted?: ReadonlySet<string>): Set<Message> {
  const hide = new Set<Message>();
  for (let i = 0; i < ms.length; i++) {
    const hd = ms[i]!, b = picture(hd);
    if (!b?.width || !b.height || b.thumbnailDataUrl || !isWhatsApp(hd.chatId)) continue;
    for (let j = i - 1; j >= 0 && j >= i - HD_LOOKBACK; j--) {
      const sd = ms[j]!, a = picture(sd), gap = Date.parse(hd.time) - Date.parse(sd.time);
      if (!(gap <= HD_GAP_MS)) break;
      if (!a?.width || !a.height || !a.thumbnailDataUrl || gap < 0 || hide.has(sd) || sd.chatId !== hd.chatId || sd.senderId !== hd.senderId || sd.fromMe !== hd.fromMe || (sd.text ?? "") !== (hd.text ?? "")) continue;
      if (b.width < a.width * 1.5 || Math.abs(b.width / b.height - a.width / a.height) > 0.02) continue;
      quoted ??= new Set(ms.flatMap((m) => (m.replyTo?.messageId ? [m.replyTo.messageId] : [])));
      hide.add(sd.reactions?.length || sd.pinned || quoted.has(sd.id) ? hd : sd);
      break;
    }
  }
  return hide;
}

/** `ms` (conversation order) without the second copy of each HD pair; the same array when there is none. */
export function withoutHdTwins(ms: Message[], providerOf: (chatId: string) => string): Message[] {
  const hide = hdTwinsToHide(ms, (c) => providerOf(c) === "whatsapp");
  return hide.size ? ms.filter((m) => !hide.has(m)) : ms;
}
