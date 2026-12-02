#!/usr/bin/env node
// Issue monitoring: reads the event logs of this computer and of a phone on USB (core diag.ts: <data>/accounts/logs/events.jsonl),
// groups what went wrong by kind, and opens a GitHub issue per new kind of problem, or comments on the open one when it keeps
// happening (at most once a day per issue; a closed one that comes back is reopened).
//
//   node scripts/monitor.mjs             summary + file / update issues
//   node scripts/monitor.mjs --dry-run   summary only, nothing posted
//   node scripts/monitor.mjs --all       look at the whole logs, not only what is new since the last run
//
// The repository is PUBLIC: issue texts are scrubbed. Never an account id, device name, phone number, e-mail address, host or
// quoted name; the network is named by its provider only. Message content is never in the logs in the first place (diag.ts).
// State (what was seen, which issue belongs to which problem): ~/.config/unimsg-monitor/state.json
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = new Set(process.argv.slice(2));
const DRY = args.has("--dry-run"), ALL = args.has("--all");
const STATE_DIR = join(homedir(), ".config", "unimsg-monitor"), STATE = join(STATE_DIR, "state.json");
const PKG = "app.unimsg.android", LABEL = "monitor";
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { since: {}, issues: {} };

// ---------------------------------------------------------------- sources
function readLocal() {
  const base = join(homedir(), ".config", "unimsg");
  const out = [];
  for (const dir of [join(base, "accounts", "logs"), join(base, "logs")]) for (const f of ["events.jsonl.1", "events.jsonl"]) { const p = join(dir, f); if (existsSync(p)) out.push(readFileSync(p, "utf8")); }
  return out.join("\n");
}
function adb(...a) { return execFileSync("adb", a, { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }); }
function readPhone() {
  let devices = [];
  try { devices = adb("devices").split("\n").slice(1).filter((l) => /\tdevice$/.test(l)).map((l) => l.split("\t")[0]).filter((d) => !d.startsWith("emulator-")); } catch { return []; }
  return devices.map((serial) => {
    let text = "";
    for (const f of ["events.jsonl.1", "events.jsonl"]) { try { text += execFileSync("adb", ["-s", serial, "shell", "run-as", PKG, "cat", `files/unimsg-data/accounts/logs/${f}`], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }) + "\n"; } catch { /* not there */ } }
    return { name: "phone", serial, text };
  });
}
const parse = (text) => text.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

