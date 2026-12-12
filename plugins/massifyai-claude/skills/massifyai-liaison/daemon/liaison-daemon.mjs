#!/usr/bin/env node
// liaison: the one background listener of massifyai-liaison, for every route (the MassifyAI channels and, when
// set up, Slack), with no Claude session attached. It turns their events into mail and wake files.
//
// It runs the one client beside it (client.mjs) as `watch`, which serves every route over one socket, reads its
// `RELAY …` lines, and routes each one:
//
//   wake   a file `<UTC>-slack.md` at the top level of the inbox. The file-relay hub watcher
//          wakes the conductor session on any top-level *.md, so only events that need the
//          session go there.
//   quiet  one line in fyi/<UTC date>.md (the permanent log) and in fyi/pending.md (the lines
//          not yet delivered). The next wake file carries everything pending under
//          "## Since last wake", then pending.md is emptied.
//   drop   one line in the dated log only (the person's own Slack posts when own_posts is "drop").
//
// The routing rules, with every knob in liaison-daemon.config.json
// beside this file. See README.md.
//
// Paths are never defaulted: --inbox and --state are required, so a test run cannot reach the
// live inbox or the live relay state by leaving a flag out.

import { spawn, execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { liaisonHome, parseEnvelope, OWN_POST, ERROR_HOLD_SECONDS, UPGRADE_FILE, PERSONA_NAME } from "./common.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();

export const DEFAULTS = Object.freeze({
  // Plain-text names that count as naming the person (whole word, case-insensitive). Empty: no plain
  // name matches. Setup writes the person's own.
  names: [],
  // Whether a plain name wakes, or only an @mention does (false for someone
  // often named in the third person; a plain name is then a quiet line).
  plain_name_wakes: true,
  // Slack member ids whose <@ID> mention counts. Empty: MASSIFYAI_LIAISON_ME from the relay's env file.
  slack_ids: [],
  // Names in the relay header's "→" list that count as addressed to the person. Empty: none. Setup
  // writes the person's own.
  addressees: [],
  // The personas this install serves (setup --personas), each also one of the addressees. Empty: this install
  // answers for every addressee, as before. Set: an envelope counts as addressed here only when it names one of
  // these or the person's own name (names), so two installs for one person each take only their own personas'
  // mail. Person-level wakes (a mention, a dm, a followed thread, the plain name) are not filtered.
  personas: [],
  // The person's own posts, on any route: "wake", or "drop" (dated log only).
  own_posts: "wake",
  // The wake buffer: a watcher error waits this long before waking anyone, and one that recovers
  // first is only a quiet line, since blips are common on some networks. 0: wake at once. The client
  // reports each error at its first failure on every route, so this is the one timing (common.mjs).
  error_hold_seconds: ERROR_HOLD_SECONDS,
  // A distinct watcher error wakes at most once per this many minutes; repeats are quiet.
  error_repeat_minutes: 60,
  // At most this many quiet lines in one wake file; older ones are counted, not listed.
  since_last_wake_cap: 50,
  // Events arriving within this many seconds of the first share one wake file.
  batch_seconds: 10,
  // Three readings, each a flag:
  // a newly followed thread is tested on its opening message (false: it always wakes),
  test_new_threads_on_opening_message: true,
  // the name test reads only the body after a valid relay header (false: the header too),
  name_in_body_only: true,
  // and "john-ai" or "John-x" does not count as the name "John" (true: it does).
  name_matches_hyphenated: false,
  // A desktop banner for each wake file. Re-read on every event, so `liaison-daemon.sh notify
  // on|off` takes effect without a restart.
  notify: false,
  // The client the wake files tell the conductor to use for read and send: the one beside this file.
  reply_commands_client: path.join(HERE, "client.mjs"),
  // liaison: file messages addressed to a registered persona into that session's mailbox.
  // Off while liaison_root is empty. Read at start only, so enabling it needs a restart.
  liaison_root: "",
  liaison_script: "",
  // Whether the listener serves Slack when slack.env exists (setup --no-slack writes false).
  slack: true,
  // An address with this prefix and no session wakes the catch-all instead of going quiet.
  liaison_prefix: "",
  // The persona that takes whatever would wake a conductor, as urgent mail in its mailbox. Empty:
  // wake files go to the inbox folder, for a file-relay hub. Someone with one session has just this.
  liaison_catch_all: "",
  // The command wake files name for read and send. Empty: node <reply_commands_client>.
  relay_command: "",
  // The word for a MassifyAI channel's message in wake files and titles. A Slack message says "Slack".
  event_label: "MassifyAI",
  // Message scripts run for every message the daemon sees, after it has
  // decided what to do with it. Each is { "run": "<path>", "timeout_seconds": 20 },
  // normally in my-scripts/ in the liaison folder (~/.massifyai-liaison unless MASSIFYAI_LIAISON_HOME says otherwise). Never your own posts.
  on_message: [],
});

const MESSAGE_EVENTS = ["reply", "invited", "subscribed", "dm"];

const KINDS = {
  names: "strings", slack_ids: "strings", addressees: "strings", personas: "strings", own_posts: ["wake", "drop"],
  error_repeat_minutes: "number", since_last_wake_cap: "number", batch_seconds: "number",
  test_new_threads_on_opening_message: "boolean", name_in_body_only: "boolean",
  name_matches_hyphenated: "boolean", notify: "boolean", reply_commands_client: "string", slack: "boolean",
  liaison_root: "string", liaison_script: "string", liaison_prefix: "string", plain_name_wakes: "boolean", liaison_catch_all: "string", event_label: "string", relay_command: "string", error_hold_seconds: "number",
  on_message: "hooks",
};

const validHooks = (v) => Array.isArray(v) && v.every((h) => h && typeof h === "object" && !Array.isArray(h)
  && typeof h.run === "string" && h.run.trim() && Object.keys(h).every((k) => ["run", "timeout_seconds"].includes(k))
  && (h.timeout_seconds === undefined || (typeof h.timeout_seconds === "number" && h.timeout_seconds > 0)));

/** What a hook gets on stdin for one message: what was said, by whom, where, and what the daemon did
 * with it. The text itself is in a file (`text_file`), never on a command line. */
export function hookPayload(cfg, ev, text, { where, reasons, filed = [], textFile }) {
  const env = parseEnvelope(text ?? ev.snippet);
  const first = String(text ?? ev.snippet ?? "").split("\n")[0];
  return {
    channel: labelOf(cfg, ev), type: ev.type, thread: ev.thread, msg: ev.msg, from: ev.from ?? null,
    header: env ? { kind: env.kind, from: env.from, to: env.to, re: /[·|]\s*re:\s*([^·|]+)/i.exec(first)?.[1]?.trim() ?? "", blocking: /[·|]\s*blocking:\s*yes\b/i.test(first) } : null,
    route: where, reasons, filed, text_file: textFile, full_text: text != null,
  };
}

/** Whether a message goes to the hooks: messages only, and never this person's own posts, their agent's,
 * their personas', or a follow of their own (all of which the daemon drops), so a hook can't answer itself. */
export function hookable(ev, where, ownAgent) {
  return MESSAGE_EVENTS.includes(ev.type) && !ownAgent && ev.from !== OWN_POST && where !== "drop";
}

/** Run each configured hook for one message, without a shell, the payload on stdin and a timeout.
 * Never throws and never waits: a failing hook only logs, and delivery has already happened. */
export function runHooks(hooks, payload, text, log) {
  if (!hooks.length) return Promise.resolve([]);
  const dir = path.join(os.tmpdir(), "massifyai-liaison-scripts");
  let textFile;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    textFile = path.join(dir, `${String(payload.msg ?? Date.now()).replace(/[^0-9.]/g, "")}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.txt`);
    fs.writeFileSync(textFile, String(text ?? ""), { mode: 0o600 });
  } catch (e) {
    log(`hooks: could not write the text file: ${e.message}`);
    return Promise.resolve([]);
  }
  const input = JSON.stringify({ ...payload, text_file: textFile });
  const runs = hooks.map((h) => new Promise((resolve) => {
    const run = h.run.replace(/^~(?=\/)/, HOME);
    const [cmd, args] = /\.(mjs|js)$/.test(run) ? [process.execPath, [run]] : [run, []];
    const child = execFile(cmd, args, { timeout: (h.timeout_seconds ?? 20) * 1000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const what = err ? (err.killed ? "timed out" : `exit ${err.code ?? err.message}`) : "ok";
      log(`hook ${path.basename(run)} for ${payload.thread}/${payload.msg}: ${what}${stderr ? `: ${oneLine(stderr, 200)}` : ""}`);
      resolve({ run, ok: !err, stdout, stderr });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  }));
  return Promise.all(runs).then((r) => {
    fs.rmSync(textFile, { force: true });
    return r;
  });
}

/** File one Slack event into the mailbox of each registered persona in its "→" list. Returns the
 * filed mail and any reasons the conductor must wake. Additive: the event still goes through
 * route() as before, so a message that also names the person still wakes the conductor. */
export function liaisonFile(lib, root, cfg, ev, text, { ownAgent = false } = {}) {
  const out = { filed: [], wake: [] };
  if (!MESSAGE_EVENTS.includes(ev.type) || ownAgent || ev.from === OWN_POST) return out;
  const full = text ?? ev.snippet;
  const env = parseEnvelope(full);
  if (!env) return out;
  const first = String(full).split("\n")[0];
  const subject = /[·|]\s*re:\s*([^·|]+)/i.exec(first)?.[1]?.trim() ?? "";
  const blockingHeader = /[·|]\s*blocking:\s*yes\b/i.test(first);
  let note = text == null ? "\n\n(only the watcher's snippet: reading the full message failed; read the thread)" : "";
  // A newly followed thread is reported by its first message only: say how many replies came
  // before the follow, so the session can decide whether to read back, as with "Previous" in the mail header.
  if (ev.type === "subscribed" && ev.replies > 0) {
    const cmd = `${cfg.relay_command || "relay"}${whereFlags(ev)}`;
    note += `\n\n(liaison: newly followed thread. It already has ${ev.replies} ${ev.replies === 1 ? "reply" : "replies"} that didn't come as mail. Read them if you need them: ${cmd} read ${ev.thread})`;
  }
  for (const to of env.to) {
    // An addressee goes through route(), to the catch-all; but a declared persona that a session of its own holds here
    // is filed in that session's mailbox, and afterFiling takes it out of route()'s reasons.
    const heldPersona = cfg.personas.includes(to) && to !== cfg.liaison_catch_all.toLowerCase() && lib.resolve(root, to);
    if (cfg.addressees.some((a) => a.toLowerCase() === to) && !heldPersona) continue;
    if (!lib.resolve(root, to)) {
      // With a persona set, an address this install doesn't serve is another install's: never this one's catch-all.
      if (cfg.liaison_prefix && !cfg.personas.length && to.startsWith(cfg.liaison_prefix.toLowerCase())) out.wake.push(`no session for address ${to}`);
      continue;
    }
    const mentioned = new RegExp(`(^|\\s)@${escapeRe(to)}(?![\\w-])`, "i").test(env.body);
    try {
      const why = mentioned ? `mentions ${to}` : blockingHeader ? "the sender is blocked on it" : "";
      out.filed.push({ to, ...lib.fileMail(root, { to, from: String(ev.from).replace(/ \(agent\)$/, ""), subject, body: `${env.body}${note}`, blocking: blockingHeader, urgent: mentioned, why, thread: ev.thread }) });
    } catch (e) {
      out.wake.push(`could not file for ${to}: ${oneLine(e.message, 200)}`);
    }
  }
  return out;
}

/** The config file merged over DEFAULTS. Unknown keys and wrong types are refused, so a typo
 * cannot silently leave a default in force. Keys starting with "_" are comments. */
export function loadConfig(file) {
  let raw = {};
  if (file && fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const cfg = { ...DEFAULTS };
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("_")) continue;
    const kind = KINDS[k];
    if (!kind) throw new Error(`${file}: unknown key "${k}"`);
    const ok = Array.isArray(kind) ? kind.includes(v)
      : kind === "strings" ? Array.isArray(v) && v.every((s) => typeof s === "string" && s.trim())
      : kind === "number" ? typeof v === "number" && v >= 0
      : kind === "hooks" ? validHooks(v)
      : typeof v === kind;
    if (!ok) throw new Error(`${file}: "${k}" must be ${Array.isArray(kind) ? kind.map((s) => `"${s}"`).join(" or ") : kind === "strings" ? "a list of non-empty strings" : kind === "hooks" ? 'a list of { "run": "<path>", "timeout_seconds": <seconds> }' : `a ${kind}`}`);
    cfg[k] = v;
  }
  const bad = cfg.personas.filter((p) => !PERSONA_NAME.test(p) || p !== p.toLowerCase());
  if (bad.length) throw new Error(`${file}: "personas" must be lowercase names of letters, digits, ".", "_" or "-" (not ${bad.map((p) => `"${p}"`).join(", ")})`);
  const unknown = cfg.personas.filter((p) => !cfg.addressees.some((a) => a.toLowerCase() === p));
  if (unknown.length) throw new Error(`${file}: every one of "personas" must also be in "addressees" (missing ${unknown.join(", ")})`);
  cfg.reply_commands_client = cfg.reply_commands_client.replace(/^~(?=\/)/, HOME);
  return cfg;
}

/** The addressees this install answers for, lowercase: all of them while no persona is set; with a persona set,
 * only its personas and the person's own name (a name is the person, never a persona). */
export function servedAddressees(cfg) {
  const all = cfg.addressees.map((a) => a.toLowerCase());
  if (!cfg.personas?.length) return all;
  const names = cfg.names.map((n) => n.toLowerCase());
  return all.filter((a) => cfg.personas.includes(a) || names.includes(a));
}

/** The person's MassifyAI user id, as the client stored it from the server's `me` (state/massifyai/state.json, the
 * MassifyAI route's folder inside the state folder), or null before it has run. Only that key is used. */
export function stateMe(stateDir) {
  try {
    const me = JSON.parse(fs.readFileSync(path.join(stateDir, "massifyai", "state.json"), "utf8")).me;
    return typeof me === "string" && me ? me : null;
  } catch {
    return null;
  }
}

/** MASSIFYAI_LIAISON_ME, from the environment or the relay's env file. Only that one key is read. */
export function relayMe(envFile = process.env.MASSIFYAI_LIAISON_ENV || path.join(liaisonHome(), "slack.env")) {
  if (process.env.MASSIFYAI_LIAISON_ME) return process.env.MASSIFYAI_LIAISON_ME;
  try {
    for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?MASSIFYAI_LIAISON_ME\s*=\s*["']?([A-Z0-9]+)["']?\s*$/.exec(line);
      if (m) return m[1];
    }
  } catch {}
  return null;
}

// ── Parsing the watcher's lines ───────────────────────────────────────────────

/** The `from` part of a line: the MassifyAI channel client adds " account=<signed name>" and " first-here=yes". */
function who(s) {
  const m = /^(.*?)(?: account=(.*?))?(?: first-here=yes)?(?: \(@all\))?$/.exec(s);
  return m[2] ? { from: m[1], account: m[2] } : { from: m[1] };
}

/** The `k=v` fields a line carries before who sent it: thread, msg, prev (the message before it, which the
 * listener reads it after), channel (a MassifyAI channel other than the default), via (slack), by-me (the
 * person's own login sent it). Answers [fields, the rest]. */
function leadFields(rest) {
  const out = {};
  let s = rest;
  for (;;) {
    const m = /^([a-z][a-z-]*)=(\S*)(?: |$)/.exec(s);
    if (!m || ["from", "by", "opened-by"].includes(m[1])) return [out, s];
    out[m[1]] = m[2];
    s = s.slice(m[0].length);
  }
}

/** What a line's fields say about where the message is, for the event. */
const where = (f) => ({ ...(f.channel ? { channel: f.channel } : {}), ...(f.via ? { via: f.via } : {}), ...(f.prev ? { prev: f.prev } : {}), byMe: f["by-me"] === "yes" });

/** One `RELAY …` line as an event object, or null for anything else: reply, invited, subscribed, dm,
 * unsubscribed, dropped, error, recovered, watching. */
export function parseLine(line) {
  const m = /^RELAY (\w+)(?: (.*))?$/.exec(String(line).replace(/\r$/, ""));
  if (!m) return null;
  const [, type, rest = ""] = m;
  const [f, tail] = leadFields(rest);
  let r;
  switch (type) {
    case "reply":
      r = /^from=(.*?) \| ([\s\S]*)$/.exec(tail);
      return r && f.thread && f.msg ? { type, thread: f.thread, msg: f.msg, ...where(f), ...who(r[1]), snippet: r[2], line } : { type: "unknown", line };
    case "invited":
      r = /^by=(.*?) \| ([\s\S]*?)(?: — have your agent follow it to subscribe)?$/.exec(tail);
      return r && f.thread ? { type, thread: f.thread, msg: f.msg || f.thread, ...where(f), ...who(r[1]), all: /\(@all\)$/.test(r[1]), snippet: r[2], line } : { type: "unknown", line };
    case "subscribed":
      r = /^opened-by=(.*?) replies=(\d+) \| ([\s\S]*)$/.exec(tail);
      return r && f.thread ? { type, thread: f.thread, msg: f.thread, ...where(f), ...who(r[1]), replies: Number(r[2]), snippet: r[3], line } : { type: "unknown", line };
    case "dm":
      r = /^by=(.*?) people=(\d+) \| ([\s\S]*)$/.exec(tail);
      return r && f.thread ? { type, thread: f.thread, msg: f.thread, ...where(f), ...who(r[1]), people: Number(r[2]), snippet: r[3], line } : { type: "unknown", line };
    case "unsubscribed":
    case "dropped":
      return { type, thread: f.thread ?? null, ...where(f), line };
    case "error":
      return { type, message: rest, line };
    case "recovered":
    case "watching":
      return { type, line };
    default:
      return { type: "unknown", line };
  }
}

/** The flags a reply command needs for the event's message: `--via slack`, or `--channel <name>`. */
export const whereFlags = (ev) => (ev.via === "slack" ? " --via slack" : ev.channel ? ` --channel ${ev.channel}` : "");
/** The word for the event's channel in titles: Slack, or the config's (MassifyAI). */
export const labelOf = (cfg, ev) => (ev.via === "slack" ? "Slack" : cfg.event_label);

// The envelope: parseEnvelope in common.mjs, shared with the clients, and exported from here as before.
export { parseEnvelope };

const person = (cfg) => cfg.names[0] || "your person";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Why a message wakes the conductor: a list of reasons, empty for a quiet line. The tests
 * (1) the person's name or Slack mention in the text, (2) the header's "→" list
 * names one of the addressees, (3) no valid relay header. Errors are handled by the caller. */
export function wakeReasons(cfg, ids, text) {
  const reasons = [];
  const env = parseEnvelope(text);
  if (!env) reasons.push("no valid liaison header");
  else {
    const served = servedAddressees(cfg);
    const hit = env.to.filter((t) => served.includes(t));
    if (hit.length) reasons.push(`addressed to ${hit.join(", ")}`);
  }
  const scope = env && cfg.name_in_body_only ? env.body : String(text ?? "");
  // An id is a Slack member id or, on MassifyAI channels, a MassifyAI user id (lowercase letters too).
  if (ids.length && [...scope.matchAll(/<@([A-Za-z0-9_-]+)(?:\|[^>]*)?>/g)].some((m) => ids.includes(m[1]))) reasons.push(`mentions ${person(cfg)}`);
  if (cfg.names.length) {
    const alt = cfg.names.map(escapeRe).join("|");
    const re = cfg.name_matches_hyphenated ? new RegExp(`\\b(?:${alt})\\b`, "i") : new RegExp(`(?<![\\w-])(?:${alt})(?![\\w-])`, "i");
    // The relay server returns a Slack mention as @<display name>, so @name is a mention.
    if (new RegExp(`@(?:${alt})(?![\\w-])`, "i").test(scope)) {
      if (!reasons.includes(`mentions ${person(cfg)}`)) reasons.push(`mentions ${person(cfg)}`);
    } else if (cfg.plain_name_wakes && re.test(scope)) reasons.push(`names ${cfg.names.join("/")}`);
  }
  return reasons;
}

/** Holds watcher errors. One still here after holdMs wakes; recovered() clears any still held. */
export class WakeBuffer {
  constructor(onWake) {
    this.onWake = onWake;
    this.held = [];
  }
  add(entry, holdMs) {
    const item = { entry, at: Date.now() };
    item.timer = setTimeout(() => {
      this.held = this.held.filter((x) => x !== item);
      this.onWake(entry);
    }, holdMs);
    this.held.push(item);
  }
  /** The entries that recovered in time, with how long each was held. */
  recovered() {
    const out = this.held.map((x) => {
      clearTimeout(x.timer);
      return { entry: x.entry, ms: Date.now() - x.at };
    });
    this.held = [];
    return out;
  }
  /** Shutting down: anything still held wakes now, so it isn't lost. */
  drain() {
    for (const x of this.held) {
      clearTimeout(x.timer);
      this.onWake(x.entry);
    }
    this.held = [];
  }
}

/** Whether a message is signed by one of this person's registered personas. Such a post is their own
 * agent's: it never wakes the conductor, and `liaison send` has already left the copy, so it
 * goes to the dated log only. It can still be filed for another persona. The envelope's `from` is
 * written by the sender, so where the channel gives a signed account (a MassifyAI channel) that must match
 * too; without one this is a convenience and not a security check. */
export function isOwnPersona(lib, root, text, { byMe = false, via = null } = {}) {
  const env = parseEnvelope(text);
  if (!env || !lib.resolve(root, env.from)) return false;
  // A MassifyAI channel signs every post with its login: only the person's own login's post is theirs. Slack's
  // agent posts are all the app's, with no login to compare, so there the header's name decides (SKILL.md says so).
  return via === "slack" || byMe === true;
}

/** What one message's catch-all mail says about itself: its real sender, topic and blocking value.
 * The wake is the daemon's doing, not the sender's, so that goes in `why`. */
export function catchAllFields(e, title) {
  const subject = title.replace(/^#\s*/, "");
  const why = e.reasons.join("; ");
  if (e.ev.type === "error") return { from: "MassifyAI liaison", subject, why };
  const first = String(e.text ?? e.ev.snippet ?? "").split("\n")[0];
  return {
    from: String(e.ev.from).replace(/ \(agent\)$/, ""),
    subject: /[·|]\s*re:\s*([^·|]+)/i.exec(first)?.[1]?.trim() || subject,
    blocking: /[·|]\s*blocking:\s*yes\b/i.test(first),
    thread: e.ev.thread,
    why,
  };
}

/** A message filed for a persona doesn't wake the conductor just for using the person's name in passing, or for
 * being addressed to a persona whose own session has it (`filedTo`). A real mention, or any other reason, still wakes. */
export function afterFiling(where, reasons, filedCount, filedTo = []) {
  if (where !== "wake" || !filedCount) return { where, reasons };
  const kept = reasons.flatMap((r) => {
    if (r.startsWith("names ")) return [];
    if (!r.startsWith("addressed to ")) return [r];
    const left = r.slice("addressed to ".length).split(", ").filter((t) => !filedTo.includes(t));
    return left.length ? [`addressed to ${left.join(", ")}`] : [];
  });
  return kept.length ? { where, reasons: kept } : { where: "quiet", reasons: [...reasons, "filed for a persona, so no wake"] };
}

/** The route for one event: {route: "wake"|"quiet"|"drop", reasons}. `text` is the message's
 * full text when it could be read, else null. `errorSeen` maps an error message to the time
 * (ms) it last woke the conductor; it is updated here. */
export function route(cfg, ids, ev, text, { errorSeen = new Map(), now = Date.now(), ownAgent = false } = {}) {
  switch (ev.type) {
    case "dm":
      return ownAgent ? { route: "quiet", reasons: ["your own agent's post"] } : { route: "wake", reasons: ["a private thread with you"] };
    case "reply":
    case "invited":
    case "subscribed": {
      if (ownAgent) return { route: "quiet", reasons: ["your own agent's post"] };
      if (ev.from === OWN_POST) return cfg.own_posts === "wake" ? { route: "wake", reasons: [`${person(cfg)}'s own post`] } : { route: "drop", reasons: [`${person(cfg)}'s own post (own_posts: drop)`] };
      if (ev.type === "subscribed" && !cfg.test_new_threads_on_opening_message) return { route: "wake", reasons: ["newly followed thread"] };
      const reasons = wakeReasons(cfg, ids, text ?? ev.snippet);
      // The relay says "invited" only for a mention of this person, and on Slack the text has lost
      // the member id by now, so the event is the reliable signal. @all isn't a mention of them.
      const said = `mentions ${person(cfg)}`;
      if (ev.type === "invited" && !ev.all && !reasons.includes(said)) reasons.push(said);
      return { route: reasons.length ? "wake" : "quiet", reasons };
    }
    case "error": {
      // The client's own lock refusal: the supervisor retries in 60 s; not news.
      if (/another watcher is already running/.test(ev.message)) return { route: "quiet", reasons: ["another watcher holds this state folder"] };
      const last = errorSeen.get(ev.message);
      if (last !== undefined && now - last < cfg.error_repeat_minutes * 60000) return { route: "quiet", reasons: [`same error woke you ${Math.round((now - last) / 60000)} min ago`] };
      errorSeen.set(ev.message, now);
      return { route: "wake", reasons: ["watcher error"] };
    }
    default:
      return { route: "quiet", reasons: [] };
  }
}

// ── Reading a message in full ─────────────────────────────────────────────────

/** The blocks `client.mjs read` prints: [{kind, ts, who, own, text}]. The id is whatever the server issued. */
export function parseRead(out) {
  const blocks = [];
  let cur = null;
  for (const line of String(out).split("\n")) {
    const m = /^--- (root|reply) (\S+)  (.*?)(  \[your agent\])? ---$/.exec(line);
    if (m) {
      if (cur) blocks.push(cur);
      cur = { kind: m[1], ts: m[2], who: m[3], own: Boolean(m[4]), lines: [] };
    } else if (cur && !/^\((more messages than one read returns|stopped at the limit)/.test(line)) cur.lines.push(line);
  }
  if (cur) blocks.push(cur);
  return blocks.map(({ lines, ...b }) => {
    while (lines.length && lines.at(-1) === "") lines.pop();
    return { ...b, text: lines.join("\n") };
  });
}

/** The `read` arguments that bring one message back: after the message before it (`prev`, as the client named
 * it), or the thread's first message alone. Ids are passed back unchanged, never worked out. */
export function readArgsFor(ev) {
  const where = ev.via === "slack" ? ["--via", "slack"] : ev.channel ? ["--channel", ev.channel] : [];
  if (ev.msg === ev.thread) return [...where, "read", ev.thread, "--limit", "1"];
  return [...where, "read", ev.thread, ...(ev.prev ? ["--since", ev.prev] : []), "--limit", "1000"];
}

// ── Files ─────────────────────────────────────────────────────────────────────

function utcStamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** Write a file atomically: a dot-named temp file (never *.md, so the hub watcher cannot see
 * it half-written), then rename. */
function writeAtomic(file, content) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

const oneLine = (s, n = 200) => {
  const t = String(s ?? "").split(/\s+/).filter(Boolean).join(" ");
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export class Inbox {
  constructor(dir) {
    this.dir = dir;
    this.fyi = path.join(dir, "fyi");
    this.pending = path.join(this.fyi, "pending.md");
    fs.mkdirSync(this.fyi, { recursive: true });
  }

  /** A quiet (or dropped) line: always to the dated log; to pending.md unless dropped. */
  note(line, { deliver = true, at = new Date() } = {}) {
    const entry = `- ${at.toISOString().slice(11, 19)}Z ${line}\n`;
    fs.appendFileSync(path.join(this.fyi, `${at.toISOString().slice(0, 10)}.md`), entry);
    if (deliver) fs.appendFileSync(this.pending, entry);
  }

  pendingLines() {
    try {
      return fs.readFileSync(this.pending, "utf8").split("\n").filter(Boolean);
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  }

  /** The pending quiet lines as a section to append, at most `cap` of them. */
  quietBlock(cap) {
    let lines = this.pendingLines();
    if (!lines.length) return "";
    let head = "";
    if (lines.length > cap) {
      head = `- ${lines.length - cap} earlier quiet line(s) in fyi/ (the dated logs)\n`;
      lines = lines.slice(-cap);
    }
    return `\n## Since last wake\n\n${head}${lines.join("\n")}\n`;
  }

  clearQuiet() {
    writeAtomic(this.pending, "");
  }

  /** Write one wake file with the pending quiet lines appended, then empty pending.md: in
   * that order, so a crash between the two repeats lines rather than losing them. */
  wake(title, body, cap, at = new Date()) {
    const out = `${title}\n\n${body.trimEnd()}\n${this.quietBlock(cap)}`;
    let name = `${utcStamp(at)}-slack.md`;
    for (let i = 2; fs.existsSync(path.join(this.dir, name)); i++) name = `${utcStamp(at)}-slack-${i}.md`;
    writeAtomic(path.join(this.dir, name), out);
    this.clearQuiet();
    return name;
  }
}

// ── Banners ───────────────────────────────────────────────────────────────────

/** Whether banners are on: MASSIFYAI_LIAISON_DAEMON_NOTIFY (1/on/true/yes or 0/off/false/no) overrides the
 * config's `notify`. */
export function notifyOn(cfg, env = process.env) {
  const v = String(env.MASSIFYAI_LIAISON_DAEMON_NOTIFY ?? "").trim();
  if (/^(1|on|true|yes)$/i.test(v)) return true;
  if (/^(0|off|false|no)$/i.test(v)) return false;
  return cfg.notify;
}

/** One macOS banner. The text goes in as osascript arguments, never into the script. Tests set
 * MASSIFYAI_LIAISON_DAEMON_BANNER_LOG to get a line in a file instead. A failed banner is ignored. */
function banner(title, body) {
  if (process.env.MASSIFYAI_LIAISON_DAEMON_BANNER_LOG) return fs.appendFileSync(process.env.MASSIFYAI_LIAISON_DAEMON_BANNER_LOG, `${title} | ${body}\n`);
  if (process.platform !== "darwin") return;
  execFile("osascript", ["-e", "on run argv", "-e", 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"', "-e", "end run", title, body], { timeout: 10000 }, () => {});
}

// ── Health: the heartbeat and the stale check ──

export const HEARTBEAT = "liaison-daemon.heartbeat"; // in the state folder; the daemon's own
export const STALE_STATE = "liaison-daemon.stale.json"; // the stale check's memory between runs

/** "5m", "90s", "1h", or plain seconds, as milliseconds. */
export function parseDuration(s) {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(String(s).trim());
  if (!m) throw new Error(`not a duration: ${s} (use e.g. 90s, 5m, 1h)`);
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2] || "s"];
}

const ago = (ms) => (ms < 120000 ? `${Math.round(ms / 1000)}s` : ms < 7200000 ? `${Math.round(ms / 60000)}m` : `${Math.round(ms / 3600000)}h`);
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/**
 * One stale-check reading. Pure: the caller supplies the clock, the heartbeat's mtime (null
 * when there is none), whether the daemon runs, and the state from the last reading; it gets
 * back an exit code, one line to print, and the state to keep (null: delete it).
 *
 * Exit codes: 0 healthy (or just recovered), 1 ALERT (a new outage, confirmed by a re-check),
 * 2 still down and already alerted for this outage, 3 suspect (first unhealthy reading; not
 * alerted until a re-check at least `recheckMs` later still finds it unhealthy).
 *
 * The re-check guards against sleep: a Mac waking up reads an old heartbeat before the watcher
 * has reconnected. A re-check that comes much later than planned (over `windowMs` after the
 * previous reading, so the machine probably slept in between) starts over as suspect.
 */
export function evaluate({ now, heartbeatMtime, running, staleMs, recheckMs = 120000, windowMs = Math.max(600000, 3 * recheckMs), state = null }) {
  const age = heartbeatMtime == null ? null : now - heartbeatMtime;
  const healthy = running && age !== null && age <= staleMs;
  const what = !running ? "background listener not running" : age === null ? "no heartbeat yet" : `heartbeat ${ago(age)} old (limit ${ago(staleMs)})`;
  if (healthy) {
    if (state?.alertedAt) return { code: 0, line: `liaison: recovered, heartbeat ${ago(age)} old (was down since ${iso(state.firstAt)}, alerted ${iso(state.alertedAt)})`, state: null };
    return { code: 0, line: `liaison: ok, heartbeat ${ago(age)} old`, state: null };
  }
  if (state?.alertedAt) return { code: 2, line: `liaison: still down: ${what}; already alerted ${iso(state.alertedAt)}`, state: { ...state, lastAt: now } };
  if (!state?.firstAt || now - (state.lastAt ?? state.firstAt) > windowMs)
    return { code: 3, line: `liaison: suspect: ${what}; re-check in ${ago(recheckMs)} before alerting`, state: { firstAt: now, lastAt: now } };
  if (now - state.firstAt < recheckMs)
    return { code: 3, line: `liaison: suspect: ${what}; re-check in ${ago(recheckMs - (now - state.firstAt))} before alerting`, state: { ...state, lastAt: now } };
  return { code: 1, line: `liaison: ALERT: ${what}; down since ${iso(state.firstAt)}`, state: { ...state, lastAt: now, alertedAt: now } };
}

/** Whether the pid file names a live liaison-daemon supervisor (`liaison-daemon.sh _run`). */
function supervisorRunning(stateDir) {
  try {
    const pid = Number(fs.readFileSync(path.join(stateDir, "liaison-daemon.pid"), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 1) return false;
    process.kill(pid, 0);
    const cmd = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    return cmd.includes("liaison-daemon.sh _run");
  } catch {
    return false;
  }
}

/** What the listener serves and anything the server refused it with, from the state folder: one line each, for
 * `liaison health`. The server's "upgrade required" words are shown exactly as it gave them. */
export function describe(stateDir, configFile = null) {
  const lines = [];
  if (configFile) {
    try {
      const { personas } = loadConfig(configFile);
      lines.push(personas.length ? `liaison: personas: ${personas.join(", ")} (only mail addressed to these, or to you, is filed here)` : "liaison: personas: none set, so this install files everything addressed to you");
    } catch (e) {
      lines.push(`liaison: personas: the config can't be read: ${e.message}`);
    }
  }
  try {
    const s = JSON.parse(fs.readFileSync(path.join(stateDir, "serving.json"), "utf8"));
    const routes = (Array.isArray(s.routes) ? s.routes : []).map((r) => `${r.route} (${(r.channels ?? []).map((c) => `#${c}`).join(", ")})`);
    lines.push(`liaison: one listener process (pid ${s.pid}) serving ${routes.join(" and ") || "nothing yet"}`);
  } catch {}
  try {
    const words = fs.readFileSync(path.join(stateDir, UPGRADE_FILE), "utf8").trim();
    if (words) lines.push(`liaison: upgrade required: ${words}`);
  } catch {}
  return lines;
}

/** `liaison-daemon.mjs check --state DIR --stale-after DUR [--recheck-after DUR] [--running yes|no]` */
export function check(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[++i];
    if (v === undefined) throw new Error(`${k} needs a value`);
    if (k === "--state") a.state = v;
    else if (k === "--stale-after") a.stale = parseDuration(v);
    else if (k === "--recheck-after") a.recheck = parseDuration(v);
    else if (k === "--running") a.running = v === "yes";
    else if (k === "--config") a.config = v;
    else throw new Error(`unknown argument ${k}`);
  }
  if (!a.state || !a.stale) throw new Error("check needs --state and --stale-after");
  const stateFile = path.join(a.state, STALE_STATE);
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {}
  let heartbeatMtime = null;
  try {
    heartbeatMtime = fs.statSync(path.join(a.state, HEARTBEAT)).mtimeMs;
  } catch {}
  const r = evaluate({ now: Date.now(), heartbeatMtime, running: a.running ?? supervisorRunning(a.state), staleMs: a.stale, recheckMs: a.recheck ?? 120000, state });
  if (r.state) writeAtomic(stateFile, JSON.stringify(r.state) + "\n");
  else fs.rmSync(stateFile, { force: true });
  console.log(r.line);
  const more = describe(a.state, a.config ?? null);
  for (const line of more) console.log(line);
  // A refusal to serve this version is an outage the person must act on, whatever the heartbeat says.
  if (more.some((l) => l.startsWith("liaison: upgrade required:")) && (r.code === 0 || r.code === 3)) return 1;
  return r.code;
}

// ── The daemon ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      return v;
    };
    if (k === "--inbox") a.inbox = val();
    else if (k === "--state") a.state = val();
    else if (k === "--label") a.label = val();
    else if (k === "--config") a.config = val();
    else if (k === "--relay") a.relay = val();
    else if (k === "--help" || k === "-h") a.help = true;
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}

const USAGE = `usage: node liaison-daemon.mjs --inbox DIR --state DIR [--label NAME] [--config FILE] [--relay client.mjs]
  --inbox   the folder to write wake files into: pending-wakes in the liaison folder, or a hub's file-relay inbox (required)
  --state   the relay state folder for the watcher, MASSIFYAI_LIAISON_STATE (required)
  --label   the hub's label, MASSIFYAI_LIAISON_SESSION_LABEL (default: the relay's own)
  --config  routing knobs (default: liaison-daemon.config.json beside this file)
  --relay   the client to run (default: client.mjs beside this file)
Banners: the config's "notify", re-read on every event; MASSIFYAI_LIAISON_DAEMON_NOTIFY=1|0 overrides it.`;

function log(msg) {
  process.stderr.write(`${new Date().toISOString()} liaison: ${msg}\n`);
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help || !args.inbox || !args.state) {
    console.error(USAGE);
    return args.help ? 0 : 2;
  }
  const cfgFile = args.config || path.join(HERE, "liaison-daemon.config.json");
  let cfg = loadConfig(cfgFile);
  // Re-read on every event, so a change (notify on/off above all) needs no restart. A file
  // that does not parse keeps the last good config, logged once per distinct problem.
  let cfgProblem = null;
  const reloadConfig = () => {
    try {
      cfg = loadConfig(cfgFile);
      cfgProblem = null;
    } catch (e) {
      if (e.message !== cfgProblem) log(`could not re-read the config, keeping the last good one: ${e.message}`);
      cfgProblem = e.message;
    }
  };
  const relayMjs = path.resolve(args.relay || path.join(HERE, "client.mjs"));
  const ids = cfg.slack_ids.length ? cfg.slack_ids : [relayMe()].filter(Boolean);
  // On MassifyAI channels, mentions carry the MassifyAI user id: added once the watcher has stored it (below, per event).
  const addStateMe = () => {
    const me = stateMe(path.resolve(args.state));
    if (me && !ids.includes(me)) ids.push(me);
  };
  addStateMe();
  if (!ids.length) log("no member id yet (slack_ids empty, no MASSIFYAI_LIAISON_ME, no MassifyAI id stored): only plain names count as a mention until the watcher stores one");
  const inbox = new Inbox(path.resolve(args.inbox));
  const env = { ...process.env, MASSIFYAI_LIAISON_STATE: path.resolve(args.state) };
  if (args.label) env.MASSIFYAI_LIAISON_SESSION_LABEL = args.label;
  // The client's own banners stay off: an environment variable cannot change under a running
  // process, so the daemon shows banners itself, per wake file, when `notify` is on.
  env.MASSIFYAI_LIAISON_NOTIFY = "off";
  if (!cfg.slack) env.MASSIFYAI_LIAISON_NO_SLACK = "1";
  const errorSeen = new Map();
  log(`inbox ${inbox.dir}, state ${env.MASSIFYAI_LIAISON_STATE}, relay ${relayMjs}, config ${JSON.stringify(cfg)}`);

  // One message in full, read where it is (its route and channel) after the message before it, and found by its
  // id compared for equality.
  const readMsg = (ev) =>
    new Promise((resolve) => {
      execFile(process.execPath, [relayMjs, ...readArgsFor(ev)], { env, timeout: 60000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        if (err) return resolve({ error: oneLine(stderr || err.message, 300) });
        const blocks = parseRead(stdout);
        resolve({ msg: blocks.find((b) => b.ts === ev.msg) || null, root: blocks.find((b) => b.kind === "root") || null });
      });
    });

  // Batching: events are routed as they arrive; wake events are held for batch_seconds after
  // the first, then written as one file.
  let held = [], timer = null;
  const flush = () => {
    timer = null;
    let batch = held;
    held = [];
    if (!batch.length) return;
    const baseCmd = cfg.relay_command || `node ${cfg.reply_commands_client}`;
    let title, body;
    const section = (e, heading) => {
      const ev = e.ev;
      if (ev.type === "error") return `${heading ? `## Watcher error\n\n` : ""}${ev.message}\n\nWhy it woke: ${e.reasons.join("; ")}.\nCheck it with: ${baseCmd} status\n`;
      // A Slack thread, or one of a MassifyAI channel other than the default, is read and answered there.
      const evCmd = `${baseCmd}${whereFlags(ev)}`;
      const what = ev.type === "reply" ? "reply" : ev.type === "invited" ? "mention (thread not followed)" : ev.type === "dm" ? "private thread" : "newly followed thread";
      const text = e.text ?? `${ev.snippet}\n\n(only the watcher's snippet: reading the full message failed: ${e.readError})`;
      return `${heading ? `## ${labelOf(cfg, ev)} ${what} in "${e.label}" (thread ${ev.thread}), from ${ev.from}\n\n` : ""}${text}\n\nWhy it woke: ${e.reasons.join("; ")}.\nRead the thread with: ${evCmd} read ${ev.thread}\nReply (on your person's yes) with: ${evCmd} send ${ev.thread} --file <path>\n`;
    };
    const titleOf = ({ ev, label }) => (ev.type === "error" ? `# Liaison listener error`
      : `# ${labelOf(cfg, ev)} ${ev.type === "reply" ? "reply" : ev.type === "invited" ? "mention" : ev.type === "dm" ? "private thread" : "newly followed thread"} in "${label}" (thread ${ev.thread}), from ${ev.from}`);
    const announce = (list) => {
      if (!notifyOn(cfg)) return;
      const e0 = list[0];
      banner(list.length === 1 ? (e0.ev.type === "error" ? "MassifyAI: watcher error" : `MassifyAI: ${e0.ev.from}`) : `MassifyAI: ${list.length} events`,
        list.length === 1 ? (e0.ev.type === "error" ? oneLine(e0.ev.message, 120) : `${e0.label}: ${e0.reasons.join("; ")}`) : list.map((e) => e.ev.from || "error").join(", "));
    };
    // The catch-all gets one mail per message, exactly as sent. They share one wake anyway: the
    // mailbox has one urgent file, and the hook delivers everything waiting together.
    if (liaisonLib && cfg.liaison_catch_all) {
      const quiet = inbox.quietBlock(cfg.since_last_wake_cap);
      const failed = [];
      batch.forEach((e, i) => {
        try {
          const { id } = liaisonLib.fileMail(liaisonRoot, { to: cfg.liaison_catch_all, urgent: true, body: `${section(e, false).trimEnd()}\n${i === batch.length - 1 ? quiet : ""}`, ...catchAllFields(e, titleOf(e)) });
          log(`wake mail #${id}`);
        } catch (err) {
          log(`could not file for the catch-all, writing a wake file: ${err.message}`);
          failed.push(e);
        }
      });
      if (!failed.length) {
        inbox.clearQuiet();
        return announce(batch);
      }
      batch = failed;
    }
    if (batch.length === 1) {
      const e = batch[0];
      title = titleOf(e);
      body = section(e, false);
    } else {
      title = `# ${batch.length} liaison events`;
      body = batch.map((e) => section(e, true)).join("\n");
    }
    try {
      const name = inbox.wake(title, body, cfg.since_last_wake_cap);
      log(`wake ${name} (${batch.length} event(s))`);
      announce(batch);
    } catch (e) {
      log(`could not write a wake file: ${e.message}`);
    }
  };

  const expand = (p) => p.replace(/^~(?=\/)/, HOME);
  const liaisonRoot = cfg.liaison_root ? expand(cfg.liaison_root) : null;
  const liaisonLib = liaisonRoot ? await import(expand(cfg.liaison_script)) : null;
  // The time limits: forced wakes, then the fallback to the conductor.
  const sweepTimer = liaisonLib && setInterval(() => {
    try {
      const a = liaisonLib.sweep(liaisonRoot);
      if (a.woken.length || a.escalated.length) log(`liaison sweep: ${JSON.stringify(a)}`);
    } catch (e) {
      log(`liaison sweep failed: ${e.message}`);
    }
  }, Number(process.env.MASSIFYAI_LIAISON_SWEEP_MS) || 60000);

  const hold = (entry) => {
    held.push(entry);
    timer ??= setTimeout(flush, cfg.batch_seconds * 1000);
  };
  const buffer = new WakeBuffer(hold);

  let chain = Promise.resolve();
  const handle = async (line) => {
    reloadConfig();
    const ev = parseLine(line);
    if (!ev) return log(`stdout: ${line}`);
    if (ev.type === "recovered" || ev.type === "watching") {
      for (const { entry, ms } of buffer.recovered()) {
        errorSeen.delete(entry.ev.message); // A real outage with the same text must still wake.
        log(`recovered after ${Math.round(ms / 1000)} s, no wake: ${oneLine(entry.ev.message, 200)}`);
        inbox.note(`blip, recovered after ${Math.round(ms / 1000)} s: ${oneLine(entry.ev.message)}`);
      }
    }
    let text = null, readError = null, label = ev.thread ? `thread ${ev.thread}` : "", ownAgent = false;
    if (MESSAGE_EVENTS.includes(ev.type) && ev.from !== OWN_POST) {
      const r = await readMsg(ev);
      if (r.error) readError = r.error;
      else {
        if (r.msg) {
          text = r.msg.text;
          ownAgent = r.msg.own;
        } else readError = "the message was not in the read";
        if (r.root) label = oneLine(r.root.text.split("\n").find((l) => l.trim() && !/^\[(?:relay|liaison)\]/i.test(l.trim())) || r.root.text, 80) || label;
      }
    }
    addStateMe();
    let { route: where, reasons } = route(cfg, ids, ev, text, { errorSeen, ownAgent });
    let filedTo = [];
    // `send --as` just followed this thread, and the session already has its first message.
    const selfFollowed = liaisonLib && ev.type === "subscribed" && liaisonLib.consumeSelfFollow(liaisonRoot, ev.thread);
    if (selfFollowed) {
      where = "drop";
      reasons = ["followed by this person's own send"];
    } else if (liaisonLib) {
      const r = liaisonFile(liaisonLib, liaisonRoot, cfg, ev, text, { ownAgent });
      filedTo = r.filed.map((f) => f.to);
      for (const f of r.filed) log(`filed #${f.id} for ${f.to} (${f.id8})`);
      ({ where, reasons } = afterFiling(where, reasons, r.filed.length, filedTo));
      if (MESSAGE_EVENTS.includes(ev.type) && isOwnPersona(liaisonLib, liaisonRoot, text ?? ev.snippet, { byMe: ev.byMe, via: ev.via ?? null })) {
        where = "drop";
        reasons = ["posted by one of your own personas"];
      }
      if (r.wake.length) {
        where = "wake";
        reasons = [...reasons, ...r.wake];
      }
    }
    const summary = ev.type === "error" ? `error: ${oneLine(ev.message)}`
      : ev.type === "watching" || ev.type === "recovered" || ev.type === "unknown" ? oneLine(ev.line)
      : `${ev.type} thread=${ev.thread}${ev.from ? ` from ${ev.from}` : ""}${ev.snippet ? `: ${oneLine(text ?? ev.snippet)}` : ""}`;
    log(`${where} ${ev.type}${reasons.length ? ` (${reasons.join("; ")})` : ""}${ev.type === "error" ? `: ${oneLine(ev.message, 300)}` : ""}`);
    // Message scripts: after the routing is decided, never delaying or changing it.
    if (cfg.on_message.length && hookable(ev, where, ownAgent)) {
      runHooks(cfg.on_message, hookPayload(cfg, ev, text, { where, reasons, filed: filedTo }), text ?? ev.snippet, log).catch((e) => log(`hooks failed: ${e.message}`));
    }
    if (where === "wake" && ev.type === "error" && cfg.error_hold_seconds > 0) {
      buffer.add({ ev, text, readError, label, reasons }, cfg.error_hold_seconds * 1000);
    } else if (where === "wake") {
      hold({ ev, text, readError, label, reasons });
    } else inbox.note(summary, { deliver: where === "quiet" && !["watching", "recovered"].includes(ev.type) });
  };

  // The heartbeat: touched only when the client's own heartbeat (written on every frame and
  // every server ping on the live socket, a ping being answered with a pong) has advanced since
  // the last look, while our own watcher is up (it printed "watching") and not in an error it
  // has not recovered from. A hung socket, a hung watcher, a failing sign-in or a dead
  // daemon all stop it, so it goes stale. Never on a plain timer.
  const relayBeat = path.join(env.MASSIFYAI_LIAISON_STATE, "heartbeat");
  const ownBeat = path.join(env.MASSIFYAI_LIAISON_STATE, HEARTBEAT);
  let childUp = false, inError = false, lastRelayBeat = 0;
  const beatTimer = setInterval(() => {
    if (!childUp || inError) return;
    let m;
    try {
      m = fs.statSync(relayBeat).mtimeMs;
    } catch {
      return;
    }
    if (m <= lastRelayBeat) return;
    lastRelayBeat = m;
    try {
      writeAtomic(ownBeat, `${Math.floor(Date.now() / 1000)}\n`);
    } catch (e) {
      log(`could not write the heartbeat: ${e.message}`);
    }
  }, Number(process.env.MASSIFYAI_LIAISON_DAEMON_HEARTBEAT_POLL_MS) || 15000);

  // Supervise the client's watch: restart it when it exits; 60 s after a lock refusal.
  let stopping = false, child = null;
  const stop = () => {
    stopping = true;
    child?.kill("SIGTERM");
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  let backoff = 5;
  while (!stopping) {
    let lockRefused = false;
    const startedAt = Date.now();
    child = spawn(process.execPath, [relayMjs, "watch"], { env, stdio: ["ignore", "pipe", "pipe"] });
    readline.createInterface({ input: child.stderr }).on("line", (l) => log(`watcher stderr: ${l}`));
    readline.createInterface({ input: child.stdout }).on("line", (l) => {
      if (/^RELAY error another watcher is already running/.test(l)) lockRefused = true;
      if (/^RELAY watching /.test(l)) childUp = true;
      else if (/^RELAY error /.test(l)) inError = true;
      else if (/^RELAY recovered/.test(l)) inError = false;
      chain = chain.then(() => handle(l)).catch((e) => log(`handling failed: ${e?.stack || e}`));
    });
    const code = await new Promise((r) => child.on("exit", (c, sig) => r(c ?? sig)));
    childUp = false;
    inError = false;
    await chain;
    if (stopping) break;
    if (Date.now() - startedAt > 10 * 60000) backoff = 5;
    const wait = lockRefused ? 60 : backoff;
    log(`watcher exited (${code}); restarting in ${wait} s`);
    inbox.note(`liaison: watcher exited (${code}), restarting in ${wait} s`);
    if (!lockRefused) backoff = Math.min(60, backoff * 2);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  buffer.drain();
  if (timer) {
    clearTimeout(timer);
    flush();
  }
  clearInterval(beatTimer);
  if (sweepTimer) clearInterval(sweepTimer);
  log("stopped");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "describe") {
  const at = process.argv.indexOf("--state");
  const cf = process.argv.indexOf("--config");
  for (const line of at > 0 ? describe(process.argv[at + 1], cf > 0 ? process.argv[cf + 1] : null) : []) console.log(line);
  process.exit(0);
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "check") {
  try {
    process.exit(check(process.argv.slice(3)));
  } catch (e) {
    console.log(`liaison: check failed: ${e.message}`);
    process.exit(64);
  }
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => {
    log(e?.stack || String(e));
    process.exit(1);
  });
}
