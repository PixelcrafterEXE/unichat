// "Open" for a file attachment: a read-only copy in a private temp folder, handed to the system's default app.
//
// The archive is encrypted, so no other program can read a file in it. The renderer only names the attachment; the main process
// fetches the bytes itself, so the page cannot have arbitrary content or paths opened. Types that RUN when opened are refused
// (a messenger is where they come from); downloading them still works. The copies go when the app quits, leftovers at the next start.
import { lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PREFIX = "unichat-open-";
const RUNS = new Set(("exe com bat cmd msi msp msix appx scr pif cpl hta js jse vbs vbe ws wsf wsh ps1 psm1 reg lnk url inf gadget scf application library-ms search-ms settingcontent-ms iso img vhd vhdx " +
  "sh bash zsh fish csh ksh run desktop appimage deb rpm flatpakref jar jnlp py pyw pl rb command tool workflow app dmg pkg terminal apk").split(" "));
const EXT: Record<string, string> = { "application/pdf": "pdf", "text/plain": "txt", "text/csv": "csv", "application/zip": "zip", "image/png": "png", "image/jpeg": "jpg", "video/mp4": "mp4", "audio/mpeg": "mp3" };

/** A plain file name: no folders, control or reserved characters, not hidden, no trailing dots/spaces (Windows drops them: "a.exe." runs). */
export function safeName(raw: unknown, mime = ""): string {
  let n = String(raw ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "");
  if (n.length > 120) { const dot = n.lastIndexOf("."); const ext = dot > 0 && n.length - dot <= 12 ? n.slice(dot) : ""; n = n.slice(0, 120 - ext.length) + ext; }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = "_" + n;
  if (!n) n = "attachment";
  const e = EXT[mime.split(";")[0]!.trim()]; return !n.includes(".") && e ? `${n}.${e}` : n;
}
export const runsWhenOpened = (name: string) => { const e = /\.([^.]+)$/.exec(name); return !!e && RUNS.has(e[1]!.toLowerCase()); };

export interface OpenReq { chatId: string; messageId: string; attachmentId: string; name?: string }
export function createFileOpener(d: {
  tmp: () => string; platform?: string;
  load: (r: { chatId: string; messageId: string; attachmentId: string; urgent: boolean }) => Promise<{ dataBase64: string; mime: string; name?: string }>;
  /** shell.openPath: resolves to an error text, "" = opened */
  openPath: (p: string) => Promise<string>;
}) {
  let root: string | undefined;
  const drop = (p: string) => { try { rmSync(p, { recursive: true, force: true }); } catch { /* still open in another program (Windows): the next start removes it */ } };
  return {
    async open(req: unknown): Promise<{ ok: boolean; error?: string }> {
      const r = (req ?? {}) as Partial<OpenReq>;
      for (const k of ["chatId", "messageId", "attachmentId"] as const) if (typeof r[k] !== "string" || !r[k]) return { ok: false, error: "Bad request." };
      const refuse = (n: string) => ({ ok: false, error: `"${n}" is a program or script, so UniChat does not open it directly. Download it if you trust it.` });
      const given = safeName(r.name); if (runsWhenOpened(given)) return refuse(given); // no need to fetch it first
      const f = await d.load({ chatId: r.chatId!, messageId: r.messageId!, attachmentId: r.attachmentId!, urgent: true });
      const name = safeName(r.name || f.name, f.mime); if (runsWhenOpened(name)) return refuse(name);
      root ??= mkdtempSync(join(d.tmp(), PREFIX)); // 0700, unpredictable name
      const file = join(mkdtempSync(join(root, "f-")), name);
      writeFileSync(file, Buffer.from(f.dataBase64, "base64"), { mode: 0o400, flag: "wx" }); // read-only: edits belong in a saved copy
      if ((d.platform ?? process.platform) === "win32") { try { writeFileSync(file + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n"); } catch { /* not NTFS */ } } // "from the internet": Office opens it protected
      const err = await d.openPath(file);
      return err ? { ok: false, error: `No program could open this file (${err}).` } : { ok: true };
    },
    /** Our copies are decrypted: remove them on quit. */
    cleanup() { if (root) drop(root); root = undefined; },
    /** What an earlier run left behind (crash, file still open on Windows). Never follows links. */
    sweep() {
      let names: string[] = []; try { names = readdirSync(d.tmp()); } catch { return; }
      for (const n of names) {
        if (!n.startsWith(PREFIX) || join(d.tmp(), n) === root) continue;
        try { const s = lstatSync(join(d.tmp(), n)); if (s.isDirectory() && (!process.getuid || s.uid === process.getuid())) drop(join(d.tmp(), n)); } catch { /* gone */ }
      }
    },
  };
}
