// WhatsApp albums (#125): several pictures / videos sent together. WhatsApp sends a parent `albumMessage` (expected counts, maybe a
// quote) and every picture as a message of its own that names the parent (messageContextInfo.messageAssociation, MEDIA_ALBUM).
// Pure helpers; the folding into one UniChat message is in index.ts (foldAlbum).
import { normalizeMessageContent, proto } from "@whiskeysockets/baileys";
import { unwrap } from "./map.js";
import type { AlbumPart } from "./store.js";

/** The album a picture / video belongs to: its parent's id and position. `outer` = the wrapping message (its messageContextInfo counts too). */
export function albumOf(c: proto.IMessage | null | undefined, outer?: proto.IMessage | null): { parentId: string; index?: number } | undefined {
  if (!c?.imageMessage && !c?.videoMessage) return undefined;
  const a = c.messageContextInfo?.messageAssociation ?? outer?.messageContextInfo?.messageAssociation;
  if (a?.associationType !== proto.MessageAssociation.AssociationType.MEDIA_ALBUM || !a.parentMessageKey?.id) return undefined;
  return { parentId: a.parentMessageKey.id, ...(a.messageIndex != null ? { index: a.messageIndex } : {}) };
}

/** A picture of an album wrapped in `associatedChildMessage`: the inner message (with the association), else undefined. */
export function openAlbumChild(c: proto.IMessage | null | undefined): proto.IMessage | undefined {
  const raw = c?.associatedChildMessage?.message;
  const inner = raw ? unwrap(normalizeMessageContent(raw)) : undefined;
  if (!inner) return undefined;
  const merged: proto.IMessage = { ...inner, messageContextInfo: inner.messageContextInfo ?? c!.messageContextInfo ?? null };
  return albumOf(merged) ? merged : undefined;
}

/** Display order: WhatsApp's index when given, else the time, else the order of arrival (the sort is stable). */
export function sortParts(parts: AlbumPart[]): AlbumPart[] {
  const at = (p: AlbumPart) => p.i ?? 1e9;
  return parts.sort((a, b) => at(a) - at(b) || a.ts - b.ts);
}

/** The album's text: the captions of its pictures, in order (usually only one has one). */
export const albumText = (parts: AlbumPart[]): string => parts.filter((p) => !p.deleted).map((p) => p.text ?? "").filter((t) => t.trim() !== "").join("\n");
