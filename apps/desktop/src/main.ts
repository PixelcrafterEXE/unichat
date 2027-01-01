// Electron main process = the app's backend. The Hub runs right here, in-process;
// the UI talks to it via IPC. No server, no port.
import { execFileSync } from "node:child_process";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, session, shell, Tray } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startBackend, DataKeyMismatchError, type KeyWrap } from "@unimsg/host";
import { applyAutostart, HIDDEN_FLAG, type AutostartEnv } from "./autostart.js";
import { createDialogs } from "./dialogs.js";
import { createFileOpener } from "./openfile.js";
import { createWebLogin, plainUa, storageScript, type WebPrompt } from "./weblogin.js";
import { createSettingsStore, type SettingsStore } from "./settings.js";
import { startFileLog } from "./log.js";
import { serveOnBus, sessionBusPath } from "./dbus.js";
import { createSearchProvider, roundPicture, type SearchSnapshot } from "./search-provider.js";
import { appVersion, desktopAsset, readPackageType, replaceAppImage } from "./updater.js";

// Chromium flags; they must be set before `ready`.
// Wayland vs X11: `ozone-platform-hint=auto` lets Chromium pick Wayland when WAYLAND_DISPLAY is set and X11 otherwise (the same
// binary/AppImage works on both; passing a hard `--ozone-platform=wayland` would break on X11-only sessions).
// Vulkan: Chromium's Vulkan/ANGLE-Vulkan backend is not compatible with the Wayland Ozone platform and prints
// "'--ozone-platform=wayland' is not compatible with Vulkan". UniChat is a chat UI and needs no Vulkan, so the Vulkan
// feature is disabled on Linux; GL (EGL/ANGLE-GL) keeps hardware acceleration on both Wayland and X11.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("disable-features", "Vulkan");
}

// UNIMSG_DATA overrides the data directory (tests, portable installs). Must be set before `ready`.
// The product is called UniChat, but the data directory stays ~/.config/unimsg so existing users keep their data
// (Electron would otherwise derive it from the product name).
app.setName("UniChat");
app.setPath("userData", process.env.UNIMSG_DATA || join(app.getPath("appData"), "unimsg"));
// Linux: a dock or app menu matches a window to unichat.desktop by the app_id (Wayland) / WM_CLASS (X11) it reports.
// Electron takes that from the desktop name, so it has to be set to the name of the file electron-builder installs;
// --class covers the X11 side for good measure. Without it the running app has no icon anywhere.
if (process.platform === "linux") { app.setDesktopName("unichat.desktop"); app.commandLine.appendSwitch("class", "unichat"); }
let dataDir = app.getPath("userData");
/** Where "use a fresh folder" puts the desktop app's own data (separate from ~/.config/unimsg, which the web server/dev backend uses). */
const freshDir = join(app.getPath("appData"), "unimsg-desktop");
const dev = !!process.env.ELECTRON_RENDERER_URL;

let win: BrowserWindow | undefined;
let tray: Tray | undefined;
let toldAboutHiding = false;
let quitting = false;
let settings: SettingsStore | undefined;
/** Started by the autostart entry / login item: come up in the tray only. Asked after `ready`, the login-item API wants that. */
function startHidden(): boolean {
  if (process.argv.includes(HIDDEN_FLAG)) return true;
  try { return app.getLoginItemSettings().wasOpenedAtLogin; } catch { return false; } // macOS/Windows only
}

/** What the autostart entry has to launch. Not `process.execPath` when running as an AppImage: that is the binary unpacked in /tmp. */
function autostartEnv(): AutostartEnv {
  // A dev/unpackaged run is `electron <app path>`, so the entry must repeat the app path; the packaged app needs the flag alone.
  const args = app.isPackaged ? [HIDDEN_FLAG] : [app.getAppPath(), HIDDEN_FLAG];
  return { platform: process.platform, dir: join(app.getPath("home"), ".config", "autostart"), exec: process.env.APPIMAGE || process.execPath, args,
    setLoginItemSettings: (s) => app.setLoginItemSettings(s) };
}

