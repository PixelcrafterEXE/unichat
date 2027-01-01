import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("unimsg", {
  call: (method: string, params: object) => ipcRenderer.invoke("core:call", method, params),
  // Native file dialogs (main process validates; the renderer only learns the path the user picked).
  showSaveDialog: (req?: { suggestedName?: string }) => ipcRenderer.invoke("dialog:save", req ?? {}),
  showOpenDialog: () => ipcRenderer.invoke("dialog:open"),
  revealInFolder: (path: string) => ipcRenderer.invoke("dialog:reveal", path),
  // Open a file attachment with the system's default app (main fetches it and writes a temporary copy, see openfile.ts).
  openAttachment: (req: { chatId: string; messageId: string; attachmentId: string; name?: string }) => ipcRenderer.invoke("file:open", req),
  // Sign in on a network's own page (main opens the window and hands the session to the backend, see weblogin.ts).
  webLogin: (req: { accountId: string; promptId: string; consent: boolean }) => ipcRenderer.invoke("login:web", req),
  copyText: (text: string) => ipcRenderer.invoke("clipboard:write", text),
  // Desktop-only shell settings (close to tray, start at login); both calls answer with the full settings.
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch: { keepRunningInBackground?: boolean; startAtLogin?: boolean }) => ipcRenderer.invoke("settings:set", patch),
  // A chat (or a search) picked in the GNOME overview: main announces it, the page takes it once its chat list is there.
  takeOpen: () => ipcRenderer.invoke("open:take"),
  onOpenWanted: (cb: () => void) => { const h = () => cb(); ipcRenderer.on("open:wanted", h); return () => { ipcRenderer.off("open:wanted", h); }; },
  onEvent: (cb: (e: { event: string; data: unknown }) => void) => {
    const h = (_: unknown, e: any) => cb(e);
    ipcRenderer.on("core:event", h);
    return () => ipcRenderer.off("core:event", h);
  },
});
