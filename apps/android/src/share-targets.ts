// The chats UniChat publishes as Android shortcuts. The ones YOU wrote in most recently are the quick options of the share sheet (and of a
// long press of the app icon); the most recent other chats fill the rest, so the launcher's search finds them too. Pure selection, so it can be tested; backend-entry.ts feeds it and sends the result to the native side.
import type { NotifyContent } from "./bridge-protocol.js";

export interface TargetChat { id: string; name?: string; kind?: string; lastMessageAt?: string; archived?: boolean; readOnly?: boolean; request?: boolean; blocked?: boolean; offline?: unknown; provisional?: boolean; mergedInto?: string; provider?: string }
/** `share`: also a quick option of the share sheet; without it the chat is only found by the launcher's search. */
export interface ShareTarget { chatId: string; name: string; group: boolean; share: boolean; avatar?: string }
type Msg = { fromMe?: boolean; system?: unknown; deleted?: boolean; time?: string };

export const MAX_TARGETS = 6, CANDIDATES = 25;
/** Android takes 15 shortcuts per app on nearly every phone (the native side cuts to the real number). */
export const MAX_SHORTCUTS = 15;

/** Names and pictures show outside the app, so "hidden" notification content means no quick options either. */
export async function pickTargets(chats: TargetChat[], mode: NotifyContent, recent: (chatId: string) => Promise<Msg[]>): Promise<{ chatId: string; name: string; group: boolean }[]> {
  if (mode === "hidden") return [];
  const usable = chats.filter((c) => c.name && c.lastMessageAt && !c.archived && !c.readOnly && !c.request && !c.blocked && !c.offline && !c.provisional && !c.mergedInto && c.provider !== "mesh")
    .sort((a, b) => b.lastMessageAt!.localeCompare(a.lastMessageAt!)).slice(0, CANDIDATES);
  const out: { c: TargetChat; at: string }[] = [];
  for (const c of usable) { // one after the other: a background job on a phone
    const mine = (await recent(c.id).catch(() => [])).filter((m) => m.fromMe && !m.system && !m.deleted && m.time).map((m) => m.time!).sort().pop();
    if (mine) out.push({ c, at: mine });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_TARGETS).map(({ c }) => ({ chatId: c.id, name: c.name!, group: c.kind === "group" || c.kind === "channel" }));
}

/** The share targets first (Android ranks shortcuts by order), then other recent chats for the launcher's search -- also those you only read. */
export async function pickShortcuts(chats: TargetChat[], mode: NotifyContent, recent: (chatId: string) => Promise<Msg[]>): Promise<ShareTarget[]> {
  if (mode === "hidden") return [];
  const targets = (await pickTargets(chats, mode, recent)).map((t) => ({ ...t, share: true })), have = new Set(targets.map((t) => t.chatId));
  const rest = chats.filter((c) => c.name && c.lastMessageAt && !have.has(c.id) && !c.archived && !c.request && !c.blocked && !c.provisional && !c.mergedInto && c.provider !== "mesh")
    .sort((a, b) => b.lastMessageAt!.localeCompare(a.lastMessageAt!)).slice(0, MAX_SHORTCUTS - targets.length);
  return [...targets, ...rest.map((c) => ({ chatId: c.id, name: c.name!, group: c.kind === "group" || c.kind === "channel", share: false }))];
}
