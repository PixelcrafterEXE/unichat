// The requests of Instagram's web client we use (Relay persisted queries): name -> id + the "provided variables" the query insists on.
// Recorded from a live session on 2026-12-02. Instagram changes the ids with releases of its web client; WebClient.discover() then reads the
// current ones from the scripts of instagram.com itself. Nothing here is secret or personal.
export interface Op { id: string; provided: string[] }
/** Unsend (#131): name, id, variables `{ message_id, send_data: { thread_id } }` and answer `{ direct_unsend_message: true }` as used by
 *  mautrix-meta (pkg/instameow, 2026-12); not yet seen in our own recording. The id is refreshed from instagram.com's scripts like the others. */
export const UNSEND_OP = "IGDMessageUnsendDialogOffMsysMutation" as const;
const pv = (...n: string[]) => n.map((x) => `__relay_internal__pv__${x}relayprovider`);
export const OPS = {
  PolarisDirectInboxQuery: { id: "28881837051457834", provided: pv("IGDIsProfessionalAccountGK", "IGDPinnedThreadsRenderEnabledGK", "IGDMaxUnreadMessagesCount", "IGDThreadListActionsEnabledGK") },
  IGDThreadDetailQuery: { id: "40139187875726817", provided: pv("IGDEnableOffMsysChatThemesQE", "IGDInitialMessagePageCount", "IGDHideSeenWhenReadReceiptsOffGK", "IGDSafetyNoticesWebEnabled") },
  IGDMessageListOffMsysQuery: { id: "29008944932098151", provided: pv("IGDInitialMessagePageCount") },
  IGDirectTextSendMutation: { id: "28737274835943013", provided: [] },
  IGDirectReactionSendMutation: { id: "28788023287533800", provided: [] },
  useIGDMarkThreadAsReadMutation: { id: "27399783383056109", provided: [] },
  [UNSEND_OP]: { id: "26948700068153789", provided: [] },
} satisfies Record<string, Op>;
export type OpName = keyof typeof OPS;

/** Values for provided variables: counts as the web client uses them, every switch off. */
export const providedValue = (name: string): number | boolean => (/MaxUnreadMessagesCount/.test(name) ? 5 : /PageCount/.test(name) ? 20 : /Count/.test(name) ? 10 : false);

/** Operation ids and provided variables found in one of instagram.com's scripts. */
export function scanScript(js: string, into: Map<string, Op>): void {
  const op = (n: string) => { let o = into.get(n); if (!o) into.set(n, (o = { id: "", provided: [] })); return o; };
  for (const m of js.matchAll(/__d\("(\w+)_(?:instagram|facebook)RelayOperation",\[\],\(?function\([^)]*\)\{[^{}]*?exports="(\d+)"/g)) if (m[1]! in OPS) op(m[1]!).id = m[2]!;
  for (const m of js.matchAll(/__d\("(\w+)\$Parameters"[\s\S]{0,700}?providedVariables:\{([^}]*)\}/g)) if (m[1]! in OPS) op(m[1]!).provided = [...m[2]!.matchAll(/__relay_internal__pv__\w+/g)].map((x) => x[0]);
}
