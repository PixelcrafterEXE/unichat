import type { Message } from "./types";

/**
 * WhatsApp sends a picture in HD as two messages: the standard one and, seconds later, the HD copy. The connector folds new ones
 * (foldHd), but pairs saved before that are two pictures in the archive. Only one of them is shown; nothing is deleted.
 * The standard one is hidden, unless something refers to it (a reaction, a pin, a reply): then the HD copy is.
 * Deliberately narrow: same sender and caption, at most 30 s apart, same shape, the second much larger and without a preview.
 */
const GAP_MS = 30_000;
const picture = (m: Message) => (!m.deleted && !m.system && !m.replyTo && m.attachments?.length === 1 && m.attachments[0]!.kind === "image" ? m.attachments[0] : undefined);
export function withoutHdTwins(ms: Message[], providerOf: (chatId: string) => string): Message[] {
  const hide = new Set<Message>(); let quoted: Set<string> | undefined;
  for (let i = 0; i < ms.length; i++) {
    const hd = ms[i]!, b = picture(hd);
    if (!b?.width || !b.height || b.thumbnailDataUrl || providerOf(hd.chatId) !== "whatsapp") continue;
    for (let j = i - 1; j >= 0 && j >= i - 6; j--) {
      const sd = ms[j]!, a = picture(sd), gap = Date.parse(hd.time) - Date.parse(sd.time);
      if (!(gap <= GAP_MS)) break;
      if (!a?.width || !a.height || !a.thumbnailDataUrl || gap < 0 || hide.has(sd) || sd.chatId !== hd.chatId || sd.senderId !== hd.senderId || sd.fromMe !== hd.fromMe || (sd.text ?? "") !== (hd.text ?? "")) continue;
      if (b.width < a.width * 1.5 || Math.abs(b.width / b.height - a.width / a.height) > 0.02) continue;
      quoted ??= new Set(ms.flatMap((m) => (m.replyTo?.messageId ? [m.replyTo.messageId] : [])));
      hide.add(sd.reactions?.length || sd.pinned || quoted.has(sd.id) ? hd : sd);
      break;
    }
  }
  return hide.size ? ms.filter((m) => !hide.has(m)) : ms;
}