// ---------------------------------------------------------------- scrubbing (public repository)
const provider = (acct) => (typeof acct === "string" && acct ? acct.replace(/-[0-9a-f]{6,}$/i, "").split(":")[0] : "");
export function scrub(s) {
  return String(s ?? "")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b[\w-]+@(s\.whatsapp\.net|g\.us|lid|broadcast)\b/g, "<jid>")
    .replace(/https?:\/\/[^\s"')]+/g, "<url>")
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|org|net|de|io|chat|im|me|app|dev|eu|ch|at)\b/gi, "<host>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\+?\d[\d ()-]{7,}\d/g, "<number>")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "<ip>")
    .replace(/\b[a-z]+-[0-9a-f]{8}\b/gi, (m) => provider(m)) // account ids -> provider
    .replace(/[“"']([^"“”']{2,60})[”"']/g, "\"<name>\"")
    .replace(/^.{1,40}? is offline, so you can't/i, "<device> is offline, so you can't") // sync: the other device's own name
    .replace(/\b(Make sure|Open) .{0,20}?(\bMSPhone\b)/g, "$1 <device>");
}
/** What makes entries "the same problem" (digits and ids folded away). */
const sigOf = (e) => [e.kind, provider(e.account), e.kind === "media-decrypt-fail" ? `${e.type} group=${!!e.group} ${e.step} rescued=${!!e.rescued}` : "", e.method ?? "", e.job ?? "", e.state ?? "", e.failure ? `${e.failure} own=${!!e.fromMe} ${e.jid ?? ""}` : "", scrub(e.error ?? e.detail ?? e.what ?? "").replace(/\d+/g, "#").slice(0, 160)].join(" | ");

// ---------------------------------------------------------------- what counts as a problem
const BENIGN = [/is offline, so you can't do that now/, /The other device is busy/, /^Not connected to .* yet\./];
function isProblem(e) {
  switch (e.kind) {
    case "account": return ["disconnected", "needs-login", "error"].includes(e.state) && !!e.detail && !/^(signed out|offline)$/i.test(e.detail);
    case "connector-error": case "job-failed": case "crash": case "renderer-gone": case "decrypt-fail": case "media-decrypt-fail": return true;
    case "call-failed": return !BENIGN.some((r) => r.test(e.error ?? ""));
    case "stall": return (e.lagMs ?? 0) >= 10_000;
    default: return false;
  }
}

// ---------------------------------------------------------------- run
const sources = [{ name: "desktop", text: readLocal() }, ...readPhone()];
const groups = new Map();
for (const src of sources) {
  const key = src.name + (src.serial ? ":" + src.serial : "");
  const since = ALL ? "" : state.since[key] ?? "";
  let newest = since;
  for (const e of parse(src.text)) {
    if (!e.t || e.t <= since) continue;
    if (e.t > newest) newest = e.t;
    if (!isProblem(e)) continue;
    const sig = sigOf(e), g = groups.get(sig) ?? { sig, kind: e.kind, count: 0, devices: new Set(), first: e.t, last: e.t, sample: e };
    g.count += 1 + (e.repeat ?? 0); g.devices.add(src.name); if (e.t < g.first) g.first = e.t; if (e.t > g.last) { g.last = e.t; g.sample = e; }
    groups.set(sig, g);
  }
  state.since[key] = newest;
}

const titleOf = (g) => {
  const e = g.sample, net = provider(e.account);
  const what = { "account": `${net} account went ${e.state}`, "connector-error": `${net}: connector error`, "call-failed": `${e.method ?? "request"} fails${net ? ` (${net})` : ""}`, "job-failed": `${e.job ?? "job"} job failed`, "crash": `backend crash (${e.what ?? "error"})`, "renderer-gone": "Android: WebView renderer lost", "stall": "backend froze for 10 s or more", "media-decrypt-fail": `${net}: ${e.group ? "group" : "direct"} ${e.type} file does not decrypt (${e.step}${e.rescued ? ", rescued" : ""})`, "decrypt-fail": `${net}: messages fail to decrypt (${e.failure}, ${e.fromMe ? "own" : "incoming"}, ${e.jid})` }[g.kind] ?? g.kind;
  const why = scrub(e.error ?? e.detail ?? "").split(" | ")[0].slice(0, 80);
  return `[monitor] ${what}${why ? `: ${why}` : ""}`;
};
const bodyOf = (g) => {
  const e = g.sample, fields = Object.entries(e).filter(([k]) => !["t", "account", "repeat"].includes(k)).map(([k, v]) => `- **${k}**: ${typeof v === "string" ? scrub(v) : JSON.stringify(v)}`).join("\n");
  return `Seen ${g.count}× on ${[...g.devices].join(" + ")}, from ${g.first} to ${g.last}${e.account ? ` (network: ${provider(e.account)})` : ""}.\n\n${fields}\n\nSignature: \`${g.sig}\`\n\n_Filed by scripts/monitor.mjs from the device event logs (core diag.ts). Texts are scrubbed; the full entries stay in the logs on the devices._`;
};

const list = [...groups.values()].sort((a, b) => b.count - a.count);
console.log(`${sources.length} source(s): ${sources.map((s) => s.name + (s.serial ? " " + s.serial : "")).join(", ")}. ${list.length} kind(s) of problem${ALL ? "" : " since the last run"}.`);
for (const g of list) console.log(`${String(g.count).padStart(6)}  ${titleOf(g)}  [${[...g.devices].join("+")}, last ${g.last}]`);

if (!DRY && list.length) {
  const gh = (...a) => execFileSync("gh", a, { encoding: "utf8" }).trim();
  try { gh("label", "create", LABEL, "--color", "c5def5", "--description", "Filed by scripts/monitor.mjs"); } catch { /* exists */ }
  const today = new Date().toISOString().slice(0, 10);
  for (const g of list) {
    const known = state.issues[g.sig];
    if (!known) {
      const url = gh("issue", "create", "--label", LABEL, "--label", "bug", "--title", titleOf(g).slice(0, 200), "--body", bodyOf(g));
      state.issues[g.sig] = { number: Number(url.split("/").pop()), commented: today }; console.log("  filed", url);
      continue;
    }
    if (known.commented === today) continue;
    const st = gh("issue", "view", String(known.number), "--json", "state", "-q", ".state");
    if (st === "CLOSED") { gh("issue", "reopen", String(known.number)); console.log("  reopened #" + known.number); }
    gh("issue", "comment", String(known.number), "--body", `Seen again: ${g.count}× on ${[...g.devices].join(" + ")} (${g.first} to ${g.last}).`);
    known.commented = today; console.log("  updated #" + known.number);
  }
}
mkdirSync(STATE_DIR, { recursive: true });
if (!DRY) writeFileSync(STATE, JSON.stringify(state, null, 1));
