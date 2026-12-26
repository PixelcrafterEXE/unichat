// Messages of mine that are not in the backend's history: being sent ("pend-<clientId>") or failed ("local-..."). They are kept apart from the loaded
// histories, because those are dropped and read again at any time (an account reconnects, a merge changes, a sync): a placeholder kept there vanished
// while its photo was still on the way, and a failed message vanished together with its Retry button.
// The real message stays here for a short while too (SETTLED_KEEP_MS): a history read that began before it was saved does not contain it.
import type { Message } from "./types";

export const SETTLED_KEEP_MS = 60_000;
/** Allowed difference between this device's clock and the time of the sent message. */
const SKEW_MS = 5 * 60_000;
/** "pend-q-<job>" is the backend's own placeholder of a queued message: the job list shows it, so it is not kept here. */
export const isPend = (x: Message) => x.id.startsWith("pend-");
export const isLocal = (x: Message) => isPend(x) || x.id.startsWith("local-");
export const inOutbox = (x: Message) => isLocal(x) && !x.id.startsWith("pend-q-");
/** Failed without an answer (timeout, connection lost): the message may still have gone out, so a late arrival retires it. */
export const failedId = (error: string) => (/timed out|did not answer|session closed/i.test(error) ? "local-u-" : "local-") + Date.now() + Math.random().toString(36).slice(2, 6);

/** A message was sent, failed or was confirmed by the reply of `send`; `replaces` is the placeholder it answers. */
export function outboxPut(box: Message[], m: Message, replaces?: string): Message[] {
  const i = replaces ? box.findIndex((x) => x.id === replaces) : -1;
  if (replaces && i < 0 && isLocal(m)) return box; // the real message already arrived as an event: a late "failed" would be wrong
  const l = i >= 0 ? box.filter((_, j) => j !== i) : box;
  return l.some((x) => x.id === m.id && x.chatId === m.chatId) || (isLocal(m) && !inOutbox(m)) ? l : [...l, m];
}
/** A real message arrived as an event: when it is one of the messages waiting here, it takes that one's place. */
export function outboxArrived(box: Message[], m: Message & { historical?: boolean }): Message[] {
  if (!box.length || !m.fromMe || m.historical || box.some((x) => x.id === m.id && x.chatId === m.chatId)) return box;
  const fits = (x: Message) => x.chatId === m.chatId && x.text === m.text && (x.attachments?.length ?? 0) === (m.attachments?.length ?? 0) && Date.parse(m.time) >= Date.parse(x.time) - SKEW_MS;
  let i = box.findIndex((x) => isPend(x) && fits(x)); if (i < 0) i = box.findIndex((x) => x.id.startsWith("local-u-") && fits(x));
  return i < 0 ? box : box.map((x, j) => (j === i ? m : x));
}
/** The timeline of a chat with what waits for it, each at its time. The same array when there is nothing to add. */
export function withOutbox(msgs: Message[], box: Message[], chatIds: string[]): Message[] {
  const add = box.filter((x) => chatIds.includes(x.chatId) && !msgs.some((y) => y.id === x.id && y.chatId === x.chatId)); if (!add.length) return msgs;
  const out = [...msgs];
  for (const x of add) { let i = out.length; while (i > 0 && Date.parse(out[i - 1]!.time) > Date.parse(x.time)) i--; out.splice(i, 0, x); }
  return out;
}
/** The line under a message that is still being sent. */
export function sendingLine(secs: number, via?: string, down?: boolean): string {
  if (down) return via ? `Waiting: the account is not connected on ${via} right now` : "Waiting: the account is not connected right now";
  if (secs < 10) return via ? `Sending via ${via}…` : "Sending…";
  return via ? `Still sending via ${via}. This takes longer than usual` : "Still sending. This takes longer than usual";
}