/** Pick the key protection. Returns the wrap (if the OS keychain is really usable) and a user-facing warning otherwise. Uses the async safeStorage API (the sync one is deprecated). */
async function chooseKeyWrap(): Promise<{ keyWrap?: KeyWrap; warning?: string }> {
  let usable = false;
  try { usable = await safeStorage.isAsyncEncryptionAvailable(); } catch { /* not ready */ }
  // On Linux, Electron reports "available" even with the plaintext `basic_text` backend (no libsecret/kwallet running).
  if (usable && process.platform === "linux") {
    const backend = safeStorage.getSelectedStorageBackend();
    if (backend === "basic_text" || backend === "unknown") usable = false;
  }
  if (usable) {
    const keyWrap: KeyWrap = {
      wrap: async (k) => new Uint8Array(await safeStorage.encryptStringAsync(Buffer.from(k).toString("base64"))),
      unwrap: async (b) => {
        const r = await safeStorage.decryptStringAsync(Buffer.from(b));
        keyWrap.resealNeeded = !!r.shouldReEncrypt; // the host rewrites unimsg.key.enc with a fresh seal
        return new Uint8Array(Buffer.from(r.result, "base64"));
      },
    };
    return { keyWrap };
  }
  return { warning: `No OS keychain is available (on Linux install and unlock gnome-keyring or KWallet, libsecret). The encryption key for your message archive is stored in a file with owner-only permissions (0600) instead: ${join(dataDir, "unimsg.key")}. Anyone who can read both that file and the database can read your messages.` };
}

/** Device sync is off because sync.db is sealed with another key; the rest works. */
async function keyProblemDialog(e: DataKeyMismatchError) {
  const choice = await dialog.showMessageBox({ type: "warning", title: "UniChat: device sync disabled", message: "Device sync is off: its data uses a different key",
    detail: `${e.message}\n\nUniChat runs without device sync this time. Start it from a separate folder to use sync, or open this folder to look at it.`,
    buttons: ["Continue without sync", "Use a separate desktop folder (restarts)", "Open the folder", "Quit"], defaultId: 0, cancelId: 0 });
  if (choice.response === 1) { quitting = true; app.relaunch({ args: process.argv.slice(1), execPath: process.env.APPIMAGE || process.execPath }); process.env.UNIMSG_DATA = freshDir; app.quit(); }
  else if (choice.response === 2) void shell.openPath(e.dataDir);
  else if (choice.response === 3) { quitting = true; app.quit(); }
}

function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

/** A Tray object is built without complaint on a desktop that shows no tray at all -- GNOME with the AppIndicator
 *  extension off has no StatusNotifierWatcher, so the item is registered for a host that does not exist and is never
 *  drawn. Hiding the window there leaves no way back and the app has to be killed, so the host is what we ask about.
 *  If the question cannot be asked (no gdbus), the tray gets the benefit of the doubt, as before. */
function trayIsVisible() {
  if (!tray || tray.isDestroyed()) return false;
  if (process.platform !== "linux") return true;
  try {
    const out = execFileSync("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path",
      "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner", "org.kde.StatusNotifierWatcher"],
      { timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return /true/.test(out);
  } catch { return true; }
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(join(import.meta.dirname, "../../build/icon.png")).resize({ width: 22, height: 22 });
    tray = new Tray(img);
    tray.setToolTip("UniChat");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open UniChat", click: showWindow },
      { type: "separator" },
      { label: "Quit", click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on("click", showWindow);
    console.log("[unimsg] tray icon:", trayIsVisible() ? "shown" : "created, but this desktop has nowhere to show it");
  } catch (e) { console.warn("[unimsg] tray unavailable:", (e as Error).message); }
}

function installSecurity() {
  const ses = session.defaultSession;
  // Only web notifications are needed; everything else (camera, geolocation, ...) is denied. Microphone for voice notes is allowed.
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "notifications" || permission === "media"));
  if (!dev) {
    const csp = "default-src 'self'; script-src 'self' https://js.hcaptcha.com https://*.hcaptcha.com; style-src 'self' 'unsafe-inline' https://*.hcaptcha.com; img-src 'self' data: blob: https: http:; media-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self' https://hcaptcha.com https://*.hcaptcha.com; object-src 'none'; base-uri 'none'; frame-src https://hcaptcha.com https://*.hcaptcha.com";
    ses.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, "Content-Security-Policy": [csp] } }));
  }
}

// app.quit() alone does NOT stop the code below: a second instance used to carry on, open the same data folder and log the same accounts in a second time (Signal: "Another client is using this linked device").
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.exit(0);
app.on("second-instance", showWindow);

