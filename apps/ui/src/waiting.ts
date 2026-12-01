import type { Message } from "./types";

/**
 * WhatsApp placeholders ("Waiting for this message ...") older than 3 days: the connector gives these up (issue #117), but copies in the
 * archive that its queue no longer knows (saved by older versions, or synced from another device) would say "Waiting" for ever.
 * Shown as given up: the phone has to be opened to read them.
 */
export const WAITING_MAX_AGE_MS = 3 * 86400_000;
const WAITING = /^Waiting for this message\./;
export function withOldWaitingGivenUp(ms: Message[], providerOf: (chatId: string) => string, now = Date.now()): Message[] {
  if (!ms.some((m) => WAITING.test(m.text ?? ""))) return ms;
  return ms.map((m) => !WAITING.test(m.text ?? "") || now - Date.parse(m.time) < WAITING_MAX_AGE_MS || providerOf(m.chatId) !== "whatsapp" ? m
    : { ...m, text: "This message couldn't be decrypted. Open WhatsApp on your phone to read it.", card: { kind: "other", title: "Message not decrypted", body: "Open WhatsApp on your phone to read it." } as Message["card"] });
}
