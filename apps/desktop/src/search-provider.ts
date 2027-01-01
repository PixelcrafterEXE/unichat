// Chats in the search of the GNOME overview ("start menu"): org.gnome.Shell.SearchProvider2 on the session bus. GNOME finds it through the
// .ini file the packages install (gnome/, flatpak/). It answers only while UniChat runs: AutoStart=false, so typing in the overview never starts it.
// Only chat names, where they are and their picture leave the app -- no message text. Users switch it off in GNOME Settings > Search.
import { variant, type Service, type Variant } from "./dbus.js";

export const BUS_NAME = "org.unichat.desktop.SearchProvider", OBJECT_PATH = "/org/unichat/desktop/SearchProvider";
const MAX_RESULTS = 20, FRESH_MS = 10_000, ICON_WAIT_MS = 400;

export interface SearchChat { id: string; name?: string; originalName?: string; kind?: string; provider?: string; spaceId?: string; lastMessageAt?: string; archived?: boolean; provisional?: boolean; mergedInto?: string }
export interface SearchSnapshot { chats?: SearchChat[]; spaces?: { id: string; name: string }[]; providers?: { name: string; displayName: string }[] }
/** Raw RGBA pixels. */
export interface Picture { width: number; height: number; data: Uint8Array }
export interface Entry { id: string; name: string; description: string; group: boolean; words: string; where: string; archived: boolean; at: string }

/** Upper/lower case and accents do not matter: "jose" finds "José". */
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

export function buildIndex(s: SearchSnapshot): Entry[] {
  const spaces = new Map((s.spaces ?? []).map((x) => [x.id, x.name])), providers = new Map((s.providers ?? []).map((x) => [x.name, x.displayName]));
  return (s.chats ?? []).filter((c) => c.name && !c.mergedInto && !c.provisional).map((c) => {
    const provider = c.provider === "merged" ? "" : providers.get(c.provider ?? "") ?? c.provider ?? "";
    const description = [provider, spaces.get(c.spaceId ?? ""), c.archived ? "Archived" : ""].filter(Boolean).join(" · ");
    return { id: c.id, name: c.name!, description, group: c.kind !== "dm", words: fold([c.name, c.originalName].filter(Boolean).join(" ")), where: fold(description), archived: !!c.archived, at: c.lastMessageAt ?? "" };
  });
}

/** Every term must occur, at least one of them in the chat's name; "work general" finds #general of the space Work. Names that start with a term come first, then the most recent chats. */
export function searchChats(index: Entry[], terms: string[]): string[] {
  const t = terms.map((x) => fold(x.trim())).filter(Boolean);
  if (!t.length) return [];
  const score = (e: Entry) => {
    if (!t.some((x) => e.words.includes(x)) || !t.every((x) => e.words.includes(x) || e.where.includes(x))) return 0;
    const word = (x: string) => e.words.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(x));
    return (t.some((x) => e.words.startsWith(x)) ? 4 : t.some(word) ? 3 : 2) - (e.archived ? 1.5 : 0);
  };
  return index.map((e) => ({ e, s: score(e) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.e.at.localeCompare(a.e.at)).slice(0, MAX_RESULTS).map((x) => x.e.id);
}

/** Cuts a square picture to a circle, like the pictures in the app. */
export function roundPicture(p: Picture): Picture {
  const data = Uint8Array.from(p.data), cx = p.width / 2, cy = p.height / 2, r = Math.min(cx, cy);
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const cover = Math.min(1, Math.max(0, r - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5)), i = (y * p.width + x) * 4 + 3;
    data[i] = Math.round(data[i]! * cover);
  }
  return { ...p, data };
}

export interface ProviderDeps {
  snapshot(): Promise<SearchSnapshot>;
  picture(chatId: string): Promise<Picture | undefined>;
  openChat(chatId: string): void;
  /** The app's own icon in the results was clicked: show more in the app. */
  openSearch(text: string): void;
  now?: () => number;
}

export function createSearchProvider(d: ProviderDeps): Service {
  const now = d.now ?? Date.now;
  let index: Entry[] | undefined, at = 0, loading: Promise<Entry[]> | undefined;
  const load = () => loading ??= d.snapshot().then((s) => { at = now(); return (index = buildIndex(s)); }).finally(() => { loading = undefined; });
  // A search runs on every key press and a snapshot is not cheap: answer from the last one and refresh behind it.
  const entries = async () => {
    if (!index) return load();
    if (now() - at > FRESH_MS) void load().catch(() => {});
    return index;
  };
  const find = async (terms: string[]) => [searchChats(await entries(), terms)];
  const meta = async (e: Entry): Promise<[string, Variant][]> => {
    let t: NodeJS.Timeout | undefined;
    const pic = await Promise.race([d.picture(e.id).catch(() => undefined), new Promise<undefined>((r) => { t = setTimeout(() => r(undefined), ICON_WAIT_MS); })]);
    clearTimeout(t); // a picture that has to be downloaded first is there the next time
    return [["id", variant("s", e.id)], ["name", variant("s", e.name)], ["description", variant("s", e.description)],
      pic ? ["icon-data", variant("(iiibiiay)", [pic.width, pic.height, pic.width * 4, true, 8, 4, pic.data])]
        : ["gicon", variant("s", e.group ? "system-users-symbolic" : "avatar-default-symbolic")]];
  };
  return { name: BUS_NAME, path: OBJECT_PATH, iface: "org.gnome.Shell.SearchProvider2", methods: {
    GetInitialResultSet: { in: "as", out: "as", run: find },
    GetSubsearchResultSet: { in: "asas", out: "as", run: (_before: string[], terms: string[]) => find(terms) },
    GetResultMetas: { in: "as", out: "aa{sv}", run: async (ids: string[]) => {
      const byId = new Map((await entries()).map((e) => [e.id, e]));
      return [await Promise.all(ids.slice(0, MAX_RESULTS).map((id) => byId.get(id)).filter((e) => e !== undefined).map(meta))];
    } },
    ActivateResult: { in: "sasu", out: "", run: async (id: string) => { if ((await entries()).some((e) => e.id === id)) d.openChat(id); return []; } },
    LaunchSearch: { in: "asu", out: "", run: (terms: string[]) => { d.openSearch(terms.join(" ").slice(0, 200)); return []; } },
  } };
}