app.whenReady().then(async () => {
  if (!gotLock) return;
  installSecurity();
  const { keyWrap, warning } = await chooseKeyWrap();
  if (!keyWrap && existsSync(join(dataDir, "unimsg.key.enc"))) {
    // The archive key was sealed by a keychain that is gone now; silently minting a new key would orphan the database.
    dialog.showErrorBox("UniChat: keychain unavailable", `Your archive key is sealed by the OS keychain, which is not available now. Unlock/start it (libsecret, gnome-keyring or KWallet) and start UniChat again.\n\nData directory: ${dataDir}`);
    app.exit(1); return;
  }
  // Self-update: the Hub downloads + verifies; this process swaps the AppImage (or points to the folder for a .deb) and restarts.
  const asset = desktopAsset(process.env, process.platform, app.isPackaged, readPackageType(process.resourcesPath));
  // A data folder sealed with another key (e.g. by the web server) is a handled condition: explain it, never touch the data.
  let hub: Awaited<ReturnType<typeof startBackend>>;
  for (;;) {
    try { hub = await startBackend(dataDir, { name: "desktop app", onProblem: (e) => { if (!process.env.UNIMSG_NO_DIALOG) void keyProblemDialog(e); }, keyWrap, backup: { paths: "any", dir: join(dataDir, "backups") }, appVersion: appVersion(app.getVersion()),
    update: asset && { platform: asset.key, installMode: asset.mode, install: async (c) => {
      // A .deb / pacman package needs root: nothing is installed here, the UI shows the command. Opening the folder is a nicety --
      // on a desktop without a file manager it does nothing, and it must not take the instructions down with it.
      if (asset.key !== "desktop-linux-appimage") { try { shell.showItemInFolder(c.file); } catch { /* no file manager */ }
        return { action: "manual", file: c.file, message: `Version ${c.version} is downloaded and checked. Install it with: ${asset.key === "desktop-linux-pacman" ? "sudo pacman -U" : "sudo apt install"} ${c.file}` }; }
      const current = process.env.APPIMAGE!;
      replaceAppImage(current, c.file);
      setTimeout(() => { quitting = true; app.relaunch({ execPath: current, args: process.argv.slice(1).filter((a) => a !== "--updated") }); app.quit(); }, 600);
      return { action: "restart" };
    } } }); break; }
    catch (e) {
      if (!(e instanceof DataKeyMismatchError)) throw e;
      console.error("[unimsg] " + e.message);
      if (process.env.UNIMSG_NO_DIALOG) { app.exit(1); return; }
      const choice = await dialog.showMessageBox({ type: "error", title: "UniChat: data folder uses a different key", message: "This data folder was sealed with a different encryption key",
        detail: `${e.message}\n\nThis usually means the folder was created by the web server / dev backend (key file) and is now opened by the desktop app (OS keychain).`,
        buttons: ["Quit", "Use a separate desktop folder", "Open the folder"], defaultId: 0, cancelId: 0 });
      if (choice.response === 2) { void shell.openPath(dataDir); app.exit(1); return; }
      if (choice.response === 0 || dataDir === freshDir) { app.exit(1); return; }
      dataDir = freshDir; app.setPath("userData", dataDir); // nothing is moved, deleted or overwritten in the old folder
    }
  }
  // crashes of the main process also go to the monitoring event log (core diag.ts) once the backend runs: the first lines of the stack, never content
  const crashed = (what: string, e: unknown) => { console.error(`[unimsg] ${what}:`, (e as Error)?.stack ?? e); try { hub?.diag.log("crash", { what, error: String((e as Error)?.stack ?? e).split("\n").slice(0, 4).join(" | ") }); } catch { /* not started */ } };
  process.on("uncaughtException", (e) => crashed("uncaught exception", e));
  process.on("unhandledRejection", (e) => crashed("unhandled rejection", e));
  const logFile = startFileLog(dataDir); // from here on everything printed also lands in <dataDir>/logs/desktop.log
  console.log(`[unimsg] data dir: ${dataDir}; key protection: ${keyWrap ? "OS keychain (safeStorage)" : "0600 key file"}`);
  console.log(`[unimsg] log file: ${logFile}`);

  settings = createSettingsStore(dataDir);
  // Re-applied on every start, because the entry holds the app's path and that moves with an updated or relocated AppImage.
  // Only when it is on: writing the "off" case would delete an entry the user may have put there by hand.
  if (settings.get().startAtLogin) applyAutostart(true, autostartEnv());

  win = new BrowserWindow({ show: false, width: 1200, height: 800, minWidth: 420, minHeight: 500, title: "UniChat", backgroundColor: "#1e1f22", icon: join(import.meta.dirname, "../../build/icon.png"),
    webPreferences: { preload: join(import.meta.dirname, "../preload/preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.setMenuBarVisibility(false);
  // Never navigate the app window away or open child windows inside it; links go to the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) void shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (url !== win!.webContents.getURL()) { e.preventDefault(); if (/^https?:/i.test(url)) void shell.openExternal(url); } });
  // Close to tray when the user wants that and there is a tray to reach the window from again; the backend keeps syncing.
  // `quitting` (before-quit, the tray's Quit, the updater's relaunch) always wins, so the app stays quittable.
  win.on("close", (e) => {
    if (quitting || !settings!.get().keepRunningInBackground) return;
    e.preventDefault(); win!.hide();
    // No tray to click: say once where the window went, or it looks like the app is gone while it keeps syncing.
    if (!trayIsVisible() && !toldAboutHiding) {
      toldAboutHiding = true;
      console.warn("[unimsg] hid the window with no tray icon to restore it from; told the user to use the launcher");
      try { new Notification({ title: "UniChat is still running", body: "It keeps syncing in the background. Open UniChat again from your launcher to bring the window back." }).show(); } catch {}
    }
  });

  // Backup paths come from native dialogs only: the renderer may not name files (see dialogs.ts).
  const dialogs = createDialogs({ dialog: { showSaveDialog: (o) => dialog.showSaveDialog(win!, o as Electron.SaveDialogOptions), showOpenDialog: (o) => dialog.showOpenDialog(win!, o as Electron.OpenDialogOptions) }, shell, home: () => app.getPath("documents") });
  const fromApp = (e: Electron.IpcMainInvokeEvent) => !!win && e.sender === win.webContents;
  ipcMain.handle("core:call", async (e, method: string, params: unknown) => { if (!fromApp(e)) throw new Error("denied"); dialogs.guardCall(String(method), params); return hub.call(method, params); });
  ipcMain.handle("dialog:save", async (e, req: { suggestedName?: string }) => { if (!fromApp(e)) throw new Error("denied"); return dialogs.showSaveDialog(req); });
  ipcMain.handle("dialog:open", async (e) => { if (!fromApp(e)) throw new Error("denied"); return dialogs.showOpenDialog(); });
  const files = createFileOpener({ tmp: () => app.getPath("temp"), load: (r) => hub.call("attachment", r) as Promise<{ dataBase64: string; mime: string; name?: string }>, openPath: (p) => shell.openPath(p) });
  files.sweep(); app.on("will-quit", () => files.cleanup());
  ipcMain.handle("file:open", async (e, req: unknown) => { if (!fromApp(e)) throw new Error("denied"); return files.open(req); });
  const webLogin = createWebLogin({
    prompts: async () => (await hub.call("pendingLogins")) as WebPrompt[], submit: (accountId, promptId, values) => hub.call("submitLogin", { accountId, promptId, values }),
    open: (p, allowed) => {
      const ses = session.fromPartition("weblogin-" + randomUUID()); // in memory only: nothing of the sign-in stays here
      const ua = plainUa(ses.getUserAgent()); ses.setUserAgent(ua); ses.setPermissionRequestHandler((_w, _perm, cb) => cb(false));
      const lw = new BrowserWindow({ parent: win, width: 980, height: 820, title: p.title, autoHideMenuBar: true, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
      lw.on("page-title-updated", (e) => e.preventDefault());
      lw.webContents.setWindowOpenHandler(({ url }) => { if (allowed(url)) void lw.loadURL(url).catch(() => {}); return { action: "deny" }; });
      for (const ev of ["will-navigate", "will-redirect"] as const) lw.webContents.on(ev as "will-navigate", (e, url) => { if (!allowed(url)) e.preventDefault(); });
      return { ua, load: (u) => lw.loadURL(u), cookies: (u) => ses.cookies.get({ url: u }),
        // only while the page shown is the one whose storage is wanted: another site's page must not be read
        storage: async (u, keys) => { if (lw.isDestroyed()) return {}; let here = ""; try { here = new URL(lw.webContents.getURL()).origin; } catch { return {}; }
          if (here !== new URL(u).origin) return {}; const r = await lw.webContents.executeJavaScript(storageScript(keys), true); return r && typeof r === "object" ? r as Record<string, string> : {}; },
        closed: () => lw.isDestroyed(), onClosed: (f) => { lw.on("closed", f); }, close: async () => { if (!lw.isDestroyed()) lw.destroy(); await ses.clearStorageData(); } };
    } });
  ipcMain.handle("login:web", async (e, req: unknown) => { if (!fromApp(e)) throw new Error("denied"); return webLogin(req); });
  ipcMain.handle("dialog:reveal", (e, path: unknown) => { if (!fromApp(e)) throw new Error("denied"); return dialogs.revealInFolder(path); });
  // copying (#104): the page itself may not write the clipboard (only notifications and media are allowed), so the main process does it -- text only, bounded
  ipcMain.handle("clipboard:write", (e, text: unknown) => { if (!fromApp(e)) throw new Error("denied"); if (typeof text !== "string" || text.length > 1_000_000) throw new Error("nothing to copy"); clipboard.writeText(text); });
  ipcMain.handle("settings:get", (e) => { if (!fromApp(e)) throw new Error("denied"); return settings!.get(); });
  ipcMain.handle("settings:set", (e, patch: unknown) => {
    if (!fromApp(e)) throw new Error("denied");
    const before = settings!.get().startAtLogin, now = settings!.set(patch);
    if (now.startAtLogin !== before) applyAutostart(now.startAtLogin, autostartEnv());
    return now;
  });
  hub.subscribe((event, data) => { if (win && !win.isDestroyed()) win.webContents.send("core:event", { event, data }); });

  // What the GNOME search asked for. Kept until the page takes it: right after a start it has no chat list yet.
  let wanted: { chatId?: string; search?: string } | undefined;
  ipcMain.handle("open:take", (e) => { if (!fromApp(e)) throw new Error("denied"); const w = wanted; wanted = undefined; return w; });
  const openInApp = (w: { chatId?: string; search?: string }) => {
    wanted = w; if (!win || win.isDestroyed()) return;
    showWindow(); win.webContents.send("open:wanted");
    // Wayland lets no app raise itself and the search hands over no activation token, so a window behind others would stay there. A newly mapped one gets the focus.
    setTimeout(() => { if (win && !win.isDestroyed() && !win.isFocused()) { win.hide(); showWindow(); } }, 250);
  };
  const bus = process.platform === "linux" && /gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? "") ? sessionBusPath(process.env) : undefined;
  if (bus) serveOnBus(bus, createSearchProvider({
    snapshot: async () => { const [s, providers] = await Promise.all([hub.call("snapshot", {}), hub.call("providers", {})]); return { ...(s as SearchSnapshot), providers: providers as SearchSnapshot["providers"] }; },
    picture: async (id) => {
      const a = (await hub.call("avatar", { kind: "chat", id })) as { dataBase64?: string } | null; if (!a?.dataBase64) return undefined;
      const full = nativeImage.createFromBuffer(Buffer.from(a.dataBase64, "base64")); if (full.isEmpty()) return undefined; // a format Electron cannot read
      const { width: w, height: h } = full.getSize(), side = Math.min(w, h);
      const img = full.crop({ x: (w - side) >> 1, y: (h - side) >> 1, width: side, height: side }).resize({ width: 96, height: 96 });
      const px = img.toBitmap({ scaleFactor: 1 }); for (let i = 0; i < px.length; i += 4) { const b = px[i]!; px[i] = px[i + 2]!; px[i + 2] = b; } // BGRA -> RGBA
      return roundPicture({ width: 96, height: 96, data: px });
    },
    openChat: (chatId) => openInApp({ chatId }), openSearch: (search) => openInApp({ search }),
  })).then(() => console.log("[unimsg] GNOME search: chats can be found"), (e) => console.warn("[unimsg] GNOME search not available:", (e as Error).message));

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  createTray();
  // Hidden start is only honoured with a tray: without one the user would have no way to get the window back.
  win.once("ready-to-show", () => { if (!startHidden() || !trayIsVisible()) showWindow(); });

  if (warning) {
    console.warn("[unimsg] " + warning);
    // Waits for the window: a box parented to a window nobody sees (hidden start) is a warning nobody reads.
    if (!process.env.UNIMSG_NO_DIALOG) win.once("show", () => void dialog.showMessageBox(win!, { type: "warning", title: "UniChat: no OS keychain", message: "Your archive key is not protected by the OS keychain", detail: warning }));
  }
});
app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", () => app.quit());
