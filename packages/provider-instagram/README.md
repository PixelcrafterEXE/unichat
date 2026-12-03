# @unimsg/provider-instagram

Instagram direct messages of a **personal account**, through the requests Instagram's own web page makes (Relay/GraphQL). **Unofficial**: Instagram
does not allow third-party clients, accounts can be restricted or banned, and the requests can change at any time. Use an account you can afford to lose.

## Sign-in
The user signs in on the real instagram.com page in a window of its own (`LoginPrompt` kind `web`: desktop `apps/desktop/src/weblogin.ts`, Android
`WebLoginActivity`; a browser tab can only take pasted cookies). UniChat never sees the password. It keeps the session cookies (`web.ts` COOKIES) and the
browser name in `instagram-session.json` (0600) and sends them to www.instagram.com only. Pictures come from Instagram's CDNs without the session.

## How it works
- `web.ts`: one request at a time, paced (1.5 s + jitter). Page tokens (`fb_dtsg`, `lsd`) come from `/direct/inbox/` and are renewed when refused. HTTP 429 and
  action blocks pause everything; an ended session or a checkpoint signs the account out with the reason.
- `ops.ts`: the requests used, with their ids. Instagram changes the ids with releases: when one is unknown or a variable is missing, the current ones are read from
  instagram.com's own scripts (public, fetched without the session; many MB, so at most twice a day) and kept in `instagram-ids.json`.
- No realtime channel yet: the inbox is polled about every 45 s; a chat with news is loaded in full. Own messages sent elsewhere arrive the same way.
- Read status: each chat carries everyone's "seen up to" mark (`slide_read_receipts`). My messages up to someone else's mark are "read" (with who, also in groups),
  wherever they were sent from. The marks and my messages not yet seen by everyone are kept in `instagram-sync.json`, so what was seen while UniChat was off
  still arrives. Not checked live: that the thread query carries the marks as the inbox does, that they move when someone reads, and whether a mark is the
  time of reading or of the last message seen (it is shown as the time of reading).
- `map.ts`: the JSON as recorded from a live session on 2026-12-02. Unknown kinds become a text, never an error.

## State
| | |
|---|---|
| Verified against the real service (2026-12-02, read only, a real account) | session accepted outside the browser, chat list, groups, history with older pages, pictures, shared posts with preview, reactions, members, avatars; reading the current ids from Instagram's scripts |
| Built from the recording, fake-tested only | sending text and replies, reactions, marking as read, new messages by polling, read status and receipts (who, after restarts, of messages sent elsewhere), renewing tokens, logout, the sign-in windows |
| Fake-tested only, request UNVERIFIED, switched off (`deletes: false`) | unsending own messages (`UNSEND_OP` in `ops.ts`: name and variables are a guess, the id is only taken from Instagram's own scripts, so nothing is sent until a request of that name is found there); messages unsent elsewhere shown as deleted (they are no longer listed: noticed when the chat is loaded again or has news) |
| Not there | sending files, editing, typing, realtime, message requests, starting chats, managing groups, chats beyond the newest page of the list (15) |

Tests: `pnpm --filter @unimsg/provider-instagram test` (in-process fake on 127.0.0.1, invented people). `UNIMSG_IG_BASE` (loopback only), `UNIMSG_IG_PACE_MS`, `UNIMSG_IG_POLL_MS`.
