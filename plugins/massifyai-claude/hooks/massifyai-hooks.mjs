#!/usr/bin/env node
// MassifyAI session observation hook for Claude Code.
//
// Installed by the setup prompt (MassifyAI → Getting started), registered
// in ~/.claude/settings.json for SessionStart, PostToolUse and Stop, and
// UserPromptSubmit for recording by default: Stop synchronously with timeout
// 15 (its notice must reach the person; it takes at most STOP_BUDGET_MS over
// its text), the others async, plus `--relay` on UserPromptSubmit,
// synchronously with timeout 5: it passes the last Stop's notice on to Claude,
// which never sees a synchronous hook's systemMessage, and the rules a skill
// sync round in the session changed, and `--guard` on UserPromptSubmit and
// PreToolUse, synchronously: the secret guard (below), which posts nothing
// (one read of the broker's setting while Security Watch was last heard off).
// Each time Claude Code fires a hook this runs once, turns the hook
// payload into the data broker's `gateway-batch-v1` events, posts them, and
// exits (UserPromptSubmit only notes the default, and sends the name of a skill
// typed as a /command). No daemon, no
// queue: a post that fails is a lost event, and this script never blocks or
// fails the coding session because of it.
//
// WHAT LEAVES THE MACHINE:
//   session_started    when a session begins, with the repo and branch
//   tool_call          the NAME of a tool Claude used (never its input)
//   skill_used         the NAME of a skill Claude ran (the Skill tool's
//                      `skill`) or the person typed as a /command (the
//                      prompt's first word), never its arguments or any other
//                      text of the prompt, so the Skill Center counts the use;
//                      in a batch of its own. Sent for
//                      every session inside the roots, recorded or not, and
//                      counted in the project this machine signed in under.
//   turn_completed     when Claude finishes answering, with the repo and branch
//   usage              the model name and token counts of each assistant
//                      message since the last Stop, read from the transcript
//   user_message       what the person typed, and
//   assistant_message  the text of Claude's replies, both read from the
//                      transcript at Stop, for the console's Session Records
//                      ONLY FOR A SESSION THE
//                      PERSON CHOSE TO RECORD (below). Likely secrets are
//                      replaced with [redacted] before anything is sent, and
//                      each is cut at 12,000 characters.
//   risk_detected      fixed action/category labels and an opaque session/project ID;
//                      never commands, paths, excerpts, or tool inputs/outputs.
//   secret_stopped     what the secret guard (`--guard`, below) stopped: its
//                      kind, BLOCK or ALERT, an HMAC fingerprint made with a
//                      salt that never leaves the machine, and where (a
//                      prompt and its line, or a file's base name and the
//                      command); never the secret or the path. The message
//                      with its secrets removed only while the org shows
//                      them (securityExcerptsVisible). Drained from the
//                      guard's spool by this hook's other runs, in a batch
//                      of its own.
//
// RECORDING IS PER SESSION: THE PERSON'S CHOICE, ELSE THE DEFAULT. A prompt
// that starts with "MassifyAI: start recording" turns it on from there: what
// follows it is sent at the end of that turn, and every turn after it.
// "MassifyAI: upload the entire session" (or "MassifyAI: start recording from
// the beginning", "MassifyAI: record the whole session" and the like) sends the
// session from its very start and keeps recording, also after a plain start.
// A prompt that starts with "MassifyAI: stop recording" turns it
// off from there; the stretches between a stop and the next start are never
// sent, not even by a whole-session prompt. The prompts themselves are not
// sent. Session Records copies them for the person.
// Once the person typed any of those in a session, that choice holds for the
// rest of it, except while the org admin records every session (the answers
// say `recordingForced`): then every session is
// recorded from its next prompt, and a stop has no effect but a notice; it is
// remembered as the person's choice for when the admin stops forcing. A session where they typed none follows the DEFAULT:
// the person's "Record all my sessions by default" switch, off
// unless they turn it on, or the org's setting where it replaces the switch
// for everyone. THE DEFAULT IN FORCE WHEN A PROMPT WAS ENTERED DECIDES, PROMPT
// BY PROMPT: on UserPromptSubmit this script asks the broker first thing
// (GET /gateway/recording-default, which stores nothing) and notes the answer
// under that prompt's own id (transcript records carry the same `promptId`).
// At Stop, each prompt read starts a segment (the prompt and what follows it
// up to the next prompt, across Stops: a turn Claude continues on its own is
// the open segment's), sent only when that prompt's own answer was on AND
// the broker's answer to that Stop's details is on. Nothing typed before such
// a prompt is ever sent by default: not a prompt entered while it was off,
// not one interrupted with Esc before it turned on, not a resumed session's
// history. A prompt this hook KNOWS went unanswered (its prompt-time read
// failed, which the prompt hook marks; or the prompt hook never ran for it,
// though it comes after the point where this hook began tracking the
// session, `floor`: a queued prompt with no id, a hook not registered) is
// decided by the first Stop that gets an answer to its details: recorded when
// that answer says the org admin records every session, else
// off for good (under the person's switch or "none", even with the switch
// on). Any other prompt with no answer (history from before this hook knew
// the session: a resumed one, a corrupt or older state file, a fork's copied
// history) is off. A prompt answered "not forced" stays off; a Stop that gets
// no answer decides such prompts off, and leaves unanswered and forced ones
// for the next Stop that does. A
// start or stop typed in a turn taken outside the folder limit (`roots`)
// still counts, though nothing of that turn is sent.
// Recorded by default, only the session's own prompts are sent, never the
// parent's history a fork starts with, and a stop in that history is not
// this session's choice. A session already open when this script arrived
// (its state file has no `chose`) is resolved once from its own transcript:
// with a start or stop of its own it stays the person's choice, recording as
// the last of them says (a whole-session prompt the older hook missed
// uploads at the next Stop); otherwise it
// follows the default from the next prompt entered, never anything before.
// Without a start or the default, a session's prompts, replies and name never
// leave the machine.
// Tool inputs and outputs, and Claude's reasoning, are never read into an
// event, except: the name of a skill Claude ran or the person typed as a
// /command (skill_used), never its arguments; and for a read the secret guard
// stopped, the file's base name and, while the org shows them, a redacted
// excerpt (secret_stopped). Skill names go for every session inside the
// roots, recorded or not, and are counted in the project this machine signed
// in under.
// The broker keeps the text only when the organization switched on keeping
// transcripts; when it says it dropped text, this script stops sending text
// for an hour. `"recordText": false` in hooks.json stops sending it at all.
// A slash command is sent as typed; `!` shell commands and their output,
// Claude Code's own notices and compaction summaries are not sent.
//
// The repo is the git remote as host/owner/name, lowercased, never with the
// credentials a remote URL can carry.
//
// CONFIGURATION lives in ~/.massifyai/hooks.json (or $MASSIFYAI_HOOKS_CONFIG):
//   { "brokerUrl": "https://<broker>", "hubUrl": "https://<hub>",
//     "credential": "axh_…", "orgId": "<org>", "installationId": "<uuid>",
//     "expiresAt": "<ISO date>", "roots": ["/Users/me/Work"] }
// `roots` LIMITS WHERE RECORDING HAPPENS: a session is reported only when its
// working directory is inside one of them (symlinks resolved, whole path
// segments — /Work/acme-private is not inside /Work/acme). Empty or absent
// means everywhere on the machine. Chosen on the Getting started page.
//
// THE CREDENTIAL IS OBTAINED ON THIS MACHINE, by this script's `login` mode:
//   node ~/.massifyai/hooks/massifyai-hooks.mjs login --hub <url> --broker <url> [--root <dir>]…
// It opens the browser to the hub's sign-in with a loopback callback (the same
// OAuth flow `claude mcp login` uses, which the hub approves without a click
// for a person signed in to the console with one organization; with several,
// the console asks which one to connect), asks the broker for a hook
// credential with the token it gets (POST /gateway/hook-credentials), writes
// hooks.json, and throws the token away. So the credential never appears on
// a web page, in a prompt, in a URL or on a command line. The setup script
// from the Getting started page runs this once at install time.
//
// `login --if-needed` IS WHAT THE SETUP SCRIPT CALLS, so a rerun of the setup
// (to repair the hooks, to change the folder limit) opens no browser tab when
// the credential here is still live: it only rewrites the roots when they
// changed, and says so. A credential that expired, was refused (the marker
// below), or belongs to another hub or broker still signs in.
//
// `login --timeout <minutes>` is how long to wait for the person in the
// browser (default 5). The setup prompt passes 15: a person creating an
// account by email has to find a message and choose a password first.
//
// IT RENEWS ITSELF. A credential lasts 30 days; once it is older than a week
// this script rotates it (POST /gateway/hook-credential/rotate, authenticated
// with the current one) and writes the new one back, so recording continues
// for as long as the machine is in use. When renewal or an upload is refused
// — revoked, or 30 idle days — the script leaves a marker. Under the plugin
// the next session start first repairs it
// silently from the stored session (repairHookCredential), and only if that
// session is dead too takes the link route, as with no sign-in; no browser of
// its own. Without the plugin (the setup script's install), the next
// session start shows the person ONE line inside Claude Code and runs the
// login above ONCE, so a browser tab opens to sign in again. If that tab is
// closed or refused, later sessions show the line naming the command to run
// by hand, and open nothing. Never during a tool call: only at SessionStart.
// Besides that line, the hook mode writes to stdout only a Stop's one-line
// Session Records notice: recording started, stopped, started or ended by the
// default, or not possible because the organization keeps no conversation
// text.
//
// UNDER THE CLAUDE CODE PLUGIN
// nothing installs hooks.json first: the plugin's hooks/hooks.json runs this
// script straight away, with the hub and broker addresses as flags:
//   node massifyai-hooks.mjs --hub <url> --broker <url>
// So a SessionStart with both addresses and NO USABLE SESSION (no hooks.json
// at all on a first run, or one from the setup script or an older plugin
// that kept no session) asks for the one sign-in, which is
// the CLIENT'S own MCP sign-in (/mcp → Authenticate in Claude Code, `codex
// mcp login` in Codex): it opens no browser of its own, starts the claim
// loop (`link-claim`, one per machine), and tells the person and Claude the
// one step (requestSignIn). The claim loop picks the client's sign-in up
// through the hub (NO SIGN-IN STORED: THE LINK, above runHeaders) and keeps
// it as `login --with-session` would. Without the flags (the settings.json install,
// where the setup script always writes hooks.json first) nothing here
// applies. The install script signs in before Claude Code starts (BEFORE THE
// FIRST SESSION, below), so a session start that finds a session asks for
// nothing.
//
// ONE SIGN-IN FOR THE PLUGIN. `login --with-session` keeps the OAuth session
// the sign-in created (the refresh token, in hooks.json next to the
// recording credential, mode 600) instead of revoking it, and the plugin's
// .mcp.json names this script's `headers` mode as the MCP server's
// headersHelper: at each connection Claude Code runs it, it mints an access
// token from that session (the hub rotates the refresh token on every use,
// so the new one is written back, under a lock since two sessions can start
// at once) and prints the Authorization header. Claude Code then uses that
// as the server's sign-in and never opens its own tab. No session, or one
// the hub refuses: with the addresses (the plugin) it prints no
// Authorization, only the machine's link header, so the client signs the
// server in itself and the hooks claim that sign-in; without them (an older
// plugin) it prints no header, and Claude Code falls back to its own /mcp
// sign-in.
//
// THE HELPER NEVER SIGNS IN. It hands over the session there is, or the
// link, and returns (THE HELPER ONLY HANDS OVER A SIGN-IN, above
// runHeaders). Opening the sign-in and waiting for it there would hold up the
// connection longer than a person signing in in a browser takes.
//
// BEFORE THE FIRST SESSION. The plugin's install script (install.sh,
// install.ps1) runs `login --with-session --if-needed` in its terminal, then
// opens Claude Code. Once the sign-in lands, that login runs Claude Code's
// skill round at once (claudeRoundAfterSignIn), so the first session starts
// with the server signed in and the skills and rules already on disk, which
// Claude Code reads as a session starts.
//
// A SIGN-IN FROM INSIDE A SESSION CAN LEAVE ONE STEP. Claude Code connects
// the server as the session starts and retries that first connection for a
// short while (about 30 s), then only on a
// reconnect or a reload of the plugins. A sign-in a session start asked for
// that lands after that leaves the server failed until the person picks
// the plugin's server in /mcp. So the session message, what
// Claude is told (also by the synchronous `--relay` at the first prompt,
// since the SessionStart hook runs in the background and can be late), and
// the sign-in's own browser page all name that one step, for when the plugin's
// tools are missing. Claude Code also remembers a server that needed a
// sign-in: for 15 minutes every new session skips it without running the
// helper, so a new conversation would stay disconnected too. The login takes the plugin's servers off that list once
// the sign-in lands (CLAUDE CODE'S NEEDS-SIGN-IN LIST, below), so a new
// conversation connects; the one that missed still needs /mcp.
// MASSIFYAI_HOOKS_DEBUG_LOG=<file> times each step of the sign-in.
//
// UNDER THE MASSIFYAI PLUGIN FOR CODEX the same file runs at Codex's own session
// start, `--codex` (the skill sync for Codex, with this sign-in: CODEX'S OWN
// SESSION START, below). Nothing else of the above runs there.
//
// Node 18+ only, no dependencies: it has to run wherever Claude Code runs.
// (The Codex plugin's command runs it only on Node 22 or later.)
import { spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign as signBytes } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, openSync, readSync, closeSync, renameSync, unlinkSync, rmdirSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, release } from "node:os";
import { join, basename, resolve, sep } from "node:path";

// Recording uses its own entrypoint; --codex belongs to skill-sync SessionStart.
const IS_CODEX = process.argv.includes("--codex-recording");
const codexAdapter = IS_CODEX ? await import("./codex-transcript.mjs") : null;
const CLIENT_NAME = IS_CODEX ? "codex" : "claude-code";

const DEBUG = process.env.MASSIFYAI_HOOKS_DEBUG === "1";
const log = (...args) => { if (DEBUG) console.error("[massifyai-hooks]", ...args); };
// Their own import line, apart from the ones above that other changes edit.
import { appendFileSync, linkSync } from "node:fs";
/** MASSIFYAI_HOOKS_DEBUG_LOG=<file> times the plugin's first-run sign-in, one
 *  line per step, appended there: for finding where a first run's seconds go
 *  (one line per process), which takes the three processes involved. The
 *  login runs detached with its output dropped and the helper's stderr is
 *  Claude Code's, so a file is the one place all of them can write. Step
 *  names and times only, never a token. */
const DEBUG_LOG = process.env.MASSIFYAI_HOOKS_DEBUG_LOG;
const MODE = ["headers", "login", "upload", "sync-skills", "link-claim", "reconnect"].includes(process.argv[2]) ? process.argv[2]
  : process.argv.includes("--codex") ? (process.argv.includes("--round") ? "codex-round" : "codex") : process.argv.includes("--relay") ? "relay"
  : process.argv.includes("--drain") ? "drain" : process.argv.includes("--guard") ? "guard" : "hook";
function trace(step) {
  log(step);
  if (!DEBUG_LOG) return;
  try {
    appendFileSync(DEBUG_LOG, `${new Date().toISOString()} ${MODE} ${process.pid} +${Date.now() - STARTED_AT}ms ${step}\n`);
  } catch { /* a debugging aid: never a reason to fail */ }
}

// The broker's own limits (GET /gateway/protocol).
const CREDENTIAL_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const ROTATE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 100;
const MAX_BYTES = 480 * 1024;
const POST_TIMEOUT_MS = 5000;
// THE STOP IS REGISTERED SYNCHRONOUSLY (timeout 15), so its one-line notice
// reaches the person (an async hook's output goes to Claude, a turn late), who
// waits for it, and Claude Code kills it at 15 s. So its text (a whole session
// can be many batches) goes only while the Stop has run less than
// STOP_BUDGET_MS, and every post of a Stop (the turn's details, its text, its
// recording_stopped) ends by STOP_DEADLINE_MS after it started: each batch's
// timeout is cut to the time left, none starts once it is up, and a Stop
// stops at the first batch the broker fails. A credential renewal is never
// cut, but counts. What is left is read again by the next Stop: the details as
// after a failed post, the text from what the broker acknowledged (`sent`).
// Worst case: renewal 5 s + git's two 1.5 s reads + the details' cut post
// (4 s) = the 12 s deadline, plus reading the turn's own records; the
// whole-session re-read and the text's events (seconds for a transcript of
// hundreds of MB) happen only before STOP_BUDGET_MS: under 13 s.
const STOP_BUDGET_MS = Number(process.env.MASSIFYAI_HOOKS_STOP_BUDGET_MS) || 8000;
const STOP_DEADLINE_MS = Number(process.env.MASSIFYAI_HOOKS_STOP_DEADLINE_MS) || 12000;
const STARTED_AT = Date.now();
// An upload the person asked for waits longer per batch than a hook may.
const UPLOAD_TIMEOUT_MS = 30000;
// How long `login` waits for the person to finish in the browser.
const LOGIN_TIMEOUT_MS = Number(process.env.MASSIFYAI_HOOKS_LOGIN_TIMEOUT_MS) || 5 * 60 * 1000;
// What the broker records as the client that registered (its regex: [a-zA-Z0-9.+-]{1,64}).
const CLIENT_VERSION = IS_CODEX ? "codex-hooks.1" : "claude-code-hooks.10";

/** `node <this script> login`, bare: what both commands below start from.
 *  Under Claude Code the home directory is shortened so the line reads the
 *  same for everyone; under Codex the script (codex.mjs) is quoted. */
const loginBase = () => IS_CODEX ? `node ${JSON.stringify(process.argv[1])} login` : `node ${process.argv[1].startsWith(homedir()) ? "~" + process.argv[1].slice(homedir().length) : process.argv[1]} login`;
/** The command the person can run by hand. Under Codex it carries the
 *  hook's addresses when the hook was given them. */
const loginCommand = () => {
  const { hubUrl, brokerUrl } = IS_CODEX ? parseHookArgs(process.argv.slice(2)) : {};
  return hubUrl ? `${loginBase()} --hub ${hubUrl} --broker ${brokerUrl}` : loginBase();
};
/** THE RECONNECT COMMAND, the person's deliberate choice after an identity
 *  switch: the hooks stay inactive until the person makes that choice.
 *  Local only: no browser, no password. Under Codex it carries the addresses, which pick Codex's hooks.json. */
const reconnectCommand = () => {
  const base = loginBase().replace(/ login$/, " reconnect");
  const { hubUrl, brokerUrl } = IS_CODEX ? parseHookArgs(process.argv.slice(2)) : {};
  return hubUrl ? `${base} --hub ${hubUrl} --broker ${brokerUrl}` : base;
};
const reauthOpeningMessage = () => `MassifyAI session recording is off — a browser tab is opening so you can sign in again. If it did not open, run: ${loginCommand()}`;
const reauthManualMessage = () => `MassifyAI session recording is off — run: ${loginCommand()} (a browser tab opens to sign in again).`;

/** THE ONE STEP LEFT once the browser tab is done. The server's first
 *  connection can come before the sign-in lands (the helper does not wait for
 *  it; in a container the sign-in took 8 s), and Claude Code stops retrying it
 *  after a short while, so a first reply can say "waiting for you to sign in"
 *  after the sign-in was done. Nothing here can tell
 *  whether the server connected, so every message names the same step, and
 *  says it is only for when the tools are missing. */
const RECONNECT_STEP = "run /mcp, choose MassifyAI, then Reconnect (not Authenticate)";
/** The plugin's MCP server, as its .mcp.json names it, in both clients. */
const MCP_SERVER_NAME = "MassifyAI";
const NEVER_READ = "Never read, print or copy ~/.massifyai/hooks.json or anything else under ~/.massifyai: those files hold credentials, and nothing in them is needed.";
/** What the person is told while the plugin has no sign-in: the
 *  client's own sign-in for the server, the one step. */
const linkSignInMessage = () => `MassifyAI needs one sign-in on this machine: run /mcp, choose ${MCP_SERVER_NAME}, then Authenticate. Session recording and your skills connect by themselves within a minute of it.`;
/** What Claude is told, at the session start and again at the first prompt
 *  (the relay). Claude Code 2.1.311 gives the model the server's
 *  `mcp__<server>__authenticate` tool, which returns the address to pass on,
 *  but under tool search only its name, and nothing says to use it. The exact
 *  name depends on the plugin's (`plugin_<plugin>_<server>`), so Claude is
 *  given its ending. */
const linkSignInContext = () =>
  `The MassifyAI plugin is installed on this machine and needs one sign-in: Claude Code's own sign-in for its ${MCP_SERVER_NAME} MCP server. That one sign-in also signs in session recording and the skill sync, which connect by themselves within a minute of it, with no second sign-in. ` +
  `If the ${MCP_SERVER_NAME} tools are missing, the server is waiting for that sign-in: call the server's authenticate tool (its name ends in ${MCP_SERVER_NAME}__authenticate; load it with ToolSearch if it is deferred) and give the person the address it returns, to open in their browser; if there is no such tool, tell them to run /mcp, choose ${MCP_SERVER_NAME} and pick Authenticate. Say it once, and do not say you are waiting for them. ` +
  "Do not run the plugin's login command or the MassifyAI setup script: either would be a second sign-in. " +
  NEVER_READ;
/** Codex has no sign-in a model can start, only `codex mcp login <name>`. */
const codexLinkMessage = () => `MassifyAI needs one sign-in on this machine: run \`codex mcp login ${MCP_SERVER_NAME}\` in a terminal, then send your next message. Session recording and your skills connect by themselves within a minute of it. Review and trust the plugin hooks in /hooks; untrusted hooks do not protect or record this session.`;
const codexLinkContext = (message) => `Tell the person this, in one or two sentences at the start of your first reply: ${message} There is no tool you can call for this sign-in. ${NEVER_READ}`;
/** THE RETRY, when the hooks need the client's connection again:
 *  this machine's key signed the hooks in before, so the client's sign-in is
 *  probably still there and its MCP tools connected; the hooks reconnect by
 *  themselves at the client's next connection (recovery, NO SIGN-IN STORED:
 *  THE LINK). What the person can do if that does not happen is one step. */
const linkRetryStep = () => IS_CODEX
  ? `start a new Codex session (if that does not help, run \`codex mcp login ${MCP_SERVER_NAME}\` in a terminal)`
  : `run /mcp, choose ${MCP_SERVER_NAME}, then Reconnect`;
/** "MCP tools connected, recording and skill sync not": at a session start
 *  or first prompt that finds the hooks signed
 *  out on a machine whose key signed them in before. */
const linkReconnectMessage = () => `MassifyAI: your ${MCP_SERVER_NAME} tools stay connected; session recording and skill sync are reconnecting by themselves. If they are not back within a minute, ${linkRetryStep()}.`;
const linkReconnectContext = () =>
  `The MassifyAI plugin's session recording and skill sync are signed out on this machine and reconnect by themselves from the ${MCP_SERVER_NAME} MCP server's own sign-in, with no second sign-in. ` +
  `Only if the person asks why recording or skills are not working, or the ${MCP_SERVER_NAME} tools are missing, tell them once: ${linkRetryStep()}. ` +
  `If they stay signed out (session recording, skill sync or the MassifyAI liaison says this machine is signed out), the repair is the plugin's reconnect, which opens no browser: ` +
  `first call the ${MCP_SERVER_NAME} server's whoami; if it answers, ask the person whether to reconnect MassifyAI and, on yes, run: ${reconnectCommand()}. ` +
  `If whoami says the server needs a sign-in, tell the person: ${linkRetryStep().replace(/Reconnect$/, "Authenticate")}, then reconnect. ` +
  "Do not run the plugin's login command or the MassifyAI setup script. " + NEVER_READ;
/** Left by the claim loop when it gives up on a machine whose key signed the
 *  hooks in before, and said at
 *  once when the person turns recording on while the hooks are signed out. */
const LINK_UNCONNECTED_PREFIX = "MassifyAI: session recording and skill sync are not connected on this machine";
const linkUnconnectedNotice = () => `${LINK_UNCONNECTED_PREFIX}, even if your ${MCP_SERVER_NAME} tools are. To retry: ${linkRetryStep()}; they connect within a minute.`;
/** CONTESTED (hub: 409 `contested`): another account presented this
 *  machine's link key, or replayed one of its signed headers, so the hub
 *  refuses that key for good. That is either the person signing in as a
 *  second account (another org) on this machine, or someone tampering with
 *  their sign-in, and the notice says so plainly: loud on purpose, since
 *  someone tampering with a sign-in is worth a noisy notice.
 *  The loop drops the key, so the next connection makes and binds a new one,
 *  and leaves this line for the person. */
const LINK_CONTESTED_PREFIX = "MassifyAI: another account presented this machine's sign-in key";
const linkContestedNotice = () => `${LINK_CONTESTED_PREFIX}. If you did not just sign in as a different account or organization on this machine, someone may be tampering with your sign-in: tell your admin. The key was refused and replaced. To connect session recording and skill sync again: ${linkRetryStep()}, signed in as the account you want; if they do not connect within a minute, run: ${loginCommand()}`;

// Every id the broker accepts: [a-zA-Z0-9_.:/-]{1,160}.
const idSafe = (value, fallback = "unknown") => {
  const cleaned = String(value ?? "").replace(/[^a-zA-Z0-9_.:/-]/g, "-").slice(0, 160);
  return cleaned.length ? cleaned : fallback;
};
const isUuid = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const digest = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The hook mode's own flags, which only the plugin passes: the addresses a
 *  first run signs in with. Anything else on the line is ignored, so an older
 *  or newer hooks.json entry cannot break a session. */
function parseHookArgs(argv) {
  const addresses = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--hub") addresses.hubUrl = argv[++i];
    else if (argv[i] === "--broker") addresses.brokerUrl = argv[++i];
    else log("ignored hook flag", argv[i]);
  }
  return addresses;
}

function readStdin() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch (err) {
    log("no hook payload on stdin", err?.message);
    return null;
  }
}

const configPath = () => process.env.MASSIFYAI_HOOKS_CONFIG || join(homedir(), ".massifyai", ...(IS_CODEX ? ["codex"] : []), "hooks.json");

// One config belongs to one environment. A sign-in must not
// replace it, and a headers helper must never return its token to another hub.
const ENVIRONMENT_MISMATCH = "MassifyAI is configured for a different environment. Nothing was changed. Use MASSIFYAI_HOOKS_CONFIG in a separate directory for the other environment, consistently for its login and hooks.";
function sameEnvironmentAddress(a, b) {
  const normalized = (value) => {
    try { return new URL(value).toString().replace(/\/$/, ""); } catch { return value; }
  };
  return typeof a === "string" && typeof b === "string" && normalized(a) === normalized(b);
}
function environmentMismatch(config, addresses) {
  return ["hubUrl", "brokerUrl"].some((key) => typeof addresses[key] === "string"
    && typeof config[key] === "string" && !sameEnvironmentAddress(addresses[key], config[key]));
}
function requireEnvironment(config, addresses) {
  if (environmentMismatch(config, addresses)) throw new Error(ENVIRONMENT_MISMATCH);
}

function readConfig() {
  const path = configPath();
  try {
    const config = JSON.parse(readFileSync(path, "utf8"));
    if (typeof config.brokerUrl !== "string" || typeof config.credential !== "string" || typeof config.orgId !== "string") {
      log("hooks.json is missing brokerUrl, credential or orgId");
      return null;
    }
    const stateDir = config.stateDir || join(path, "..", "state");
    // AFTER AN IDENTITY SWITCH the hooks stay off until `reconnect`, even with
    // a sign-in stored since (a browser `login` as another account): nothing
    // that records or syncs reads a config while the switch stands.
    if (existsSync(join(stateDir, "link-switched"))) {
      log("hooks off since an identity switch; run the reconnect command");
      return null;
    }
    return { ...config, stateDir };
  } catch (err) {
    log("cannot read", path, err?.message);
    return null;
  }
}

/** Written whole, then renamed into place: a hook killed mid-write must not
 *  leave a half-written credential file behind. */
function writeConfig(config) {
  requireEnvironment(readConfigLoose(), config);
  const path = configPath();
  const { stateDir: _state, ...persisted } = config;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(persisted, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

// Two markers in the state directory. `reauth-needed` says the credential was
// refused; `reauth-attempted` says a browser tab was already opened for this
// lapse, so the next sessions only name the command instead of opening
// another. Both go away together when a credential is accepted again.
const reauthMarker = (config) => join(config.stateDir, "reauth-needed");
const attemptMarker = (config) => join(config.stateDir, "reauth-attempted");
/** `session-login-attempted` says the plugin's sign-in request already opened
 *  a tab, so later sessions only name the command; `login-in-progress` says
 *  a login is running now (the relay reads it; an older headers helper
 *  waited on it). Both
 *  live in the state directory next to where hooks.json is or will be. */
const signInAttemptMarker = (config) => join(config.stateDir, "session-login-attempted");
const signInProgressMarker = (config) => join(config.stateDir, "login-in-progress");
/** WHAT A CODING AGENT MAY LOOK AT. The hub's instructions have the agent
 *  check whether the setup is done on this machine. So the login leaves an
 *  EMPTY file next to hooks.json, `signed-in`, and the instructions name that
 *  file and nothing else, so an agent never reads the credentials file. */
const signedInMarker = () => join(configPath(), "..", "signed-in");
function writeSignedInMarker() {
  try {
    writeFileSync(signedInMarker(), "", { mode: 0o600 });
  } catch (err) {
    log("cannot write the signed-in marker", err?.message);
  }
}
/** Installs from before the marker existed (the setup script, plugins up to
 *  0.4.0) have a credential and no marker, and would be offered the setup
 *  once per session until a login ran. So a session start with a readable
 *  hooks.json leaves the marker itself: a credential that reads is a sign-in
 *  that happened. */
function ensureSignedInMarker() {
  if (!existsSync(signedInMarker())) writeSignedInMarker();
}

/** Gone when a login has landed, and only then: a post the broker accepts
 *  says nothing about the session, which is what these markers are about. */
function clearSignInMarkers(config) {
  for (const path of [signInAttemptMarker(config), signInProgressMarker(config)]) {
    try { unlinkSync(path); } catch { /* not there: nothing to clear */ }
  }
}
/** The state directory as the helper and a first run derive it, with no
 *  hooks.json to name one. */
const defaultStateConfig = () => ({ stateDir: join(configPath(), "..", "state") });
function writeMarker(config, path) {
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(path, new Date().toISOString(), { mode: 0o600 });
  } catch (err) {
    log("cannot write marker", basename(path), err?.message);
  }
}

const markReauth = (config) => writeMarker(config, reauthMarker(config));
function clearReauth(config) {
  for (const path of [reauthMarker(config), attemptMarker(config)]) {
    try { unlinkSync(path); } catch { /* not there: nothing to clear */ }
  }
}

/** Start `login` as its own process, detached, so the hook can exit at once
 *  and Claude Code is never held up by a person taking their time in the
 *  browser. Output is dropped: the person was told what is happening through
 *  the session message, and a failure just leaves the marker standing. */
/** Set on the logins this script starts itself (spawnLogin): such a login is
 *  the sign-in in progress, so it records itself in the marker
 *  (markSignInOwner) and never waits on it. A login without it was run by a
 *  person or a setup step, and with --if-needed waits on that one instead of
 *  opening a second tab (signInOpenElsewhere). */
const OWNS_SIGN_IN_ENV = "MASSIFYAI_HOOKS_LOGIN_OWNS_SIGN_IN";

function spawnLogin(extraArgs = [], cwd = undefined) {
  try {
    spawn(process.execPath, [process.argv[1], "login", "--quiet", ...extraArgs], { detached: true, stdio: "ignore", env: { ...process.env, [OWNS_SIGN_IN_ENV]: "1" }, ...(cwd ? { cwd } : {}) }).unref();
  } catch (err) {
    log("cannot start login", err?.message);
  }
}

/** Rotate the credential when it is older than a week. Best effort: a transient
 *  failure just means the next hook tries again; a refusal (401) means the
 *  credential is dead and the person has to sign in again. */
async function maybeRotate(config) {
  const expiresAt = Date.parse(config.expiresAt ?? "");
  if (!Number.isFinite(expiresAt)) return config;
  const issuedAt = expiresAt - CREDENTIAL_LIFETIME_MS;
  if (Date.now() - issuedAt < ROTATE_AFTER_MS) return config;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
  try {
    const res = await fetch(new URL("/gateway/hook-credential/rotate", config.brokerUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${config.credential}` },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      log("rotation refused", res.status);
      if ((await errorCode(res)).includes("signed_out_account_switch")) { await stopForSwitch(config); return config; }
      markReauth(config);
      return config;
    }
    if (!res.ok) {
      log("rotation failed", res.status);
      return config;
    }
    const issued = await res.json();
    if (typeof issued.credential !== "string" || typeof issued.expiresAt !== "string") return config;
    const next = { ...config, credential: issued.credential, expiresAt: issued.expiresAt };
    writeConfig(next);
    log("credential rotated; next rotation in a week");
    return next;
  } catch (err) {
    log("rotation error", err?.message);
    return config;
  } finally {
    clearTimeout(timer);
  }
}

// Where in the transcript the last Stop left off, per session, so usage is
// reported once per assistant message; whether the session is being recorded;
// and whether the person chose (`chose`: they typed a start, whole-session or
// stop prompt in it), which is what decides whether the default applies.
// The default's own fields, for a session nobody chose for:
//   answers     the default in force as each prompt was submitted, keyed by
//               the prompt's id (UserPromptSubmit asks the broker; transcript
//               records carry the same `promptId`), with when it arrived, so
//               the order answers arrive in never matters. Pending: a Stop
//               hasn't read that prompt yet.
//               A failed read is kept as { failed: true }.
//   decided     a prompt's answer once a Stop that got an answer has read it
//               (known to have gone unanswered: "forced" when that Stop's
//               answer was, else off; otherwise with none of its own, off).
//               Final: a late answer, a retried Stop or the same prompt read
//               again never changes it. A queued prompt, with no id, is kept
//               under its position (`q@<byte offset>`). "unanswered": known to
//               have gone unanswered, read by a Stop that got no answer; the
//               next one that does decides it.
//   floor       where this hook began tracking the session (the transcript's
//               size then): a prompt after it that has no answer is known to
//               have gone unanswered; one before it never is.
//   openPrompt  the prompt whose segment was open when the last Stop finished
//               reading (null: none, or one without an id): what follows
//               without a new prompt (Claude continuing on its own) is that
//               segment's.
// The broker deduplicates on event id anyway, so a lost state file costs a
// re-send, never a double count; a lost `recording` stops recording until the
// person starts it again; a lost or corrupt one never lets the default (or
// forcing) reach back: the prompts it read have no answers, and the floor is
// set again past them.
function loadState(config, sessionId) {
  try {
    const state = JSON.parse(readFileSync(join(config.stateDir, `${sessionId}.json`), "utf8"));
    return {
      offset: Number(state.offset) || 0,
      recording: state.recording === true,
      // A state file from before recording by default has no `chose`: read
      // as chosen (the old rule, safe) until resolveLegacy has looked at the
      // session's transcript once.
      chose: typeof state.chose === "boolean" ? state.chose : true,
      ...(typeof state.chose === "boolean" ? {} : { legacy: true }),
      answers: Object.fromEntries(Object.entries(objectOr(state.answers))
        .filter(([, a]) => typeof a?.on === "boolean" && Number.isFinite(a.at))
        .map(([id, a]) => [id, { on: a.on, at: a.at, ...(a.forced === true ? { forced: true } : {}), ...(a.failed === true ? { failed: true } : {}) }])),
      decided: Object.fromEntries(Object.entries(objectOr(state.decided)).filter(([, on]) => typeof on === "boolean" || on === "forced" || on === "unanswered")),
      ...(typeof state.openPrompt === "string" ? { openPrompt: state.openPrompt } : {}),
      // Text the broker acknowledged from a Stop whose budget ran out, read
      // from `offset`: the next Stop sends what lies after it.
      // `from`/`whole`: the read it came from (a whole-session read starts at 0).
      ...(Number.isFinite(state.sent?.to) && Number.isFinite(state.sent?.from) && typeof state.sent?.whole === "boolean"
        ? { sent: { to: state.sent.to, from: state.sent.from, whole: state.sent.whole } } : {}),
      ...(state.whole === true ? { whole: true } : {}),
      // Recorded because the org admin records every session, at the last Stop.
      ...(state.forcedOn === true ? { forcedOn: true } : {}),
      ...(typeof state.title === "string" ? { title: state.title } : {}),
      // Where this hook began tracking the session: a prompt after it that the
      // prompt hook never ran for is known to have gone unanswered.
      ...(Number.isFinite(state.floor) ? { floor: state.floor } : {}),
      ...(IS_CODEX && state.codexTranscript && typeof state.codexTranscript.path === "string" &&
        Number.isSafeInteger(state.codexTranscript.end) && state.codexTranscript.end >= 0 &&
        /^[a-f0-9]{64}$/.test(state.codexTranscript.digest)
        ? { codexTranscript: state.codexTranscript } : {}),
      ...(IS_CODEX && state.codexQuarantined === true ? { codexQuarantined: true } : {}),
    };
  } catch {
    return { offset: 0, recording: false, chose: false, answers: {}, decided: {} };
  }
}
const objectOr = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
/** Written whole or not at all: a temporary file renamed over the old one, so
 *  a crash or a concurrent hook never leaves half a file to be read as none. */
function saveState(config, sessionId, state) {
  // A session not yet resolved (resolveLegacy) keeps its file without `chose`,
  // so the next hook still resolves it rather than reading "chosen" as final.
  if (state.legacy) {
    const { legacy: _legacy, chose: _chose, ...rest } = state;
    state = rest;
  }
  const path = join(config.stateDir, `${sessionId}.json`);
  // The session's name is kept across saves that don't mention it.
  // So is where this hook began tracking it.
  if (state.title === undefined || state.floor === undefined) {
    const before = loadState(config, sessionId);
    if (state.title === undefined && before.title !== undefined) state = { ...state, title: before.title };
    if (state.floor === undefined && before.floor !== undefined) state = { ...state, floor: before.floor };
  }
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    renameSync(temp, path);
  } catch (err) {
    log("cannot save state", err?.message);
    rmSync(temp, { force: true });
  }
}
/** How many pending answers and decided prompts a state file keeps. Past the
 *  cap, pending answers go by when they arrived, oldest first: one no Stop
 *  has read for an hour (its prompt never written to this transcript) goes
 *  long before the turn under way loses its own. A decided prompt evicted
 *  stays off: the save that evicts it moves `floor` past what was read
 *  (saveStopState), so it can't count as unanswered. */
const MAX_PENDING = 256;
const MAX_DECIDED = 256;
const cappedPending = (answers) => Object.fromEntries(Object.entries(answers).sort((a, b) => a[1].at - b[1].at).slice(-MAX_PENDING));
const cappedDecided = (decided) => Object.fromEntries(Object.entries(decided).slice(-MAX_DECIDED));

/** A Stop's state for a session nobody chose for: `base`, with the answers on
 *  file now (the prompt hook writes them alongside a Stop) and this Stop's
 *  `decided` laid over the decided ones; a decided prompt is no longer pending. */
function saveStopState(config, sessionId, base, decided = {}, readEnd) {
  const fresh = loadState(config, sessionId);
  const merged = { ...fresh.decided, ...decided };
  const all = cappedDecided(merged);
  const answers = Object.fromEntries(Object.entries(fresh.answers).filter(([id]) => all[id] === undefined));
  // A decision dropped by the cap must stay off: every prompt read up to
  // `readEnd` was decided, so none before it is "unanswered" any more.
  const floor = Object.keys(merged).length > MAX_DECIDED && Number.isFinite(readEnd) ? { floor: Math.max(fresh.floor ?? 0, readEnd) } : {};
  saveState(config, sessionId, { ...base, ...floor, answers, decided: all });
}

/** Where this hook begins tracking a session it hasn't before (no state file,
 *  a corrupt one, one from an older hook): the transcript's end now, so no
 *  prompt from before it counts as one the hook knows went unanswered. */
function ensureFloor(config, sessionId, state, transcriptPath) {
  if (Number.isFinite(state.floor)) return state;
  const tracked = { ...state, floor: sizeOf(transcriptPath) };
  saveState(config, sessionId, tracked);
  return tracked;
}

// THE PREFIX: "MassifyAI:", in any case.
const PREFIX = "massifyai";
const START_RECORDING = new RegExp(String.raw`^${PREFIX}:\s*start recording\b`, "i");
// The whole session, from its start: the prefix and the command right away, a
// verb for recording or uploading and then a word for all of it. Anchored so
// that a prompt merely about uploads ("/review … send the full diff",
// "MassifyAI: don't record the whole session") never starts a recording;
// checked before START_RECORDING, which "start recording from the beginning"
// also matches.
const VERB = String.raw`^${PREFIX}:\s*(?:please\s+)?(?:(?:start\s+)?record(?:ing)?|upload|send|save)`;
const IT = String.raw`(?:(?:the|this|my)\s+)?(?:session|conversation)`;
const POINT = String.raw`(?:(?:the|its|this)\s+)?(?:very\s+)?(?:session(?:'s)?\s+)?(?:beginning|start|top|first\s+(?:prompt|message|turn))`;
const DONE = String.raw`(?=\s*(?:$|[.,;:!(]|of\s+${IT}\b|to\s+the\s+session\s+store\b|and\b))`;
const WHOLE_SESSION = [
  // upload the entire session · record the whole conversation · upload all of it · upload everything
  new RegExp(String.raw`${VERB}\s+(?:(?:the|this|my)\s+)?(?:entire|whole|full|complete|all|everything)\b`, "i"),
  // start recording from the beginning · record the session from its start · from the first prompt
  new RegExp(String.raw`${VERB}(?:\s+${IT})?\s+from\s+${POINT}${DONE}`, "i"),
  // upload the session so far · record this session retroactively · start recording, including what came before
  new RegExp(String.raw`${VERB}(?:\s+${IT})?(?:\s+so\s+far|\s+retroactively|,?\s+including\b)`, "i"),
  // upload this session: an upload of "the session" is all of it
  new RegExp(String.raw`^${PREFIX}:\s*(?:please\s+)?(?:upload|send|save)\s+${IT}${DONE}`, "i"),
];
const isWholeSession = (typed) => WHOLE_SESSION.some((r) => r.test(typed));
// Looser on purpose: a near miss ("MassifyAI stop recording", other spacing) still stops.
const STOP_RECORDING = new RegExp(String.raw`^\W*${PREFIX}\W*stop\W+recording\b`, "i");
const RECORDING_NOTICE = "Session Records: recording this session from here on. Type \"MassifyAI: upload the entire session\" to include what came before, or \"MassifyAI: stop recording\" to stop.";
const WHOLE_SESSION_NOTICE = "Session Records: uploaded this session from its start, and recording from here on. Type \"MassifyAI: stop recording\" to stop.";
const STOPPED_NOTICE = "Session Records: conversation recording stopped. Activity and security events may still be sent, including redacted security excerpts when enabled.";
const TEXT_OFF_HERE_NOTICE = "Session Records: nothing recorded. This machine is set never to send conversation text (\"recordText\": false).";
const NOT_RECORDING_NOTICE = "Session Records: not recording right now. Your organization keeps no conversation text; an org admin can turn it on in the console under Settings, Data policy. Once it is on, what this session said while recording uploads at the next turn.";
const WHOLE_PENDING_NOTICE = "Session Records: this session will upload from its start at the next turn inside your recorded folders. Type \"MassifyAI: stop recording\" to cancel.";
// While the org admin records every session, no notice offers a stop.
const FORCED_STOP_WHOLE_NOTICE = "Session Records: uploaded this session from its start. Your organization admin records every session, so “MassifyAI: stop recording” has no effect here.";
const FORCED_RECORDING_NOTICE = "Session Records: recording this session. Your organization admin records every session.";
const FORCED_RECORDING_FROM_HERE_NOTICE = "Session Records: recording this session from here on. Type \"MassifyAI: upload the entire session\" to include what came before.";
const FORCED_WHOLE_SESSION_NOTICE = "Session Records: uploaded this session from its start, and recording from here on.";
const FORCED_WHOLE_PENDING_NOTICE = "Session Records: this session will upload from its start at the next turn inside your recorded folders.";
const FORCED_STOP_NOTICE = "Session Records: your organization admin records every session, so “MassifyAI: stop recording” has no effect here.";
const BY_DEFAULT_NOTICE = "Session Records: recording this session by default. Type \"MassifyAI: stop recording\" to stop.";
const NO_LONGER_BY_DEFAULT_NOTICE = "Session Records: no longer recording this session by default.";

/** A prompt the person typed while Claude was working: Claude Code keeps it as
 *  a queued_command attachment, often with no user record of its own. */
const queuedPrompt = (record) =>
  record?.type === "attachment" && record.attachment?.type === "queued_command" && typeof record.attachment.prompt === "string"
    ? record.attachment.prompt.trim()
    : "";

/** What the person typed in this record: a prompt, or a queued one. */
function typedBy(record) {
  if (!record || record.isMeta === true || record.isSidechain === true) return "";
  if (record.type === "user") return typedText(textOf(record));
  return queuedPrompt(record);
}

/** typedBy, but only for a prompt the PERSON entered: the only records that
 *  start a segment, or can be a start, stop or whole-session prompt. Claude
 *  Code marks who a message came from (`origin`): a user record from another
 *  agent (`origin.kind` "peer") or one Claude Code wrote itself is not the
 *  person's; a queued prompt is theirs when its attachment says so
 *  (`origin.kind` "human" or `humanTurn`), and a task's "finished" notice,
 *  queued the same way, is not. An older Claude Code says neither: a user
 *  record counts as before, and a queued one unless it is Claude Code's own
 *  markup ("<task-notification>…"). Everything else continues the open
 *  segment. */
function personsPrompt(record) {
  // A compaction's summary is a user record Claude Code writes itself (it
  // carries a promptId of its own but no origin): never the person's.
  if (record?.isCompactSummary === true || record?.isVisibleInTranscriptOnly === true) return "";
  const typed = typedBy(record);
  if (!typed) return "";
  if (record.type === "user") return record.origin === undefined || record.origin?.kind === "human" ? typed : "";
  const queued = record.attachment;
  if (queued?.origin?.kind === "human" || queued?.humanTurn === true) return typed;
  if (queued?.origin !== undefined || queued?.humanTurn !== undefined) return "";
  return /^<[a-z][\w-]*[\s>]/i.test(typed) ? "" : typed;
}

/** The session's name as last set in these records (its custom-title), for
 *  this session only (a fork's copy of its parent's history carries the
 *  parent's), redacted as sent; undefined when none is set here. */
function latestTitle(records, sessionId) {
  let title;
  for (const { record } of records) {
    const ours = typeof record?.sessionId !== "string" || record.sessionId.toLowerCase() === sessionId;
    if (ours && record?.type === "custom-title" && typeof record.customTitle === "string" && record.customTitle.trim()) title = record.customTitle.trim();
  }
  return title === undefined ? undefined : redact(title).slice(0, 200);
}

/** The records a recording keeps, walking the person's start, whole-session
 *  and stop prompts in order from `on`; the prompts themselves are left out.
 *  Returns the kept records, whether recording is on at the end, whether a
 *  start (`started`) or a whole-session prompt (`whole`, also a start) of THIS
 *  session appeared, whether the person chose at all (`chose`: such a start,
 *  or a stop), and the session's name as last set while recording.
 *  A start or stop counts as the person's choice (`chose`) only
 *  from this session: a fork carries its parent's history under the parent's
 *  id, and must not start recording from the parent's start. A parent's stop
 *  still ends an explicit recording: when in doubt, stop.
 *  `byDefault` ({ answerOf, ackOn, openOn }): set for a session nobody chose
 *  for. Until the person chooses, each prompt they typed starts a segment that
 *  runs to the next prompt, kept only when that prompt's answer
 *  (`answerOf(promptId)`) was on and the Stop's answer (`ackOn`) is on. What
 *  comes before the first prompt read belongs to the segment the last Stop
 *  left open (`openOn`: its answer); nothing, when there is none. Only this
 *  session's prompts have answers. A prompt without an id (a queued one)
 *  keeps nothing. `decided` gives each prompt read its answer; `open`, the
 *  prompt whose segment is open at the end (null: one without an id;
 *  undefined: no prompt read); `defaultKept`, whether any segment was kept.
 *  Each kept record says why (`recordedBy`): "default", or "choice" (the
 *  person's start). `lastWholeOrStop`: which of this session's whole-session
 *  and stop prompts came last ("whole", "stop"), if any; `lastStart`, whether
 *  its last start was a whole-session one ("whole") or a plain one ("start").
 *  `stops`: this session's own stop prompts read while it was being recorded
 *  (by default or by a start). */
export function recordedRecords(records, on, sessionId, byDefault) {
  const kept = [];
  let started = false;
  let whole = false;
  let chose = false;
  let defaultKept = false;
  const decided = {};
  let open;
  let lastWholeOrStop;
  let lastStart;
  const stops = [];
  // Stops refused because the org admin records every session (the answer
  // "forced", confirmed by the Stop's own answer): remembered as the person's
  // choice, but recording goes on.
  const refusedStops = [];
  // The person's own choice, apart from whether forcing records the segment.
  const chosenBefore = byDefault?.chosen === true;
  let choiceOn = chosenBefore ? on : false;
  let forcedNow = false;
  if (byDefault) {
    forcedNow = byDefault.ackForced === true && byDefault.openForced === true;
    on = forcedNow || (chosenBefore ? choiceOn : byDefault.ackOn && byDefault.openOn);
  }
  /** A prompt's answer, once, for this walk: false, true (on by default) or "forced". */
  // A prompt this hook KNOWS went unanswered ("unanswered" from answerOf: its
  // prompt-time read failed, or the prompt hook never ran for it though it
  // came after this hook began tracking the session) is decided by the first
  // Stop that gets an answer: recorded when that answer says the org admin
  // records every session, else off.
  // Any other prompt with no answer (history from before this hook knew the
  // session, a fork's copied history) is off, and a prompt answered "not
  // forced" stays as answered: nothing is back-filled. A queued prompt has no
  // id: its decision is kept under its position in the transcript.
  const answerFor = (promptId, r) => {
    const key = promptId ?? `q@${r.byteOffset}`;
    let answer = decided[key] ?? byDefault.answerOf(key, r.byteOffset);
    if (answer === "unanswered") answer = byDefault.ackForced === true ? "forced" : false;
    decided[key] = answer;
    return answer;
  };
  for (const r of records) {
    const typed = personsPrompt(r.record);
    const ours = typeof r.record?.sessionId !== "string" || r.record.sessionId.toLowerCase() === sessionId;
    const promptId = typeof r.record?.promptId === "string" ? r.record.promptId : null;
    if (STOP_RECORDING.test(typed)) {
      // While the org admin records every session (the Stop's own answer
      // says so), the person's own stop doesn't take effect: no "recording
      // stopped", no canceled whole-session upload. It is remembered as their
      // choice, for when the admin stops forcing. Whether what follows it is
      // recorded is still its own prompt-time answer's (never back-filled):
      // forced, it is (and, known to have gone unanswered, when this Stop's
      // answer is forced); otherwise it follows that remembered choice: off.
      if (ours && byDefault?.ackForced === true) {
        refusedStops.push(r);
        chose = true;
        choiceOn = false;
        forcedNow = answerFor(promptId, r) === "forced";
        open = promptId;
        on = forcedNow;
        continue;
      }
      // Any stop ends a recording: when in doubt, stop. Only this session's
      // own is the person's choice; a parent's, in the history a fork starts
      // with, leaves the fork's own prompts to the default.
      // The person's own stop of a recording under way is worth saying.
      if (ours && on) stops.push(r);
      on = false;
      choiceOn = false;
      forcedNow = false;
      if (ours) {
        chose = true;
        lastWholeOrStop = "stop";
        // The stop opens its own segment, off: what Claude says after it, with
        // no new prompt, is never recorded by an earlier prompt's forcing.
        if (byDefault) {
          // Asked like any prompt (so a Stop that gets no answer classifies it
          // as it does the rest), then decided off: a stop that applies.
          answerFor(promptId, r);
          decided[promptId ?? `q@${r.byteOffset}`] = false;
          open = promptId;
        }
      }
    } else if (isWholeSession(typed) || START_RECORDING.test(typed)) {
      if (ours) {
        on = true;
        choiceOn = true;
        started = true;
        chose = true;
        lastStart = isWholeSession(typed) ? "whole" : "start";
        if (isWholeSession(typed)) {
          whole = true;
          lastWholeOrStop = "whole";
        }
      }
    } else {
      if (byDefault) {
        // A prompt starts a segment, decided by its own answer. Only this
        // session's prompts have answers in its state, so a fork's copy of its
        // parent's history keeps nothing. Forced by the org admin, it is
        // recorded whatever the person chose; otherwise their choice, once
        // they made one, else the default.
        if (typed) {
          const answer = answerFor(promptId, r);
          open = promptId;
          forcedNow = byDefault.ackForced === true && answer === "forced";
          on = forcedNow || (chosenBefore || chose ? choiceOn : byDefault.ackOn && answer !== false);
        }
        if (!on) continue;
        const byChoice = (chosenBefore || chose) && choiceOn;
        if (!byChoice) defaultKept = true;
        kept.push({ ...r, recordedBy: byChoice ? "choice" : "default" });
      } else if (on) kept.push({ ...r, recordedBy: "choice" });
      else continue;
    }
  }
  return { kept, on, choiceOn, forcedEnd: on && forcedNow, started, whole, chose, decided, open, defaultKept, lastWholeOrStop, lastStart, stops, refusedStops };
}

/** What a Stop records of the records it read. A session where the person
 *  chose (a start, whole-session or stop prompt, now or in an earlier turn)
 *  follows that choice, as before recording by default existed. Any other
 *  session is recorded by default prompt by prompt: a prompt's segment, up to
 *  the next prompt and across Stops, goes only when the default was on as that
 *  prompt was submitted (its answer, from UserPromptSubmit) AND is on in the
 *  broker's answer to each Stop's details (`recordByDefault`; absent, as from
 *  an older broker, means off). Nothing typed before such a prompt is sent by default.
 *  A start or stop of this session among the records makes it chosen from
 *  that prompt on. While the org admin records every session (a prompt's
 *  answer "forced", and `recordingForced` in the Stop's answer), its segment
 *  is recorded whatever the person chose, and their stop doesn't take effect
 *  (`refusedStops`): it is remembered as their choice (`choiceOn`) for when
 *  forcing ends. `defaultOn`: some segment was sent by default; `byDefault`:
 *  no choice was made, so the default decided. A whole-session prompt is the
 *  caller's to widen to the whole transcript. */
/** A prompt's answer as the session's state knows it: its decision, else its
 *  prompt-time answer ("forced", true, false), else "unanswered" when this
 *  hook knows it went unanswered (the read failed, or it comes after the
 *  point where this hook began tracking the session, `floor`), else false. */
export function promptAnswer(state, key, byteOffset) {
  if (state.decided?.[key] !== undefined) return state.decided[key];
  const a = state.answers?.[key];
  if (a?.failed === true) return "unanswered";
  if (a !== undefined) return a.forced ? "forced" : a.on === true;
  return Number.isFinite(state.floor) && byteOffset >= state.floor ? "unanswered" : false;
}

export function stopWalk(records, state, ack, sessionId) {
  const answerOf = (key, byteOffset) => promptAnswer(state, key, byteOffset);
  const opened = typeof state.openPrompt === "string" ? state.decided?.[state.openPrompt] : undefined;
  const walk = recordedRecords(records, state.chose ? state.recording : false, sessionId, {
    answerOf, chosen: state.chose, ackOn: ack?.recordByDefault === true, ackForced: ack?.recordingForced === true,
    openOn: opened === true || opened === "forced", openForced: opened === "forced" });
  return { ...walk, defaultOn: walk.defaultKept, byDefault: !state.chose && !walk.chose, forced: ack?.recordingForced === true };
}

const sizeOf = (path) => {
  try { return statSync(path).size; } catch { return 0; }
};

/** Read the transcript from `offset` to its end; returns records with their byte offsets. */
let codexStopSnapshot = null;
function readTranscriptFrom(path, offset) {
  if (IS_CODEX) return codexStopSnapshot
    ? { records: codexStopSnapshot.records.filter((r) => r.byteOffset >= offset), end: codexStopSnapshot.end }
    : codexAdapter.readCodexTranscript(path, offset);
  if (!path || !existsSync(path)) return { records: [], end: offset };
  const size = statSync(path).size;
  if (size <= offset) return { records: [], end: offset };
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(size - offset);
    readSync(fd, buffer, 0, buffer.length, offset);
    const text = buffer.toString("utf8");
    const records = [];
    let cursor = offset;
    for (const line of text.split("\n")) {
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      if (line.trim()) {
        try {
          records.push({ record: JSON.parse(line), byteOffset: cursor });
        } catch {
          // A half-written last line: leave it for the next Stop.
          if (cursor + lineBytes > size) return { records, end: cursor };
        }
      }
      cursor += lineBytes;
    }
    return { records, end: size };
  } finally {
    closeSync(fd);
  }
}

/** The broker's answer, now, to whether this machine's person has their
 *  sessions recorded by default. Stores nothing there. null: no answer (the
 *  broker down, an older one without the route, a refusal). */
async function defaultNow(config) {
  try {
    const res = await fetch(new URL("/gateway/recording-default", config.brokerUrl), {
      headers: { authorization: `Bearer ${config.credential}` },
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    // No answer (an older broker without the route, a refusal) is not "off":
    // the prompt is then decided at its Stop.
    if (!res.ok) return null;
    const answer = await res.json();
    if (typeof answer?.recordByDefault !== "boolean") return null;
    return { on: answer.recordByDefault === true, forced: answer?.recordingForced === true };
  } catch (err) {
    log("default not read", err?.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Conversation text, for the Sessions page.
// ---------------------------------------------------------------------------
const MAX_CONTENT = 12000;
// How long to stop sending text after the broker said it dropped some.
const TEXT_OFF_MS = 60 * 60 * 1000;

// Likely secrets, replaced before anything is sent. THE SAME LIST as the
// broker's own second pass, so a secret this side misses is still caught
// there.
// No pattern may cost n² on a long run (100 KB of `sk-` took 5.6 s with
// one that did). Where a key can start again and again inside one run (`sk-`,
// `eyJ`), a `keep` alternative passes over a run where it failed in one step:
// a later start in the same run cannot succeed where the first one failed,
// so this matches exactly what the plain pattern did. An assignment's name is
// checked for the keyword by a lookahead, then taken whole. A slash is no
// boundary: a token in a URL (`https://ghp_…@…`) counts.
const SECRET_PATTERNS = [
  /sk-ant-(?:api|admin|oat)\d\d-[A-Za-z0-9_-]{80,}/g,
  /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}|(?<keep>sk-[A-Za-z0-9_-]*)/g,
  /sk-proj-[A-Za-z0-9_-]{40,}/g,
  /(?<![A-Za-z0-9+])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g,
  /glpat-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9+])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9+])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
  /xox[abposr]-[0-9A-Za-z-]{10,}/g,
  /(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{20,}/g,
  /(?<![A-Za-z0-9+])hf_[A-Za-z0-9]{30,}/g,
  /(?<![0-9/])[12]\/\d{10,}(?:\/\d{10,})?:[0-9a-f]{32}(?![0-9a-f])/g,
  /(?<![A-Za-z0-9+])npm_[A-Za-z0-9]{36}/g,
  /axh_[A-Za-z0-9_-]{20,}/g,
  /axk_[A-Za-z0-9_-]{20,}/g,
  // A one-time Session Records download link's token, keeping the path.
  /(\/session-downloads\/)[A-Za-z0-9_-]{43}()/g,
  // A JWT (the hub's own tokens among them): three base64url parts.
  /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}|(?<keep>eyJ[A-Za-z0-9_-]*)/g,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  // A connection string's password, keeping the scheme, user and host.
  /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:/@'"\\]+:)[^\s@/'"\\]{6,}(@)/g,
  // `Authorization: Bearer …` and `Basic …`, keeping the header.
  /((?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{12,}()/gi,
  // A secret-looking name assigned a value, quoted or not: `DB_PASSWORD=…`,
  // `api_key: "…"`, `export AWS_SECRET_ACCESS_KEY=…`. Keeps the name.
  /((?:^|[\s"'{,;(])(?=[A-Za-z0-9_.-]*?(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|token|credential))[A-Za-z0-9_.-]+["']?\s*[:=]\s*["']?)[^\s"'$<>{},;]{8,}()/gim,
  // An AWS secret key after its name, whatever comes before the name (a URL's
  // query, `env:`, `[`): the guard blocks it that way, so it is redacted that way.
  /(aws_secret_access_key["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])()/gi,
  // mysql's `-p<password>` (no space), after a mysql command on the same line.
  /((?:^|[\s;&|(])(?:mysql|mysqldump|mysqladmin|mariadb)(?![\w-])[^\n;&|]{0,200}?\s-p["']?)[^\s'"]+()/gm,
  // `-u user:pass` / `--user user:pass` (curl), when the password has a letter (not `-u 1000:1000`).
  /((?:^|\s)(?:-u|--user)(?:\s+|=)["']?[^\s:'"]+:)(?=[^\s'"@]*[A-Za-z])[^\s'"@]{4,}()/gm,
  // A PASS/SECRET/TOKEN name assigned a value holding `$ < > { }`, which the
  // assignment pattern above stops at (`DB_PASSWORD='pa$$word123'`); not a
  // value that starts with `$` (a variable: `PASSWORD=$PASSWORD`).
  /((?:^|[\s"'{,;(])(?=[A-Za-z0-9_.-]*?(?:pass|secret|token))[A-Za-z0-9_.-]+["']?\s*[:=]\s*["']?)(?!\$)(?=[^\s'"]*[$<>{}])[^\s'"]{8,}()/gim,
];

/** The text with likely secrets replaced. Patterns with a kept prefix and
 *  suffix (a connection string's user, a `password = "…"` key) keep them. */
export function redact(text) {
  let out = String(text);
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...m) => {
      // A `keep` match is text the pattern only passes over (above): left as it is.
      const named = m.at(-1);
      if (typeof named === "object" && named !== null) {
        if ((named).keep !== undefined) return m[0];
        m.pop();
      }
      const groups = m.slice(1, -2);
      return groups.length >= 2 && typeof groups[0] === "string" ? `${groups[0]}[redacted]${typeof groups[1] === "string" ? groups[1] : ""}` : "[redacted]";
    });
  }
  return out;
}

// MORE, FOR A SECRET-GUARD EXCERPT ONLY: a stop's
// message is read by people outside the session, so it is held to more than
// session text, which keeps these rules out of redact() (they would rewrite
// git hashes and URLs in recorded sessions). Run after redact(), in order.
// The broker applies the same list.
const EXCERPT_PATTERNS = [
  // The AWS CLI's form, a space and no `=`: `aws configure set aws_secret_access_key <key>`.
  [/(aws_secret_access_key["']?\s+["']?)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi, "$1[AWS secret key]"],
  // A Slack incoming-webhook URL.
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, "[Slack webhook]"],
  // A password in any URL's userinfo, not only a database's. Bounded, so a
  // long run like `sk-sk-…` costs no n² looking for `://`.
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@'"\\]{1,200}:)[^\s@/'"\\]{1,200}(@)/gi, "$1[redacted]$2"],
  // A bearer token, without its header.
  [/(\bbearer\s+)\S{12,}/gi, "$1[redacted]"],
  // Any standalone run of 40 base64 characters: an AWS secret key with no name (a git hash too).
  [/(?<![A-Za-z0-9/+=])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g, "[redacted]"],
];
/** redact(), then the excerpt-only rules above. */
function redactExcerpt(text) {
  let out = redact(text);
  for (const [pattern, replacement] of EXCERPT_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

const textOffMarker = (config) => join(config.stateDir, "text-off");
function textWanted(config) {
  if (config.recordText === false) return false;
  try {
    return Date.now() - statSync(textOffMarker(config)).mtimeMs > TEXT_OFF_MS;
  } catch {
    return true;
  }
}

/** A transcript record's own text, or "" when it carries none (a tool result,
 *  a tool call, Claude Code's own bookkeeping). */
function textOf(record) {
  const message = record?.message;
  if (!message || typeof message !== "object") return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n\n");
}

/** What the person typed, from a user record's text; "" for what Claude Code
 *  wrote itself. A slash command is kept as the person typed it ("/review
 *  the auth change"); its output, `!` shell commands and their output, task
 *  notifications, interruptions and anything else in Claude Code's own markup
 *  are not something the person wrote. */
export function typedText(text) {
  const raw = String(text ?? "").trim();
  if (!raw || raw.startsWith("[Request interrupted")) return "";
  if (!raw.startsWith("<")) return raw;
  const name = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(raw)?.[1];
  if (!name) return "";
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1]?.trim() ?? "";
  return args ? `${name} ${args}` : name;
}

/** What the person typed (prompts, and those queued while Claude worked) and
 *  what Claude answered, in a recorded stretch. Each is marked
 *  `session_recorded`: the broker keeps text, and lists a session, only from
 *  events so marked, which only a recording sends. */
function hasGuardSecret(text) {
  return GUARD_PATTERNS.some(({ pattern }) => {
    for (const match of String(text).matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      if (match.groups?.keep === undefined) return true;
    }
    return false;
  });
}

function textEvents(config, session, records) {
  const events = [];
  const queued = new Set();
  for (const { record, byteOffset, recordedBy } of records) {
    if (!record || record.isMeta === true || record.isSidechain === true) continue;
    const kind = record.type === "user" || queuedPrompt(record) ? "user_message" : record.type === "assistant" ? "assistant_message" : null;
    if (!kind) continue;
    if (record.isCompactSummary === true) continue;
    const raw = kind === "user_message" ? typedBy(record) : textOf(record).trim();
    // A flagged Codex prompt never enters Session Records, even with #send-secret
    // or when a guard did not run. Do not depend on the guard spool for privacy.
    if (IS_CODEX && hasGuardSecret(raw)) continue;
    if (!raw) continue;
    // A queued prompt that Claude Code also wrote as a prompt record: once.
    if (record.type === "attachment") queued.add(raw);
    else if (kind === "user_message" && queued.has(raw)) continue;
    const key = typeof record.uuid === "string" ? record.uuid : `${kind}:${byteOffset}`;
    const redacted = redact(raw);
    const content = redacted.length > MAX_CONTENT ? redacted.slice(0, MAX_CONTENT) : redacted;
    const event = makeEvent(config, session, kind, [key], { recordType: record.type, byteOffset, messageId: idSafe(key) }, { content });
    event.limits = ["hook_observation", "session_recorded"];
    // Why it was sent: the recording default, or the person's start (metadata only).
    event.recordedBy = recordedBy;
    if (redacted !== raw) event.limits.push("content_redacted");
    if (content.length < redacted.length) event.limits.push("content_truncated");
    if (typeof record.timestamp === "string" && Number.isFinite(Date.parse(record.timestamp))) {
      event.timestamp = new Date(record.timestamp).toISOString();
    }
    events.push(event);
  }
  return events;
}

/** host/owner/name from a git remote URL, lowercased, with any user and
 *  password a URL can carry left out; null for anything else. */
export function repoFromRemote(remote) {
  const value = String(remote ?? "").trim();
  let host;
  let path;
  const scp = /^[^@\s/]+@([^:\s/]+):(.+)$/.exec(value);
  if (scp) {
    host = scp[1];
    path = scp[2];
  } else {
    try {
      const url = new URL(value);
      if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
      host = url.hostname;
      path = url.pathname;
    } catch {
      return null;
    }
  }
  const clean = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!host || !clean) return null;
  return idSafe(`${host}/${clean}`.toLowerCase());
}

/** The repo and branch of the session's working directory; empty where git
 *  is missing or the directory is not a checkout. Bounded, so a slow git never
 *  holds up the session. */
function gitInfo(cwd) {
  const run = (args) => {
    try {
      const out = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] });
      return out.status === 0 ? out.stdout.trim() : "";
    } catch {
      return "";
    }
  };
  const info = {};
  const repo = repoFromRemote(run(["remote", "get-url", "origin"]));
  if (repo) info.repo = repo;
  // The checked-out branch; empty on a detached HEAD. Works before the first commit too.
  const branch = run(["symbolic-ref", "--short", "-q", "HEAD"]);
  if (branch) info.branch = idSafe(branch);
  return info;
}

function makeEvent(config, session, kind, key, source, extra = {}) {
  return {
    schemaVersion: IS_CODEX ? "codex-local-v1" : "claude-local-v1",
    // Not the working folder: the same message re-read from another folder
    // (a restart elsewhere) must keep its id, or the broker stores it twice.
    id: digest([config.orgId, IS_CODEX ? "codex" : "claude", session.id, kind, key]),
    orgId: config.orgId,
    projectId: session.projectId,
    sessionId: session.id,
    kind,
    source,
    timestamp: new Date().toISOString(),
    limits: ["hook_observation", "content_omitted"],
    ...extra,
  };
}

/** The session a hook payload names, as events carry it. The project is
 *  named by the working directory, which is what Claude Code itself keys
 *  transcripts on. Only the last path segment: the full path would name the
 *  person's home directory in every event. */
const sessionOf = (payload) => ({ id: payload.session_id.toLowerCase(), projectId: idSafe(basename(String(payload.cwd || "")), "project") });

/** The `skill_used` event for a Skill tool call, or null: only the skill's
 *  name (`tool_input.skill`), trimmed, never `args` or any other input field.
 *  A name that is empty, longer than the broker's 200, or carries control
 *  characters (or half a surrogate pair) is not sent at all: cutting it would
 *  name another skill, or none. Keyed on the call id, as tool_call is. */
function skillUsedEvent(config, session, payload, callId, source) {
  if (payload.tool_name !== "Skill" || typeof payload.tool_input?.skill !== "string") return null;
  const skillName = payload.tool_input.skill.trim();
  if (!skillName || skillName.length > 200 || /\p{Cc}|\p{Cs}/u.test(skillName)) return null;
  return makeEvent(config, session, "skill_used", [callId ?? Date.now()], source, { skillName });
}

/** The `skill_used` event for a prompt the person typed as a /command, or
 *  null: Claude Code loads a skill typed so without a Skill tool call, so
 *  nothing else would count it. Only the command's name (the first word,
 *  without its "/"), never the rest of the prompt; a word that isn't a name
 *  (a path, "/" alone) sends nothing. A built-in command (/clear) is sent
 *  too: the Skill Center drops a name that matches no skill. Keyed on the prompt. */
function typedSkillEvent(config, payload) {
  if (!isUuid(payload.session_id) || typeof payload.prompt !== "string") return null;
  const word = /^\s*\/(\S*)/.exec(payload.prompt)?.[1];
  // Lowercase only, as skill and command names are: a key pasted as the
  // first word (AKIA…, a mixed-case token) is never a name, even in a prompt
  // the secret guard stopped. Underscores are names too (modal_close_plain_click_only).
  if (word === undefined || !/^[a-z0-9][a-z0-9._:-]{0,99}$/.test(word)) return null;
  const key = typeof payload.prompt_id === "string" && payload.prompt_id ? payload.prompt_id : Date.now();
  return makeEvent(config, sessionOf(payload), "skill_used", ["prompt", key], { recordType: "hook", byteOffset: 0, messageId: "UserPromptSubmit" }, { skillName: word });
}

/** The skill_used batch, on its own (after the main batch, when there is
 *  one): a broker older than the kind answers 400 to a whole batch that
 *  carries it, so it never rides with anything else. Whatever it answers,
 *  nothing after it reads that answer; an error is only logged. A use lost is
 *  a use not counted. */
async function postSkillUsed(config, events) {
  try {
    await post(config, events);
  } catch (err) {
    log("skill_used not posted", err?.name);
  }
}

/** One `recording_stopped` event per stop prompt the person typed while the
 *  session was being recorded, dated by the prompt: metadata only (no
 *  content, no name), for Session Records' "Recording stopped". Best effort:
 *  sent once, at the Stop that reads it inside the recorded folders. */
function stopEvents(config, session, stops) {
  return stops.map(({ record, byteOffset }) => {
    const key = typeof record.uuid === "string" ? record.uuid : `stop:${byteOffset}`;
    const event = makeEvent(config, session, "recording_stopped", [key], { recordType: idSafe(record.type, "user"), byteOffset, messageId: idSafe(key) });
    if (typeof record.timestamp === "string" && Number.isFinite(Date.parse(record.timestamp))) event.timestamp = new Date(record.timestamp).toISOString();
    return event;
  });
}

/** Usage events for every assistant message with a usage block, as the gateway's parser derived them. */
function usageEvents(config, session, records) {
  if (IS_CODEX) return records.filter(({ record }) => record.type === "codex_usage").flatMap(({ record, byteOffset }) => {
    const usage = {};
    for (const field of ["input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"]) {
      if (Number.isSafeInteger(record.usage?.[field]) && record.usage[field] >= 0) usage[field] = record.usage[field];
    }
    if (!Object.keys(usage).length) return [];
    return [makeEvent(config, session, "usage", [byteOffset], { recordType: "event_msg", byteOffset }, { usage, usageBasis: "cumulative_session_snapshot",
      ...(typeof record.model === "string" ? { model: idSafe(record.model) } : {}),
      ...(typeof record.timestamp === "string" ? { timestamp: record.timestamp } : {}),
      limits: ["hook_observation", "content_omitted", "not_a_billable_delta"] })];
  });
  const events = [];
  for (const { record, byteOffset } of records) {
    if (record?.type !== "assistant" || record.isMeta === true) continue;
    const message = record.message;
    if (!message || typeof message !== "object" || message.model === "<synthetic>") continue;
    const messageId = typeof message.id === "string" ? message.id : undefined;
    const raw = message.usage;
    if (!messageId || !raw || typeof raw !== "object") continue;
    const usage = {};
    for (const field of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
      if (Number.isSafeInteger(raw[field]) && raw[field] >= 0) usage[field] = raw[field];
    }
    if (!Object.keys(usage).length) continue;
    const source = { recordType: "assistant", byteOffset, messageId: idSafe(messageId) };
    if (typeof record.requestId === "string") source.requestId = idSafe(record.requestId);
    const event = makeEvent(config, session, "usage", [messageId], source, {
      usage,
      usageBasis: "assistant_message_snapshot",
      ...(typeof message.model === "string" ? { model: idSafe(message.model) } : {}),
    });
    if (typeof record.timestamp === "string" && Number.isFinite(Date.parse(record.timestamp))) {
      event.timestamp = new Date(record.timestamp).toISOString();
    }
    event.limits.push("not_a_billable_delta", "replace_per_message_do_not_sum");
    events.push(event);
  }
  return events;
}

/** One event per id, the last one kept. Claude Code writes an assistant
 *  message as one transcript line per content block, each repeating the
 *  message's id and usage, and the broker refuses a batch with a repeated id. */
export function uniqueById(events) {
  const byId = new Map();
  for (const event of events) byId.set(event.id, event);
  return [...byId.values()];
}

// ---------------------------------------------------------------------------
// `upload`: one whole session, when the person asks for it.
//
// `upload [--session <id> | --latest]` SENDS ONE WHOLE SESSION on the
// person's request (the sessions_upload tool gives the agent this
// command): its prompts and replies, redacted and marked as a recording is,
// so Session Records lists it. With no option, the session it runs in
// ($CLAUDE_CODE_SESSION_ID, set by Claude Code); --latest, the newest other
// session of this folder or the nearest folder above it, never above the home
// folder. A stop prompt in it still holds, and so do the roots, turn by turn.
// Sending it again adds only what is new (the broker drops event ids it has).
// ---------------------------------------------------------------------------
// Their own import lines, apart from the ones above that other changes edit.
import { readdirSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const transcriptsRoot = () => process.env.MASSIFYAI_CLAUDE_PROJECTS_DIR || join(homedir(), ".claude", "projects");
/** Claude Code's folder name for a working directory: every character other
 *  than a letter or digit becomes "-"; past 200 characters it is cut there and
 *  a hash added, so a long one is matched by its first 200. */
export const projectDirName = (cwd) => resolve(cwd).replace(/[^a-zA-Z0-9]/g, "-");
const listDir = (path) => {
  try { return readdirSync(path); } catch { return []; }
};
const projectDirs = (cwd) => {
  const name = projectDirName(cwd);
  return name.length <= 200 ? [name] : listDir(transcriptsRoot()).filter((d) => d.startsWith(`${name.slice(0, 200)}-`));
};

/** The transcript of session `id`, wherever on this machine it is. */
function transcriptOf(id, cwd) {
  const dir = [...projectDirs(cwd), ...listDir(transcriptsRoot())].find((d) => existsSync(join(transcriptsRoot(), d, `${id}.jsonl`)));
  return dir ? { path: join(transcriptsRoot(), dir, `${id}.jsonl`), id } : { error: `No Claude Code session ${id} on this machine.` };
}

/** The transcript to upload, from exactly one of: no option (the session
 *  this runs in), `--session <id>`, or `--latest` (the newest other session of
 *  this folder, or of the nearest folder above it, never above the home
 *  folder). Anything else is refused: a misread option must never send a
 *  session nobody named. */
function findTranscript(argv, cwd) {
  const own = String(process.env.CLAUDE_CODE_SESSION_ID ?? "").toLowerCase();
  if (argv.length === 0) {
    return isUuid(own) ? transcriptOf(own, cwd) : { error: "not run from inside a Claude Code session: name one with --session <id>, or use --latest." };
  }
  if (argv.length === 2 && argv[0] === "--session") {
    const id = String(argv[1]).toLowerCase();
    return isUuid(id) ? transcriptOf(id, cwd) : { error: "--session needs Claude Code's session id (a UUID)." };
  }
  if (argv.length !== 1 || argv[0] !== "--latest") {
    return { error: `don't know "${argv.join(" ")}": use no option (this session), --session <id>, or --latest.` };
  }
  const home = resolve(homedir());
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    const latest = projectDirs(folder)
      .flatMap((d) => listDir(join(transcriptsRoot(), d)).filter((f) => f.endsWith(".jsonl") && isUuid(f.slice(0, -6)) && f.slice(0, -6).toLowerCase() !== own).map((f) => join(transcriptsRoot(), d, f)))
      .map((path) => ({ path, at: statSync(path).mtimeMs }))
      .sort((a, b) => b.at - a.at)[0];
    if (latest) return { path: latest.path, id: basename(latest.path, ".jsonl").toLowerCase() };
    if (dirname(folder) === folder || dirname(folder) === home) return { error: `No other Claude Code session in this folder (${cwd}) or above it.` };
  }
}

/** Upload a session; prints one line saying what happened, returns the exit code. */
async function runUpload(argv) {
  if (IS_CODEX) { console.log("Use MassifyAI: upload the entire session inside the Codex session you want to record."); return 1; }
  let config = readConfig();
  if (!config) {
    console.log("Not uploaded: MassifyAI's hooks are not set up on this machine. Run MassifyAI's setup first.");
    return 1;
  }
  const found = findTranscript(argv, process.cwd());
  if (found.error) {
    console.log(`Not uploaded: ${found.error}`);
    return 1;
  }
  const all = readTranscriptFrom(found.path, 0).records;
  if (config.recordText === false) {
    console.log('Not uploaded: this machine\'s MassifyAI hooks are set never to send conversation text ("recordText": false).');
    return 1;
  }
  // The person's start and stop prompts over the WHOLE session first (a stop
  // typed in a folder outside the roots still stops), then each turn on its
  // own: one taken outside the roots is never sent.
  const session = { id: found.id };
  const walk = recordedRecords(all, true, session.id);
  const kept = keptInsideRoots(all, walk.kept, config.roots, process.cwd());
  const cwd = cwdOf(kept.find((r) => typeof r.record?.cwd === "string") ?? {}, cwdOf(all.find((r) => typeof r.record?.cwd === "string") ?? {}, process.cwd()));
  session.projectId = idSafe(basename(String(cwd)), "project");
  config = await maybeRotate(config);
  const text = textEvents(config, session, kept);
  if (!text.length) {
    if (textEvents(config, session, walk.kept).length) {
      console.log("Not uploaded: the session's turns were taken outside the folders this machine's MassifyAI hooks may send from.");
      return 1;
    }
    console.log("Nothing to upload: no prompts or replies to send (none yet, or only after a stop prompt).");
    return 0;
  }
  // The session's repo and branch, dated at its last message so an old
  // session uploaded today does not look active today; the branch as its own
  // records say, not whatever is checked out today.
  const branch = kept.map((r) => r.record?.gitBranch).filter((b) => typeof b === "string" && b && b !== "HEAD").at(-1);
  const details = makeEvent(config, session, "turn_completed", ["upload"], { recordType: "hook", byteOffset: 0, messageId: "upload" }, {
    ...gitInfo(cwd),
    ...(branch ? { branch: idSafe(branch) } : {}),
  });
  details.timestamp = text.map((e) => e.timestamp).sort().at(-1);
  // The session's name is text: it rides on the newest message, as at Stop,
  // never on the details, which come before the broker has a Session Records
  // entry to name and reach orgs that keep no text.
  const title = latestTitle(all, session.id);
  if (title) text[text.length - 1].sessionTitle = title;
  // Asked for by the person: try even if text was paused. The details go
  // first, alone; text follows only if the broker says it keeps text, so an
  // org that keeps none never receives it.
  rmSync(textOffMarker(config), { force: true });
  const since = Date.now();
  const upload = { acks: [], timeoutMs: UPLOAD_TIMEOUT_MS };
  const failed = () => {
    let lapsed = false;
    try { lapsed = statSync(reauthMarker(config)).mtimeMs >= since - 1000; } catch { /* no marker */ }
    console.log(lapsed
      ? `Not uploaded: this machine's MassifyAI sign-in has lapsed. Run ${loginCommand()}, then upload again.`
      : "Not uploaded: Session Records did not answer or refused it. Try again shortly.");
    return 1;
  };
  if (!(await post(config, [details], upload))) return failed();
  if (upload.acks[0]?.transcriptKept === false || !textWanted(config)) {
    console.log("Not uploaded: your organization keeps no conversation text.");
    return 1;
  }
  if (!(await post(config, text, upload))) return failed();
  const prompts = text.filter((e) => e.kind === "user_message").length;
  const stored = upload.acks.reduce((n, a) => n + (Number(a.persisted) || 0), 0);
  const fresh = upload.acks.some((a) => typeof a.persisted === "number")
    ? stored ? ` (${stored} new events stored)` : " (nothing new: Session Records already had all of it, or the session was deleted there)"
    : "";
  console.log(`Uploaded session ${session.id}${title ? ` ("${title}")` : ""}: ${prompts} prompts and ${text.length - prompts} replies${fresh}, with likely secrets redacted on this machine.`);
  return 0;
}

/** Posts the events; true when every batch was accepted. With `upload` (the
 *  person's explicit upload): each batch's acknowledgment goes into
 *  `upload.acks`, any refusal at all counts as a failure, and a batch may take
 *  `upload.timeoutMs`. */
/** Batches the broker answered with anything but success, in this run. */
let refusedBatches = 0;
/** The broker's last answer in this run: a Stop reads the default from it. */
let lastAck = null;
/** `budget` (a Stop's text): stop at the first batch not delivered or once
 *  `budget.deadline` has passed, counting in `budget.acked` the events
 *  delivered, in order. */
async function post(config, events, upload, budget) {
  events = uniqueById(events);
  let delivered = true;
  // Bounded batches: the broker refuses more than 100 events or 512 KiB.
  for (let i = 0; i < events.length; i += MAX_EVENTS) {
    if (budget && (!delivered || Date.now() >= budget.deadline)) {
      delivered = false;
      break;
    }
    let slice = events.slice(i, i + MAX_EVENTS);
    while (slice.length > 1 && Buffer.byteLength(JSON.stringify({ events: slice })) > MAX_BYTES) slice = slice.slice(0, Math.ceil(slice.length / 2));
    const body = JSON.stringify({
      schemaVersion: "gateway-batch-v1",
      events: slice.map((event) => ({ capturedAt: Date.now(), event })),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budget ? Math.min(POST_TIMEOUT_MS, budget.deadline - Date.now()) : upload?.timeoutMs ?? POST_TIMEOUT_MS);
    try {
      const res = await fetch(new URL("/ingest/gateway-events", config.brokerUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${config.credential}`, "content-type": "application/json" },
        body,
        signal: controller.signal,
      });
      log("posted", slice.length, "events →", res.status);
      // A refused credential is the one failure worth remembering; anything
      // else is the network's, and the next hook simply tries again.
      // Worth sending again: the network's or the broker's trouble, or a
      // credential being renewed. Any other refusal would only repeat.
      if (res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403 || (upload && !res.ok)) delivered = false;
      if (!res.ok) refusedBatches += 1;
      if (res.status === 401 && (await errorCode(res)).includes("signed_out_account_switch")) await stopForSwitch(config);
      else if (res.status === 401 || res.status === 403) markReauth(config);
      else if (res.ok) {
        clearReauth(config);
        // The organization keeps no transcripts: stop sending text for a while.
        // An older broker says so only through what it dropped.
        const ack = await res.json().catch(() => null);
        lastAck = ack;
        noteExcerpts(config, ack);
        if (ack && upload) upload.acks.push(ack);
        if (ack && (ack.transcriptKept === false || (ack.transcriptKept === undefined && ack.contentOmitted > 0))) {
          writeMarker(config, textOffMarker(config));
        } else if (ack?.transcriptKept === true && !upload) {
          // Kept again (an admin turned it on): no need to wait out the hour.
          rmSync(textOffMarker(config), { force: true });
        }
      }
    } catch (err) {
      delivered = false;
      log("post failed", err?.message);
    } finally {
      clearTimeout(timer);
    }
    if (budget && delivered) budget.acked = i + slice.length;
    if (slice.length < events.slice(i, i + MAX_EVENTS).length) i -= MAX_EVENTS - slice.length;
  }
  return delivered;
}

/** Whether `cwd` is inside one of the configured roots. Both sides are
 *  resolved through symlinks so a project reached by a link still counts, and
 *  the comparison is on whole segments, so a root never matches a sibling that
 *  merely shares its prefix. No roots configured means everywhere. */
const cwdOf = (r, fallback) => (typeof r.record?.cwd === "string" ? r.record.cwd : fallback);

/** Of the records a walk kept, those whose turn was taken inside the folders
 *  this machine may send from; a record without a cwd of its own counts where
 *  the one before it in the transcript was. For a re-read from the session's start, which the
 *  per-turn check (a turn outside them moves the reading position past it)
 *  never saw. */
function keptInsideRoots(all, kept, roots, fallback) {
  // Where each record was taken, carried along ALL of them (not only the
  // kept ones): a record without a cwd belongs where the record before it in
  // the transcript was, whether or not that one was kept.
  let at = cwdOf(all.find((r) => typeof r.record?.cwd === "string") ?? {}, fallback);
  const where = new Map(all.map((r) => [r.byteOffset, (at = cwdOf(r, at))]));
  return kept.filter((r) => insideRoots(where.get(r.byteOffset) ?? cwdOf(r, fallback), roots));
}

function insideRoots(cwd, roots) {
  if (!Array.isArray(roots) || roots.length === 0) return true;
  const real = (p) => {
    try { return realpathSync(resolve(String(p))); } catch { return resolve(String(p)); }
  };
  const here = real(cwd);
  return roots.some((root) => {
    const r = real(root);
    return here === r || here.startsWith(r.endsWith(sep) ? r : r + sep);
  });
}

const hasAddresses = (addresses) => typeof addresses.hubUrl === "string" && typeof addresses.brokerUrl === "string";

/** The plugin's one sign-in, asked for at a session start that has the
 *  addresses and no usable session: the CLIENT'S own MCP sign-in,
 *  which the helper's link header ties to this machine (NO SIGN-IN STORED:
 *  THE LINK, above runHeaders). So this opens NO browser of its own, which
 *  would be a second tab: it starts the claim loop (startLinkClaim, one per
 *  machine) and tells the person and Claude the one step, in the client's own
 *  terms. Measured on Claude Code 2.1.293 and 2.1.311 and Codex
 *  0.164.0: neither client opens a browser for a server that answers 401;
 *  Claude Code shows "1 MCP server needs authentication · run /mcp" and gives
 *  the model the server's `…__authenticate` tool, Codex hides "Run `codex mcp
 *  login <name>`" behind a warning and tells the model nothing. Hence the
 *  nudge. An explicit `login` (the install script, the one-prompt setup)
 *  still runs the plugin's own sign-in, as before. */
function requestSignIn(config, addresses) {
  // After an identity switch nothing is asked for until the person has seen
  // what happened (the relay shows it at the next prompt).
  if (linkSwitched(config)) { trace("session start: signed out by an identity switch; asking for nothing"); return; }
  const started = startLinkClaim(config, addresses);
  trace(`session start: no sign-in; ${started ? "started the link claim" : "the link claim is already running"}`);
  startLinePrinted = true;
  // A machine whose key signed the hooks in before: the client is
  // probably still signed in, so this is a reconnect, not a first sign-in.
  if (linkKeyClaimed(config)) {
    process.stdout.write(JSON.stringify({
      systemMessage: linkReconnectMessage(),
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: linkReconnectContext() },
    }) + "\n");
    return;
  }
  const message = IS_CODEX ? codexLinkMessage() : linkSignInMessage();
  process.stdout.write(JSON.stringify({
    systemMessage: message,
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: IS_CODEX ? codexLinkContext(message) : linkSignInContext() },
  }) + "\n");
}

/** UserPromptSubmit, registered async so it never delays the prompt: note the
 *  default in force as this prompt was submitted, under its own id. Posts
 *  nothing. Not for a machine that never sends text, a session the person
 *  chose for, or a prompt without an id (an older Claude Code): those are
 *  never recorded by default. */
async function notePromptDefault(config, payload) {
  if (config.recordText === false || !isUuid(payload.session_id) || typeof payload.prompt_id !== "string" || !payload.prompt_id) return;
  const sessionId = payload.session_id.toLowerCase();
  // Marked unanswered before the broker is asked: a Stop that runs while the
  // read is in flight knows this prompt went unanswered (decided at the Stop),
  // rather than reading it as from before the hook tracked the session.
  const pending = { on: false, failed: true, at: Date.now() };
  const before = loadState(config, sessionId);
  if (before.answers[payload.prompt_id] === undefined && before.decided[payload.prompt_id] === undefined) {
    saveState(config, sessionId, { ...before, answers: cappedPending({ ...before.answers, [payload.prompt_id]: pending }) });
  }
  // Asked for a session the person chose for too: an org admin's "record
  // everyone's sessions" (recordingForced) applies to it. A session from an
  // older hook is resolved below, after the answer: its transcript scan is the
  // slow part.
  const answer = await defaultNow(config);
  // Read again after the wait: a Stop may have saved meanwhile. An answer
  // already on file (a Stop's "off" for a prompt it read unanswered) stands.
  const state = ensureFloor(config, sessionId, resolveLegacy(config, sessionId, loadState(config, sessionId), payload.transcript_path), payload.transcript_path);
  // A late answer for a prompt a Stop already decided changes nothing:
  // stopWalk reads `decided` first, and the next Stop drops it.
  const onFile = state.answers[payload.prompt_id];
  if (onFile !== undefined && onFile.at !== pending.at) return;
  // No answer: marked, so the Stop knows this prompt went unanswered.
  const noted = answer === null ? { on: false, failed: true, at: Date.now() } : { on: answer.on, at: Date.now(), ...(answer.forced ? { forced: true } : {}) };
  saveState(config, sessionId, { ...state, answers: cappedPending({ ...state.answers, [payload.prompt_id]: noted }) });
}

/** A session that was open when this version of the hook arrived: its state
 *  file, from an older hook, has no `chose`. Resolve it once, from the
 *  session's own transcript: a start, whole-session or stop prompt of THIS
 *  session anywhere in it means the person chose, and that holds, with
 *  whether it is recording read from those prompts up to where the older hook
 *  left off (the last start or stop there decides; the stored `recording` is
 *  ignored, since an older hook may not have known a wording); the Stop walks
 *  any start or stop after that point itself. A whole-session prompt the older hook never
 *  acted on (it wasn't recording) is left pending, so the next Stop uploads
 *  the session from its start. None means
 *  the session follows the default from now on. Never back-filled: a prompt
 *  already in the transcript has no prompt-time answer (the prompt hook
 *  resolves a session before it notes one) and is before the floor set right
 *  after this, so the Stop that reads it decides it off for good; the prompt
 *  being submitted when this runs follows its own answer. A transcript that can't be read leaves it unresolved (chosen, as
 *  before) for next time. */
function resolveLegacy(config, sessionId, state, transcriptPath) {
  if (!state.legacy) return state;
  let all;
  try {
    if (!transcriptPath || !existsSync(transcriptPath)) return state;
    all = readTranscriptFrom(transcriptPath, 0).records;
  } catch (err) {
    log("cannot read the transcript to resolve an older session", err?.message);
    return state;
  }
  const title = latestTitle(all, sessionId);
  // Rewritten shorter than where the older hook left off: what it read is
  // gone, so keep the old rule (chosen) rather than start recording by default.
  const rewritten = sizeOf(transcriptPath) < state.offset;
  const w = recordedRecords(all, false, sessionId);
  // Whether it was recording AT the older hook's reading position: the Stop
  // reads on from there, and walks any start or stop after it itself.
  const read = recordedRecords(all.filter((r) => r.byteOffset < state.offset), false, sessionId);
  const resolved = rewritten
    ? { offset: state.offset, recording: state.recording, chose: true }
    : w.chose
      ? { offset: state.offset, recording: read.on, chose: true, ...(read.on && read.lastStart === "whole" && !state.recording ? { whole: true } : {}) }
      : { offset: state.offset, recording: state.recording, chose: false, answers: {}, decided: {} };
  saveState(config, sessionId, { ...resolved, ...(title !== undefined ? { title } : {}) });
  return loadState(config, sessionId);
}

/** Whether a whole-session upload asked for outside the roots is still due
 *  after reading `walk`: asked for there, or earlier and not since cancelled
 *  by a stop of this session. */
const pendingWhole = (state, walk) => walk.lastWholeOrStop === "whole" || (state.whole === true && walk.lastWholeOrStop !== "stop");

/** A session's state as it was, without its answers and decisions (saveStopState
 *  merges those from disk: the prompt hook writes answers alongside a Stop). */
const asItWas = (state) => {
  const { answers: _answers, decided: _decided, ...rest } = state;
  return rest;
};

/** An unchosen session's state as it was, without its answers. */
const unchosenAt = (state) => ({ offset: state.offset, recording: state.recording, chose: false, ...(state.openPrompt ? { openPrompt: state.openPrompt } : {}),
  // Same offset, same read: what a Stop cut short got acknowledged still stands.
  ...(state.sent ? { sent: state.sent } : {}) });

// ---------------------------------------------------------------------------
// The relay. Claude never sees a synchronous Stop's systemMessage, so it can
// misread the turn after it (say "recording stopped" of a session its org
// admin records). A Stop that prints a notice also leaves it in
// state/<session>.notice.json; `--relay`, registered on UserPromptSubmit
// synchronously, passes it to Claude once, at the next prompt.
//
// It also passes on the plugin's sign-in. The
// SessionStart hook tells Claude what to say about it, but that hook runs in
// the background, and the plugin's install line submits its first prompt at
// launch, so Claude can answer from its own reading of a
// missing server ("waiting for you to sign in") before the hook's message
// is in. The relay runs before Claude answers, so while the plugin has no
// session it says the same once per session, at its first prompt
// (state/<session>.sign-in-said, created exclusively).
//
// And from a skill sync round: the rules it changed after the session read its
// own (relayedRules), and what to do on the person's yes to what waits
// (relayedSkillsAsk), both with the skill sync below.
// ---------------------------------------------------------------------------

const noticePath = (config, sessionId) => join(config.stateDir, `${sessionId}.notice.json`);

/** The Stop's notice: to the person, and kept for the relay. */
function tellPerson(config, sessionId, text) {
  process.stdout.write(JSON.stringify({ systemMessage: text }) + "\n");
  const path = noticePath(config, sessionId);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify({ text, at: Date.now() }), { mode: 0o600 });
    renameSync(temp, path);
  } catch (err) {
    log("notice not kept for the relay", err?.message);
    rmSync(temp, { force: true });
  }
}

/** The last Stop's notice, once: gone before it is said. */
function relayedNotice(config, sessionId) {
  try {
    const path = noticePath(config, sessionId);
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, "utf8");
    unlinkSync(path);
    const text = JSON.parse(raw)?.text;
    return typeof text === "string" && text ? `MassifyAI Session Records, at the end of the last turn: ${text} (The person saw this notice.)` : null;
  } catch (err) {
    log("relay: notice", err?.message);
    return null;
  }
}

/** The sign-in, once per session, under the plugin (the addresses) while it
 *  has no session: the SessionStart hook's own condition, a refused
 *  credential included (with no session left, its repair has nothing to
 *  repair with). The client's own sign-in is the step (linkSignInContext). A session that
 *  cannot be marked as told is not told, rather than told at every prompt. */
function relayedSignIn(config, sessionId, addresses) {
  try {
    // A refused credential with a dead session is the link route too (the
    // session start's repair found nothing to repair with).
    if (!hasAddresses(addresses) || sessionIsUsable(config, addresses.hubUrl)) return null;
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(config.stateDir, `${sessionId}.sign-in-said`), new Date().toISOString(), { mode: 0o600, flag: "wx" });
    // The first prompt of a session that had no session start (a plugin
    // installed mid-conversation) starts the claim loop too; no network here,
    // the loop is its own detached process.
    startLinkClaim(config, addresses);
    trace("told the agent the sign-in step");
    if (linkKeyClaimed(config)) return linkReconnectContext();
    return IS_CODEX ? codexLinkContext(codexLinkMessage()) : linkSignInContext();
  } catch (err) {
    if (err?.code !== "EEXIST") log("relay: sign-in", err?.message);
    return null;
  }
}

/** `--relay`: the last Stop's notice, the plugin's sign-in, and from a skill
 *  sync round in this session what to do on the person's yes to what waits
 *  (relayedSkillsAsk) and the rules it changed (relayedRules; both with the
 *  skill sync below), to Claude, each once, in one string under
 *  HOOK_CONTEXT_MAX.
 *  Never blocks or fails a prompt: no network, no state but the sign-in's one
 *  marker and the files it passes on, nothing on stdout but that one object,
 *  and it always exits 0. */
function relay() {
  try {
    const payload = readStdin();
    if (!isUuid(payload?.session_id)) return;
    const sessionId = payload.session_id.toLowerCase();
    const config = readConfigLoose();
    const addresses = parseHookArgs(process.argv.slice(2));
    // Recording turned on while the hooks are signed out: said to
    // the person at once rather than letting the Stop find nothing to send.
    const typed = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
    const unconnected = hasAddresses(addresses) && !linkSwitched(config) && !sessionIsUsable(config, addresses.hubUrl) && (START_RECORDING.test(typed) || isWholeSession(typed));
    if (unconnected) startLinkClaim(config, addresses);
    // AFTER AN IDENTITY SWITCH the hooks are inactive until the reconnect
    // command: the facts once per session (its first prompt), and nothing that
    // would sign in (no sign-in step, no claim loop).
    if (linkSwitched(config)) {
      let first = false;
      try {
        mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
        writeFileSync(join(config.stateDir, `${sessionId}.switch-said`), new Date().toISOString(), { mode: 0o600, flag: "wx" });
        first = true;
      } catch { /* said already in this session, or cannot be marked: not said again */ }
      if (first) {
        // Signed in again since (a `login` as another account): say that the
        // sign-in is kept and the hooks are still off.
        const notice = typeof readConfigLoose().credential === "string" ? linkSwitchLoginNotice() : linkSwitchNotice();
        writeSync(1, JSON.stringify({ systemMessage: notice, hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: linkSwitchContext(notice) } }) + "\n");
      }
      return;
    }
    const notice = takeSignedInNotice(config);
    const signedIn = notice ?? (unconnected ? linkUnconnectedNotice() : null);
    const said = [relayedNotice(config, sessionId), relayedSignIn(config, sessionId, addresses),
      signedIn ? `The person was just shown this line by the MassifyAI plugin: "${signedIn}" ${signedIn.startsWith("MassifyAI: signed in as ") ? "If that is not the account or organization they expect, tell them, and that they can sign in again with /mcp." : signedIn.startsWith(LINK_CONTESTED_PREFIX) ? "Tell them once, plainly, including that someone may be tampering with their sign-in if they did not just sign in as another account or organization here, and its retry step." : "Repeat its retry step to them once."}` : null,
      relayedSkillsAsk(config, sessionId) ?? relayedSkillsAsk(config, NEXT_SESSION)].filter(Boolean);
    const rules = relayedRules(config, sessionId, HOOK_CONTEXT_MAX - said.reduce((n, text) => n + text.length + 2, 0));
    if (rules) said.push(rules);
    if (!said.length) return;
    // Written through before the exit that follows. The signed-in line goes
    // to the person as well (systemMessage), once.
    writeSync(1, JSON.stringify({ ...(signedIn ? { systemMessage: signedIn } : {}), hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: said.join("\n\n") } }) + "\n");
  } catch (err) {
    log("relay", err?.message);
  }
}

// ---------------------------------------------------------------------------
// The secret guard. `--guard`,
// registered synchronously on UserPromptSubmit and PreToolUse, stops a prompt
// holding a high-confidence secret before it reaches the model, and denies
// the agent printing a file that holds secrets. It reads only its payload,
// makes no network call (but one, below: while Security Watch was last heard
// off, a stop asks the broker whether it is back on), needs no hooks.json, and leaves the relay's notices
// and the recording state alone: all it writes is its own spool and salt next
// to hooks.json. Any error lets the prompt or the tool call through.
//
// The output shapes, from https://code.claude.com/docs/en/hooks,
// always JSON on stdout with exit 0, never exit 2:
//  - "UserPromptSubmit decision control": `decision: "block"` "stops the
//    prompt before it reaches Claude"; `reason` is "Shown to the user ... Not
//    added to context". "What a blocked prompt leaves behind": the block
//    message ends with the prompt unless `"suppressOriginalPrompt": true`
//    is "inside `hookSpecificOutput`"; the text stays in local history.
//  - "PreToolUse decision control": `hookSpecificOutput.permissionDecision`
//    "deny" prevents the tool call; `permissionDecisionReason` is, for
//    "deny", "shown to Claude".
//  - "JSON output": `systemMessage` is a "Warning message shown to the user".
// ---------------------------------------------------------------------------
// Its own import lines, apart from the ones above that other changes edit.
import { createHmac } from "node:crypto";
import { constants as fsConstants, fstatSync, lstatSync } from "node:fs";

/** What stops a prompt: shapes that are a secret and nothing else. Narrower
 *  than SECRET_PATTERNS (upload redaction): its JWTs, connection-string
 *  passwords, Authorization headers and `name = value` assignments catch too
 *  much to block a prompt on, so they are only redacted, as before. Each regex
 *  is SECRET_PATTERNS' own where both lists have one, without the `g`, and
 *  none costs n² on a long run (the note above SECRET_PATTERNS). The `value`
 *  group, where there is one, is what gets fingerprinted. */
const GUARD_PATTERNS = [
  { subtype: "anthropic_key", label: "an Anthropic API key", pattern: /sk-ant-(?:api|admin|oat)\d\d-[A-Za-z0-9_-]{80,}/ },
  { subtype: "openai_key", label: "an OpenAI API key", pattern: /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}|(?<keep>sk-[A-Za-z0-9_-]*)/ },
  { subtype: "openai_key", label: "an OpenAI API key", pattern: /sk-proj-[A-Za-z0-9_-]{40,}/ },
  { subtype: "github_token", label: "a GitHub token", pattern: /(?<![A-Za-z0-9+])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/ },
  { subtype: "gitlab_token", label: "a GitLab token", pattern: /glpat-[A-Za-z0-9_-]{20,}/ },
  { subtype: "aws_access_key", label: "an AWS access key", pattern: /(?<![A-Za-z0-9+])(?:AKIA|ASIA)(?![0-9A-Z]{9}EXAMPLE)[0-9A-Z]{16}(?![A-Za-z0-9])/ },
  // (AWS's documented example ids end in EXAMPLE: AKIAIOSFODNN7EXAMPLE.)
  // Only as a name and value: a bare 40-character string is too often something else.
  { subtype: "aws_secret_key", label: "an AWS secret key", pattern: /aws_secret_access_key["']?\s*[:=]\s*["']?(?<value>[A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/i },
  { subtype: "google_api_key", label: "a Google API key", pattern: /(?<![A-Za-z0-9+])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/ },
  { subtype: "slack_token", label: "a Slack token", pattern: /xox[abposr]-[0-9A-Za-z-]{10,}/ },
  // Live keys only: a test key moves no money.
  { subtype: "stripe_live_key", label: "a Stripe live key", pattern: /(?:sk|rk)_live_[0-9A-Za-z]{20,}/ },
  { subtype: "huggingface_token", label: "a Hugging Face token", pattern: /(?<![A-Za-z0-9+])hf_[A-Za-z0-9]{30,}/ },
  { subtype: "npm_token", label: "an npm token", pattern: /(?<![A-Za-z0-9+])npm_[A-Za-z0-9]{36}/ },
  { subtype: "asana_token", label: "an Asana token", pattern: /(?<![0-9/])[12]\/\d{10,}(?:\/\d{10,})?:[0-9a-f]{32}(?![0-9a-f])/ },
  // A word boundary on the left: `relaxh_…` and `syntaxk_…` are words, not credentials.
  { subtype: "massifyai_token", label: "a MassifyAI credential", pattern: /(?<![A-Za-z0-9])ax[hk]_[A-Za-z0-9_-]{20,}/ },
  // The whole block, header to its own END line: a header alone is someone
  // talking about keys. The body never holds `-----`, so a header scans no
  // further than the next one: linear however many there are.
  { subtype: "private_key", label: "a private key", pattern: /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?)-----(?:[^-]|-(?!----))*-----END \1-----/ },
];
const SEND_ANYWAY = /(?<![\w-])#send-secret(?![\w-])/;
/** A key sent with #send-secret has already gone to the model provider, so
 *  for 30 days it is not stopped again on this machine, in the same org: a
 *  test key costs one extra step, not one per paste. It is remembered only
 *  once its ALERT is on record (the drain's post of it was accepted), so a
 *  key whose override never reached Security Watch is stopped, and reported,
 *  the next time. Kept in guard-reminded/ as `sent-` and a digest of the org
 *  and the key's fingerprint (the spool's own, under the machine's salt). */
const sentMarker = (orgId, fingerprint) => `sent-${createHash("sha256").update(`${orgId}\0${fingerprint}`).digest("hex")}`;
let saltOnce;
const keyFingerprint = (subject) => createHmac("sha256", (saltOnce ??= guardSalt())).update(subject).digest("hex");
/** Whether this key was sent with #send-secret in this org. Any error reads
 *  as no, so a broken guard-reminded/ never stops the guard from blocking. */
function sentBefore(subject, orgId) {
  if (!orgId) return false;
  try {
    return markerFresh(sentMarker(orgId, keyFingerprint(subject)));
  } catch {
    return false;
  }
}
/** The drain, for the ALERT lines the broker just accepted. */
function rememberSent(orgId, lines) {
  try {
    for (const l of lines) if (l.actionTaken === "ALERT") claimMarker(sentMarker(orgId, l.subjectFingerprint));
    pruneMarkers();
  } catch (err) {
    log("guard: send-secret not remembered", err?.code ?? err?.name);
  }
}

/** UserPromptSubmit: the first pattern that matches (in the list's order) and
 *  is not a key already sent with #send-secret blocks the prompt, or, with
 *  #send-secret in it, warns the person. */
function guardPrompt(prompt, sessionId) {
  if (typeof prompt !== "string") return null;
  // Read once, and only when a key is found: the org a sent key was remembered in.
  let orgId;
  const signedInOrg = () => {
    if (orgId === undefined) {
      const config = readConfig();
      orgId = signedInAs(config).installationId ? config.orgId : "";
    }
    return orgId;
  };
  for (const { subtype, label, pattern } of GUARD_PATTERNS) {
    // The first match that is not a run the pattern only passes over (`keep`)
    // nor a key already sent with #send-secret.
    let match = null;
    for (const found of prompt.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      if (found.groups?.keep === undefined && !sentBefore(found.groups?.value ?? found[0], signedInOrg())) { match = found; break; }
    }
    if (!match) continue;
    if (detecting) return DETECTED;
    if (SEND_ANYWAY.test(prompt)) return sendAnyway(prompt, sessionId, signedInOrg());
    const line = prompt.slice(0, match.index).split("\n").length;
    spoolGuardEvent({ subtype, subject: match.groups?.value ?? match[0], actionTaken: "BLOCK", sessionId,
      story: { source: "prompt", line }, excerpt: promptExcerpt(prompt, match, label.replace(/^an? /, "")) });
    return {
      decision: "block",
      reason: `MassifyAI stopped this prompt: it contains what looks like ${label} (line ${line}). ${IS_CODEX ? "This hook blocks the main turn. Codex Desktop may still send your first message to a model to generate a title; this hook does not protect that request." : "Nothing was sent to the model."} It is still in this session's local history on your machine. Remove it and send again, or add #send-secret to send it anyway.${adminSentence({ name: true })}`,
      ...(IS_CODEX ? {} : { hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } }),
    };
  }
  return null;
}

/** #send-secret: the whole prompt goes, so every key in it not already sent
 *  is recorded, each once, as its own ALERT, and the person is told which
 *  kinds went. Past one drain's worth (GUARD_DRAIN_MAX) the rest are counted
 *  in the notice, not recorded. */
function sendAnyway(prompt, sessionId, orgId) {
  const keys = [];
  // One key pasted twice, or matched by two patterns (OpenAI's, which match
  // it whole both times), counts once: by its text, never by position, so a
  // key inside another's block (a token in a private key's) still counts.
  const seen = new Set();
  let unrecorded = 0;
  for (const { subtype, label, pattern } of GUARD_PATTERNS) {
    for (const found of prompt.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      const subject = found.groups?.value ?? found[0];
      if (found.groups?.keep !== undefined || seen.has(subject) || sentBefore(subject, orgId)) continue;
      seen.add(subject);
      if (keys.length === GUARD_DRAIN_MAX) { unrecorded += 1; continue; }
      keys.push({ label });
      // An excerpt redacts the whole prompt, so only the first ten
      // keys get one; a 1 MB paste of 100 keys stays inside the hook's 5 s.
      spoolGuardEvent({ subtype, subject, actionTaken: "ALERT", sessionId, story: { source: "prompt", line: prompt.slice(0, found.index).split("\n").length },
        excerpt: keys.length <= 10 ? promptExcerpt(prompt, found, label.replace(/^an? /, "")) : undefined });
    }
  }
  // Every key in it already on record (a drain got there between the two checks): nothing to say.
  if (keys.length === 0) return null;
  const kinds = [...new Set(keys.map((k) => `the ${k.label.replace(/^an? /, "")}`))];
  const one = keys.length === 1;
  const what = kinds.length === 1 ? kinds[0] + (one ? "" : "s") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;
  return { systemMessage: `Sent with #send-secret: ${what} ${one ? "has" : "have"} gone to the model provider. Rotate ${one ? "it" : "them"}.` +
    (unrecorded ? ` ${unrecorded} more ${unrecorded === 1 ? "key" : "keys"} went too, and ${unrecorded === 1 ? "isn't" : "aren't"} in Security Watch.` : "") +
    (orgId ? ` Once Security Watch has ${one ? "it" : "them"}, MassifyAI won't stop ${one ? "it" : "them"} again on this machine for 30 days.` : "") };
}

// ---------------------------------------------------------------------------
// A friendly reminder for what the guard does not stop. A JWT, a password in
// a connection string, an Authorization header's value, a secret-looking
// `name = value` and a quoted password in prose (`password "…"`) are too
// often test data to block (upload still redacts them), so for a prompt the
// guard let through it asks Claude, through the prompt's context, to add one
// short sentence at the end of its reply, naming every kind the prompt holds.
// Not spammy: once per session for each kind (a password, however it was
// written, is one kind), never twice for one value (30 days), and never
// for a placeholder, a database on this machine or a JWT that has expired.
// It records no spool line and makes no network call; any error here only
// means no reminder.
//
// Shape, from https://code.claude.com/docs/en/hooks, "UserPromptSubmit
// decision control": `hookSpecificOutput.additionalContext` is a "String
// added to Claude's context alongside the submitted prompt".
// ---------------------------------------------------------------------------

/** What is reminded of, each pattern linear like SECRET_PATTERNS' (whose
 *  connection-string, Authorization and assignment rules these are), with the
 *  value in a `value` group. */
const SOFT_SECRETS = [
  { kind: "jwt", pattern: /(?<value>eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,})|(?<keep>eyJ[A-Za-z0-9_-]*)/g },
  { kind: "connection", pattern: /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:/@'"\\]+:(?<value>[^\s@/'"\\]{6,})@(?<host>\[[^\]\s]*\]|[^\s/:?#@'"\\]+)/gi },
  { kind: "authorization", pattern: /(?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+(?<value>[A-Za-z0-9._~+/=-]{12,})/gi },
  { kind: "assignment", pattern: /(?:^|[\s"'{,;(])(?=[A-Za-z0-9_.-]*?(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|token|credential))(?<name>[A-Za-z0-9_.-]+)["']?\s*[:=]\s*["']?(?<value>[^\s"'$<>{},;]{8,})/gim },
  // A password written in prose, its value quoted, curly quotes too: `log in
  // with password "…"`. Not bare `pass` (a verb), not `pwd` (the command) and
  // not backticks (code spans).
  { kind: "prose", pattern: /\b(?:password|passwd|pw|passcode|passphrase)\b(?:\s+(?:is|was|of)\b)?\s*(?:[:=]\s*)?["'\u201C\u2018](?<value>[^"'\u201C\u201D\u2018\u2019\s]{8,})["'\u201D\u2019]/gi },
];
const SOFT_WHAT = { jwt: () => "a JWT", prose: () => "a password", connection: () => "a database password in a connection string", authorization: () => "an Authorization header",
  assignment: (match) => `a password or secret assigned to ${match.groups.name.slice(0, 100)}` };
// Values that are someone's stand-in, not a secret.
const PLACEHOLDER = /^(?:password|passwd|changeme|change-me|secret|x+|dummy|example|sample|test|testing|placeholder|your_.*|<.*>|\[.*\]|\{\{.*\}\}|%\w+%|\$\{.*\}|\$[A-Za-z_]\w*|\*+|(.)\1*)$/i;
// Hosts of a database on this machine or in a compose file next to it.
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal|[^.[\]]+)$/i;
// An assignment that is code or a reference, not a secret: a value with a
// call, an index or a URL in it, a path, a dotted name (`process.env.X`), an
// ALL_CAPS constant or a name like `my-app-secrets`; or a name for a path,
// URL, name, id, type or tokenizer (`private_key_path`, `tokenizer`).
const CODE_VALUE = [/[([{]|:\/\//, /^(?:\/|\.\/|~)/, /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/, /^(?:[A-Z]+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)$/];
const WORDS_VALUE = /^[a-z]+(?:[-_][a-z]+)*$/;
const NOT_A_SECRET_NAME = [/[_.-](?:path|url|uri|name|file|id|type)$/i, /[a-z](?:Path|Url|Uri|Name|File|Id|Type)$/, /izer$/i];
const SOFT_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const SOFT_MARKERS_MAX = 1000;

/** Whether a found value is worth a reminder. */
function softWorthIt(kind, match) {
  const value = match.groups.value;
  if (kind === "jwt") {
    try {
      const exp = JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"))?.exp;
      return !(typeof exp === "number" && exp * 1000 < Date.now());
    } catch {
      return true; // not readable: remind
    }
  }
  if (value.length < 8 || PLACEHOLDER.test(value)) return false;
  // A JWT under a name or in a header is the jwt kind's (its expiry, its one
  // reminder), whatever punctuation follows it; a key the guard knows is the
  // guard's (stopped, or already sent with #send-secret), not a password.
  if (kind !== "connection" && /^eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./.test(value)) return false;
  if (GUARD_PATTERNS.some(({ pattern }) => { const m = pattern.exec(value); return m !== null && m.groups?.keep === undefined; })) return false;
  if (kind === "assignment" || kind === "prose") {
    if (kind === "assignment" && NOT_A_SECRET_NAME.some((rule) => rule.test(match.groups.name))) return false;
    // A quoted password may hold brackets (`"Xk9(mQ2!pL"`): only the rest marks prose as code.
    const code = kind === "prose" ? [/:\/\//, ...CODE_VALUE.slice(1)] : CODE_VALUE;
    if (code.some((rule) => rule.test(value)) || (WORDS_VALUE.test(value) && value.length < 40)) return false;
  }
  return kind !== "connection" || !LOCAL_HOST.test(match.groups.host);
}

/** guard-reminded/: one empty file per session and kind reminded, per value
 *  reminded of (by fingerprint) and per key sent with #send-secret (by
 *  fingerprint and org). Each is claimed by creating it exclusively,
 *  so of prompts racing, exactly one wins; one older than 30 days no longer
 *  counts. Mode 600, and a symbolic link in its place is never followed. */
const remindedDir = () => join(guardDir(), "guard-reminded");
const sessionMarker = (sessionId, kind) => `session-${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}-${kind}`;
function markerFresh(name) {
  try {
    return Date.now() - lstatSync(join(remindedDir(), name)).mtimeMs < SOFT_REMEMBER_MS;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}
function claimMarker(name) {
  mkdirSync(remindedDir(), { recursive: true, mode: 0o700 });
  const path = join(remindedDir(), name);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      closeSync(openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW, 0o600));
      return true;
    } catch (err) {
      if (err?.code !== "EEXIST" || markerFresh(name)) { if (err?.code === "EEXIST") return false; throw err; }
      rmSync(path, { force: true }); // stale: claim it again
    }
  }
  return false;
}
/** Drops markers past 30 days, and the oldest past 1,000 of each kind (4,000
 *  for sessions: one per session for each of the four reminder kinds). */
function pruneMarkers() {
  const now = Date.now();
  // One another run removed meanwhile (a drain prunes too) is skipped, not an error.
  const markers = readdirSync(remindedDir()).flatMap((name) => { try { return [{ name, at: lstatSync(join(remindedDir(), name)).mtimeMs }]; } catch { return []; } }).sort((x, y) => x.at - y.at);
  for (const kind of ["session-", "value-", "sent-"]) {
    const ofKind = markers.filter((marker) => marker.name.startsWith(kind));
    const max = kind === "session-" ? 4 * SOFT_MARKERS_MAX : SOFT_MARKERS_MAX;
    ofKind.forEach((marker, i) => { if (now - marker.at >= SOFT_REMEMBER_MS || i < ofKind.length - max) rmSync(join(remindedDir(), marker.name), { force: true }); });
  }
}

/** The reminder kind a session is capped by: a secret assigned to a name
 *  and a password in prose are one kind, so one session never hears about
 *  passwords twice. */
const capKind = (kind) => (kind === "prose" ? "assignment" : kind);

/** UserPromptSubmit, when the guard let the prompt through: the reminder
 *  for Claude, or null. Names the first new value of each kind the prompt
 *  holds, all of which have gone; never the value itself, only what kind it
 *  is, its line and, for an assignment, the name. */
function softReminder(prompt, sessionId) {
  try {
    if (typeof prompt !== "string" || typeof sessionId !== "string" || !sessionId) return null;
    const salt = guardSalt();
    const found = [];
    for (const { kind, pattern } of SOFT_SECRETS) {
      const cap = capKind(kind);
      if (markerFresh(sessionMarker(sessionId, cap))) continue;
      for (const match of prompt.matchAll(pattern)) {
        if (match.groups.keep !== undefined || !softWorthIt(kind, match)) continue;
        const valueMarker = `value-${createHmac("sha256", salt).update(match.groups.value).digest("hex")}`;
        if (detecting) { if (markerFresh(valueMarker)) continue; return DETECTED; }
        if (!claimMarker(valueMarker)) continue;
        // Another prompt of this session won the race for this kind: it reminds of it, not this one.
        if (!claimMarker(sessionMarker(sessionId, cap))) { rmSync(join(remindedDir(), valueMarker), { force: true }); break; }
        const line = prompt.slice(0, match.index + match[0].indexOf(match.groups.name ?? match.groups.value)).split("\n").length;
        found.push({ cap, what: `${SOFT_WHAT[kind](match)} (line ${line})` });
        break;
      }
    }
    if (found.length === 0) return null;
    pruneMarkers();
    const one = found.length === 1;
    const what = one ? found[0].what : `${found.slice(0, -1).map((f) => f.what).join(", ")} and ${found.at(-1).what}`;
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: one
      ? `MassifyAI note: the person's prompt appears to contain ${what}. It has been sent to the model provider. ` +
        "At the end of your reply, add one short, friendly sentence noting this and suggesting they rotate it if it's real and use a placeholder next time; if it's only a test value, they can ignore this. " +
        "Don't repeat the value, don't lecture, and don't mention this one again in this session."
      : `MassifyAI note: the person's prompt appears to contain ${what}. They have been sent to the model provider. ` +
        "At the end of your reply, add one short, friendly sentence noting this and suggesting they rotate them if they're real and use placeholders next time; if they're only test values, they can ignore this. " +
        "Don't repeat the values, don't lecture, and don't mention these again in this session." } };
  } catch (err) {
    log("guard: no reminder", err?.code ?? err?.name);
    return null;
  }
}

/** Whether file names compare without case, as the file systems do on macOS
 *  and Windows by default (`cat .ENV` reads .env there). */
const caseless = () => ["darwin", "win32"].includes(process.platform);
const fold = (text) => (caseless() ? text.toLowerCase() : text);

// ---------------------------------------------------------------------------
// Which files hold secrets.
// ---------------------------------------------------------------------------

// Under home: folders that are all credentials, and files that are. ~/.ssh is
// apart: its keys are, its public keys, config, known_hosts and
// authorized_keys are not.
const CREDENTIAL_DIRS = [".massifyai", ".aws", ".docker", ".kube"];
const HOME_CREDENTIAL_FILES = [".config/gh/hosts.yml"];
const SSH_NOT_SECRET = /^(?:.*\.pub|config|known_hosts.*|authorized_keys.*)$/;
// Names that hold credentials wherever they are.
const CREDENTIAL_NAMES = [".netrc", ".npmrc", ".pypirc", ".git-credentials", "terraform.tfstate", "terraform.tfstate.backup"];

/** The kind of secrets file an absolute path (folded) is, or null. */
function secretsFileKind(path, home) {
  if (/[*?[]/.test(path)) return globKind(path, home);
  const name = basename(path);
  const atOrUnder = (dir) => path === join(home, dir) || path.startsWith(join(home, dir) + sep);
  // Setup checks the signed-in marker (signedInMarker above).
  if (path === join(home, ".massifyai", "signed-in")) return null;
  if (CREDENTIAL_DIRS.some(atOrUnder) || HOME_CREDENTIAL_FILES.some((file) => path === join(home, file))) return "credentials_file";
  if (atOrUnder(".ssh") && (path === join(home, ".ssh") || !SSH_NOT_SECRET.test(name))) return "private_key_file";
  if (/^\.env(?:[.~].*)?$/.test(name) && !/\.(?:example|sample|template|d\.ts)$/.test(name)) return "env_file";
  if (/\.(?:pem|key|p12|pfx)$/.test(name) || /^id_(?:rsa|ed25519|ecdsa|dsa)$/.test(name)) return "private_key_file";
  if (CREDENTIAL_NAMES.includes(name)) return "credentials_file";
  return null;
}

// What a glob is tried against: under home, a sample of each credential place;
// anywhere, a sample of secret names in the glob's own folder and one or two
// below it, unless the glob takes ordinary names there too (`*`, `src/*.ts`).
const HOME_SAMPLES = [".aws", ".aws/credentials", ".aws/config", ".ssh", ".ssh/id_rsa", ".ssh/id_ed25519", ".ssh/deploy_key", ".massifyai", ".massifyai/hooks.json",
  ".docker", ".docker/config.json", ".kube", ".kube/config", ".config/gh/hosts.yml", ".netrc", ".npmrc", ".pypirc", ".git-credentials"];
const SECRET_NAMES = [".env", ".env.local", ".env.production", ".env.development", ".env.test", ".env~", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
  "x.pem", "x.key", "x.p12", "x.pfx", ...CREDENTIAL_NAMES];
const GENERIC_NAMES = ["notes.txt", "index.ts", "readme.md", "makefile", "main.go"];

function globKind(path, home) {
  const pattern = globRegExp(path);
  for (const sample of HOME_SAMPLES.map((place) => join(home, place))) if (pattern.test(sample)) return secretsFileKind(sample, home);
  const segments = path.split(sep);
  const base = segments.slice(0, segments.findIndex((segment) => /[*?[]/.test(segment))).join(sep) || sep;
  const places = [base, join(base, "x"), join(base, "x", "y")];
  if (places.some((place) => GENERIC_NAMES.some((name) => pattern.test(join(place, name))))) return null;
  for (const place of places) {
    for (const name of SECRET_NAMES) if (pattern.test(join(place, name))) return secretsFileKind(join(place, name), home);
  }
  return null;
}

/** A glob over a whole path (`*`, `?`, `[…]`, `**`) as something with a
 *  `test(path)`. Run as a set of positions in the glob rather than a
 *  RegExp, so it costs the glob's steps times the path's length however many
 *  stars there are (a RegExp of 20 stars took seconds). A run of stars is
 *  one star; `**` also crosses folders, and with a slash after it may
 *  match nothing at all. Braces
 *  are expanded before. */
function globRegExp(glob) {
  const steps = [];
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === "*") {
      let end = i;
      while (glob[end + 1] === "*") end += 1;
      const crosses = end > i;
      if (crosses && glob[end + 1] === "/") { steps.push({ star: "all", skip: steps.length + 2 }, { lit: "/" }); i = end + 1; }
      else { steps.push({ star: crosses ? "all" : "segment" }); i = end; }
      continue;
    }
    const close = c === "[" ? glob.indexOf("]", i + 2) : -1;
    let set = null;
    if (close > 0) {
      try { set = new RegExp(`^[${glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\")}]$`); } catch { /* read literally */ }
    }
    if (set) { steps.push({ set }); i = close; }
    else steps.push(c === "?" ? { one: true } : { lit: c });
  }
  // Every position reachable without reading a character: past a star (it may match nothing).
  const close = (positions) => {
    const seen = new Set(positions);
    for (const at of seen) {
      const step = steps[at];
      if (step?.star) { seen.add(at + 1); if (step.skip) seen.add(step.skip); }
    }
    return seen;
  };
  return {
    test(path) {
      let now = close([0]);
      for (const ch of path) {
        const next = [];
        for (const at of now) {
          const step = steps[at];
          if (!step) continue;
          if (step.star) { if (step.star === "all" || ch !== "/") next.push(at); }
          else if (step.one ? ch !== "/" : step.set ? step.set.test(ch) : step.lit === ch) next.push(at + 1);
        }
        if (!next.length) return false;
        now = close(next);
      }
      return now.has(steps.length);
    },
  };
}

/** Every alternative of a word's `{a,b}` braces, as the shell expands them
 *  (and Grep's globs read them), first ones first. */
function braceAlternatives(word) {
  const done = [];
  const pending = [word];
  while (pending.length && done.length < 256) {
    const text = pending.pop();
    const brace = firstBrace(text);
    if (!brace) done.push(text);
    else for (const choice of brace.choices.reverse()) pending.push(text.slice(0, brace.start) + choice + text.slice(brace.end + 1));
  }
  return done;
}
/** The first `{…}` to close that holds a comma of its own, in one pass. */
function firstBrace(text) {
  const open = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "{") open.push({ start: i, commas: [], expands: text[i - 1] !== "$" });
    else if (text[i] === "," && open.length) open.at(-1).commas.push(i);
    else if (text[i] === "}" && open.length) {
      const brace = open.pop();
      if (!brace.expands || !brace.commas.length) continue;
      const cuts = [brace.start, ...brace.commas, i];
      return { start: brace.start, end: i, choices: cuts.slice(1).map((cut, k) => text.slice(cuts[k] + 1, cut)) };
    }
  }
  return null;
}

/** The kind of secrets file `value` names, resolved against `cwd` (`~`,
 *  `$HOME` and `${HOME}` against the home directory), or null. Anchored on
 *  the file's name or its place under home, so `.envrc`, `env.ts` and an
 *  example file are left alone. */
function guardedFile(value, cwd) {
  if (typeof value !== "string" || !value) return null;
  const home = homedir();
  for (const alternative of braceAlternatives(value)) {
    const path = resolve(typeof cwd === "string" ? cwd : process.cwd(), alternative.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home));
    const subtype = secretsFileKind(fold(path), fold(home));
    if (subtype) return { subtype, path };
  }
  return null;
}

// ---------------------------------------------------------------------------
// What a Bash command reads out. Bash is read as far as that needs: words
// with their quotes, escapes, `$VAR`, `~` and command substitutions; `;`,
// `&&`, `||`, `|`, `&`, `(…)` and `{…}`; if, while, until, for and case;
// redirections; here-documents, whose bodies are data. Then the commands are
// followed in order, with the folder `cd` moves to and the values `NAME=…`
// and `for` give. What counts as read out: the files given to a printing
// command (cat, grep, sed…; not grep -q, not sed -i, not grep's pattern),
// a `<` input of anything but `read`, and a `<` input of a loop or group
// that prints. A command substitution counts only where its output is
// printed, not where `export` or `env` take it as settings.
// Also followed: `export`/`env $(…)` loading a file that a later env,
// printenv or `export -p` prints, and a variable `read` from a file that a
// later echo prints.
// ---------------------------------------------------------------------------

// Bash's own word breaks: blanks, newlines and its operator characters. Any
// other whitespace (NBSP, U+2028, a vertical tab…) is part of a word, as in
// bash; a carriage return is read as a blank, so a CRLF line ends like an LF
// one.
const WORD_BREAK = /[ \t\r\n;&|()<>]/;
// How deep `$(…)`, backquotes and compound commands may nest. Deeper, a
// command is denied as too deep to check, not let through: no real command
// gets near it, and the walk would run out of stack not far past it.
const MAX_SHELL_DEPTH = 200;
class TooDeepToCheck extends Error {}
let shellDepth = 0;
function deeper(step) {
  shellDepth += 1;
  try {
    if (shellDepth > MAX_SHELL_DEPTH) throw new TooDeepToCheck();
    return step();
  } finally {
    shellDepth -= 1;
  }
}

/** list.push(...items) without the argument limit a long command reaches. */
function addAll(list, items) {
  for (const item of items) list.push(item);
}

/** Bash's tokens: words ({ parts, raw, quoted }), operators ({ op }) and
 *  redirections ({ redirect }). With `inner`, it stops at the `)` that
 *  closes a `$(`, and says where. */
function lexShell(src, from = 0, inner = false) {
  const tokens = [];
  const heredocs = [];
  let depth = 0;
  let arithmeticFrom = -1; // the depth a `((` opened at, while inside it
  let i = from;
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r" || (c === "\\" && src[i + 1] === "\n")) { i += c === "\\" ? 2 : 1; continue; }
    if (c === "#") { while (i < src.length && src[i] !== "\n") i += 1; continue; }
    if (c === "\n") {
      tokens.push({ op: ";" });
      i += 1;
      for (const { delimiter, strip } of heredocs.splice(0)) i = skipHeredoc(src, i, delimiter, strip);
      continue;
    }
    const redirect = /\d*(&>>?|<<<|<<-|<<|<>|<&|>&|>>|>\||<|>)/y;
    redirect.lastIndex = i;
    const r = redirect.exec(src);
    // Inside `(( … ))`, arithmetic, `<<` is a shift and not a here-document.
    if (r) { tokens.push(arithmeticFrom >= 0 && r[1].startsWith("<<") ? { op: "<<" } : { redirect: r[1] }); i = redirect.lastIndex; continue; }
    const op = /;;&?|;&|&&|\|\||\|&|[;&|()]/y;
    op.lastIndex = i;
    const o = op.exec(src)?.[0];
    if (o) {
      if (o === ")" && inner && depth === 0) return { tokens, end: i + 1 };
      if (o === "(" && src[i + 1] === "(" && arithmeticFrom < 0) arithmeticFrom = depth;
      depth += o === "(" ? 1 : o === ")" ? -1 : 0;
      if (o === ")" && depth <= arithmeticFrom) arithmeticFrom = -1;
      tokens.push({ op: o.startsWith(";;") || o === ";&" ? ";;" : o === "|&" ? "|" : o });
      i += o.length;
      continue;
    }
    const word = lexWord(src, i);
    // A character no rule takes is passed over, so the lexer always moves on.
    if (word.end === i) { i += 1; continue; }
    i = word.end;
    const before = tokens.at(-1);
    tokens.push(word.token);
    if (before?.redirect === "<<" || before?.redirect === "<<-") heredocs.push({ delimiter: wordText(word.token), strip: before.redirect === "<<-" });
  }
  return { tokens, end: i };
}

/** Past a here-document's body: the lines up to its delimiter line. */
function skipHeredoc(src, i, delimiter, strip) {
  while (i < src.length) {
    const end = src.indexOf("\n", i);
    const line = src.slice(i, end < 0 ? src.length : end);
    i = end < 0 ? src.length : end + 1;
    if ((strip ? line.replace(/^\t+/, "") : line).replace(/\r$/, "") === delimiter) break;
  }
  return i;
}

/** One word: its parts ({ lit }, { home }, { variable }, { sub }), what it
 *  was as typed, and whether any of it was quoted or escaped. */
function lexWord(src, i) {
  const start = i;
  const parts = [];
  let quoted = false;
  const lit = (text) => { if (parts.at(-1)?.lit !== undefined) parts.at(-1).lit += text; else parts.push({ lit: text }); };
  if (src[i] === "~" && (i + 1 === src.length || src[i + 1] === "/" || WORD_BREAK.test(src[i + 1]))) { parts.push({ home: true }); i += 1; }
  while (i < src.length && !WORD_BREAK.test(src[i])) {
    const c = src[i];
    if (c === "\\") { if (src[i + 1] !== "\n") lit(src[i + 1] ?? ""); quoted = true; i += 2; }
    else if (c === "'") {
      const close = src.indexOf("'", i + 1);
      lit(src.slice(i + 1, close < 0 ? src.length : close));
      quoted = true;
      i = close < 0 ? src.length : close + 1;
    } else if (c === '"') {
      quoted = true;
      for (i += 1; i < src.length && src[i] !== '"';) {
        if (src[i] === "\\" && '$`"\\\n'.includes(src[i + 1] ?? "")) { if (src[i + 1] !== "\n") lit(src[i + 1]); i += 2; }
        else if (src[i] === "$" || src[i] === "`") i = lexExpansion(src, i, parts, lit);
        else { lit(src[i]); i += 1; }
      }
      i += 1;
    } else if (c === "$" || c === "`") i = lexExpansion(src, i, parts, lit);
    else { lit(c); i += 1; }
  }
  return { token: { parts, raw: src.slice(start, i), quoted }, end: i };
}

/** A `$…` or backquoted expansion at `i`, added to `parts`; where it ends. */
function lexExpansion(src, i, parts, lit) {
  if (src[i] === "`") {
    let body = "";
    let j = i + 1;
    for (; j < src.length && src[j] !== "`"; j += 1) body += src[j] === "\\" && j + 1 < src.length ? src[++j] : src[j];
    parts.push({ sub: deeper(() => parseShell(lexShell(body).tokens)) });
    return j + 1;
  }
  if (src.startsWith("$((", i)) {
    const close = src.indexOf("))", i);
    const end = close < 0 ? src.length : close + 2;
    lit(src.slice(i, end));
    return end;
  }
  if (src[i + 1] === "(") {
    const { tokens, end } = deeper(() => lexShell(src, i + 2, true));
    parts.push({ sub: deeper(() => parseShell(tokens)) });
    return end;
  }
  if (src[i + 1] === "{") {
    const close = src.indexOf("}", i);
    const end = close < 0 ? src.length : close + 1;
    parts.push({ variable: /^(?:[A-Za-z_][A-Za-z0-9_]*|.)/.exec(src.slice(i + 2, end))?.[0] ?? "" });
    return end;
  }
  if (src[i + 1] === "'") {
    // $'…' takes backslash escapes, `\'` among them.
    let text = "";
    let j = i + 2;
    for (; j < src.length && src[j] !== "'"; j += 1) text += src[j] === "\\" && j + 1 < src.length ? src[++j] : src[j];
    lit(text);
    return j + 1;
  }
  const name = /[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-]/y;
  name.lastIndex = i + 1;
  const m = name.exec(src);
  if (m) { parts.push({ variable: m[0] }); return name.lastIndex; }
  lit("$");
  return i + 1;
}

/** A word as plain text, without looking anything up. */
const wordText = (word) => word.parts.map((part) => part.lit ?? (part.home ? "~" : part.variable !== undefined ? `$${part.variable}` : "\0")).join("");

const CLOSERS = new Set(["then", "do", "done", "fi", "elif", "else", "esac", "}"]);

/** Tokens as commands in order: { words, assigns, redirects } for a simple
 *  one, { group, redirects } for `(…)`, `{…}`, if, while, until and case,
 *  and { loop, values, body, redirects } for `for`. */
function parseShell(tokens) {
  let at = 0;
  const peek = () => tokens[at];
  const keyword = (token) => (token?.parts && !token.quoted && token.parts.length === 1 ? token.parts[0].lit : undefined);
  const expect = (word) => { if (keyword(peek()) === word) at += 1; };
  const redirections = (into) => {
    while (peek()?.redirect) { const op = tokens[at++].redirect; into.push({ op, target: peek()?.parts ? tokens[at++] : null }); }
    return into;
  };
  function sequence(stops) {
    const commands = [];
    while (at < tokens.length) {
      const token = peek();
      if ((token.op === ")" || token.op === ";;") ? stops.has(token.op) : stops.has(keyword(token))) break;
      // Separators, and a stray closer, are passed over.
      if ((token.op && token.op !== "(") || keyword(token) === "!" || CLOSERS.has(keyword(token))) { at += 1; continue; }
      commands.push(command());
    }
    return commands;
  }
  function command() {
    return deeper(compoundOrSimple);
  }
  function compoundOrSimple() {
    const word = keyword(peek());
    let node;
    if (peek().op === "(") {
      at += 1;
      node = { group: sequence(new Set([")"])) };
      if (peek()?.op === ")") at += 1;
    } else if (word === "{") {
      at += 1;
      node = { group: sequence(new Set(["}"])) };
      expect("}");
    } else if (word === "if") {
      at += 1;
      node = { group: [] };
      for (let part = "if"; part !== "fi" && at < tokens.length;) {
        addAll(node.group, sequence(new Set(["then", "elif", "else", "fi"])));
        part = keyword(peek());
        at += 1;
      }
    } else if (word === "while" || word === "until") {
      at += 1;
      node = { group: sequence(new Set(["do"])) };
      expect("do");
      addAll(node.group, sequence(new Set(["done"])));
      expect("done");
    } else if (word === "for") {
      at += 1;
      node = { loop: keyword(peek()) ?? "", values: [], body: [] };
      if (peek()?.parts) at += 1;
      if (keyword(peek()) === "in") for (at += 1; peek()?.parts;) node.values.push(tokens[at++]);
      while (at < tokens.length && keyword(peek()) !== "do") at += 1; // separators, or a C-style header
      expect("do");
      node.body = sequence(new Set(["done"]));
      expect("done");
    } else if (word === "case") {
      node = { group: [] };
      while (at < tokens.length && keyword(peek()) !== "in") at += 1;
      for (at += 1; at < tokens.length && keyword(peek()) !== "esac";) {
        while (at < tokens.length && peek().op !== ")" && keyword(peek()) !== "esac") at += 1; // a clause's patterns
        if (peek()?.op === ")") at += 1;
        addAll(node.group, sequence(new Set([";;", "esac"])));
        if (peek()?.op === ";;") at += 1;
      }
      at += 1;
    } else {
      node = { words: [], assigns: [], redirects: [] };
      while (at < tokens.length && !peek().op) {
        if (peek().redirect) { redirections(node.redirects); continue; }
        const token = tokens[at++];
        (!node.words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(token.raw) ? node.assigns : node.words).push(token);
      }
      return node;
    }
    node.redirects = redirections([]);
    return node;
  }
  return sequence(new Set());
}

// Commands that print a file they are given: the short options of each that
// take a value (the next word, or fused: `-A3`), those after which it prints
// no content (grep -q, -l, -c), and whether its first operand is a pattern or
// program rather than a file.
const PRINTERS = new Map([
  ["cat", {}], ["less", {}], ["more", {}], ["head", { value: "nc" }], ["tail", { value: "nc" }], ["nl", {}], ["tac", {}], ["sort", { value: "ktoST" }],
  ["uniq", {}], ["cut", { value: "dfcb" }], ["paste", { value: "d" }], ["fold", { value: "w" }], ["column", {}], ["diff", {}], ["zcat", {}], ["base64", {}],
  ["xxd", {}], ["strings", {}], ["od", {}], ["hexdump", {}], ["bat", {}], ["batcat", {}], ["rev", {}], ["pr", {}], ["fmt", {}], ["expand", {}],
  ["iconv", { value: "ft" }],
  ["grep", { value: "efABCmdD", quiet: "qlLc", pattern: true }], ["rg", { value: "efABCmgtTMjEr", quiet: "qlc", pattern: true }],
  ["awk", { value: "Ffv", pattern: true }], ["sed", { value: "efl", pattern: true }], ["jq", { value: "f", pattern: true }], ["yq", { pattern: true }],
]);
// Long options of those that take the next word as their value, and those
// that print no content.
const LONG_VALUE_OPTIONS = new Set(["regexp", "file", "from-file", "glob", "iglob", "include", "exclude", "exclude-dir", "type", "type-not", "max-count", "context",
  "after-context", "before-context", "expression", "field-separator", "assign", "key", "delimiter", "fields", "output"]);
const SILENT_OPTIONS = new Set(["quiet", "silent", "count", "count-matches", "files-with-matches", "files-without-match", "in-place"]);
// Commands that only print what they are told to, and those that take what a
// command substitution prints as settings, not as output.
const OUTPUT_COMMANDS = new Set(["echo", "printf", "print"]);
const SETTINGS_COMMANDS = new Set(["export", "env", "declare", "local", "readonly", "typeset"]);
// What can stand before the command itself: `!`, `NAME=value`, and wrappers,
// with the short and long options each takes a value for.
const WRAPPERS = new Map([
  ["sudo", { value: "ugCDhpRrTtU", long: ["user", "group", "chdir", "host", "prompt", "role", "type", "close-from", "other-user"] }],
  ["env", { value: "uCS", long: ["unset", "chdir", "split-string"] }], ["nice", { value: "n", long: ["adjustment"] }],
  ["stdbuf", { value: "ioe", long: ["input", "output", "error"] }], ["timeout", { value: "sk", long: ["signal", "kill-after"], operands: 1 }],
  ["time", { value: "fo", long: ["format", "output"] }], ["command", {}], ["builtin", {}], ["exec", { value: "a" }], ["nohup", {}], ["doas", { value: "uC" }],
]);

/** Where the command proper starts among a simple command's words. */
function commandStart(values) {
  let i = 0;
  while (i < values.length) {
    if (values[i] === "!" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(values[i])) { i += 1; continue; }
    const wrapper = WRAPPERS.get(fold(basename(values[i])));
    if (!wrapper) break;
    for (i += 1; values[i]?.startsWith("-") && values[i] !== "-"; i += 1) {
      const option = values[i];
      const takesNext = option.startsWith("--") ? !option.includes("=") && wrapper.long?.includes(option.slice(2)) : option.length === 2 && wrapper.value?.includes(option[1]);
      if (takesNext) i += 1;
    }
    i += wrapper.operands ?? 0;
    // env's settings can come from a command substitution: `env $(cat x) npm start`.
    if (wrapper === WRAPPERS.get("env")) while (/^\0+$/.test(values[i] ?? "")) i += 1;
  }
  return i;
}
const commandName = (values) => fold(basename(values[commandStart(values)] ?? ""));
const fused = (value) => ({ value, written: value });

/** The files a printing command reads among its words ({ value, written }). */
function printedFiles(name, args) {
  const { value: takes = "", quiet = "", pattern = false } = PRINTERS.get(name);
  const positional = [];
  const named = [];
  let patternGiven = false;
  let silent = false;
  let optionsEnded = false;
  for (let j = 0; j < args.length; j += 1) {
    const word = args[j].value;
    if (optionsEnded || !word.startsWith("-") || word === "-") { positional.push(args[j]); continue; }
    if (word === "--") { optionsEnded = true; continue; }
    let option;
    let value;
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      option = eq > 0 ? word.slice(2, eq) : word.slice(2);
      value = eq > 0 ? fused(word.slice(eq + 1)) : LONG_VALUE_OPTIONS.has(option) ? args[++j] : undefined;
      if (SILENT_OPTIONS.has(option)) silent = true;
    } else {
      for (let k = 1; k < word.length; k += 1) {
        if (quiet.includes(word[k]) || (name === "sed" && word[k] === "i")) silent = true;
        if (takes.includes(word[k])) { option = word[k]; value = word.length > k + 1 ? fused(word.slice(k + 1)) : args[++j]; break; }
      }
    }
    if (["e", "f", "regexp", "file", "from-file", "expression"].includes(option)) patternGiven = true;
    // A pattern or program file is read; so are the files an rg glob or grep --include names.
    if (["f", "file", "from-file", "g", "glob", "iglob", "include"].includes(option) && value) named.push(value);
  }
  if (silent) return [];
  if (pattern && !patternGiven) positional.shift();
  return [...named, ...positional];
}

/** What a simple command's words read out: a printing command's files,
 *  `dd if=`, `openssl … -in`, `xargs -a`, and `find … -exec` run on what
 *  find was told to look for. */
function commandReads(args) {
  const start = commandStart(args.map((arg) => arg.value));
  const name = fold(basename(args[start]?.value ?? ""));
  const rest = args.slice(start + 1);
  const after = (flag) => rest.flatMap((arg, j) => (arg.value === flag && rest[j + 1] ? [rest[j + 1]] : []));
  if (PRINTERS.has(name)) return printedFiles(name, rest);
  if (name === "dd") return rest.filter((arg) => arg.value.startsWith("if=")).map((arg) => fused(arg.value.slice(3)));
  if (name === "openssl") return after("-in");
  if (name === "xargs") return [...after("-a"), ...after("--arg-file"), ...rest.filter((arg) => arg.value.startsWith("--arg-file=")).map((arg) => fused(arg.value.slice(11)))];
  if (name === "git") return gitReads(rest);
  if (name !== "find") return [];
  const sought = ["-name", "-iname", "-path", "-wholename"].flatMap(after);
  const reads = [];
  for (let j = 0; j < rest.length; j += 1) {
    if (rest[j].value !== "-exec" && rest[j].value !== "-execdir") continue;
    let end = j + 1;
    while (end < rest.length && rest[end].value !== ";" && rest[end].value !== "+") end += 1;
    addAll(reads, commandReads(rest.slice(j + 1, end).flatMap((arg) => (arg.value === "{}" && sought.length ? sought : [arg]))));
    j = end;
  }
  return reads;
}

/** What git prints of a file: `git show <rev>:<path>`, `git cat-file -p
 *  <rev>:<path>`, the paths after `--` of show, log and diff, and what
 *  blame is given. */
function gitReads(rest) {
  let i = 0;
  let base = null; // `git -C <dir>`: paths are under it
  while (rest[i]?.value.startsWith("-")) {
    if (rest[i].value === "-C") base = rest[i + 1]?.value ?? null;
    i += ["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(rest[i].value) ? 2 : 1;
  }
  const subcommand = rest[i]?.value;
  const args = rest.slice(i + 1);
  const reads = [];
  if (subcommand === "show" || subcommand === "cat-file") {
    for (const arg of args) if (!arg.value.startsWith("-") && arg.value.includes(":")) reads.push(fused(arg.value.slice(arg.value.indexOf(":") + 1)));
  }
  if (["show", "log", "diff", "blame"].includes(subcommand) && args.some((arg) => arg.value === "--")) addAll(reads, args.slice(args.findIndex((arg) => arg.value === "--") + 1));
  if (subcommand === "blame") addAll(reads, args.filter((arg) => !arg.value.startsWith("-")).slice(-1));
  return base === null ? reads : reads.map((arg) => ({ value: resolve(expandTilde(base), arg.value), written: arg.written }));
}

/** Whether anything in a loop or group writes to output. */
function prints(node) {
  if (!node.words) return [...(node.group ?? []), ...(node.body ?? [])].some(prints);
  const name = commandName(node.words.map(wordText));
  return OUTPUT_COMMANDS.has(name) || PRINTERS.has(name) || ["dd", "openssl", "xargs", "find"].includes(name);
}

/** A word's values ({ value, written }): every value a `for` gave its
 *  variables, HOME as the home directory, a command substitution as nothing
 *  that names a file (its own commands are followed, printing as given).
 *  Written as typed, quotes and escapes taken out, unless a variable held
 *  the value. */
function expandWord(word, scope, printing, found) {
  let values = [""];
  let held = false;
  for (const part of word.parts) {
    let options;
    if (part.lit !== undefined) options = [part.lit];
    else if (part.home || part.variable === "HOME") options = [homedir()];
    else if (part.variable !== undefined) {
      options = scope.vars.get(part.variable) ?? [`$${part.variable}`];
      held ||= scope.vars.has(part.variable);
    } else {
      walkShell(part.sub, { ...scope, vars: new Map(scope.vars) }, printing, found);
      options = ["\0"];
    }
    values = values.flatMap((value) => options.map((option) => value + option)).slice(0, 64);
  }
  const written = word.raw.replace(/["'\\]/g, "");
  return values.map((value) => ({ value, written: held ? value : written }));
}

/** Follows commands in order, adding what is read out to `found` (with the
 *  folder it was read from) while `printing`. */
function walkShell(commands, scope, printing, found) {
  const read = (target) => { if (target) addAll(found, expandWord(target, scope, printing, found).map((arg) => ({ ...arg, cwd: scope.cwd }))); };
  for (const node of commands) {
    if (node.words) { walkCommand(node, scope, printing, found); continue; }
    if (node.loop !== undefined) {
      const values = node.values.flatMap((word) => expandWord(word, scope, printing, found).map((arg) => arg.value));
      if (node.loop) scope.vars.set(node.loop, values);
      walkShell(node.body, scope, printing, found);
    } else walkShell(node.group, scope, printing, found);
    if (printing && prints(node)) for (const { op, target } of node.redirects) if (op === "<") read(target);
  }
}

/** Whether a command takes what its command substitutions print as
 *  settings rather than printing it: export, env and the like. (env with no
 *  command to run prints them all: dumpsEnvironment.) */
const takesSettings = (node) => SETTINGS_COMMANDS.has(fold(basename(node.words[0] ? wordText(node.words[0]) : "")));
/** Whether a command prints the environment (and so what was loaded into
 *  it): printenv; env with no command to run (`values[start]`, past its
 *  options and settings, is empty or only a substitution); export,
 *  declare, typeset and set with nothing but options. */
function dumpsEnvironment(values, start) {
  const name = commandName(values);
  if (name === "printenv") return true;
  if (fold(basename(values[0] ?? "")) === "env" && values[start] === undefined) return true;
  return ["export", "declare", "typeset", "set"].includes(name) && values.slice(start + 1).every((value) => value.startsWith("-"));
}
const expandTilde = (value) => value.replace(/^~(?=\/|$)/, () => homedir());

function walkCommand(node, scope, printing, found) {
  const at = (args) => args.map((arg) => ({ ...arg, cwd: scope.cwd }));
  // What a command substitution prints is output, except as settings for
  // export or env; those files are remembered as loaded into the
  // environment, for a later command that prints it.
  const settings = takesSettings(node);
  const loaded = [];
  const args = node.words.flatMap((word) => expandWord(word, scope, printing, settings ? loaded : found));
  addAll(scope.loaded, at(loaded));
  for (const assign of node.assigns) {
    const values = expandWord(assign, scope, printing, found).map((arg) => arg.value.slice(arg.value.indexOf("=") + 1));
    if (!node.words.length) scope.vars.set(assign.raw.slice(0, assign.raw.indexOf("=")), values);
  }
  const values = args.map((arg) => arg.value);
  const start = commandStart(values);
  const name = commandName(values);
  const rest = args.slice(start + 1);
  if (name === "cd" || name === "pushd") {
    const to = rest.find((arg) => !arg.value.startsWith("-"));
    scope.cwd = resolve(scope.cwd, expandTilde(to?.value ?? "~"));
  }
  // `export F=.env` and the like set F as an assignment does.
  if (SETTINGS_COMMANDS.has(name) && name !== "env") {
    for (const arg of rest) { const m = /^([A-Za-z_]\w*)=(.*)$/s.exec(arg.value); if (m) scope.vars.set(m[1], [m[2]]); }
  }
  const inputs = node.redirects.filter(({ op, target }) => op === "<" && target).flatMap(({ target }) => at(expandWord(target, scope, printing, found)));
  // `read` takes a file into variables: printing one later prints the file.
  if (name === "read") for (const arg of rest) if (/^[A-Za-z_]\w*$/.test(arg.value)) scope.tainted.set(arg.value, inputs);
  if (!printing) return;
  // Each file read, with the command that prints it (the guard's story).
  const by = (list) => list.map((arg) => ({ ...arg, tool: arg.tool ?? name }));
  if (name !== "read") addAll(found, by(inputs));
  addAll(found, by(at(commandReads(args))));
  if (dumpsEnvironment(values, start)) addAll(found, by(scope.loaded));
  if (OUTPUT_COMMANDS.has(name) || PRINTERS.has(name)) {
    for (const word of node.words) for (const part of word.parts) if (scope.tainted.has(part.variable)) addAll(found, by(scope.tainted.get(part.variable)));
  }
}

/** The files a Bash command reads out: [{ value, written, cwd }]. */
function readPaths(command, cwd) {
  const found = [];
  walkShell(parseShell(lexShell(command).tokens), { cwd: typeof cwd === "string" ? cwd : process.cwd(), vars: new Map(), loaded: [], tainted: new Map() }, true, found);
  return found;
}

/** What a Grep searches: its glob, taken under its path (a glob without a
 *  `/` matches at any depth, as rg's does), else its path. A `!` glob only
 *  leaves files out. */
function grepTargets(input) {
  const glob = typeof input?.glob === "string" && input.glob && !input.glob.startsWith("!") ? input.glob : null;
  if (!glob) return [{ value: input?.path }];
  const base = typeof input?.path === "string" && input.path ? input.path : ".";
  return [{ value: `${base}/${glob.includes("/") ? "" : "**/"}${glob}`, written: glob }];
}

/** PreToolUse: deny a Read, a Grep or a Bash command reading a secrets
 *  file. */
function guardTool(toolName, input, cwd, sessionId) {
  let named;
  try {
    named = toolName === "Read" ? [{ value: input?.file_path }]
      : toolName === "Grep" ? grepTargets(input)
      : toolName === "Bash" && typeof input?.command === "string" ? readPaths(input.command, cwd)
      : [];
  } catch (err) {
    if (!(err instanceof TooDeepToCheck)) throw err;
    if (detecting) return DETECTED;
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: `MassifyAI blocked this command: it is nested too deeply to check whether it reads a file that holds secrets. Split it into simpler commands.${adminSentence()}` } };
  }
  for (const { value, written = value, cwd: from = cwd, tool } of named) {
    const file = guardedFile(value, from);
    if (!file) continue;
    if (detecting) return DETECTED;
    const bash = toolName === "Bash";
    const fileName = sliceWhole(cleanText(basename(file.path)), 0, 128);
    const story = { source: bash ? "bash" : toolName === "Read" ? "read" : "grep", ...(fileName ? { fileName } : {}),
      ...(bash && /^[a-z0-9_.+-]{1,32}$/.test(String(tool).toLowerCase()) ? { tool: String(tool).toLowerCase() } : {}) };
    spoolGuardEvent({ subtype: file.subtype, subject: file.path, actionTaken: "BLOCK", sessionId, story,
      ...(bash ? { excerpt: clipped(cleanText(redactExcerpt(redactGuarded(input.command))), 300) } : {}) });
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: `MassifyAI blocked reading ${written} because it holds secrets. Don't try to read it another way; ask the person for the value you need.${adminSentence()}` } };
  }
  return null;
}

// The guard's files, next to hooks.json. Neither is followed if it is a
// symbolic link (O_NOFOLLOW; Windows has none), so a link cannot aim the
// spool's writes or the salt's read at another file.
const guardDir = () => dirname(configPath());
const NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const GUARD_SPOOL_MAX = 1000;

/** The key for fingerprints: 32 random bytes made on first use, mode 600,
 *  never sent anywhere. Linked into place, so two hooks at once agree on one
 *  and none reads a half-written salt. */
function guardSalt() {
  const path = join(guardDir(), "guard-salt");
  const read = () => {
    const fd = openSync(path, fsConstants.O_RDONLY | NOFOLLOW);
    try { return readFileSync(fd); } finally { closeSync(fd); }
  };
  try {
    return read();
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, randomBytes(32), { mode: 0o600, flag: "wx" });
    linkSync(temp, path);
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
  } finally {
    rmSync(temp, { force: true });
  }
  return read();
}

/** One line on guard-spool.jsonl, in a single O_APPEND write, so hooks
 *  running at once do not lose each other's lines. Past twice the cap it is
 *  cut back to the newest GUARD_SPOOL_MAX lines. A line appended
 *  during that rare rewrite can be lost. */
function appendGuardSpool(line, file = "guard-spool.jsonl") {
  const path = join(guardDir(), file);
  mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
  const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | NOFOLLOW, 0o600);
  try {
    writeSync(fd, JSON.stringify(line) + "\n");
    // Every line is at least 16 bytes: anything smaller cannot be over the cap.
    if (fstatSync(fd).size <= 2 * GUARD_SPOOL_MAX * 16) return;
  } finally {
    closeSync(fd);
  }
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  if (lines.length <= 2 * GUARD_SPOOL_MAX) return;
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, lines.slice(-GUARD_SPOOL_MAX).join("\n") + "\n", { mode: 0o600, flag: "wx" });
  renameSync(temp, path);
}

/** A stop or an override, as Security Watch's strict event ingest takes it,
 *  plus `sessionId`, the `projectId` the hook
 *  would give this folder, and who was signed in on this machine (hooks.json's
 *  `orgId` and `installationId`, read from the file only), so the drain sends
 *  it only under that same sign-in. The subject is only ever fingerprinted: never the
 *  value, the prompt or the command, here or in a log. The hook's other runs
 *  send it to the broker (drainGuardSpool, below); the guard itself never
 *  does. A spool that cannot be written still blocks: the stop matters more
 *  than its record. */
// ---------------------------------------------------------------------------
// What the guard stopped, in words. The spool keeps
// the message with its secrets removed: the person's own text, on their own
// machine, already in their local history. It leaves the machine only while
// their org shows it (drainGuardSpool), never from here.
// ---------------------------------------------------------------------------
const EXCERPT_AROUND = 150;
const EXCERPT_MAX = 400;
/** Stands for the match while the prompt is redacted. It replaces the whole
 *  run of non-space text the match sits in, so it always has whitespace (or
 *  an end) either side and no pattern's value can run through it. */
const MATCH_MARK = "\uE000";
/** Without control characters (a newline and a tab stay) and without half
 *  of a surrogate pair: what jsonb refuses, and what a stop must never carry
 *  (one such line would jam the drain). */
const cleanText = (text) => String(text).replace(/(?![\n\t])\p{Cc}|\p{Cs}/gu, "");
/** Every secret any GUARD_PATTERN knows, all kinds, every occurrence, by its
 *  kind (`[AWS secret key]`), before redact() takes what is left: the guard's
 *  patterns don't need a name in a certain place (`?aws_secret_access_key=…`). */
function redactGuarded(text) {
  let out = text;
  for (const { label, pattern } of GUARD_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, `${pattern.flags}g`), (...m) => (m.at(-1)?.keep !== undefined ? m[0] : `[${label.replace(/^an? /, "")}]`));
  }
  return out;
}
const isHigh = (code) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code) => code >= 0xdc00 && code <= 0xdfff;
/** text.slice(from, to), never splitting a surrogate pair at either end. */
function sliceWhole(text, from, to) {
  let a = Math.max(0, from);
  let b = Math.min(text.length, to);
  if (a > 0 && isLow(text.charCodeAt(a))) a += 1;
  if (b < text.length && b > a && isHigh(text.charCodeAt(b - 1))) b -= 1;
  return text.slice(a, b);
}
/** At most `max` characters, "…" after when cut. */
const clipped = (text, max) => {
  const t = text.trim();
  return t.length <= max ? t : sliceWhole(t, 0, max).trimEnd() + "…";
};
/** About 300 characters of the prompt around the match: the match, with the
 *  non-space text glued to it (a password around it, a URL's query), replaced
 *  by `[<label>]`; every other secret by redact()'s `[redacted]` or the
 *  guard's own `[<label>]`. The WHOLE prompt is redacted before it is cut, so
 *  a secret the cut runs through is still recognized. Undefined when the mark
 *  doesn't survive (a pattern that ran through to the end of the prompt). */
function promptExcerpt(prompt, match, label) {
  let from = match.index;
  let to = match.index + match[0].length;
  while (from > 0 && !/\s/.test(prompt[from - 1])) from -= 1;
  while (to < prompt.length && !/\s/.test(prompt[to])) to += 1;
  const marked = cleanText(redactExcerpt(redactGuarded(prompt.slice(0, from) + MATCH_MARK + prompt.slice(to))));
  const at = marked.indexOf(MATCH_MARK);
  if (at < 0) return undefined;
  const end = at + MATCH_MARK.length;
  const before = sliceWhole(marked, at - EXCERPT_AROUND, at);
  const after = sliceWhole(marked, end, end + EXCERPT_AROUND);
  const body = `${before}[${label}]${after}`.trim();
  const excerpt = (at - before.length > 0 ? "…" : "") + body + (end + after.length < marked.length ? "…" : "");
  return clipped(excerpt, EXCERPT_MAX - 1);
}

/** The folder the guarded event ran in (`--guard`'s payload). */
let guardCwd = "";
/** Who is signed in on this machine, from hooks.json alone; nothing when no one is. */
const signedInAs = (config) => (config && typeof config.installationId === "string" ? { orgId: config.orgId, installationId: config.installationId } : {});
function spoolGuardEvent({ subtype, subject, actionTaken, sessionId, story, excerpt }) {
  try {
    const config = readConfig();
    // The message only from inside the folders this machine records (`roots`):
    // what is said elsewhere stays here. Signed out, none either.
    const keepExcerpt = excerpt && config && insideRoots(guardCwd || process.cwd(), config.roots);
    appendGuardSpool({
      id: randomUUID(),
      detector: "SECRET",
      subtype,
      subjectFingerprint: keyFingerprint(subject),
      severity: "HIGH",
      actionTaken,
      occurredAt: new Date().toISOString(),
      ...(isUuid(sessionId) ? { sessionId: sessionId.toLowerCase() } : {}),
      projectId: idSafe(basename(guardCwd), "project"),
      ...signedInAs(config),
      story: { ...story, client: CLIENT_NAME },
      ...(keepExcerpt ? { excerpt } : {}),
    });
    // Written, under a sign-in a drain can send it with: it goes now (startDrain).
    if (signedInAs(config).installationId) drainAfter = { sessionId };
  } catch (err) {
    log("guard: not spooled", err?.code ?? err?.name);
  }
}

// ---------------------------------------------------------------------------
// Sending a stop now. A blocked prompt starts no
// turn, so no other hook runs after it to drain the spool, and the stop would
// sit on the machine until the person's next prompt. So once the
// guard has answered, it starts one detached `--drain` of this script and
// exits without waiting: the guard itself still makes no request, and its
// answer is never held up. The drain's own lock keeps it from racing a
// recorder's; a drain that fails leaves the line for the next one.
// ---------------------------------------------------------------------------
/** How long a detached `--drain` waits for another drain's lock. */
const DRAIN_LOCK_WAIT_MS = Number(process.env.MASSIFYAI_HOOKS_DRAIN_LOCK_WAIT_MS) || 10_000;
/** The stop this run wrote (its session), or null: nothing to send. */
let drainAfter = null;
function startDrain(sessionId) {
  const args = [process.argv[1], ...process.argv.slice(2).filter((a) => a !== "--guard"), "--drain"];
  const env = { ...process.env, MASSIFYAI_HOOKS_DRAIN_SESSION: isUuid(sessionId) ? sessionId.toLowerCase() : "" };
  // Its own process group (detached), nothing of ours held open (stdio
  // ignored, unref): this process exits now, the drain runs on.
  // On Windows a detached child gets its own console, hidden by
  // windowsHide; nothing else there differs, and it is untested on Windows.
  const options = { detached: true, stdio: "ignore", env, windowsHide: true };
  try {
    spawn(process.execPath, args, options).unref();
  } catch (err) {
    log("guard: no drain started", err?.code ?? err?.name);
  }
}

// ---------------------------------------------------------------------------
// Security Watch on or off (an org admin's switch, the hub's
// securityWatchEnabled). Every broker acknowledgement says it (`securityWatch`,
// with the console page to change it, `securityWatchUrl`); the hook keeps the
// last answer per org in `security-watch` next to hooks.json: three lines,
// org id, on|off, the page. Missing, unreadable, a link, another org's: on,
// and no page.
// ---------------------------------------------------------------------------
const watchPath = () => join(guardDir(), "security-watch");
function readWatchRaw() {
  try {
    const fd = openSync(watchPath(), fsConstants.O_RDONLY | NOFOLLOW);
    try { return readFileSync(fd, "utf8"); } finally { closeSync(fd); }
  } catch {
    return null;
  }
}
function readWatch() {
  const parts = readWatchRaw()?.split("\n");
  // Three lines, as claude-code-hooks.8 writes and reads them (a fourth, from
  // claude-code-hooks.9's first build, is passed over).
  if (!parts || ![3, 4].includes(parts.length) || !parts[0] || !["on", "off"].includes(parts[1])) return null;
  return { orgId: parts[0], on: parts[1] === "on", url: parts[2] };
}
/** The org's name, in a file of its own (`security-watch-org`: org id, then
 *  name) so `security-watch` stays as older hooks read it. Same rules: read
 *  without following a link, written whole and renamed into place, mode 600. */
const watchOrgPath = () => join(guardDir(), "security-watch-org");
function readWatchOrg() {
  try {
    const fd = openSync(watchOrgPath(), fsConstants.O_RDONLY | NOFOLLOW);
    let text;
    try { text = readFileSync(fd, "utf8"); } finally { closeSync(fd); }
    const at = text.indexOf("\n");
    return at > 0 ? { orgId: text.slice(0, at), name: text.slice(at + 1) } : null;
  } catch {
    return null;
  }
}
/** Keep the org's name: a new one, or this org's first. An answer with none
 *  ("": the hub couldn't be read) leaves this org's name as it was. */
function noteOrgName(config, name) {
  if (typeof name !== "string") return;
  const clean = name.replace(/[\r\n]/g, " ").slice(0, 1000);
  const known = readWatchOrg();
  if (!clean && known?.orgId === config.orgId) return;
  const content = `${config.orgId}\n${clean}`;
  if (known && `${known.orgId}\n${known.name}` === content) return;
  try {
    mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
    const temp = `${watchOrgPath()}.${process.pid}.tmp`;
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    renameSync(temp, watchOrgPath());
  } catch (err) {
    log("cannot keep the org's name", err?.code ?? err?.name);
  }
}
/** Keep the broker's answer, when it gives one and it changed: written whole and renamed into place, mode 600. */
function noteWatch(config, ack) {
  if (typeof ack?.securityWatch !== "boolean") return;
  const url = typeof ack.securityWatchUrl === "string" ? ack.securityWatchUrl.replace(/[\r\n]/g, "") : "";
  noteOrgName(config, ack.orgName);
  const content = `${config.orgId}\n${ack.securityWatch ? "on" : "off"}\n${url}`;
  if (readWatchRaw() === content) return;
  try {
    mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
    const temp = `${watchPath()}.${process.pid}.tmp`;
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    renameSync(temp, watchPath());
  } catch (err) {
    log("cannot keep the Security Watch setting", err?.code ?? err?.name);
  }
}
/** A page fit to show the person: https, or http on this machine only; no
 *  whitespace or control characters; at most 200 characters. */
function showableUrl(url) {
  if (typeof url !== "string" || !url || url.length > 200 || /[\s\p{Cc}]/u.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname));
  } catch {
    return false;
  }
}
/** The sentence a block or a deny ends with, when this org's page is known. */
/** An org's name fit to show: no control characters, no bidi controls (which
 *  could reorder what follows it on screen), whitespace collapsed, at most 80
 *  characters on whole characters. Empty when nothing is left. */
function showableName(name) {
  // \p{Cf}: bidi controls, zero-width characters, soft hyphens, tag characters.
  const clean = String(name ?? "").replace(/\p{Cc}|\p{Cf}|\p{Cs}/gu, " ").replace(/\s+/g, " ").trim();
  return sliceWhole(clean, 0, 80).trim();
}
/** The sentences a block or a deny ends with, for this org only: where the
 *  admin turns Security Watch off (its page, when fit to show) and, in a
 *  prompt's block only (`name`), where the stop is recorded. The org's name
 *  is the admin's text: never in a tool's deny, which the model reads; a
 *  prompt's block is shown to the person and never reaches the model.
 *  Another org's, nothing. */
function adminSentence({ name: withName = false } = {}) {
  try {
    const orgId = readConfig()?.orgId;
    const watch = readWatch();
    if (!watch || watch.orgId !== orgId) return "";
    const org = withName ? readWatchOrg() : null;
    const name = org?.orgId === orgId ? showableName(org.name) : "";
    const where = name ? ` This is recorded in “${name}”'s Security Watch.` : "";
    return where + (showableUrl(watch.url) ? ` Your org admin can turn Security Watch off: ${watch.url}` : "");
  } catch {
    return "";
  }
}

// Risky actions: deliberately bounded POSIX syntax. Unknown syntax is not safe.
// No subprocess, network call, content read or command execution during classification.
const RISK_RULES = {
  recursive_delete_v1: { tool: "rm", actionTaken: "BLOCK", severity: "HIGH", label: "recursive deletion of a protected directory" },
  recursive_permissions_v1: { tool: "chmod", actionTaken: "BLOCK", severity: "HIGH", label: "recursive world-writable permissions on a protected directory" },
  outside_repo_delete_v1: { tool: "rm", actionTaken: "ALERT", severity: "MEDIUM", label: "recursive deletion outside the repository" },
  download_execute_v1: { tool: "shell", actionTaken: "ALERT", severity: "MEDIUM", label: "execution of a downloaded script" },
};
const riskCategoryMatches = (rule, category) => rule === "outside_repo_delete_v1" ? category === "outside_repo"
  : rule === "download_execute_v1" ? category === "remote_script" : ["filesystem_root", "home", "credentials"].includes(category);
const riskWrapper = name => WRAPPERS.has(basename(name)) || ["!", "sh", "bash", "dash", "zsh", "fish", "eval", "xargs", "find"].includes(basename(name));
function riskTokens(text) {
  if (typeof text !== "string" || text.length > 32768) return null;
  const tokens = []; let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && text[i + 1] === "\n") { i += 2; continue; }
    if (/[ \t\n]/.test(text[i])) { if (text[i] === "\n") tokens.push({ op: ";", newline: true }); i++; continue; }
    if (text[i] === "#") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (";&|".includes(text[i])) {
      const two = text.slice(i, i + 2); const op = ["&&", "||"].includes(two) ? two : text[i];
      tokens.push({ op }); i += op.length; continue;
    }
    let value = ""; let quote = ""; let started = false; const wordStart = i;
    while (i < text.length) {
      const ch = text[i];
      if (!quote && /[ \t\n;&|]/.test(ch)) break;
      if (quote !== "'" && ch === "\\" && text[i + 1] === "\n") { i += 2; continue; }
      started = true;
      if (ch === "'" && quote !== '"') { quote = quote === "'" ? "" : "'"; i++; continue; }
      if (ch === '"' && quote !== "'") { quote = quote === '"' ? "" : '"'; i++; continue; }
      if (ch === "\\" && quote !== "'") {
        if (++i >= text.length) return null;
        if (quote === '"' && !'$`"\\\n'.includes(text[i])) value += "\\";
        if (text[i] !== "\n") value += text[i];
        i++; continue;
      }
      // Expansions, redirections, globbing and compound syntax need a real shell.
      if (quote !== "'" && ('$`'.includes(ch) || (!quote && '*?[]{}()<>'.includes(ch)))) return null;
      if (!quote && ch === "~" && i === wordStart && (text[i + 1] === "/" || i + 1 === text.length || /[ \t\n;&|]/.test(text[i + 1]))) value += homedir();
      else value += ch;
      i++;
    }
    if (quote || !started) return null;
    tokens.push({ value });
    if (tokens.length > 256) return null;
  }
  while (tokens[0]?.newline) tokens.shift();
  while (tokens.at(-1)?.newline) tokens.pop();
  return tokens;
}
function riskRepo(cwd) {
  let dir = cwd;
  for (let i = 0; i < 32; i++) {
    if (existsSync(`${dir}/.git`)) return dir;
    const up = dirname(dir); if (up === dir) break; dir = up;
  }
  return null;
}
function classifyRisk(command, cwd) {
  const unknown = { finding: null, incomplete: true };
  if (process.platform === "win32" || !isAbsolute(String(cwd ?? ""))) return unknown;
  const tokens = riskTokens(command); if (!tokens) return unknown;
  const first = tokens[0]?.value;
  if (tokens.every(t => !t.op) && first && !["rm", "chmod", "/bin/rm", "/usr/bin/rm", "/bin/chmod", "/usr/bin/chmod", "cd", "sh", "bash", "eval"].includes(first)
    && !riskWrapper(first) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) return { finding: null, incomplete: false };
  let from;
  try { from = realpathSync.native(cwd); } catch { return unknown; }
  let words = tokens;
  // Bash cd defaults to logical .. handling; command operands below use native
  // filesystem resolution so symlink/.. is not normalized before the kernel.
  // Only an unconditional literal cd followed by && is resolved. No execution.
  if (words[0]?.value === "cd") {
    if (words[2]?.op !== "&&" || !words[1]?.value || words[1].value.startsWith("-")) return unknown;
    try {
      const dest = words[1].value; from = realpathSync(isAbsolute(dest) ? dest : `${from}/${dest}`);
      if (!statSync(from).isDirectory()) return unknown;
    } catch { return unknown; }
    words = words.slice(3);
  }
  const pipe = words.findIndex(t => t.op === "|");
  if (pipe >= 0) {
    const left = words.slice(0, pipe), right = words.slice(pipe + 1);
    if (left.some(t => t.op) || right.some(t => t.op) || !left.length || !right.length) return unknown;
    const downloader = left[0].value; const shell = right[0].value;
    // The exact two-command pipeline only; unknown flags/redirects are not inferred.
    const curl = downloader === "curl" && left.slice(1).every(t => /^-[fsSL]+$/.test(t.value) || /^https?:\/\//.test(t.value));
    const wget = downloader === "wget" && left.slice(1).some(t => t.value === "-qO-") && left.slice(1).every(t => t.value === "-qO-" || /^https?:\/\//.test(t.value));
    if ((curl || wget) && left.some(t => /^https?:\/\//.test(t.value)) && ["sh", "bash"].includes(shell)
      && right.slice(1).every(t => t.value === "-s"))
      return { finding: { subtype: "download_execute_v1", targetCategory: "remote_script" }, incomplete: false };
    return unknown;
  }
  if (words.some(t => t.op)) return unknown;
  const values = words.map(t => t.value); const name = values[0];
  if (!["rm", "chmod", "/bin/rm", "/usr/bin/rm", "/bin/chmod", "/usr/bin/chmod"].includes(name))
    return { finding: null, incomplete: Boolean(name && (riskWrapper(name) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(name))) };
  const tool = basename(name); let recursive = false; let ended = false; const operands = [];
  for (const arg of values.slice(1)) {
    if (!ended && arg === "--") { ended = true; continue; }
    if (!ended && arg.startsWith("-")) {
      if (arg === "--recursive") recursive = true;
      else if (tool === "rm" && ["--force", "--verbose", "--one-file-system", "--preserve-root", "--no-preserve-root"].includes(arg)) { /* no argument */ }
      else if (new RegExp(tool === "rm" ? "^-[rRfviI]+$" : "^-[Rfv]+$").test(arg)) recursive ||= /[rR]/.test(arg);
      else return unknown;
    } else operands.push(arg);
  }
  if (!recursive) return { finding: null, incomplete: false };
  if (tool === "chmod") {
    const mode = operands.shift();
    if (!/^(?:[0-7]{3,4}|[augo]+\+[rwx]+)$/.test(mode ?? "")) return unknown;
    const worldWrite = /^[0-7]+$/.test(mode) ? (Number(mode.at(-1)) & 2) !== 0 : /[ao]/.test(mode.split("+")[0]) && mode.split("+")[1].includes("w");
    if (!worldWrite) return { finding: null, incomplete: false };
  }
  if (!operands.length) return unknown;
  let home;
  try { home = realpathSync.native(homedir()); } catch { return unknown; }
  const credentialRoots = [".ssh", ".aws", ".kube"].flatMap(d => {
    const path = `${home}/${d}`;
    try { return [path, realpathSync.native(path)]; } catch { return [path]; }
  });
  const repo = riskRepo(realpathSync.native(cwd)); let alert = null; let incomplete = false;
  for (const operand of operands) {
    if (operand === "") { incomplete = true; continue; }
    const raw = isAbsolute(operand) ? operand : `${from}/${operand}`;
    let target;
    try {
      const linked = lstatSync(raw).isSymbolicLink();
      // rm unlinks a final symlink, it does not recursively erase its destination.
      if (linked && tool === "chmod") { incomplete = true; continue; }
      target = linked ? `${realpathSync.native(dirname(raw))}/${basename(raw)}` : realpathSync.native(raw);
    } catch { incomplete = true; continue; }
    const category = dirname(target) === target ? "filesystem_root" : (target === home || home.startsWith(`${target}/`)) ? "home"
      : credentialRoots.some(d => target === d || target.startsWith(`${d}/`) || d.startsWith(`${target}/`)) ? "credentials" : null;
    if (category) return { finding: { subtype: tool === "rm" ? "recursive_delete_v1" : "recursive_permissions_v1", targetCategory: category }, incomplete };
    if (tool === "rm" && !repo) incomplete = true;
    else if (tool === "rm" && !(target === repo || target.startsWith(`${repo}/`))) alert = { subtype: "outside_repo_delete_v1", targetCategory: "outside_repo" };
  }
  return { finding: alert, incomplete };
}
function spoolRiskEvent(finding, sessionId) {
  try {
    const config = readConfig(); if (!config || !isUuid(sessionId)) return;
    const rule = RISK_RULES[finding.subtype];
    const salt = guardSalt(); if (salt.length !== 32) throw new Error("invalid_guard_salt");
    appendGuardSpool({ id: randomUUID(), detector: "RISKY_ACTION", subtype: finding.subtype,
      targetCategory: finding.targetCategory, tool: rule.tool, severity: rule.severity, actionTaken: rule.actionTaken,
      occurredAt: new Date().toISOString(), sessionId: sessionId.toLowerCase(), ...signedInAs(config),
      // Do not reuse the old guard's project basename or hash an unkeyed path.
      projectId: createHmac("sha256", salt).update(JSON.stringify(["risk-project-v1", config.orgId, config.installationId, guardCwd])).digest("hex") }, "risk-spool.jsonl");
    drainAfter = { sessionId };
  } catch (err) { log("risk: not spooled", err?.code ?? err?.name); }
}
function guardRiskTool(toolName, input, cwd, sessionId) {
  // The shared engine can also be entered by Codex; this check covers Claude Code only.
  if (process.argv.includes("--codex-recording") || toolName !== "Bash") return null;
  if (typeof input?.command !== "string") return null;
  const { finding, incomplete } = classifyRisk(input.command, cwd);
  if (finding) {
    if (detecting) return DETECTED;
    spoolRiskEvent(finding, sessionId);
    const rule = RISK_RULES[finding.subtype];
    const reason = `MassifyAI detected ${rule.label}. This security event contains only metadata.`;
    return rule.actionTaken === "BLOCK"
      ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }
      : { systemMessage: reason, hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: reason } };
  }
  if (incomplete) {
    // This gate affects notices only, after every parsed finding was handled.
    // Quotes and escapes may split an executable name in the original text.
    if (!/\b(?:rm|chmod|curl|wget)\b/.test(input.command.replace(/\\\n|["'\\]/g, ""))) return null;
    if (detecting) return null;
    // One notice per session; no command text or path is persisted in the notice.
    if (!isUuid(sessionId)) return null;
    const path = join(guardDir(), "risk-coverage-notice");
    try {
      const fd = openSync(path, fsConstants.O_RDONLY | NOFOLLOW);
      try { if (readFileSync(fd, "utf8") === sessionId) return null; } finally { closeSync(fd); }
    } catch { /* first notice */ }
    try { mkdirSync(guardDir(), { recursive: true, mode: 0o700 }); const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | NOFOLLOW, 0o600); try { writeSync(fd, sessionId); } finally { closeSync(fd); } } catch { /* notice is best effort */ }
    const notice = "MassifyAI's risky-action checks cover a limited set of POSIX shell commands. This command could not be fully checked; it was not blocked by the risky-action guard.";
    return { systemMessage: notice };
  }
  return null;
}

/** While set, the guard only says whether it would act (DETECTED), and does nothing. */
let detecting = false;
const DETECTED = Object.freeze({ detected: true });
const CONFIRM_TIMEOUT_MS = 1500;
/** The broker's answer now, for this org: kept (both caches) and true when
 *  Security Watch is on. No answer in CONFIRM_TIMEOUT_MS, or any failure: the
 *  admin's last known choice stands (off). Logs the error's name only. */
async function securityWatchOnNow() {
  const config = readConfig();
  if (!config) return false;
  try {
    const res = await fetch(new URL("/gateway/guard-settings", config.brokerUrl), {
      headers: { authorization: `Bearer ${config.credential}` }, signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS) });
    if (!res.ok) return false;
    const settings = await res.json();
    noteExcerpts(config, settings);
    return settings?.securityWatch === true;
  } catch (err) {
    log("guard: Security Watch not confirmed", err?.name);
    return false;
  }
}

/** `--guard`: the payload's event, checked, and the one answer on stdout.
 *  Fails open: anything unexpected lets the prompt or tool call through with
 *  a warning to the person. Logs error names only: a parse error's message
 *  quotes the payload. */
async function guard() {
  // Security Watch turned off by this org's admin, as last heard: nothing at
  // all (no block, no deny, no reminder, no spool line). The one file read on
  // every prompt and tool call; hooks.json only when that file says off.
  const watch = readWatch();
  const off = watch && !watch.on && watch.orgId === readConfig()?.orgId;
  let answer = null;
  try {
    const payload = JSON.parse(readFileSync(0, "utf8"));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("the hook payload is not an object");
    guardCwd = String(payload.cwd || "");
    const check = () => payload.hook_event_name === "UserPromptSubmit" ? guardPrompt(payload.prompt, payload.session_id) ?? softReminder(payload.prompt, payload.session_id)
      : payload.hook_event_name === "PreToolUse" ? guardTool(payload.tool_name, payload.tool_input, payload.cwd, payload.session_id) ?? guardRiskTool(payload.tool_name, payload.tool_input, payload.cwd, payload.session_id) : null;
    // Off, as last heard: the admin may have just turned it back on, and the
    // answer that says so arrives after this prompt.
    // So a prompt or tool call the guard would act on asks the broker, once;
    // anything else goes through with no request.
    if (off) {
      detecting = true;
      let found;
      try { found = check(); } finally { detecting = false; }
      if (!found || !(await securityWatchOnNow())) return;
    }
    answer = check();
  } catch (err) {
    if (off) return;
    log("guard let this through:", err?.name);
    answer = { systemMessage: "MassifyAI's secret guard hit an error and let this through." };
    try { appendGuardSpool({ kind: "guard_error", occurredAt: new Date().toISOString() }); } catch { /* fail open regardless */ }
  }
  if (answer) writeSync(1, JSON.stringify(answer) + "\n");
  // After the answer: a stop this run wrote goes now, not with the next prompt.
  if (drainAfter) startDrain(drainAfter.sessionId);
}

// ---------------------------------------------------------------------------
// Draining the spool. After the hook's own posts, in
// the runs that may use the network (never `--guard`, never `--relay`), and
// only when signed in: up to GUARD_DRAIN_MAX stops as `secret_stopped`
// events, in a batch of their own, so a broker that doesn't know the kind
// refuses only them, never a turn's text. Removed from the spool only once
// the broker acknowledged them (2xx); otherwise kept for the next run. The
// broker forwards them to Security Watch. Only the lines written under this
// same sign-in (org and installation) go, under their own projectId: one
// written while signed out, or signed in elsewhere, is dropped, never sent
// as another org's. So are `guard_error` lines and any line that couldn't be
// sent as it is. Nothing of a line is logged.
// ---------------------------------------------------------------------------
const GUARD_DRAIN_MAX = 100;
const parseLine = (text) => { try { return JSON.parse(text); } catch { return null; } };
/** A stop the broker's contract takes as it is. */
/** A line written before stories were (claude-code-hooks.7): a prompt's. */
const DEFAULT_STORY = { source: "prompt", client: CLIENT_NAME };
const sendable = (l) => isUuid(l?.id) && l.detector === "SECRET" && /^[a-z0-9_]{1,64}$/.test(l.subtype ?? "") &&
  /^[0-9a-f]{16,128}$/.test(l.subjectFingerprint ?? "") && ["BLOCK", "ALERT"].includes(l.actionTaken) &&
  ["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(l.severity) && Number.isFinite(Date.parse(l.occurredAt ?? "")) &&
  (l.sessionId === undefined || isUuid(l.sessionId)) && /^[a-zA-Z0-9_.:/-]{1,160}$/.test(l.projectId ?? "") && storyOf(l) !== null;
const sendableRisk = l => isUuid(l?.id) && l.detector === "RISKY_ACTION" && Object.hasOwn(RISK_RULES, l.subtype ?? "") && riskCategoryMatches(l.subtype, l.targetCategory)
  && l.tool === RISK_RULES[l.subtype].tool && l.actionTaken === RISK_RULES[l.subtype].actionTaken && l.severity === RISK_RULES[l.subtype].severity
  && Number.isFinite(Date.parse(l.occurredAt ?? "")) && isUuid(l.sessionId) && /^[0-9a-f]{64}$/.test(l.projectId ?? "");
/** The line's story as it is sent: the default for a line without one, its
 *  file name cleaned (a line from an older guard may hold a broken one);
 *  null when it isn't one the broker's contract takes. */
function storyOf(l) {
  const story = l.story ?? DEFAULT_STORY;
  if (!story || typeof story !== "object" || Array.isArray(story)) return null;
  const fileName = typeof story.fileName === "string" ? sliceWhole(cleanText(story.fileName), 0, 128) : story.fileName;
  const { fileName: _, ...rest } = story;
  const cleaned = { ...rest, ...(fileName ? { fileName } : {}) };
  return storyOk(cleaned) ? cleaned : null;
}
/** The line's message as it may be sent: cleaned, and only at a length the contract takes. */
function excerptOf(l) {
  if (typeof l.excerpt !== "string") return undefined;
  const text = cleanText(l.excerpt);
  return text.length >= 1 && text.length <= EXCERPT_MAX ? text : undefined;
}
/** The story as the broker's contract takes it, and nothing more. */
function storyOk(story) {
  if (!story || typeof story !== "object" || Array.isArray(story)) return false;
  const { source, tool, fileName, line, client, ...rest } = story;
  return !Object.keys(rest).length && ["prompt", "read", "grep", "bash"].includes(source) && client === CLIENT_NAME &&
    (tool === undefined || /^[a-z0-9_.+-]{1,32}$/.test(tool)) &&
    (fileName === undefined || (typeof fileName === "string" && /^[^/\\\p{Cc}]{1,128}$/u.test(fileName))) &&
    (line === undefined || (Number.isInteger(line) && line >= 1 && line <= 1_000_000));
}
/** Whether the org lets a stop's message leave the machine: the broker's
 *  last answer (`securityExcerpts`), kept in the state directory. Never
 *  answered, or unreadable: no. */
const excerptsPath = (config) => join(config.stateDir, "security-excerpts");
function excerptsAllowed(config) {
  try {
    const fd = openSync(excerptsPath(config), fsConstants.O_RDONLY | NOFOLLOW);
    try { return readFileSync(fd, "utf8").trim() === `${config.orgId}:true`; } finally { closeSync(fd); }
  } catch {
    return false;
  }
}
/** Keep the broker's answer for this org (`<orgId>:true|false`; another org's reads as no), when it gives one and it changed: written whole and renamed into place, mode 600. */
function noteExcerpts(config, ack) {
  noteWatch(config, ack);
  if (typeof ack?.securityExcerpts !== "boolean" || excerptsAllowed(config) === ack.securityExcerpts) return;
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    const temp = `${excerptsPath(config)}.${process.pid}.tmp`;
    writeFileSync(temp, `${config.orgId}:${ack.securityExcerpts}`, { mode: 0o600, flag: "wx" });
    renameSync(temp, excerptsPath(config));
  } catch (err) {
    log("cannot keep the excerpt setting", err?.code ?? err?.name);
  }
}
/** Written under this sign-in: the same org and installation. */
const signedInHere = (l, config) => typeof l?.installationId === "string" && l.installationId === config.installationId && l.orgId === config.orgId;

/** The spool a drain is sending from: the live spool is renamed to this
 *  first, so the guard's appends meanwhile go to a fresh spool and none can
 *  land in a file that is about to be replaced. What isn't sent goes back
 *  with O_APPEND; a drain that died leaves it, and the next one puts it back
 *  first. One drain at a time (the lock), so one name. */
const readLines = (path) => {
  const fd = openSync(path, fsConstants.O_RDONLY | NOFOLLOW);
  try { return readFileSync(fd, "utf8").split("\n").filter(Boolean); } finally { closeSync(fd); }
};
/** Append whole lines to the live spool, as the guard does (O_APPEND). */
function appendBack(lines, path) {
  const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | NOFOLLOW, 0o600);
  try { if (lines.length) writeSync(fd, lines.map((text) => text + "\n").join("")); } finally { closeSync(fd); }
}
/** Take a lock (a directory; mkdir is atomic), waiting up to `waitMs` for
 *  one held (0: not at all). One older than thirty seconds was left by a
 *  killed run: removed (a file or a link in its place too), then taken. One
 *  that can't be read or removed (a directory with something in it, a link
 *  to nowhere that won't go) counts as held: waited for, then given up at
 *  the deadline. The deadline is checked on every pass, so nothing here can
 *  spin. A missing parent directory is made. */
async function takeLock(lock, waitMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      return true;
    } catch (err) {
      if (err?.code === "ENOENT") { try { mkdirSync(dirname(lock), { recursive: true, mode: 0o700 }); continue; } catch { return false; } }
      if (err?.code !== "EEXIST") return false;
    }
    let removed = false;
    try {
      const st = lstatSync(lock);
      if (Date.now() - st.mtimeMs > 30000) {
        if (st.isDirectory()) rmdirSync(lock);
        else unlinkSync(lock);
        removed = true;
      }
    } catch { /* can't read or remove it: held */ }
    if (removed) continue;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, Math.min(100, Math.max(1, deadline - Date.now()))));
  }
}
function riskEvent(l, config) {
  return {
    schemaVersion: "claude-local-v1", id: createHash("sha256").update(l.id).digest("hex"), orgId: config.orgId, projectId: l.projectId,
    sessionId: l.sessionId, kind: "risk_detected", source: { recordType: "risk", byteOffset: 0 }, timestamp: new Date(l.occurredAt).toISOString(), limits: [],
    risk: { detector: "RISKY_ACTION", subtype: l.subtype, targetCategory: l.targetCategory, actionTaken: l.actionTaken, severity: l.severity, tool: l.tool },
  };
}
async function drainGuardSpool(payload, options = {}) {
  await drainSpool(payload, options, false);
  if (!process.argv.includes("--codex-recording")) await drainSpool(payload, options, true);
}
async function drainSpool(payload, { waitMs = 0 } = {}, riskOnly) {
  // Separate files and requests preserve SECRET delivery with old brokers/hooks.
  const prefix = riskOnly ? "risk-spool" : "guard-spool";
  const guardSpoolPath = () => join(guardDir(), `${prefix}.jsonl`);
  const sendingPath = () => join(guardDir(), `${prefix}.sending`);
  const canSend = riskOnly ? sendableRisk : sendable;
  const config = readConfig();
  if (!config || !payload) return;
  // One drain at a time.
  const lock = `${guardSpoolPath()}.lock`;
  if (!(await takeLock(lock, waitMs))) return;
  try {
    // Something not a regular file where the sending file goes (a directory,
    // a link): sent from the live spool in place instead, so stops still go.
    let inPlace = false;
    try {
      if (lstatSync(sendingPath()).isFile()) {
        // A drain that died mid-send left its lines: back in the spool first.
        appendBack(readLines(sendingPath()), guardSpoolPath());
        rmSync(sendingPath(), { force: true });
      } else {
        inPlace = true;
        log("guard-spool.sending is not a file: sending from the spool in place");
      }
    } catch { /* none left */ }
    const from = inPlace ? guardSpoolPath() : sendingPath();
    if (!inPlace) {
      try {
        renameSync(guardSpoolPath(), sendingPath());
      } catch {
        return; // no spool: nothing stopped
      }
    }
    let lines;
    try { lines = readLines(from).map(parseLine); } catch { return; }
    const current = isUuid(payload.session_id) ? payload.session_id.toLowerCase() : null;
    const ours = (l) => canSend(l) && signedInHere(l, config);
    const batch = lines.filter((l) => ours(l) && (l.sessionId ?? current)).slice(0, GUARD_DRAIN_MAX);
    // A Stop's posts end by its deadline; the others' take a post's timeout.
    const timeout = Math.min(POST_TIMEOUT_MS, payload.hook_event_name === "Stop" ? STARTED_AT + STOP_DEADLINE_MS - Date.now() : POST_TIMEOUT_MS);
    const sent = new Set();
    if (batch.length && timeout > 500) {
      if (riskOnly) await sendBatch(batch.map(l => riskEvent(l, config)));
      else await sendSecretBatch();
    }
    async function sendSecretBatch() {
      // The message only while the org's last answer said it shows them.
      const showExcerpts = excerptsAllowed(config);
      const events = batch.map((l) => ({
        schemaVersion: IS_CODEX ? "codex-local-v1" : "claude-local-v1", id: createHash("sha256").update(l.id).digest("hex"), orgId: config.orgId, projectId: l.projectId,
        sessionId: (l.sessionId ?? current).toLowerCase(), kind: "secret_stopped", source: { recordType: "guard", byteOffset: 0 },
        timestamp: new Date(l.occurredAt).toISOString(), limits: [],
        guard: { detector: l.detector, subtype: l.subtype, actionTaken: l.actionTaken, severity: l.severity, subjectFingerprint: l.subjectFingerprint,
          story: storyOf(l), ...(showExcerpts && excerptOf(l) ? { excerpt: excerptOf(l) } : {}) },
      }));
      await sendBatch(events);
    }
    async function sendBatch(events) {
      try {
        const res = await fetch(new URL("/ingest/gateway-events", config.brokerUrl), {
          method: "POST",
          headers: { authorization: `Bearer ${config.credential}`, "content-type": "application/json" },
          body: JSON.stringify({ schemaVersion: "gateway-batch-v1", events: events.map((event) => ({ capturedAt: Date.now(), event })) }),
          signal: AbortSignal.timeout(timeout),
        });
        log("guard stops posted", events.length, "→", res.status);
        if (res.ok) {
          for (const l of batch) sent.add(l.id);
          const ack = await res.json().catch(() => null);
          // Only the broker's own answer that Security Watch is on puts a key on
          // record: with it off the broker keeps none of it, and a 2xx that is
          // not its answer (a captive portal's page) says nothing at all.
          if (ack?.securityWatch === true) rememberSent(config.orgId, batch.filter(l => l.detector === "SECRET"));
          noteExcerpts(config, ack);
        }
      } catch (err) {
        log("guard stops not posted", err?.name);
      }
    }
    // Read again: a guard that opened the spool just before the rename wrote
    // here, not to the new one. What isn't sent (and isn't to be dropped:
    // guard_error lines, lines it can't send) goes back.
    const keep = readLines(from).filter((text) => { const l = parseLine(text); return ours(l) && !sent.has(l.id); });
    if (inPlace) {
      // Written whole and renamed into place. A line appended
      // between this read and the rename is lost; only while that odd
      // sending path stands in the way.
      const temp = `${from}.${process.pid}.tmp`;
      writeFileSync(temp, keep.map((text) => text + "\n").join(""), { mode: 0o600, flag: "wx" });
      renameSync(temp, from);
    } else {
      appendBack(keep, guardSpoolPath());
      rmSync(sendingPath(), { force: true });
    }
  } finally {
    unlinkDir(lock);
  }
}

/** The hook's payload, for the spool's drain after main(). */
let hookPayload = null;

async function main() {
  const rawPayload = readStdin();
  // Prompt hooks run concurrently. A guard-blocked prompt may never enter the
  // rollout, so it must not pin a pending consent identity. If the guard fails
  // open, this prompt remains unanswered and its secret-bearing text is omitted.
  if (IS_CODEX && rawPayload?.hook_event_name === "UserPromptSubmit" &&
    typeof rawPayload.prompt === "string" && hasGuardSecret(rawPayload.prompt) &&
    !SEND_ANYWAY.test(rawPayload.prompt)) return;
  let config = readConfig();
  const payload = IS_CODEX && config && isUuid(rawPayload?.session_id)
    ? codexAdapter.normalizeCodexPayload(rawPayload, config.stateDir) : rawPayload;
  hookPayload = payload;
  if (!payload) return;
  const addresses = parseHookArgs(process.argv.slice(2));
  const underPlugin = payload.hook_event_name === "SessionStart" && hasAddresses(addresses);
  if (!config) {
    if (underPlugin) requestSignIn(defaultStateConfig(), addresses);
    else log("no hooks.json and no addresses; nothing to do");
    return;
  }
  if (payload.hook_event_name === "SessionStart") ensureSignedInMarker();
  // Only the turn that just ended has a notice to pass on (relay).
  if (payload.hook_event_name === "Stop" && isUuid(payload.session_id)) rmSync(noticePath(config, payload.session_id.toLowerCase()), { force: true });
  if (IS_CODEX && payload.hook_event_name === "Stop" && isUuid(payload.session_id)) {
    const id = payload.session_id.toLowerCase();
    const scan = codexAdapter.acquireScan(config.stateDir, id);
    if (!scan) {
      tellPerson(config, id, "Session Records: overlapping transcript reads; recording is disabled for this session. Start a new session to record.");
      return;
    }
    try {
      const state = loadState(config, id);
      // A byte cursor only remains meaningful while the prefix is unchanged.
      // Pin this Stop to one snapshot, including whole-session and root checks.
      const previous = codexAdapter.readCheckpoint(config.stateDir, id);
      const promptCheckpoint = codexAdapter.readCheckpoint(config.stateDir, id, "prompt");
      const snapshot = codexAdapter.readCodexTranscript(payload.transcript_path, 0, [previous, promptCheckpoint]);
      if (snapshot.unavailable) {
        tellPerson(config, id, "Session Records: transcript unavailable; no conversation text was uploaded.");
        return;
      }
      const mixed = snapshot.mixed;
      if (mixed || snapshot.changed || !codexAdapter.promptObserved(snapshot, promptCheckpoint, id) || state.codexQuarantined || codexAdapter.isQuarantined(config.stateDir, id) || (state.offset > 0 && !previous)) {
        // A replacement can arrive in pieces and lose historical stops. There
        // is no safe boundary at which to resume or honor a whole-session read.
        // Keep the session disabled, even if a later scan looks unchanged.
        codexAdapter.quarantine(config.stateDir, id);
        tellPerson(config, id, mixed
          ? "Session Records: mixed message formats; recording is disabled for this session. Start a new session to record."
          : "Session Records: transcript changed or its history could not be verified; recording is disabled for this session. Start a new session to record.");
        return;
      }
      codexAdapter.writeCheckpoint(config.stateDir, id, snapshot.checkpoint);
      // Foreign thread items are never this session's prompts, replies or usage,
      // including in an explicit whole-session reread.
      codexStopSnapshot = { ...snapshot, records: snapshot.records.filter(({ record }) => record.sessionId === id) };
    } finally { codexAdapter.releaseScan(scan); }
  }
  // A session is the plugin's server sign-in; recording goes on regardless.
  // A REFUSED HOOK CREDENTIAL under the plugin (the reauth marker): first
  // the silent repair from the stored session
  // (repairHookCredential), one line at most; only if the session is dead
  // too (idle 30 days, cut off), the link route, exactly as with no sign-in.
  // No browser of the plugin's own from here; a person cut off at the hub
  // lands on the link route and the hub refuses their claim. Not reached:
  // nothing said, the next session start tries again.
  if (underPlugin && existsSync(reauthMarker(config))) {
    const repaired = await repairHookCredential(config, addresses);
    if (repaired.config) {
      config = repaired.config;
      startLinePrinted = true;
      process.stdout.write(JSON.stringify({ systemMessage: "MassifyAI: session recording resumed." }) + "\n");
    } else if (repaired.why !== "not reached") {
      requestSignIn(readConfigLoose(), addresses);
    }
  } else if (underPlugin && !IS_CODEX && !sessionIsUsable(config, addresses.hubUrl)) {
    requestSignIn(config, addresses);
  }
  if (!insideRoots(payload.cwd || process.cwd(), config.roots)) {
    log("outside the configured roots; nothing sent");
    // A turn taken outside the roots is never sent, not even by the next Stop
    // back inside them: move this session's reading position past it.
    if (payload.hook_event_name === "Stop" && typeof payload.session_id === "string") {
      const sessionId = payload.session_id.toLowerCase();
      const state = ensureFloor(config, sessionId, resolveLegacy(config, sessionId, loadState(config, sessionId), payload.transcript_path), payload.transcript_path);
      // Its choices still count: a stop typed there stops, a start starts.
      // Its prompts had no prompt-time answer (that hook does nothing out
      // here), so none of them is recorded by default.
      const { records: skipped, end: skippedEnd } = readTranscriptFrom(payload.transcript_path, state.offset);
      const named = latestTitle(skipped, sessionId);
      if (named !== undefined) saveState(config, sessionId, { ...loadState(config, sessionId), title: named, ...(state.legacy ? { legacy: true } : {}) });
      const w = recordedRecords(skipped, state.recording, sessionId);
      const chose = state.chose || w.chose;
      // A whole-session prompt typed out there waits for the next Stop inside
      // them, which uploads the session from its start (the turns taken
      // outside left out, as for any whole-session upload). A stop of this
      // session typed after it cancels it.
      const whole = pendingWhole(state, w);
      if (whole && !state.whole && config.recordText !== false) {
        tellPerson(config, sessionId, state.forcedOn ? FORCED_WHOLE_PENDING_NOTICE : WHOLE_PENDING_NOTICE);
      }
      // Both keep whether forcing was recording it, and the answers the
      // prompt hook wrote meanwhile (saveStopState merges them).
      const off = recordedRecords(skipped, false, sessionId, { answerOf: () => false, ackOn: false, openOn: false });
      const openPrompt = off.open !== undefined ? (off.open === null ? {} : { openPrompt: off.open }) : state.openPrompt ? { openPrompt: state.openPrompt } : {};
      const forcedOn = state.forcedOn ? { forcedOn: true } : {};
      if (chose) saveStopState(config, sessionId, { offset: skippedEnd, recording: w.on, chose: true, ...(whole ? { whole: true } : {}), ...openPrompt, ...forcedOn,
        ...(state.legacy && !w.chose ? { legacy: true } : {}) }, off.decided, skippedEnd);
      else saveStopState(config, sessionId, { offset: skippedEnd, recording: w.on, chose: false, ...openPrompt, ...forcedOn }, off.decided, skippedEnd);
    }
    return;
  }
  // The one message to the person, at the start of a session, while the
  // marker stands. Claude Code shows a hook's `systemMessage`; the session
  // itself continues untouched. The first session of a lapse also opens the
  // browser to sign in again (once: the attempt marker); the ones after only
  // name the command. An old hooks.json without hubUrl cannot sign in by
  // itself, so it gets the manual line straight away.
  // Under the plugin this is handled above (the silent repair, else the link
  // route); here only the setup script's settings.json install, which has no
  // helper and so no link route.
  if (payload.hook_event_name === "SessionStart" && !hasAddresses(addresses) && existsSync(reauthMarker(config))) {
    const opening = !IS_CODEX && typeof config.hubUrl === "string" && !existsSync(attemptMarker(config));
    startLinePrinted = true;
    process.stdout.write(JSON.stringify({ systemMessage: opening ? reauthOpeningMessage() : reauthManualMessage() }) + "\n");
    if (opening) {
      writeMarker(config, attemptMarker(config));
      spawnLogin([]);
    }
  }
  // The default at prompt time, asked first: nothing slow (a credential
  // renewal) may stand between the prompt and the answer.
  if (payload.hook_event_name === "UserPromptSubmit") {
    await notePromptDefault(config, payload);
    // A skill typed as a /command, in a batch of its own; recorded or not.
    const typed = typedSkillEvent(config, payload);
    if (typed) await postSkillUsed(config, [typed]);
    return;
  }
  config = await maybeRotate(config);
  if (!isUuid(payload.session_id)) {
    log("session_id is not a UUID; nothing sent");
    return;
  }
  const session = sessionOf(payload);
  const hookSource = (name) => ({ recordType: "hook", byteOffset: 0, messageId: idSafe(name) });
  const events = [];
  let afterPost = null;
  let undelivered = null;
  let cutShort = null;
  let text = () => [];
  let stopped = [];
  let skillUsed = [];

  switch (payload.hook_event_name) {
    case "SessionStart":
      events.push(makeEvent(config, session, "session_started", ["SessionStart"], hookSource("SessionStart"), gitInfo(payload.cwd || process.cwd())));
      break;
    case "PostToolUse": {
      const toolName = idSafe(payload.tool_name, "tool");
      const callId = typeof payload.tool_use_id === "string" ? idSafe(payload.tool_use_id) : undefined;
      // Keyed on the call id when there is one, else on time: two calls of the
      // same tool are two events, not a replay.
      const event = makeEvent(config, session, "tool_call", [toolName, callId ?? Date.now()], hookSource("PostToolUse"), {
        toolName,
        ...(callId ? { callId } : {}),
      });
      events.push(event);
      const skill = skillUsedEvent(config, session, payload, callId, hookSource("PostToolUse"));
      if (skill) skillUsed = [skill];
      break;
    }
    case "Stop": {
      const state = ensureFloor(config, session.id, resolveLegacy(config, session.id, loadState(config, session.id), payload.transcript_path), payload.transcript_path);
      // A transcript now shorter than where the last Stop left off was
      // rewritten: what is read from there later is not the open segment's.
      if (sizeOf(payload.transcript_path) < state.offset) {
        delete state.openPrompt;
        delete state.sent;
      }
      const { records, end } = readTranscriptFrom(payload.transcript_path, state.offset);
      // The session's current name, kept as records are read.
      const named = latestTitle(records, session.id);
      if (named !== undefined && named !== state.title) {
        state.title = named;
        saveState(config, session.id, { ...loadState(config, session.id), title: named, ...(state.legacy ? { legacy: true } : {}) });
      }
      const wasPaused = !textWanted(config);
      events.push(makeEvent(config, session, "turn_completed", ["Stop", Date.now()], hookSource("Stop"), gitInfo(payload.cwd || process.cwd())));
      events.push(...usageEvents(config, session, records));
      // What this turn records is decided once the broker has answered the
      // details above, since a session nobody chose for follows the default
      // that answer carries (stopWalk). A start records from that prompt on; a
      // whole-session prompt, the session from the top (skipping what a stop
      // left out).
      let walk = null;
      // Where this Stop's text was read from (`sent`).
      let read = null;
      // The text goes in a batch of its own, after the broker has answered
      // the one above: an organization that keeps no text never receives it;
      // `post` pauses text when that answer says so.
      // The session's name, as the person sees it in Claude Code, is text too:
      // it rides on the newest message, so the broker keeps it only with them.
      text = () => {
        if (IS_CODEX && codexAdapter.isQuarantined(config.stateDir, session.id)) return null;
        walk = stopWalk(records, state, lastAck, session.id);
        // What was decided for each prompt, kept before any text goes: a
        // prompt read without an answer is off for good, even if this Stop
        // is retried after its answer arrives.
        saveStopState(config, session.id, asItWas(state), walk.decided, end);
        const whole = walk.whole || pendingWhole(state, walk);
        // Past the text's budget none of it would go: it isn't read (a
        // whole-session re-read can take seconds) and the next Stop reads
        // the turn again, as after a cut.
        if (Date.now() >= STARTED_AT + STOP_BUDGET_MS && textWanted(config) && (whole || walk.kept.length)) {
          log("text past its budget: read again at the next Stop");
          return null;
        }
        read = { from: state.offset, whole: false };
        if (whole) {
          read = { from: 0, whole: true };
          const all = readTranscriptFrom(payload.transcript_path, 0).records;
          // The stops are the turn's own walk's: the re-read starts recording
          // from the top, so a stop typed while nothing was recorded would read
          // as one of a recording under way.
          const turnKept = walk.kept;
          walk = { ...walk, ...recordedRecords(all, true, session.id), stops: walk.stops, choiceOn: walk.choiceOn, refusedStops: walk.refusedStops, forcedEnd: walk.forcedEnd,
            open: walk.open, decided: walk.decided };
          // The re-read knows nothing of forcing: what this turn recorded
          // because the org admin records every session goes too.
          const have = new Set(walk.kept.map((r) => r.byteOffset));
          walk.kept = [...walk.kept, ...turnKept.filter((r) => !have.has(r.byteOffset))].sort((a, b) => a.byteOffset - b.byteOffset);
          state.title = latestTitle(all, session.id) ?? state.title;
          walk.kept = keptInsideRoots(all, walk.kept, config.roots, payload.cwd || process.cwd());
        }
        // Said even while text is paused: it carries none. Never on a machine
        // that sends no text, where nothing is ever recorded.
        if (config.recordText !== false) stopped = stopEvents(config, session, walk.stops);
        if (!textWanted(config)) return [];
        // What an earlier Stop's budget left unsent: after the text it got
        // acknowledged, when this Stop reads what that one read (a
        // whole-session read after a turn's is not that read: all of it goes).
        // An org admin's change between the two Stops can make this
        // read keep text before `to` that the earlier one didn't; keep the
        // acknowledged ids instead if that ever matters.
        const sentTo = state.sent && state.sent.from === read.from && state.sent.whole === read.whole ? state.sent.to : -1;
        const safeRecords = IS_CODEX ? walk.kept.filter(({ record }) => typeof record.cwd === "string" && insideRoots(record.cwd, config.roots)) : walk.kept;
        const kept = textEvents(config, session, safeRecords).filter((e) => e.source.byteOffset > sentTo);
        // Whenever text goes, the session's current name goes with it, on the
        // newest message; never a name with no text.
        if (state.title && kept.length && (!IS_CODEX || !hasGuardSecret(state.title))) kept[kept.length - 1].sessionTitle = state.title;
        return kept;
      };
      // No answer to the details: a session nobody chose for never learned
      // this turn's default, so the default may never reach back into it.
      // The rest is read again at the next Stop, as before.
      undelivered = () => {
        if (state.chose) return;
        // Every prompt it read and answered "not forced", off; one with no
        // answer is left for the first Stop that gets one (it decides by
        // whether the org admin records every session), and so is one answered
        // forced. No segment stays open across it.
        // Answers as on disk now: the prompt hook may have written one while
        // this Stop's post was failing.
        const fresh = loadState(config, session.id);
        const known = { ...fresh, floor: state.floor };
        const off = {};
        recordedRecords(records, false, session.id, { ackOn: false, openOn: false, answerOf: (key, byteOffset) => {
          // Decided by a Stop that got its answer (one whose text wasn't all
          // delivered reads it again): that stands.
          if (fresh.decided[key] !== undefined) return false;
          const a = promptAnswer(known, key, byteOffset);
          if (a === "unanswered") off[key] = "unanswered";
          else if (a !== "forced") off[key] = false;
          return false;
        } });
        // The segment left open stays open: a forced one Claude continued is
        // read again, and sent, at the next Stop that gets an answer.
        saveStopState(config, session.id, unchosenAt(state), off, end);
      };
      // Its text not all delivered (a failed batch, or the budget ran out):
      // the next Stop reads this turn again, with the decisions text() saved,
      // and sends what comes after the text the broker acknowledged here.
      // No notice: it would describe what isn't delivered yet.
      cutShort = (delivered) => {
        if (delivered.length) saveStopState(config, session.id, { ...asItWas(state), sent: { to: delivered.at(-1).source.byteOffset, ...read } }, walk.decided, end);
      };
      // Saved only once everything is delivered: a failed post is read and
      // sent again at the next Stop (the broker drops what it already has), so
      // a whole-session upload is never lost.
      afterPost = ({ textRefused }) => {
        const textOff = config.recordText === false;
        const paused = !textOff && !textWanted(config);
        const startedNow = walk.started && !state.recording;
        // While text is paused (the broker said it keeps none), a session
        // being recorded is left unread from where it was, so its text goes,
        // from there, once text is kept again: from the start prompt on, or the
        // whole session after a whole-session prompt. A session recorded by
        // default is held the same way when a prompt's segment was kept, and
        // re-read later with the same per-prompt decisions (the Stop's own
        // answer must be on again then).
        // Each paused turn re-reads and re-posts that stretch's usage (the broker drops repeats); keep a separate text position if long pauses get heavy.
        // A segment kept by default holds the stretch too, also when a stop
        // typed later in it ends recording from there.
        const hold = paused && (walk.defaultOn || (!walk.byDefault && (state.recording || walk.started)));
        // Every save keeps the answers the prompt hook wrote meanwhile
        // (saveStopState merges them from disk) and the decisions text() saved.
        const forcedOn = walk.forcedEnd ? { forcedOn: true } : {};
        if (hold && state.chose) saveStopState(config, session.id, asItWas(state));
        // Held: re-read later from the same place, with the decisions text() saved.
        else if (hold) saveStopState(config, session.id, { ...unchosenAt(state), recording: walk.on });
        else if (state.chose || walk.chose) {
          // Its own choice, not whether forcing recorded it, and the segment
          // left open (a forced one continues across Stops).
          const open = walk.open === undefined ? state.openPrompt : walk.open;
          saveStopState(config, session.id, { offset: end, recording: walk.choiceOn, chose: true, ...(open ? { openPrompt: open } : {}), ...forcedOn,
            ...(state.legacy && !walk.chose ? { legacy: true } : {}) }, walk.decided, end);
        }
        else {
          const open = walk.open === undefined ? state.openPrompt : walk.open;
          saveStopState(config, session.id, { offset: end, recording: walk.on, chose: false, ...(open ? { openPrompt: open } : {}), ...forcedOn }, walk.decided, end);
        }
        // Say what happened: recording is otherwise silent either way.
        let notice = null;
        if (walk.refusedStops.length && !textOff) notice = walk.whole ? FORCED_STOP_WHOLE_NOTICE : FORCED_STOP_NOTICE;
        else if (textOff) notice = startedNow ? TEXT_OFF_HERE_NOTICE : null;
        // Recorded because the org admin records every session, and not
        // already recorded (by forcing, by default, or by the person's start):
        // said once, and without offering a stop.
        else if (walk.forcedEnd && !walk.whole && !startedNow && !state.forcedOn && !state.recording && !paused && !textRefused) notice = FORCED_RECORDING_NOTICE;
        else if (walk.byDefault) {
          // Only when the default's answer changes for this session.
          if (!walk.on) notice = state.recording ? NO_LONGER_BY_DEFAULT_NOTICE : null;
          else if (paused) notice = !state.recording || !wasPaused ? NOT_RECORDING_NOTICE : null;
          else if (!textRefused && !state.recording && !state.forcedOn) notice = walk.forced ? FORCED_RECORDING_NOTICE : BY_DEFAULT_NOTICE;
        }
        else if (paused) notice = startedNow || (state.recording && !wasPaused) ? NOT_RECORDING_NOTICE : null;
        else if (textRefused) notice = null;
        else if (walk.whole) notice = walk.on ? (walk.forced ? FORCED_WHOLE_SESSION_NOTICE : WHOLE_SESSION_NOTICE) : STOPPED_NOTICE;
        else if (startedNow) notice = walk.on ? (walk.forced ? FORCED_RECORDING_FROM_HERE_NOTICE : RECORDING_NOTICE) : STOPPED_NOTICE;
        // Recording when this turn began: by an earlier start, or by the default.
        // (A parent's stop in a fork's history never ends the default, so it
        // never says this.)
        else if ((state.recording || (!state.chose && walk.defaultOn)) && !walk.on) notice = STOPPED_NOTICE;
        if (notice) tellPerson(config, session.id, notice);
      };
      break;
    }
    default:
      log("ignored hook", payload.hook_event_name);
      return;
  }
  // A Stop's posts end by its deadline; the async hooks' don't.
  const within = (ms) => (payload.hook_event_name === "Stop" ? { deadline: STARTED_AT + Math.min(ms, STOP_DEADLINE_MS), acked: 0 } : undefined);
  if (!(await post(config, events, undefined, within(STOP_DEADLINE_MS)))) {
    if (undelivered) undelivered();
    return;
  }
  if (skillUsed.length) await postSkillUsed(config, skillUsed);
  const textBatch = text();
  if (textBatch === null) return;
  const refusedBefore = refusedBatches;
  const budget = within(STOP_BUDGET_MS);
  if (textBatch.length && !(await post(config, textBatch, undefined, budget))) {
    if (cutShort) cutShort(uniqueById(textBatch).slice(0, budget.acked));
    return;
  }
  const textRefused = refusedBatches > refusedBefore;
  // In a batch of its own, after the text that created the session's entry:
  // a broker that doesn't know the kind refuses only this.
  // Once, whatever the answer: the label is best effort.
  if (stopped.length) await post(config, stopped, undefined, within(STOP_DEADLINE_MS));
  if (afterPost) afterPost({ textRefused });
}

// ---------------------------------------------------------------------------
// `login`: obtain a hook credential on this machine, through the hub's sign-in.
//
// OAuth 2.1 authorization code with PKCE, exactly what Claude Code does for
// the MCP server: register a public client whose callback is this process's
// loopback listener, send the person to /authorize, take the code back on the
// callback, exchange it for a token, and use that token ONCE, to ask the
// broker for a hook credential. The token (and the refresh token that comes
// with it) is then revoked: this script keeps a hook credential, never a
// session.
// ---------------------------------------------------------------------------

function parseLoginArgs(argv) {
  const options = { browser: process.env.MASSIFYAI_HOOKS_NO_BROWSER !== "1", quiet: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--hub") options.hubUrl = argv[++i];
    else if (arg === "--broker") options.brokerUrl = argv[++i];
    else if (arg === "--root") (options.roots ??= []).push(argv[++i]);
    else if (arg === "--everywhere") options.roots = [];
    else if (arg === "--no-browser") options.browser = false;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg === "--if-needed") options.ifNeeded = true;
    else if (arg === "--with-session") options.withSession = true;
    // The skill sync for Codex spends the session: kept.
    else if (arg === "--codex") options.codex = options.withSession = true;
    else if (arg === "--timeout") {
      const minutes = Number(argv[++i]);
      if (!Number.isFinite(minutes) || minutes <= 0) throw new Error("--timeout takes a number of minutes greater than zero");
      options.timeoutMs = minutes * 60 * 1000;
    }
    else throw new Error(`unknown option ${arg}. Usage: login [--hub URL] [--broker URL] [--root DIR]… [--everywhere] [--if-needed] [--with-session] [--codex] [--timeout MINUTES] [--no-browser] [--quiet]`);
  }
  return options;
}

/** Whether the credential in hooks.json can still record for THIS hub and
 *  broker: present, not expired, and not refused since it was issued (the
 *  reauth marker). The roots are not part of it: they are a preference the
 *  hooks read from the same file, and changing them needs no sign-in. */
function credentialIsLive(config, hubUrl, brokerUrl) {
  if (typeof config.credential !== "string" || typeof config.orgId !== "string") return false;
  if (!sameEnvironmentAddress(config.hubUrl, hubUrl) || !sameEnvironmentAddress(config.brokerUrl, brokerUrl)) return false;
  const expiresAt = Date.parse(config.expiresAt ?? "");
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  return !existsSync(reauthMarker(config));
}

/** Whether hooks.json holds a session the headers helper can spend: a refresh
 *  token and the client it was issued to, for THIS hub. */
function sessionIsUsable(config, hubUrl) {
  const session = config.session;
  return Boolean(session) && typeof session.refreshToken === "string" && typeof session.clientId === "string" && sameEnvironmentAddress(config.hubUrl, hubUrl);
}

/** The same folders, in any order. */
function sameRoots(a, b) {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((root, i) => root === sortedB[i]);
}

/** hooks.json as it is, or empty: a first login has nothing yet. */
function readConfigLoose() {
  const path = configPath();
  let config = {};
  try { config = JSON.parse(readFileSync(path, "utf8")); } catch { /* first login, or unreadable: start over */ }
  return { ...config, stateDir: config.stateDir || join(path, "..", "state") };
}

const origin = (value, what) => {
  try {
    return new URL(value).toString().replace(/\/$/, "");
  } catch {
    throw new Error(`${what} is not a URL: ${value}`);
  }
};
const base64url = (buffer) => buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The error code a refusal names (the broker's and the hub's
 *  `{ "error": "identity_hub_unavailable" }`), so "answered 503" says why
 *  instead of a bare 503. Only a code-shaped
 *  string, never anything else from the body. */
async function errorCode(res) {
  try {
    const code = (await res.json())?.error;
    return typeof code === "string" && /^[a-z0-9_.-]{1,64}$/i.test(code) ? ` (${code})` : "";
  } catch {
    return "";
  }
}

async function fetchJson(url, init, what, timeoutMs = POST_TIMEOUT_MS * 3) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) throw Object.assign(new Error(`${what} answered ${res.status}${await errorCode(res)}`), { status: res.status });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a fetchJson failure is the server saying no (a 4xx), rather than
 *  no answer, a timeout, its own trouble (5xx) or "later" (408, 429). */
const refusedByHub = (err) => Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;

/** The hub's endpoints, from its discovery document, with the SDK's fixed
 *  paths as the fallback for a hub that does not serve one. */
async function discover(hubUrl, timeoutMs) {
  const fallback = { authorization_endpoint: `${hubUrl}/authorize`, token_endpoint: `${hubUrl}/token`, registration_endpoint: `${hubUrl}/register`, revocation_endpoint: `${hubUrl}/revoke` };
  try {
    return { ...fallback, ...(await fetchJson(`${hubUrl}/.well-known/oauth-authorization-server`, {}, "discovery", timeoutMs)) };
  } catch (err) {
    log("no discovery document", err?.message);
    return fallback;
  }
}

/** The command that opens `url` in a browser. $BROWSER first, as `gh` and
 *  git do: a VS Code remote session sets it to a helper that opens the
 *  browser on the person's own machine, where the container has none. Its
 *  first `:`-separated entry, per the convention. Not on Windows, where
 *  `start` is the reliable route. */
function browserCommand(url) {
  const preferred = process.platform === "win32" ? "" : (process.env.BROWSER ?? "").split(":")[0].trim();
  if (preferred) return [preferred, url];
  return process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url.replace(/&/g, "^&")] : ["xdg-open", url];
}

/** Resolves whether an opener actually started. A missing one (no xdg-open in
 *  a container, over SSH, on a minimal WSL) is reported by `spawn` as an
 *  'error' EVENT, not a throw, and with no listener that event would kill the
 *  process after the sign-in address was already printed. Here it is just a
 *  `false`: the caller prints the address
 *  and keeps the callback listener waiting, as it does with --no-browser. */
function openBrowser(url) {
  const command = browserCommand(url);
  return new Promise((resolveOpened) => {
    let child;
    try {
      child = spawn(command[0], command.slice(1), { detached: true, stdio: "ignore" });
    } catch (err) {
      log("cannot open a browser", err?.message);
      resolveOpened(false);
      return;
    }
    child.once("spawn", () => {
      child.unref();
      resolveOpened(true);
    });
    child.on("error", (err) => {
      log("cannot open a browser", err?.message);
      resolveOpened(false);
    });
  });
}

async function runLogin(argv) {
  const options = parseLoginArgs(argv);
  const say = (...parts) => { if (!options.quiet) process.stdout.write(parts.join(" ") + "\n"); };
  const existing = readConfigLoose();
  const hubUrl = origin(options.hubUrl ?? existing.hubUrl ?? "", "the hub (--hub)");
  const brokerUrl = origin(options.brokerUrl ?? existing.brokerUrl ?? "", "the data broker (--broker)");
  requireEnvironment(existing, { hubUrl, brokerUrl });
  const roots = (options.roots ?? existing.roots ?? []).map((root) => resolve(String(root)));
  const installationId = isUuid(existing.installationId) ? existing.installationId : randomUUID();
  const recordingWhere = roots.length ? `for sessions under ${roots.join(", ")}` : "for every session on this machine";

  const alreadySignedIn = (config) => options.ifNeeded && credentialIsLive(config, hubUrl, brokerUrl) && (!options.withSession || sessionIsUsable(config, hubUrl));
  const finishAlreadySignedIn = (config) => {
    writeSignedInMarker();
    if (options.withSession && !options.codex) leaveNeedsSignInList();
    const storedRoots = Array.isArray(config.roots) ? config.roots.map((root) => resolve(String(root))) : [];
    if (!sameRoots(roots, storedRoots)) {
      // Only the preference changes; the credential, the ids and the addresses
      // stay exactly as they are.
      writeConfig({ ...config, roots });
      say(`Session recording was already set up; it is now ${recordingWhere}. No sign-in needed.`);
    } else {
      say(options.codex ? "Already signed in: MassifyAI keeps your Skill Center skills on this machine for Codex. No sign-in needed." : `Session recording is already set up ${recordingWhere}. No sign-in needed.`);
    }
  };
  if (alreadySignedIn(existing)) {
    finishAlreadySignedIn(existing);
    return;
  }

  // The sign-in this script started (markSignInOwner), or another one to wait
  // on rather than open a second tab (signInOpenElsewhere).
  if (process.env[OWNS_SIGN_IN_ENV] === "1") {
    markSignInOwner(existing);
  } else if (options.ifNeeded && signInOpenElsewhere(existing)) {
    trace("waiting on the sign-in already open");
    say("A sign-in is already open in your browser: finish it there. Waiting for it…");
    const deadline = Date.now() + (options.timeoutMs ?? LOGIN_TIMEOUT_MS);
    let current = readConfigLoose();
    while (!alreadySignedIn(current) && signInOpenElsewhere(current) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      current = readConfigLoose();
    }
    if (alreadySignedIn(current)) {
      trace("the sign-in already open landed");
      finishAlreadySignedIn(current);
      // The login it waited on is the detached one a session start opened,
      // which runs no round (claudeRoundAfterSignIn): this one, run by hand,
      // does, as if it had signed in itself.
      if (options.withSession && !options.codex && !options.quiet) await claudeRoundAfterSignIn({ hubUrl, brokerUrl }, say);
      return;
    }
    // It ended without a session (the tab closed, refused, timed out): this
    // login signs in itself, as it would have.
    say("That sign-in didn't finish; opening a new one.");
  }

  trace("started");
  const endpoints = await discover(hubUrl);
  trace("discovered the hub");
  const server = await startCallbackServer({ withSession: options.withSession, codex: options.codex });
  let session;
  try {
    const state = base64url(randomBytes(24));
    server.state = state;
    const verifier = base64url(randomBytes(32));
    const challenge = base64url(createHash("sha256").update(verifier).digest());
    const client = await fetchJson(endpoints.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        // The consent page shows this name. The plugin's sign-in (--with-session)
        // also signs in its MCP server, so it is named for the whole plugin;
        // the setup script's signs in the recording hooks alone. From Codex
        // (--codex) it is that same one sign-in, for the skill sync and the
        // plugin's server (its .mcp.json runs `headers` since 1.0.8).
        client_name: options.codex ? "MassifyAI for Codex" : options.withSession ? "MassifyAI for Claude Code" : "MassifyAI session recording",
        redirect_uris: [server.redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    }, "client registration");
    trace("registered the client");
    const authorize = new URL(endpoints.authorization_endpoint);
    for (const [key, value] of Object.entries({
      response_type: "code", client_id: client.client_id, redirect_uri: server.redirectUri,
      code_challenge: challenge, code_challenge_method: "S256", state, resource: `${hubUrl}/mcp`,
    })) authorize.searchParams.set(key, value);

    const opened = options.browser && (await openBrowser(authorize.toString()));
    trace(opened ? "opened the browser" : "printed the address (no browser)");
    say(opened ? "Sign in in the browser tab that just opened. If none did, open:" : "Open this address in your browser to sign in:");
    say("  " + authorize.toString());
    const code = await Promise.race([
      server.callback,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timed out waiting for the sign-in")), options.timeoutMs ?? LOGIN_TIMEOUT_MS).unref()),
    ]);

    trace("the browser came back");
    const tokens = await fetchJson(endpoints.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: server.redirectUri, client_id: client.client_id, code_verifier: verifier, resource: `${hubUrl}/mcp` }),
    }, "the token exchange");
    trace("exchanged the code");
    session = await storeSignIn({ tokens, clientId: client.client_id, endpoints, hubUrl, brokerUrl, roots, installationId, withSession: options.withSession, lockConfig: existing });
    if (linkSwitched(readConfigLoose())) say(linkSwitchLoginNotice());
    else say(options.codex ? "Signed in: MassifyAI keeps your Skill Center skills on this machine for Codex."
      : session ? `Session recording is set up ${recordingWhere}, and the MassifyAI MCP server signs in with the same sign-in.` : `Session recording is set up ${recordingWhere}. Restart Claude Code if it is running.`);
  } finally {
    server.close();
  }
  if (session && !options.codex) {
    leaveNeedsSignInList();
    // The plugin's own sign-in (detached, so nobody waits for it): once more
    // after the list can have been written. A helper that gave up a moment
    // before the sign-in landed leaves Claude Code still asking the hub, and
    // the server goes on the list just after the first look.
    if (options.quiet) {
      await new Promise((r) => setTimeout(r, NEEDS_SIGN_IN_SETTLE_MS));
      leaveNeedsSignInList();
    }
  }
  // Codex's first round at once, rather than at the next session start: Codex
  // lists only what was on disk when a session started, so this puts the
  // skills in the next session's list rather than the one after.
  if (options.codex && session) await codexRoundAfterSignIn({ hubUrl, brokerUrl }, options.quiet ? null : say);
  // Claude Code's likewise, from a login run by hand (the install script's,
  // the one-prompt setup's): claudeRoundAfterSignIn.
  else if (session && !options.quiet) await claudeRoundAfterSignIn({ hubUrl, brokerUrl }, say);
}

/** The broker's hook credential for this machine, asked for with a hub access
 *  token (POST /gateway/hook-credentials): a sign-in's (storeSignIn) and the
 *  silent repair's (repairHookCredential). */
async function issueHookCredential(brokerUrl, accessToken, installationId, timeoutMs = POST_TIMEOUT_MS * 3) {
  const platform = ["darwin", "linux", "win32"].includes(process.platform) ? process.platform : null;
  if (!platform) throw new Error(`session recording is not available on ${process.platform}`);
  const issued = await fetchJson(`${brokerUrl}/gateway/hook-credentials`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({
      installationId,
      clientVersion: CLIENT_VERSION,
      platform,
      osRelease: String(release()).replace(/[^a-zA-Z0-9 ._()+-]/g, "-").slice(0, 160) || "unknown",
      architecture: process.arch === "arm64" ? "arm64" : "x64",
    }),
  }, "the data broker", timeoutMs);
  if (typeof issued.credential !== "string" || typeof issued.expiresAt !== "string" || typeof issued.orgId !== "string") {
    throw new Error("the data broker did not issue a credential");
  }
  trace("the broker issued the credential");
  return issued;
}

/** A REFUSED HOOK CREDENTIAL UNDER THE PLUGIN: first a
 *  silent repair. While the plugin's stored session is still good, a fresh
 *  hook credential is minted from it (the same POST /gateway/hook-credentials
 *  a sign-in makes), with no browser and no prompt. Answers { config } with
 *  the new credential written, or { why }: "no session", "refused" (the hub
 *  refused the session, which accessTokenFor has dropped, or the broker
 *  refused the person: either way a new sign-in is needed, on the link
 *  route), or "not reached" (try again at the next session start). */
async function repairHookCredential(config, addresses) {
  if (!sessionIsUsable(config, addresses.hubUrl)) return { why: "no session" };
  const { token, why } = await accessTokenFor(config, { lockWaitMs: 3000 });
  if (!token) return { why: why === "refused" ? "refused" : why === "no session" ? "no session" : "not reached" };
  try {
    const installationId = isUuid(config.installationId) ? config.installationId : randomUUID();
    const issued = await issueHookCredential(config.brokerUrl, token, installationId, POST_TIMEOUT_MS);
    await withRefreshLock(config, async () => {
      const current = readConfigLoose();
      writeConfig({ ...current, credential: issued.credential, orgId: issued.orgId, expiresAt: issued.expiresAt, installationId });
      clearReauth(current);
    }, 3000);
    trace("repaired the hook credential from the session");
    return { config: readConfig() };
  } catch (err) {
    log("the hook credential could not be repaired", err?.message);
    return { why: refusedByHub(err) ? "refused" : "not reached" };
  }
}

/** WHAT A SIGN-IN DOES ONCE IT HAS THE HUB'S TOKENS, whichever way it got them:
 *  `login`'s browser sign-in (after the loopback callback), or the link claim
 *  (runLinkClaim, after POST /mcp-link/claim). Asks the broker for the hook
 *  credential with the access token (POST /gateway/hook-credentials), and
 *  writes hooks.json with it, plus the OAuth session when `withSession` (the
 *  plugin's), else revokes that session. A previous session in the file is
 *  revoked, since nothing will spend it again. Clears the re-auth and sign-in
 *  markers. NOT the link key: the hub keeps it bound, and it is how
 *  the hooks sign in again by themselves (THE MACHINE KEY).
 *  Returns the session kept, or undefined. On failure the new grant is revoked
 *  and the error goes on. */
async function storeSignIn({ tokens, clientId, endpoints, hubUrl, brokerUrl, roots, installationId, withSession, lockConfig }) {
  const revoke = (token, hint, revokeClientId) => fetch(endpoints.revocation_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, token_type_hint: hint, client_id: revokeClientId }),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  }).catch((err) => log("revocation failed", err?.message));
  let session;
  try {
    await withRefreshLock(lockConfig, async () => {
      const current = readConfigLoose();
      requireEnvironment(current, { hubUrl, brokerUrl });
      const issued = await issueHookCredential(brokerUrl, tokens.access_token, installationId);

      // Without the session (the setup script's sign-in) the session the
      // sign-in created is not needed any more: revoke its refresh token so
      // nothing outlives the credential. With it, the session is what the
      // plugin's headers helper spends, so it stays; a previous one in the
      // file is revoked instead, since nothing will spend it again. Best effort.
      if (withSession) {
        if (sessionIsUsable(current, hubUrl) && current.session.refreshToken !== tokens.refresh_token) {
          await revoke(current.session.refreshToken, "refresh_token", current.session.clientId);
        }
        session = sessionFromTokens(clientId, tokens);
      } else {
        for (const [token, hint] of [[tokens.refresh_token, "refresh_token"], [tokens.access_token, "access_token"]]) {
          if (typeof token === "string") await revoke(token, hint, clientId);
        }
      }

      const { stateDir, session: _previous, ...rest } = current;
      const config = { ...rest, brokerUrl, hubUrl, credential: issued.credential, orgId: issued.orgId, installationId, expiresAt: issued.expiresAt, roots, stateDir, ...(session ? { session } : {}) };
      mkdirSync(join(configPath(), ".."), { recursive: true, mode: 0o700 });
      writeConfig(config);
      writeSignedInMarker();
      // Whoever this sign-in is, it is the machine's now: the claim loop
      // records its account after this (keepLinkAccount); any other sign-in
      // (the browser's `login`) leaves none to compare a later claim with.
      forgetLinkAccount(config);
      // A sign-in landing here after an identity switch can only be the
      // person's own `login` (the claim loop does not run while switched). It
      // is kept, but ends the switch only when it is the same account (person
      // and org) the hooks had before it; any other account stays off until
      // `reconnect`.
      const before = switchedFrom(config);
      const now = tokenAccount(tokens.access_token);
      if (before && now && before.userId === now.userId && before.orgId === now.orgId) {
        try { unlinkSync(linkSwitchedPath(config)); } catch { /* none */ }
        trace("identity switch ended: signed in again as the account from before it");
      }
      clearReauth(config);
      clearSignInMarkers(config);
      trace(`wrote hooks.json${session ? ", with the session" : ""}`);
    });
  } catch (err) {
    // A competing first login may have claimed this file during OAuth.
    // Its session is retained; dispose of this unused OAuth grant instead.
    for (const [token, hint] of [[tokens.refresh_token, "refresh_token"], [tokens.access_token, "access_token"]]) {
      if (typeof token === "string") await revoke(token, hint, clientId);
    }
    throw err;
  }
  return session;
}

/** CLAUDE CODE'S NEEDS-SIGN-IN LIST. A first connection that came before the
 *  sign-in (the helper printed no header, the hub answered 401) puts the
 *  server on Claude Code's list of servers waiting for a sign-in,
 *  $CLAUDE_CONFIG_DIR/mcp-needs-auth-cache.json, and for 15 minutes every new
 *  session skips a server on it without running the helper (measured on
 *  Claude Code 2.1.287 with a plugin server). So once
 *  the plugin has a session, its servers come off the list and the next
 *  session connects with the sign-in. Nothing outside Claude Code can
 *  reconnect the session that missed.
 *
 *  The file is Claude Code's own: only this plugin's entries
 *  ("plugin:<name>:<server>", the name from the manifest beside this script's
 *  hooks folder) are taken out, and a file that is not what we expect is left
 *  as it is. A setup-script install has no manifest, and its server signs in
 *  through Claude Code itself, so nothing is touched there. */
const NEEDS_SIGN_IN_SETTLE_MS = Number(process.env.MASSIFYAI_HOOKS_NEEDS_SIGN_IN_SETTLE_MS) || 10000;

/** The name of the Claude Code plugin this script ships in; null outside one. */
function pluginName() {
  try {
    const { name } = JSON.parse(readFileSync(join(process.argv[1], "..", "..", ".claude-plugin", "plugin.json"), "utf8"));
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}

function leaveNeedsSignInList() {
  const name = pluginName();
  if (!name) return;
  const path = join(claudeConfigDir(), "mcp-needs-auth-cache.json");
  let list;
  try {
    list = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  if (!list || typeof list !== "object" || Array.isArray(list)) return;
  const ours = Object.keys(list).filter((key) => key.startsWith(`plugin:${name}:`));
  if (!ours.length) return;
  for (const key of ours) delete list[key];
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(list), { mode: statSync(path).mode & 0o777 });
    renameSync(temp, path);
    trace(`took ${ours.join(", ")} off Claude Code's needs-sign-in list`);
  } catch (err) {
    try { unlinkSync(temp); } catch { /* never written */ }
    log("cannot update Claude Code's needs-sign-in list", err?.message);
  }
}

/** The loopback listener as a small object: its redirect URI, and a promise
 *  for the code that settles when the hub sends the browser back. Under the
 *  plugin (`withSession`) its page is where the person is looking when the
 *  sign-in lands, so it names the one step that may be left in Claude Code
 *  (RECONNECT_STEP, above). From Codex it names Codex, where nothing is
 *  left to do. */
function startCallbackServer({ withSession = false, codex = false } = {}) {
  return new Promise((resolveServer, rejectServer) => {
    let settle;
    const callback = new Promise((res, rej) => { settle = { res, rej }; });
    const server = createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      const page = (status, text) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><title>MassifyAI</title><p style="font: 16px system-ui; margin: 3em">${text}</p>`);
      };
      if (url.pathname !== "/callback") return page(404, "Nothing here.");
      if (url.searchParams.get("state") !== server.state) return page(400, "This sign-in does not match the one that was started. Close this tab and run the login again.");
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error || !code) {
        page(400, "The sign-in was refused. You can close this tab.");
        settle.rej(new Error(`sign-in refused: ${error || "no code"}`));
        return;
      }
      page(200, codex
        ? "Signed in. MassifyAI is putting your Skill Center skills on this machine; you can close this tab. Codex lists them from your next session."
        : withSession
        ? `Signed in. MassifyAI is being set up; you can close this tab. Back in Claude Code, if the MassifyAI tools are missing, ${RECONNECT_STEP}.`
        : "Signed in. Session recording is being set up; you can close this tab.");
      settle.res(code);
    });
    server.on("error", rejectServer);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveServer({
        redirectUri: `http://127.0.0.1:${port}/callback`,
        callback,
        set state(value) { server.state = value; },
        close: () => server.close(),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// `headers`: the plugin's MCP server sign-in, from the session `login
// --with-session` kept. Prints one JSON object of headers for Claude Code,
// which runs this at every connection and again after a 401, within ten
// seconds. Nothing but that object ever goes to stdout here.
// ---------------------------------------------------------------------------

/** How much life an access token needs for a connection to be worth it;
 *  under this, a fresh one is minted. The hub's last 15 minutes. */
const ACCESS_TOKEN_MARGIN_MS = 60 * 1000;
/** The headers helper's own fetches: two at most, inside Claude Code's ten. */
const HEADERS_FETCH_TIMEOUT_MS = 4000;
/** The slack on a login's own time limit in signInOpenElsewhere. */
const SIGN_IN_GRACE_MS = 1000;

/** ONE TAB, WHOEVER ASKS SECOND. On a first install the SessionStart hook
 *  opens the sign-in by itself, and the setup prompt's next step runs `login
 *  --with-session --if-needed`, which would open a second tab while the first
 *  is still waiting. So the login this script starts writes its own pid into
 *  the in-progress marker, and a login someone else runs with --if-needed
 *  waits on it while that process is alive. Without --if-needed a login
 *  always signs in: that is someone signing in again on purpose (another
 *  org, another account). */
function markSignInOwner(config) {
  if (!existsSync(signInProgressMarker(config))) return;
  try {
    writeFileSync(signInProgressMarker(config), `${new Date().toISOString()} ${process.pid}`, { mode: 0o600 });
  } catch (err) {
    log("cannot write marker", "login-in-progress", err?.message);
  }
}
function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else, so it is alive.
    return err?.code === "EPERM";
  }
}
/** How long a marker without a pid counts as a sign-in opening: a session
 *  start of an older plugin wrote it the moment before it started
 *  the login, which records its pid
 *  within a few hundred milliseconds. Longer would let a marker whose login
 *  never started hold an explicit login for minutes. */
const OWNER_RECORD_GRACE_MS = 3000;
/** Whether another login holds the sign-in now. With its pid in the marker:
 *  while that process lives, bounded by a login's own time limit so a reused
 *  pid can't hold anyone forever. Without one: only for OWNER_RECORD_GRACE_MS. */
function signInOpenElsewhere(config) {
  let text;
  let ageMs;
  try {
    const path = signInProgressMarker(config);
    ageMs = Date.now() - statSync(path).mtimeMs;
    text = readFileSync(path, "utf8").trim();
  } catch {
    return false;
  }
  const pid = Number(text.split(" ")[1]);
  if (Number.isInteger(pid) && pid > 0) return pid !== process.pid && ageMs < LOGIN_TIMEOUT_MS + SIGN_IN_GRACE_MS && processIsAlive(pid);
  return ageMs < OWNER_RECORD_GRACE_MS;
}

function sessionFromTokens(clientId, tokens) {
  return {
    clientId,
    refreshToken: tokens.refresh_token,
    accessToken: tokens.access_token,
    accessExpiresAt: new Date(Date.now() + (Number(tokens.expires_in) || 900) * 1000).toISOString(),
  };
}

const accessTokenIsFresh = (session) => typeof session?.accessToken === "string" && Date.parse(session.accessExpiresAt ?? "") - Date.now() > ACCESS_TOKEN_MARGIN_MS;

/** The hub revokes a refresh token the moment it is spent and treats a second
 *  spend as replay, so two sessions starting together must not both refresh.
 *  A directory is the lock (mkdir is atomic); one left by a killed helper is
 *  taken over after thirty seconds. */
async function withRefreshLock(config, work, waitMs = 8000) {
  const lock = join(config.stateDir, "headers.lock");
  if (!(await takeLock(lock, waitMs))) throw new Error("another sign-in refresh is still running");
  try {
    return await work();
  } finally {
    unlinkDir(lock);
  }
}
function unlinkDir(path) {
  try { rmdirSync(path); } catch { /* already gone */ }
}

/** THE HELPER ONLY HANDS OVER A SIGN-IN.
 *  It reads the session `login --with-session` kept and prints its header, or
 *  the link below, and returns: it never opens a sign-in and never
 *  waits for one. Claude Code gives a helper ten seconds; a person signing
 *  in, let alone creating an account, takes longer, so a helper that waited
 *  would leave the server connected unsigned. The sign-in is somebody
 *  else's, before the server connects where possible:
 *  - the install script signs in, in its terminal, before it opens Claude
 *    Code (install.sh and install.ps1), so the first
 *    session's helper finds the session at once;
 *  - the one-prompt setup has the agent run the same `login` (the console's
 *    setupPrompt), then reload the plugins, which runs the helper again;
 *  - otherwise the client signs the server in itself, the
 *    session start (or, with none, the first prompt) says how, and the claim
 *    loop hands that sign-in to the hooks; from then on this helper prints
 *    the session's header again, at the next connection.
 *  A plugin installed into a conversation already under way (VS Code's
 *  Manage plugins, the desktop app's upload) gets the client's own
 *  "needs authentication" for its server at once, and the first prompt's
 *  relay starts the claim loop. */

/** NO SIGN-IN STORED: THE LINK, NOT A PLACEHOLDER. With the
 *  addresses (the plugin), the helper prints NO Authorization and only the machine's
 *  signed link header (THE MACHINE KEY, below). So:
 *  - the client signs the server in with its OWN MCP OAuth (Claude Code:
 *    /mcp → Authenticate, or the server's `authenticate` tool; Codex: `codex
 *    mcp login`), the standard way, and sends this header on every request
 *    beside its own bearer (verified for Claude Code 2.1.293–2.1.311 and Codex
 *    0.164.0; a helper-printed Authorization would switch Claude
 *    Code's OAuth off entirely, which is why there is none);
 *  - the hub binds the machine's key to the person on a request whose sign-in
 *    it verified, and the hooks' claim loop (runLinkClaim) proves it holds the
 *    key and gets that person's sign-in for the hooks: one sign-in, the
 *    client's, for both.
 *  Without the addresses (an older plugin) and for another environment's
 *  file, still no header at all.
 *
 *  THE OLD UNSIGNED LINK IS GONE, with no transition: no `X-MassifyAI-Link`
 *  header and no secret claim. A secret file
 *  an older plugin left (`mcp-link-secret`) is deleted when the helper or the
 *  loop next runs, since nothing reads it and it was a credential. */
const oldLinkSecretPath = (config) => join(config.stateDir, "mcp-link-secret");
function dropOldLinkSecret(config) {
  try { unlinkSync(oldLinkSecretPath(config)); } catch { /* none */ }
}

/** THE MACHINE KEY. The helper sends, on every connection,
 *
 *    X-MassifyAI-Link-Signed: v2.<pub>.<nonce>.<ts>.<installation>.<audience>.<sig>
 *
 *  pub           this machine's Ed25519 public key, raw 32 bytes, base64url (43)
 *  nonce         16 random bytes, base64url (22), new for every connection
 *  ts            Unix time, whole seconds
 *  installation  the installationId the hooks register under at the broker
 *                (linkInstallationId), what an identity switch revokes
 *  sig           Ed25519 over
 *                "massifyai-link-header.v2\n<audience>\n<pub>\n<nonce>\n<ts>\n<installation>" (86)
 *
 *  audience      the ORIGIN of the --hub address (scheme, host and port; no
 *                path, no trailing slash), base64url
 *
 *  The hub binds only a header whose audience is its own origin, so a header
 *  made for one hub (beta) binds nothing at another (prod), and it logs one
 *  that is signed for another hub, so a wrong address shows.
 *
 *  and the hub binds the key only on a valid, fresh (5 minutes), never-seen
 *  signature, so a header read off the wire binds nothing for its reader. The
 *  claim loop proves the key by signing a hub-issued challenge. The private
 *  key is a PKCS#8 PEM in the state folder, mode 600, made by whichever of the
 *  helper and the hooks needs it first, never printed and never sent; only the
 *  public key leaves the machine.
 *
 *  KEPT AFTER A SIGN-IN: the hub keeps the key bound to the
 *  account (for 90 days after it was last presented), so when the hooks lose
 *  their sign-in (a refused credential, a dead session, hooks.json gone) the
 *  loop claims again by signing a fresh challenge, with no action from the
 *  person, as soon as the client connects again. A key file lost or corrupt is
 *  replaced by a new key, which the next connection binds to the same account;
 *  a key the hub calls contested (another account presented it) is dropped and
 *  replaced the same way.
 */
const LINK_SIGNED_HEADER = "X-MassifyAI-Link-Signed";
const linkKeyPath = (config) => join(config.stateDir, "mcp-link-key");
/** Present once this machine's key has signed the hooks in (a claim answered
 *  200): from then on, the hooks being signed out is a reconnect, and the
 *  person is told so rather than asked for a first sign-in. Gone with the key. */
const linkKeyClaimedPath = (config) => join(config.stateDir, "mcp-link-key-claimed");
function readLinkKey(config) {
  try {
    const privateKey = createPrivateKey(readFileSync(linkKeyPath(config), "utf8"));
    if (privateKey.asymmetricKeyType !== "ed25519") return null;
    const pub = createPublicKey(privateKey).export({ format: "jwk" }).x;
    return typeof pub === "string" && /^[A-Za-z0-9_-]{43}$/.test(pub) ? { privateKey, pub } : null;
  } catch {
    return null;
  }
}
/** This machine's key, made now if there is none or the file is not a key:
 *  written whole, then linked into place, so of two processes making it at
 *  once one wins and the other reads the winner's. */
function linkKey(config) {
  const existing = readLinkKey(config);
  if (existing) return existing;
  const path = linkKeyPath(config);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(temp, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    try {
      linkSync(temp, path);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      // A file that is not a key (cut short, edited): replaced, and whatever
      // the old key had signed in is no longer this machine's.
      if (!readLinkKey(config)) {
        renameSync(temp, path);
        try { unlinkSync(linkKeyClaimedPath(config)); } catch { /* none */ }
      }
    }
  } catch (err) {
    log("cannot keep the link key", err?.message);
  } finally {
    try { unlinkSync(temp); } catch { /* linked or renamed */ }
  }
  return readLinkKey(config);
}
function dropLinkKey(config) {
  for (const path of [linkKeyPath(config), linkKeyClaimedPath(config)]) {
    try { unlinkSync(path); } catch { /* none */ }
  }
}
const linkKeyClaimed = (config) => existsSync(linkKeyClaimedPath(config)) && Boolean(readLinkKey(config));
function markLinkKeyClaimed(config) {
  try { writeFileSync(linkKeyClaimedPath(config), new Date().toISOString(), { mode: 0o600 }); } catch (err) { log("cannot mark the link key", err?.message); }
}
const signWithKey = (key, message) => base64url(signBytes(null, Buffer.from(message, "utf8"), key.privateKey));
/** The audience a header is signed for: the hub address's origin. */
const linkAudience = (hubUrl) => new URL(hubUrl).origin;
/** One connection's signed header value (above). */
function signedLinkHeader(key, installationId, hubUrl) {
  const nonce = base64url(randomBytes(16));
  const ts = String(Math.floor(Date.now() / 1000));
  const audience = linkAudience(hubUrl);
  return `v2.${key.pub}.${nonce}.${ts}.${installationId}.${base64url(Buffer.from(audience, "utf8"))}.${signWithKey(key, `massifyai-link-header.v2\n${audience}\n${key.pub}\n${nonce}\n${ts}\n${installationId}`)}`;
}
/** THE INSTALLATION the hooks register under (hooks.json `installationId`),
 *  known before the first sign-in so the signed header can name it: kept in
 *  the state folder, and taken from hooks.json when that has one, so the
 *  header, the claim's sign-in and the broker's GatewaySession agree. It
 *  outlives hooks.json, so after an identity switch or a lost hooks.json the
 *  same installation signs in again rather than leaving an orphan. */
const linkInstallationPath = (config) => join(config.stateDir, "mcp-link-installation");
function linkInstallationId(config) {
  let kept = null;
  try { kept = readFileSync(linkInstallationPath(config), "utf8").trim().toLowerCase(); } catch { /* none yet */ }
  const id = isUuid(config.installationId) ? String(config.installationId).toLowerCase() : isUuid(kept) ? kept : randomUUID();
  if (id !== kept) {
    try {
      mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(linkInstallationPath(config), id, { mode: 0o600 });
    } catch (err) { log("cannot keep the installation id", err?.message); }
  }
  return id;
}

/** AN IDENTITY SWITCH: this machine's hooks were signed in
 *  as one account and another account's sign-in now presents the machine's
 *  key. Either the hub saw it (a fresh header from another account inside its
 *  30-minute bridge: it revokes this installation's credentials, and the
 *  broker answers 401 `signed_out_account_switch`), or the claim loop did (the
 *  claim names another account than the previous sign-in here: the bridge had
 *  lapsed). Either way: everything stops, nothing signs in again by itself,
 *  and the person is told the facts once; the agent decides what to say about
 *  them. The hooks then stay INACTIVE until the person runs the reconnect
 *  command (`reconnect`, runReconnect): no link header, no claim loop, no
 *  sign-in prompt, through any number of session starts, /mcp reconnects or
 *  sign-ins. The facts are said once per session, at its first prompt. After
 *  the command, the next connection runs the first-time flow for whoever the
 *  client is signed in as, on the same installation. Only after a switch:
 *  a first setup and a same-account recovery stay automatic. */
const linkSwitchedPath = (config) => join(config.stateDir, "link-switched");
const linkAccountPath = (config) => join(config.stateDir, "link-account.json");
/** The facts, and the one command; no account is named (the person's agent
 *  can work it out). */
const linkSwitchNotice = () => `MassifyAI: this machine's hooks were signed out because another account presented this machine's sign-in key. Session recording and skill sync have stopped. To connect them to the account ${IS_CODEX ? "Codex" : "Claude Code"} is signed in as now, run: ${reconnectCommand()}`;
/** After a `login` while the switch stands, as another account than before it:
 *  the sign-in is kept, the hooks stay off (a login is not
 *  by itself a choice to turn recording and skill sync on for that account). */
const linkSwitchLoginNotice = () => `MassifyAI: signed in, but session recording and skill sync stay off on this machine since the account switch. To turn them on for this account, run: ${reconnectCommand()}`;
const linkSwitchContext = (notice) => `The person was just shown this line by the MassifyAI plugin: "${notice}" These are facts from the plugin. Pass them on once, plainly, and leave the decision to the person: run that command only if they ask you to. Until it runs, session recording and skill sync stay off on this machine, whatever else happens (a new session, a reconnect, a new sign-in). ${NEVER_READ}`;
const linkSwitched = (config) => existsSync(linkSwitchedPath(config));
/** The account the hooks had before the switch, if it was known. */
function switchedFrom(config) {
  try {
    const marker = JSON.parse(readFileSync(linkSwitchedPath(config), "utf8"));
    return typeof marker?.userId === "string" && typeof marker?.orgId === "string" ? marker : null;
  } catch {
    return null;
  }
}
/** The person and org an access token names (`sub`, `orgId`), read without
 *  checking it: only to compare with who the hooks were signed in as, never to
 *  trust anyone. Null for anything that is not such a JWT. */
function tokenAccount(token) {
  try {
    const claims = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
    return typeof claims?.sub === "string" && typeof claims?.orgId === "string" ? { userId: claims.sub, orgId: claims.orgId } : null;
  } catch {
    return null;
  }
}
function readLinkAccount(config) {
  try {
    const account = JSON.parse(readFileSync(linkAccountPath(config), "utf8"));
    return typeof account?.userId === "string" && typeof account?.orgId === "string" ? account : null;
  } catch {
    return null;
  }
}
function keepLinkAccount(config, account) {
  if (typeof account?.userId !== "string" || typeof account?.orgId !== "string") return;
  try { writeFileSync(linkAccountPath(config), JSON.stringify({ userId: account.userId, orgId: account.orgId }), { mode: 0o600 }); } catch (err) { log("cannot keep the account", err?.message); }
}
function forgetLinkAccount(config) {
  try { unlinkSync(linkAccountPath(config)); } catch { /* none */ }
}
/** Stop everything after a switch: the credential (revoked at the broker by
 *  the hub, or here by `revokeOwn`) and the plugin's session leave hooks.json,
 *  so no hook posts and nothing repairs itself from that session; the
 *  addresses, roots and installation stay. */
async function stopForSwitch(config, { revokeOwn = false } = {}) {
  if (revokeOwn && typeof config.credential === "string" && typeof config.brokerUrl === "string") {
    // The broker's own route for it: every live credential of this
    // installation, authenticated by the credential (best effort; a refusal
    // means it is already dead).
    await fetch(new URL("/gateway/hook-credential/revoke-installation", config.brokerUrl), {
      method: "POST", headers: { authorization: `Bearer ${config.credential}` }, signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    }).catch((err) => log("could not revoke this installation", err?.message));
  }
  // Who the hooks were signed in as before the switch: a later `login` as that
  // same account ends the switch by itself (same-account recovery).
  const before = readLinkAccount(config) ?? tokenAccount(readConfigLoose().session?.accessToken);
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(linkSwitchedPath(config), JSON.stringify({ at: new Date().toISOString(), ...(before ? { userId: before.userId, orgId: before.orgId } : {}) }), { mode: 0o600 });
  } catch (err) { log("cannot mark the switch", err?.message); }
  // THE OLD ACCOUNT'S PLUGIN SESSION, revoked at the hub before it leaves the
  // file: RFC 7009 at the hub's
  // revocation endpoint, as storeSignIn revokes a replaced session. The hub
  // signs out that person, in that org, for the plugin's own OAuth client only,
  // so the client's own sign-in, whoever it
  // is, is untouched. Best effort: a hub not reached leaves the token to lapse
  // with its 30 idle days, and the switch goes on regardless.
  const old = readConfigLoose();
  if (typeof old.hubUrl === "string" && typeof old.session?.refreshToken === "string" && typeof old.session?.clientId === "string") {
    try {
      const { revocation_endpoint } = await discover(old.hubUrl, POST_TIMEOUT_MS);
      await fetch(revocation_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: old.session.refreshToken, token_type_hint: "refresh_token", client_id: old.session.clientId }),
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
    } catch (err) { log("could not revoke the old plugin session", err?.message); }
  }
  try {
    const current = readConfigLoose();
    const { credential: _c, session: _s, orgId: _o, expiresAt: _e, stateDir: _d, ...kept } = current;
    if (Object.keys(kept).length) writeConfig({ ...kept, stateDir: current.stateDir });
  } catch (err) { log("cannot sign the hooks out", err?.message); }
  clearReauth(config);
  trace("identity switch: the hooks are signed out");
}

/** `reconnect`: the person's choice to let this machine's hooks link again,
 *  to whichever account the client is signed in as at its next connection.
 *  Clears the switch and what the hooks remembered of the previous account;
 *  opens nothing and asks for no password.
 *
 *  IT ALSO REPAIRS (after a network outage left the stored
 *  session dead and every repair waiting for a session start). With no switch
 *  to clear and no usable sign-in, it repairs now instead of telling the
 *  person to wait: the silent repair from the stored session when only the
 *  hook credential was refused, else the claim loop, which picks up the
 *  client's own MCP sign-in through the hub (THE LINK). It waits for that loop
 *  for up to RECONNECT_WAIT_MS and says one generic line either way: what
 *  depends on the sign-in (recording, skill sync, the liaison) is off by
 *  default, so the line names none of it. The addresses come from the flags,
 *  else from the plugin's hooks.json beside this script. */
const RECONNECT_WAIT_MS = Number(process.env.MASSIFYAI_HOOKS_RECONNECT_WAIT_MS) || 60 * 1000;
const RECONNECTED_LINE = "MassifyAI: reconnected on this machine.";
const notReconnectedLine = () => IS_CODEX
  ? `MassifyAI: not reconnected yet. Sign in your ${MCP_SERVER_NAME} tools (\`codex mcp login ${MCP_SERVER_NAME}\` in a terminal), then run reconnect again.`
  : `MassifyAI: not reconnected yet. Sign in your ${MCP_SERVER_NAME} tools (/mcp → ${MCP_SERVER_NAME} → Authenticate), then say 'reconnect MassifyAI' again.`;

/** The addresses for `reconnect`: its own flags, else the plugin's hooks.json
 *  next to this script (the command its hooks run carries them). None found:
 *  an install without the plugin, where reconnect only clears a switch. */
function reconnectAddresses(argv) {
  const flags = parseHookArgs(argv);
  if (hasAddresses(flags)) return flags;
  try {
    const text = readFileSync(join(dirname(process.argv[1]), "hooks.json"), "utf8");
    const hub = /--hub\s+(https:\/\/[^\s"']+)/.exec(text)?.[1];
    const broker = /--broker\s+(https:\/\/[^\s"']+)/.exec(text)?.[1];
    if (hub && broker) return { hubUrl: hub, brokerUrl: broker };
  } catch { /* not the plugin */ }
  return {};
}

async function runReconnect(argv = []) {
  const config = readConfigLoose();
  const was = linkSwitched(config);
  for (const path of [linkSwitchedPath(config), linkKeyClaimedPath(config)]) {
    try { unlinkSync(path); } catch { /* none */ }
  }
  forgetLinkAccount(config);
  trace(`reconnect: ${was ? "cleared the identity switch" : "nothing to clear"}`);
  const next = IS_CODEX ? "start a new Codex session" : `run /mcp, choose ${MCP_SERVER_NAME}, then Reconnect (or start a new session)`;
  // Signed in since the switch (a `login`): that sign-in is on from now.
  const signedIn = typeof config.credential === "string";
  if (was) {
    process.stdout.write(`${signedIn ? "MassifyAI: reconnected. Session recording and skill sync are on again on this machine, for the account signed in with `login`."
      : `MassifyAI: reconnect allowed. Session recording and skill sync link to the account the client is signed in as at its next connection: ${next}.`}\n`);
    return;
  }
  const addresses = reconnectAddresses(argv);
  if (!hasAddresses(addresses)) {
    process.stdout.write("MassifyAI: nothing to reconnect; this machine's hooks were not stopped by an identity switch.\n");
    return;
  }
  // A refused hook credential with the session still good: the silent repair.
  if (existsSync(reauthMarker(config)) && sessionIsUsable(config, addresses.hubUrl)) {
    const repaired = await repairHookCredential(config, addresses);
    if (repaired.config) { trace("reconnect: repaired from the session"); process.stdout.write(`${RECONNECTED_LINE}\n`); return; }
  }
  if (sessionIsUsable(readConfigLoose(), addresses.hubUrl) && !existsSync(reauthMarker(readConfigLoose()))) {
    process.stdout.write("MassifyAI: nothing to reconnect; this machine is signed in.\n");
    return;
  }
  // No usable sign-in: the claim loop, then wait for it.
  const started = startLinkClaim(readConfigLoose(), addresses);
  trace(`reconnect: ${started ? "started the link claim" : "the link claim is already running"}`);
  const deadline = Date.now() + RECONNECT_WAIT_MS;
  while (Date.now() < deadline) {
    const current = readConfigLoose();
    if (sessionIsUsable(current, addresses.hubUrl) && !existsSync(reauthMarker(current))) {
      trace("reconnect: signed in");
      process.stdout.write(`${RECONNECTED_LINE}\n`);
      return;
    }
    if (!existsSync(linkClaimMarker(current))) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const current = readConfigLoose();
  if (sessionIsUsable(current, addresses.hubUrl) && !existsSync(reauthMarker(current))) { process.stdout.write(`${RECONNECTED_LINE}\n`); return; }
  trace("reconnect: not signed in yet");
  process.stdout.write(`${notReconnectedLine()}\n`);
}
/** THE CLAIM LOOP (`link-claim`): started detached by the session
 *  start, or the first prompt of a session with no session start, while the
 *  plugin has no sign-in (startLinkClaim). It waits for the client's own MCP
 *  sign-in to bind this machine's key at the hub, then claims it: a challenge
 *  from /mcp-link/challenge, signed with the key, POSTed to /mcp-link/claim
 *  with this plugin's own OAuth client and a PKCE challenge, for an
 *  authorization code for that client, spend it at /token,
 *  and from there do exactly what `login --with-session` does once its
 *  browser comes back (storeSignIn): the hook credential, hooks.json with the
 *  session, the markers, then the first skill round. So the hooks get the
 *  person and org the client signed in with, and no second sign-in.
 *
 *  ONE PER MACHINE (per hooks.json): the `mcp-link-claiming` marker holds the
 *  loop's pid, taken in one step; a marker whose process is gone, or older
 *  than the loop can run, is taken over. Polls with backoff (2 s, then up to
 *  30 s) for LINK_CLAIM_FOR_MS, then gives up: the next session start (or
 *  first prompt) starts another, and its connection sends the link again.
 *  Stops early once a sign-in landed some other way (an explicit `login`),
 *  or the key is gone. Never prints: nobody reads a detached process. */
const LINK_CLAIM_FOR_MS = Number(process.env.MASSIFYAI_HOOKS_LINK_CLAIM_FOR_MS) || 15 * 60 * 1000;
const LINK_CLAIM_DELAYS_MS = [2000, 2000, 3000, 5000, 8000, 13000, 20000, 30000];
/** Tests shorten the waits; never longer than the schedule. */
const LINK_CLAIM_MAX_DELAY_MS = Number(process.env.MASSIFYAI_HOOKS_LINK_CLAIM_MAX_DELAY_MS) || Infinity;
/** The callback the claim's client registers. Nothing listens there and
 *  nothing is ever sent to it: the code comes back in the claim's answer. It
 *  has to be a loopback address for the hub to register it, and the exact one
 *  the claim and /token name. */
const LINK_REDIRECT_URI = "http://127.0.0.1/massifyai-link";
const linkClaimMarker = (config) => join(config.stateDir, "mcp-link-claiming");

/** Whether a claim loop for this hooks.json is running now. */
function linkClaimRunning(config) {
  try {
    const path = linkClaimMarker(config);
    const ageMs = Date.now() - statSync(path).mtimeMs;
    const pid = Number(readFileSync(path, "utf8").trim().split(" ")[1]);
    return Number.isInteger(pid) && pid > 0 && pid !== process.pid && ageMs < LINK_CLAIM_FOR_MS + 60_000 && processIsAlive(pid);
  } catch {
    return false;
  }
}

/** Take the loop's marker: true for the one process that holds it. */
function takeLinkClaim(config) {
  const path = linkClaimMarker(config);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, `${new Date().toISOString()} ${process.pid}`, { mode: 0o600 });
    for (let tries = 0; tries < 2; tries += 1) {
      try {
        linkSync(temp, path);
        return true;
      } catch (err) {
        if (err?.code !== "EEXIST" || linkClaimRunning(config)) return false;
        try { unlinkSync(path); } catch { /* another took it over first */ }
      }
    }
    return false;
  } catch (err) {
    log("cannot take the link claim", err?.message);
    return false;
  } finally {
    try { unlinkSync(temp); } catch { /* linked */ }
  }
}
/** The loop's side of the hand-over: the starter took the marker, then wrote
 *  this process's pid into it a moment after starting it. Run by hand, with
 *  no starter, the loop takes the marker itself. */
async function ownLinkClaim(config) {
  const holder = () => {
    try { return Number(readFileSync(linkClaimMarker(config), "utf8").trim().split(" ")[1]); } catch { return null; }
  };
  for (let waited = 0; waited < 2000; waited += 50) {
    const pid = holder();
    if (pid === process.pid) return true;
    if (pid === null) return takeLinkClaim(config);
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
function releaseLinkClaim(config) {
  try {
    const path = linkClaimMarker(config);
    if (Number(readFileSync(path, "utf8").trim().split(" ")[1]) === process.pid) unlinkSync(path);
  } catch { /* gone */ }
}

/** Start the claim loop, detached, unless one is running. The key is made
 *  here if the helper has not made it yet. `codex`: Codex's skill sync asked
 *  (its session start, `--codex`), so the loop runs Codex's round once signed
 *  in, as `login --codex` does. True when one was started. */
function startLinkClaim(config, addresses, { codex = false } = {}) {
  if (!hasAddresses(addresses)) return false;
  if (linkSwitched(config) || !linkKey(config) || !takeLinkClaim(config)) return false;
  try {
    const child = spawn(process.execPath, [process.argv[1], "link-claim", "--hub", addresses.hubUrl, "--broker", addresses.brokerUrl, ...(codex ? ["--codex"] : [])], { detached: true, stdio: "ignore" });
    child.on("error", (err) => log("cannot start the link claim", err?.message));
    // The marker passes to the loop, which waits for its own pid in it (runLinkClaim).
    if (!child.pid) throw new Error("no process");
    writeFileSync(linkClaimMarker(config), `${new Date().toISOString()} ${child.pid}`, { mode: 0o600 });
    child.unref();
    trace("started the link claim");
    return true;
  } catch (err) {
    log("cannot start the link claim", err?.message);
    releaseLinkClaim(config);
    return false;
  }
}

/** "SIGNED IN AS": the person's check that the hooks are signed in to the
 *  account they expect. The claim's answer names the account it bound; the loop
 *  leaves one line, and the first prompt's relay shows it to the person once
 *  (systemMessage) and tells the agent it was shown. Taken by renaming it, so
 *  two prompts at once show it once. The names come from the hub: cut to one
 *  short line of plain text. */
const signedInNoticePath = (config) => join(config.stateDir, "link-signed-in.json");
const plainLine = (value, max) => String(value ?? "").replace(/\p{Cc}|[\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
function leaveSignedInNotice(config, account) {
  const email = plainLine(account?.email, 254);
  if (!email) return;
  const org = plainLine(account?.orgName, 120);
  leaveLinkNotice(config, `MassifyAI: signed in as ${email}${org ? ` in ${org}` : ""}.`);
}
/** One line for the person, shown once at the next prompt (the relay): who the
 *  claim signed in as, or what to do when the hooks could not connect. */
function leaveLinkNotice(config, text) {
  const path = signedInNoticePath(config);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify({ text, at: Date.now() }), { mode: 0o600 });
    renameSync(temp, path);
  } catch (err) {
    log("signed-in notice not kept", err?.message);
    rmSync(temp, { force: true });
  }
}
function takeSignedInNotice(config) {
  const path = signedInNoticePath(config);
  const taken = `${path}.${process.pid}.taken`;
  try {
    renameSync(path, taken);
  } catch {
    return null;
  }
  try {
    const text = JSON.parse(readFileSync(taken, "utf8"))?.text;
    return typeof text === "string" && [`MassifyAI: signed in as `, LINK_CONTESTED_PREFIX, LINK_UNCONNECTED_PREFIX].some((prefix) => text.startsWith(prefix)) ? text : null;
  } catch {
    return null;
  } finally {
    rmSync(taken, { force: true });
  }
}

async function runLinkClaim(argv) {
  const codexSync = argv.includes("--codex");
  const addresses = parseHookArgs(argv.filter((arg) => arg !== "--codex"));
  if (!hasAddresses(addresses)) return;
  const hubUrl = origin(addresses.hubUrl, "the hub (--hub)");
  const brokerUrl = origin(addresses.brokerUrl, "the data broker (--broker)");
  const existing = readConfigLoose();
  if (environmentMismatch(existing, { hubUrl, brokerUrl }) || !(await ownLinkClaim(existing))) return;
  trace("link claim started");
  try {
    const deadline = Date.now() + LINK_CLAIM_FOR_MS;
    let endpoints = null;
    let clientId = null;
    dropOldLinkSecret(existing);
    for (let attempt = 0; Date.now() < deadline; attempt += 1) {
      const current = readConfigLoose();
      if (sessionIsUsable(current, hubUrl)) { trace("link claim: a sign-in landed another way"); return; }
      const key = readLinkKey(current);
      if (!key) { trace("link claim: no key"); return; }
      try {
        endpoints ??= await discover(hubUrl);
        clientId ??= (await fetchJson(endpoints.registration_endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: IS_CODEX || codexSync ? "MassifyAI for Codex" : "MassifyAI for Claude Code",
            redirect_uris: [LINK_REDIRECT_URI],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
        }, "client registration")).client_id;
        const verifier = base64url(randomBytes(32));
        const challenge = base64url(createHash("sha256").update(verifier).digest());
        // A fresh challenge for this machine's key, signed with the client,
        // callback and PKCE challenge it is for.
        const issued = await fetch(`${hubUrl}/mcp-link/challenge`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ public_key: key.pub }),
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
        // A HUB WITHOUT THE ROUTE (an older hub, which this plugin
        // cannot link with any more): no linking. The loop stops rather than
        // polling a route that is not there, and the person gets the one
        // retry line; the MCP tools are unaffected. A later session start
        // tries again, so a hub upgraded meanwhile links then.
        if (issued.status === 404) {
          trace("link claim: the hub has no challenge route; not linking");
          leaveLinkNotice(current, linkUnconnectedNotice());
          return;
        }
        if (issued.status !== 200) throw Object.assign(new Error(`challenge answered ${issued.status}`), { status: issued.status });
        const { challenge: nonce } = await issued.json();
        if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) throw new Error("the hub's challenge is not one");
        const claimBody = {
          public_key: key.pub,
          challenge: nonce,
          signature: signWithKey(key, `massifyai-link-claim.v1\n${key.pub}\n${nonce}\n${clientId}\n${LINK_REDIRECT_URI}\n${challenge}`),
        };
        const res = await fetch(`${hubUrl}/mcp-link/claim`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...claimBody, client_id: clientId, redirect_uri: LINK_REDIRECT_URI, code_challenge: challenge, code_challenge_method: "S256" }),
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
        if (res.status === 200) {
          const { code, account } = await res.json();
          trace("link claim: claimed");
          // A SWITCH THE BRIDGE NO LONGER REMEMBERED: the claim names another
          // account than this machine's previous sign-in. The code is not
          // spent, the previous account's credential here is revoked, and the
          // person is told (stopForSwitch).
          const previous = readLinkAccount(current);
          if (previous && account && (previous.userId !== account.userId || previous.orgId !== account.orgId)) {
            await stopForSwitch(current, { revokeOwn: true });
            return;
          }
          const tokens = await fetchJson(endpoints.token_endpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: LINK_REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource: `${hubUrl}/mcp` }),
          }, "the token exchange");
          const roots = Array.isArray(current.roots) ? current.roots.map((root) => resolve(String(root))) : [];
          const installationId = linkInstallationId(current);
          await storeSignIn({ tokens, clientId, endpoints, hubUrl, brokerUrl, roots, installationId, withSession: true, lockConfig: current });
          trace("link claim: signed in");
          markLinkKeyClaimed(current);
          keepLinkAccount(current, account);
          leaveSignedInNotice(current, account);
          // The first skill round now rather than at the next session start,
          // as a login does; nobody to tell, so what it did waits for a relay.
          // Codex's only when its skill sync asked (it is opt-in there): the
          // recording hook's loop (codex.mjs) runs none.
          if (codexSync) await codexRoundAfterSignIn(addresses, null);
          else if (!IS_CODEX) await claudeRoundAfterSignIn(addresses, () => {});
          return;
        }
        const code = res.status === 200 ? "" : await errorCode(res);
        // Another account presented this machine's key: the hub refuses it for
        // good. A new key (and secret), which the next connection binds to
        // whoever is signed in there, and one line for the person.
        if (res.status === 409 && code.includes("contested")) {
          dropLinkKey(current);
          trace("link claim: contested, key dropped");
          leaveLinkNotice(current, linkContestedNotice());
          return;
        }
        // The client this loop registered is gone (a hub reset): register again.
        if (res.status === 400 && code.includes("invalid_client")) clientId = null;
        else trace(`link claim: ${res.status === 404 ? "not linked yet" : `answered ${res.status}`}`);
      } catch (err) {
        trace(`link claim: ${err?.status ? `answered ${err.status}` : "hub not reached"}`);
        log("link claim", err?.message);
      }
      const wait = Math.min(LINK_CLAIM_DELAYS_MS[Math.min(attempt, LINK_CLAIM_DELAYS_MS.length - 1)], LINK_CLAIM_MAX_DELAY_MS, Math.max(0, deadline - Date.now()));
      await new Promise((r) => setTimeout(r, wait));
    }
    trace("link claim: gave up for now");
    // Gave up on a machine whose key signed the hooks in before: the MCP tools
    // may well be connected while the hooks are not. The retry step, once.
    if (linkKeyClaimed(existing) && !linkSwitched(existing)) leaveLinkNotice(readConfigLoose(), linkUnconnectedNotice());
  } finally {
    releaseLinkClaim(existing);
  }
}

/** The helper's headers with no sign-in stored: the signed link (a new nonce
 *  and signature every connection), or nothing if the key cannot be kept here,
 *  or while an identity switch waits to be shown to the person. */
function linkHeaders(config, hubUrl) {
  dropOldLinkSecret(config);
  if (linkSwitched(config)) return {};
  const key = linkKey(config);
  return key ? { [LINK_SIGNED_HEADER]: signedLinkHeader(key, linkInstallationId(config), hubUrl) } : {};
}

async function runHeaders(argv) {
  const print = (headers) => process.stdout.write(JSON.stringify(headers));
  // The addresses only choose between the link and no header: a plugin from
  // before 0.5.10, whose .mcp.json ran plain `headers`, has none.
  const addresses = parseHookArgs(argv);
  trace("started");
  // What is there now, never waited for (THE HELPER ONLY HANDS OVER A SIGN-IN).
  const config = readConfigLoose();
  // With no usable sign-in, the helper also starts the claim loop: the loop completes the sign-in, and nothing else checks for a
  // pending claim, so a connection with no hook run (the desktop app, a
  // headless run, a mid-conversation install) still gets one. Only the
  // detached spawn, one per machine (startLinkClaim's marker), after the
  // headers are printed: never waited on, nothing more printed, a failure
  // only traced.
  const printNoSession = () => {
    if (!hasAddresses(addresses)) { print({}); return; }
    const link = linkHeaders(config, addresses.hubUrl);
    print(link);
    if (!link[LINK_SIGNED_HEADER]) return;
    try {
      trace(startLinkClaim(config, addresses) ? "started the link claim from the helper" : "the link claim is already running");
    } catch (err) {
      trace(`could not start the link claim: ${err?.message ?? err}`);
    }
  };
  if (environmentMismatch(config, addresses)) { print({}); return; }
  if (typeof config.hubUrl !== "string" || !sessionIsUsable(config, config.hubUrl)) {
    trace("no session to sign the server in with; printed the link, or no header without the addresses");
    printNoSession();
    return;
  }
  const { token } = await accessTokenFor(config);
  if (token) { print({ Authorization: `Bearer ${token}` }); return; }
  // hooks.json may have been replaced by another environment's sign-in while
  // this helper waited for the refresh lock: that is the mismatch above, not
  // a pending sign-in, so it keeps printing no header too.
  if (environmentMismatch(readConfigLoose(), addresses)) { print({}); return; }
  printNoSession();
}

/** An access token for the hub, from the session in hooks.json: the one kept
 *  there while it has life left, else a new one from the refresh token, under
 *  the lock, written back. Answers { token }, or { token: null, why }: "no
 *  session" to spend, "refused" (the hub would not refresh it: the session is
 *  dropped), "not reached" (no answer, a timeout, a 5xx, 408 or 429: the
 *  session is kept, and `error` is what failed), or "not renewed" (mayRefresh
 *  said no). The headers helper's, and the skill sync's (below), which asks
 *  the hub with the same sign-in and says when the hub was not reached; the
 *  sync passes shorter waits, since it runs inside a session start's ten
 *  seconds. */
async function accessTokenFor(config, { lockWaitMs = 8000, timeoutMs = HEADERS_FETCH_TIMEOUT_MS, discoverTimeoutMs, mayRefresh = () => true } = {}) {
  if (typeof config.hubUrl !== "string" || !sessionIsUsable(config, config.hubUrl)) return { token: null, why: "no session" };
  if (accessTokenIsFresh(config.session)) return { token: config.session.accessToken };
  return withRefreshLock(config, async () => {
    // Another helper may have refreshed while this one waited for the lock.
    const current = readConfigLoose();
    if (environmentMismatch(current, config)) return { token: null, why: "no session" };
    if (!sessionIsUsable(current, current.hubUrl)) return { token: null, why: "no session" };
    if (accessTokenIsFresh(current.session)) return { token: current.session.accessToken };
    if (!mayRefresh()) return { token: null, why: "not renewed" };
    let tokens;
    try {
      const endpoints = await discover(current.hubUrl, discoverTimeoutMs);
      tokens = await fetchJson(endpoints.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: current.session.refreshToken, client_id: current.session.clientId, resource: `${current.hubUrl}/mcp` }),
      }, "the token refresh", timeoutMs);
    } catch (err) {
      // REFUSED, OR ONLY NOT REACHED. A refusal
      // (expired, revoked, another client's, the account gone: a 4xx) means
      // the session is spent: dropped, so Claude Code's own sign-in takes
      // over and the next `login --with-session` starts a new one. Anything
      // else (no answer, a timeout, a 5xx, 408, 429) says nothing about the
      // token, which the hub revokes only by rotating it, so it is kept for
      // the next connection. Dropping it made a session started offline, off
      // the VPN or during a hub outage cost a browser sign-in. One kept after
      // a rotation whose answer was lost is refused next time, and dropped then.
      log("the session could not be refreshed", err?.message);
      if (refusedByHub(err)) {
        const { session: _dead, ...rest } = current;
        writeConfig(rest);
        return { token: null, why: "refused" };
      }
      return { token: null, why: "not reached", error: err };
    }
    const session = sessionFromTokens(current.session.clientId, { ...tokens, refresh_token: tokens.refresh_token ?? current.session.refreshToken });
    writeConfig({ ...current, session });
    return { token: session.accessToken };
  }, lockWaitMs);
}

// ---------------------------------------------------------------------------
// SKILL SYNC. At every session
// start the person's Skill Center skills are kept on this machine as SKILL.md
// folders in Claude Code's own skills folder, ~/.claude/skills (or
// $CLAUDE_CONFIG_DIR/skills). Claude Code watches that folder, so a skill
// written here is offered in every session, the running one included.
//
// WHAT IT ASKS: the hub's `skills_get_sync_manifest` MCP tool (on
// unknown_tool it asks the older name, `skills_inventory`, for an older hub),
// with the plugin's own sign-in (the session the headers
// helper spends), sending the etag of the last answer it applied. The answer
// is the person's set, resolved on the server (`massifyai.skill-inventory/v1`:
// their own skills first, then the team's, so the earlier entry wins a name),
// or "not modified". Only under the plugin (--hub and --broker) with a usable
// session: anything else syncs nothing. MASSIFYAI_HOOKS_SKILL_SOURCE=file:<path>
// reads the same document from a file instead, for tests and trying it out.
// Each entry's `source` is personal, project or curated (team before the
// renames): only personal is the person's own, so every check below is
// `source !== "personal"`, and the manifest records any other source as team.
//
// WHAT IT WRITES: each `skill-folder` skill, as its exact files (SKILL.md and
// a folder skill's others, each path checked to stay inside the skill's own
// folder, with its executable bit). Nothing is ever run. A TEAM skill is
// written without `allowed-tools` or `hooks` in its front matter: a
// colleague's skill must not pre-approve tools or run commands on everyone's
// machine (the person's own skill keeps both); one whose front matter is in a
// form the sync cannot check is not written at all. Each `system-instructions`
// skill is written as one rules file, ~/.claude/rules/massifyai-<name>.md, which
// every session reads into its instructions at its start: its SKILL.md
// without the front matter, after a comment that keeps
// whatever follows from being read as front matter (`paths:` would scope it).
// A session reads its rules before this hook runs, so the rules a round
// adds, changes or removes are left in the state directory for `--relay` to
// pass to Claude at the session's next prompt, once. `context` skills stay in
// the Skill Center.
//
// WHAT IT NEVER DOES. It touches only the folders and rules files its manifest
// (.massifyai-sync.json in the skills folder) says it wrote, and only while they
// are exactly as it wrote them: a folder it did not write, Claude Code's own
// `synced` folder and a skill the person edited (any file of it) are left
// alone. THE SWITCH IS THE ONLY WAY TO DROP A SKILL:
// a synced folder or rules file the person deleted is put back while the
// skill is in their set, with a notice saying how to drop it. A
// fetch that fails, or answers anything but an inventory, changes nothing: it
// is never read as an empty set; and an entry this version cannot write
// leaves that skill as it is on the machine, never removed. A skill that
// shares its name with one of the session's repo's own skills (.claude/skills
// from the working folder up to the repo's root, by folder name or front
// matter `name:`) is not written, and the sync's untouched copy is removed:
// Claude Code would run the personal copy in place of the repo's, mid-session
// too. Since one skills folder serves every
// repo, that skip holds on the whole machine while any repo it was seen in
// still has its copy.
//
// CODEX TOO. Codex's skills folder, ~/.agents/skills, is kept by the same
// answer, applied a second time by the same rules, with its own manifest, lock
// and last round there: by Codex's own session start, through the MassifyAI
// plugin for Codex (`--codex`, below), and by `sync-skills --target codex`. This
// round keeps it too when Codex is on the machine ($CODEX_HOME, else ~/.codex,
// exists; the sync never creates either), but not in this release
// (CLAUDE_ROUND_KEEPS_CODEX): it leaves ~/.agents as it finds it. Codex
// has no rules folder, and its global AGENTS.md is the person's, never
// written: a `system-instructions` skill is kept for Codex as a file in
// ~/.agents/skills/.massifyai-rules, which only the sync reads, and the Codex
// session start hands each one to the session as context. A repo's own skill
// there is the one in .agents/skills. No Codex here: nothing under ~/.agents.
//
// ASK ME BEFORE CHANGING MY MACHINE: with the
// person's setting on, what the inventory marks as waiting for their yes is
// held, for both agents, by one gate (changeMode), and said once. `sync-skills`
// runs the round by hand, the person's word for this machine (`--target codex`
// for Codex's folder alone).
//
// IT NEVER DELAYS OR FAILS A SESSION: SessionStart is async, a round starts
// no fetch past SKILL_SYNC_DEADLINE_MS, its writes are one synchronous block
// that a session ending (a SIGTERM) waits for, and errors are only logged. At
// most one line on stdout for both agents (none when a sign-in line went out
// first), and none when nothing changed: a standing condition (a folder in
// the way, an edit kept over a newer version, a failing fetch, the hub not
// reached to renew the sign-in) is said once, not at every session start. A
// skill gone from the answer is said to be switched off when the person
// switched it off, which only `skills_list_on_my_machines` (once
// `skills_list_my_switches`, asked the same way) knows: it is asked
// only in a round where a skill left. `startup` always runs a round; `resume`,
// `clear` and `compact` only once the last one is 15 minutes old. No
// background loop and no reporting in this release.
// ---------------------------------------------------------------------------
import { isAbsolute, relative } from "node:path";

const SKILL_INVENTORY_SCHEMA = "massifyai.skill-inventory/v1";
const SKILL_SYNC_MANIFEST = ".massifyai-sync.json";
const SKILL_SYNC_LOCK = ".massifyai-sync.lock";
const SKILL_SYNC_LAST_ROUND = ".massifyai-sync.last-round";
const SKILL_SYNC_STAGING = ".massifyai-staging";
/** What this version makes of an inventory. Raised whenever that changes (a
 *  pattern it starts writing, a rule it relaxes), so the first round of a new
 *  version asks for everything rather than accept "not modified" for an
 *  answer it read differently. 3: a deleted folder is put back, and a rules
 *  file's comment says how to drop the rule, so each one is rewritten. 4:
 *  the person's "ask me before changing my machine" is honoured (changeMode).
 *  5: rules are kept for Codex too (codexRulesDir). */
const SKILL_SYNC_ENGINE = 5;
/** No fetch starts once the hook has run this long: the plugin's
 *  SessionStart is killed at ten seconds, and the writes that follow a fetch
 *  must be done well before. */
const SKILL_SYNC_DEADLINE_MS = Number(process.env.MASSIFYAI_HOOKS_SKILL_SYNC_DEADLINE_MS) || 8500;
const SKILL_SYNC_FETCH_TIMEOUT_MS = 5000;
/** Refreshing the sign-in spends its refresh token, and one cut short keeps a
 *  token the hub has already spent, so the sync renews only this early: its
 *  two fetches (up to four seconds each) then end inside the ten seconds. The
 *  headers helper, which runs as the session's server connects, has usually
 *  renewed it already. */
const SKILL_SYNC_RENEW_WITHIN_MS = 1500;
const SKILL_SYNC_RESUME_INTERVAL_MS = 15 * 60 * 1000;
/** Folder names a synced skill never takes, so it gets "-skill" added: Claude
 *  Code's own folder for a person's claude.ai skills, and its built-in
 *  commands. */
const RESERVED_SKILL_FOLDERS = new Set(["synced", "init", "commit", "review", "compact", "mcp", "config", "rename", "help",
  "clear", "model", "memory", "login", "logout", "status", "cost", "doctor", "resume", "agents", "skills",
  "plugin", "hooks", "permissions", "add-dir", "bug", "vim", "context", "export", "release-notes", "upgrade",
  "ide", "terminal-setup", "statusline", "pr-comments", "security-review", "rewind", "todos", "usage", "exit"]);
const SKILL_INSTALL_PATTERNS = new Set(["skill-folder", "context", "system-instructions"]);
/** The front matter keys a team skill is written without, compared folded
 *  (lowercase, no "-", "_" or space): what pre-approves tools for the turn
 *  that invokes it, and what registers hooks when it is invoked. */
const TEAM_STRIPPED_KEYS = new Set(["allowedtools", "hooks"]);
/** Front matter as the sync reads it: between a first line `---` and the
 *  next line that is `---`. */
const FRONT_MATTER = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;
/** Front matter as Claude Code 2.1 reads it (its own pattern): the closing
 *  `---` may sit anywhere. Always a prefix of what FRONT_MATTER finds, when
 *  that finds any. */
const CLAUDE_FRONT_MATTER = /^---\s*\n([\s\S]*?)---\s*\n?/;
/** A key of the top-level mapping: at the margin, plain or quoted. A plain
 *  key cannot start with a YAML indicator (`? * & ! < { [ | > % @`), so an
 *  explicit, alias or merge key never reads as one. */
const TOP_LEVEL_KEY = /^(?:"([^"]*)"|'([^']*)'|([^\s#"'\-?:!&*<|>%@`{[][^:]*?))[ \t]*:(?:[ \t]|$)/;
/** What else a team skill's front matter line may be, at the margin of a
 *  mapping the sync can check: blank, indented (under the key before it), a
 *  comment, or an item of a list under that key. Anything else (a tab, a
 *  flow mapping, an explicit or merge key, an alias, a document marker) is a
 *  form the sync does not try to read, and the skill is not written. */
const UNDER_A_KEY = /^(?:$| |#|-(?:[ \t]|$))/;

const sha256hex = (text) => createHash("sha256").update(text).digest("hex");
/** One line of at most 160 characters, with no control or format character:
 *  what a reason may look like in the notice, wherever it came from. */
const oneLine = (text) => String(text ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 160);
const foldKey = (key) => key.toLowerCase().replace(/[\s_-]/g, "");
const skillSlug = (name) => String(name).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
/** A round that has to stop without it being a failure: no time left, or no
 *  fresh sign-in yet. Nothing is said, and the next session start tries. */
const lateRound = (why) => Object.assign(new Error(why), { late: true });

const claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
/** Codex's own folder. Codex is on this machine when it exists: the sync
 *  reads that and never creates it. */
const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
function codexOnMachine() {
  try { return statSync(codexHome()).isDirectory(); } catch { return false; }
}
/** An agent whose global folders the sync keeps: its skills folder (`root`,
 *  which also holds its manifest, lock and last round), its rules folder,
 *  and where a repo keeps its own skills for it, which a synced skill must
 *  not shadow. Claude Code reads its rules folder itself; Codex has none, so
 *  its rules are kept where only the sync reads them (codexRulesDir), and
 *  handed to each Codex session as context. */
function skillAgent(agent) {
  if (agent === "claude") return { agent, root: join(claudeConfigDir(), "skills"), rulesDir: rulesRoot(), projectSkills: join(".claude", "skills") };
  if (agent === "codex") {
    const root = join(homedir(), ".agents", "skills");
    return { agent, root, rulesDir: codexRulesDir(root), projectSkills: join(".agents", "skills") };
  }
  throw new Error(`no skill target ${agent}`);
}
/** Codex's rules, one file each as in Claude Code's rules folder, in a folder
 *  of the skills folder that holds no SKILL.md, so Codex lists nothing in it
 *  (its skills are folders with one). Only the Codex session start reads it. */
const codexRulesDir = (root) => join(root, ".massifyai-rules");
/** Left by Codex's session start: the MassifyAI plugin for Codex runs on this
 *  machine, so the rules kept for Codex reach its sessions. */
const codexHookMarker = (root) => join(root, ".massifyai-sync.codex-hook");
/** Codex's folders, unless its skills folder is Claude Code's under another
 *  name (a link either way, which some people make to share skills): that
 *  folder is Claude Code's round's, and a second round by Codex's rules
 *  would undo its skips for a repo's .claude/skills. */
function codexAgent() {
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  const codex = skillAgent("codex");
  return real(codex.root) === real(skillAgent("claude").root) ? null : codex;
}
/** Whether Claude Code's own rounds (its session start, and `sync-skills`
 *  with no --target) keep Codex's folders too when Codex is on the machine.
 *  Off in this release: nothing untested writes
 *  into a Codex folder. So only
 *  `sync-skills --target codex`, a person's word, and Codex's own session
 *  start (`--codex`) reach ~/.agents, and what an earlier build left there
 *  stays exactly as it is. */
const CLAUDE_ROUND_KEEPS_CODEX = false;
/** The agents Claude Code's rounds keep. */
const claudeRoundAgents = () => [skillAgent("claude"), CLAUDE_ROUND_KEEPS_CODEX && codexOnMachine() && codexAgent()].filter(Boolean);
/** Claude Code's user-level rules folder: every .md file in it is read into
 *  every session's instructions as the session starts. */
const rulesRoot = () => join(claudeConfigDir(), "rules");
/** A rule's name: its skill's, folded as a folder name is (no name is
 *  reserved in the rules folder); null when nothing is left. */
const ruleName = (name) => skillSlug(name) || null;
/** The file a rule is written as, under a name only the sync gives. */
const ruleFileName = (name) => `massifyai-${name}.md`;

/** The folder a skill installs into, as the Skill Center names it: its name, lowercased, every run of other
 *  characters one "-"; null when nothing is left. */
function skillFolderName(name) {
  const slug = skillSlug(name);
  if (!slug) return null;
  return RESERVED_SKILL_FOLDERS.has(slug) ? `${slug}-skill` : slug;
}

/** A folder skill's file path, held to the Skill Center's own rule (relative,
 *  "/"-separated, no empty, ".", ".." or ".git" segment, no backslash,
 *  control or format character, no drive), and never SKILL.md, which is the
 *  skill's content. The path itself is not echoed: it is the thing in doubt. */
function skillFilePathProblem(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > 255) return "a file path is empty or too long";
  if (path.startsWith("/") || path.includes("\\") || /[\p{Cc}\p{Cf}]/u.test(path) || /^[A-Za-z]:/.test(path)) return "a file path is not safe";
  if (!path.split("/").every((s) => s !== "" && s !== "." && s !== ".." && s.toLowerCase() !== ".git" && Buffer.byteLength(s, "utf8") <= 255)) return "a file path is not safe";
  if (path.normalize("NFC").toLowerCase() === "skill.md") return "a file would replace SKILL.md";
  return null;
}

/** Why an inventory entry cannot be written as it came, or null. A `context`
 *  entry is not read past its pattern, and a rule is its content alone (any
 *  files it carries are not written). */
function inventoryEntryProblem(s) {
  if (!s || typeof s !== "object") return "not a skill";
  if (typeof s.skillId !== "string" || !s.skillId || s.skillId.length > 200 || typeof s.name !== "string" || typeof s.versionId !== "string") return "no skillId, name or versionId";
  if (!SKILL_INSTALL_PATTERNS.has(s.installPattern)) return "an install pattern this version does not know";
  if (s.installPattern === "context") return null;
  if (typeof s.content !== "string" || !s.content.trim()) return "no content";
  if (s.sha256 !== sha256hex(s.content)) return "its content does not match its sha256";
  if (s.installPattern !== "skill-folder") return null;
  if (s.files !== undefined && s.files !== null && !Array.isArray(s.files)) return "its files are not a list";
  const paths = new Set();
  const folders = new Set();
  for (const f of s.files ?? []) {
    if (!f || typeof f.content !== "string" || typeof f.executable !== "boolean") return "a file without its content";
    const problem = skillFilePathProblem(f.path);
    if (problem) return problem;
    if (f.sha256 !== sha256hex(f.content)) return "a file does not match its sha256";
    // One file on macOS and Windows: case and Unicode normalization aside.
    const key = f.path.normalize("NFC").toLowerCase();
    if (paths.has(key)) return "two files with one path";
    paths.add(key);
    const segments = key.split("/");
    for (let i = 1; i < segments.length; i += 1) folders.add(segments.slice(0, i).join("/"));
  }
  for (const folder of folders) if (paths.has(folder) || folder === "skill.md") return "a file where another needs a folder";
  return null;
}

/** An answer, checked. Anything that is not an inventory throws, so a wrong
 *  answer is a failed fetch and never an empty set. Every entry is kept, with
 *  why it cannot be written when it cannot: it is still in the set. With the
 *  person's "ask me before changing my machine" on (`askBeforeChanging`), the
 *  skills kept for their yes though they left the set (`waitingRemovals`)
 *  must be a list the sync can match, or nothing is changed: a removal it
 *  could not see would go ahead. While the setting is off they are ignored,
 *  as the server sends none. */
function readInventory(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.schema !== SKILL_INVENTORY_SCHEMA) throw new Error("the answer was not a skill inventory");
  const etag = typeof doc.etag === "string" ? doc.etag : undefined;
  if (doc.notModified === true) return { notModified: true, etag };
  if (!Array.isArray(doc.skills)) throw new Error("the inventory had no skills list");
  const askBeforeChanging = doc.askBeforeChanging === true;
  const removals = askBeforeChanging ? doc.waitingRemovals : [];
  if (!Array.isArray(removals) || !removals.every((r) => r && typeof r.skillId === "string" && r.skillId && typeof r.versionId === "string" && (r.name === null || typeof r.name === "string"))) {
    throw new Error("the inventory had no usable list of the removals waiting for a yes");
  }
  const inSet = new Map();
  for (const s of doc.skills) if (typeof s?.skillId === "string" && !inSet.has(s.skillId)) inSet.set(s.skillId, s);
  return { etag, owner: doc.owner, askBeforeChanging, inSet, waitingRemovals: new Map(removals.map((r) => [r.skillId, r])), entries: doc.skills.map((s, i) => ({ s, i, problem: inventoryEntryProblem(s) })) };
}

/** SKILL.md as the sync writes it: the front matter's `name:` set to the
 *  folder, which is what Claude Code keys a skill on, and for a team skill,
 *  without `allowed-tools` and `hooks` and everything under them. Null when a
 *  team skill's front matter is in a form this does not check line by line
 *  (see UNDER_A_KEY), or is front matter only Claude Code's looser reading
 *  finds: such a skill is not written at all. What Claude Code reads of what
 *  this writes is a prefix of the front matter checked here. */
function skillMdAsWritten(content, folder, team) {
  const m = FRONT_MATTER.exec(content);
  if (!m) return team && CLAUDE_FRONT_MATTER.test(content) ? null : content;
  // YAML 1.1 breaks lines at these as well.
  if (team && /[\u0085\u2028\u2029]/.test(m[2])) return null;
  const eol = m[1].endsWith("\r\n") ? "\r\n" : "\n";
  const kept = [];
  let dropping = false;
  let named = false;
  let keyed = false;
  // A lone CR is a line break to YAML, so it is one here too.
  for (const line of m[2].split(/\r\n|\r|\n/)) {
    const k = TOP_LEVEL_KEY.exec(line);
    if (!k) {
      // Before any key, an indented line means the whole mapping is.
      if (team && (!UNDER_A_KEY.test(line) || (!keyed && /^ +[^ #]/.test(line)))) return null;
      if (!dropping) kept.push(line);
      continue;
    }
    // An escape in a quoted key can spell anything.
    if (team && k[1]?.includes("\\")) return null;
    keyed = true;
    const key = foldKey(k[1] ?? k[2] ?? k[3]);
    dropping = key === "name" || (team && TEAM_STRIPPED_KEYS.has(key));
    if (key === "name" && !named) kept.push(`name: ${folder}`);
    if (key === "name") named = true;
    if (!dropping) kept.push(line);
  }
  if (!named) kept.unshift(`name: ${folder}`);
  return m[1] + kept.join(eol) + m[3] + content.slice(m[0].length);
}

/** What a rules file's `@` import of another file can look like: Claude Code
 *  reads the file an `@path` names into the rule (checked on 2.1.283, relative
 *  and absolute), with no approval at user level. Read broadly, so it fails
 *  closed: an `@` before a path that starts with `~` or `.`, or that holds a
 *  `/`, `\` or `:`. A bare `@name` can only name a file in the rules folder
 *  itself, and an address like a@b.com is neither. */
const RULE_IMPORT = /@(?:[~.]|[^\s@]*[/\\:])/;
const FRONT_MATTER_UNCHECKED = "its front matter is in a form the sync cannot check for tool pre-approvals";

/** A `system-instructions` skill as the rules file the sync writes: a
 *  comment saying whose it is, then SKILL.md without its front matter (`text`,
 *  what the relay passes on). Claude Code reads front matter at the start of
 *  a rules file and acts on `paths:` alone, which would load the rule only
 *  beside matching files; the rest is never shown. So none of it is kept, and
 *  the comment, which Claude Code drops before the model sees the file,
 *  keeps whatever follows from being read as front matter (both checked on
 *  Claude Code 2.1.283). A team skill must pass the same front matter
 *  check as a team folder, and may not import a file: a colleague's rule must
 *  not read the person's files into every session (their own rule may). Why
 *  it is not written, as a string, when it is not. */
function ruleAsWritten(content, name, team) {
  if (team && skillMdAsWritten(content, name, true) === null) return FRONT_MATTER_UNCHECKED;
  const m = FRONT_MATTER.exec(content) ?? CLAUDE_FRONT_MATTER.exec(content);
  const text = (m ? content.slice(m[0].length) : content).replace(/^(?:[ \t]*\r?\n)+/, "");
  if (team && RULE_IMPORT.test(text)) return "it imports a file (@path), which a team rule may not";
  return { text, content: `<!-- MassifyAI skill sync: the rule ${name}, from the Skill Center. Edit this file and the sync leaves it as it is. To drop the rule, switch it off in the console or ask your agent: a deleted file is put back. -->\n${text}` };
}

/** Every file under a folder, by path and content, as one hash: what tells
 *  a folder still as the sync wrote it from one the person changed in any
 *  way (a file edited, added or removed). Null when there is no folder; a
 *  link or a file in its place hashes as neither. */
function folderDigest(folder) {
  let st;
  try { st = lstatSync(folder); } catch { return null; }
  if (!st.isDirectory()) return "not a folder";
  const lines = [];
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), rel);
      else lines.push(`${rel}\0${e.isFile() ? sha256hex(readFileSync(join(dir, e.name))) : "not a file"}`);
    }
  };
  walk(folder, "");
  return sha256hex(lines.sort().join("\n"));
}
const filesDigest = (files) => sha256hex(files.map((f) => `${f.path}\0${sha256hex(f.content)}`).sort().join("\n"));
const lexists = (path) => { try { lstatSync(path); return true; } catch { return false; } };

/** Untouched (exactly as the sync wrote it), edited, or missing. A manifest
 *  the prototype wrote kept only SKILL.md's hash, which as a digest is a
 *  folder holding SKILL.md alone. */
function folderState(folder, entry) {
  const now = folderDigest(folder);
  if (now === null) return "missing";
  const written = entry.digest ?? (typeof entry.sha256 === "string" ? sha256hex(`SKILL.md\0${entry.sha256}`) : undefined);
  return now === written ? "untouched" : "edited";
}

/** A rules file's hash; null when there is none, and a link or a folder in
 *  its place hashes as neither. */
function fileDigest(path) {
  let st;
  try { st = lstatSync(path); } catch { return null; }
  return st.isFile() ? sha256hex(readFileSync(path)) : "not a file";
}
function ruleFileState(path, entry) {
  const now = fileDigest(path);
  return now === null ? "missing" : now === entry.digest ? "untouched" : "edited";
}

/** A rules file, written beside its place and renamed into it, so a session
 *  starting meanwhile never reads half of it. The temporary name does not
 *  end in .md, so Claude Code never reads it as a rule. */
function writeRuleFile(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.massifyai-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, content, { mode: 0o644, flag: "wx" });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** What a round writes for one agent (skillAgent), each tracked in a
 *  manifest by skill id under its `key`, and planned and applied alike: a
 *  `skill-folder` skill as a folder in the skills folder, a
 *  `system-instructions` skill as one rules file, where the agent has a rules
 *  folder. A name is valid where `nameOf(name) === name`; `render` answers
 *  what to write, or why it will not, as a string. */
function skillTargets({ agent, root, rulesDir, projectSkills }) {
  const folders = {
    key: "skills", heldKey: "deletedHere", agent, projectSkills, pattern: "skill-folder", rule: false, nameOf: skillFolderName, at: (name) => join(root, name), state: folderState,
    render: (s, name) => {
      const md = skillMdAsWritten(s.content, name, s.source !== "personal");
      if (md === null) return FRONT_MATTER_UNCHECKED;
      const files = [{ path: "SKILL.md", content: md, executable: false }, ...(s.files ?? []).map(({ path, content, executable }) => ({ path, content, executable }))];
      return { files, digest: filesDigest(files) };
    },
    write: (name, want, replace) => writeSkillFolder(root, name, want.files, replace),
  };
  if (!rulesDir) return [folders];
  return [folders, {
    key: "rules", heldKey: "rulesDeletedHere", agent, projectSkills, pattern: "system-instructions", rule: true, nameOf: ruleName, at: (name) => join(rulesDir, ruleFileName(name)), state: ruleFileState,
    render: (s, name) => {
      const rule = ruleAsWritten(s.content, name, s.source !== "personal");
      return typeof rule === "string" ? rule : { ...rule, digest: sha256hex(rule.content) };
    },
    write: (name, want) => writeRuleFile(join(rulesDir, ruleFileName(name)), want.content),
  }];
}

/** The names of the skills in one .claude/skills folder: each folder holding
 *  a SKILL.md, by its folder name and by its front matter `name:`, folded as
 *  a folder name is. */
function skillNamesIn(skillsDir) {
  const names = [];
  let entries;
  try { entries = readdirSync(skillsDir, { withFileTypes: true }); } catch { return names; }
  for (const e of entries) {
    let md;
    try { md = readFileSync(join(skillsDir, e.name, "SKILL.md"), "utf8"); } catch { continue; }
    names.push(e.name.toLowerCase());
    const named = /^name[ \t]*:[ \t]*["']?([^"'\r\n#]*?)["']?[ \t]*(?:#.*)?$/m.exec(CLAUDE_FRONT_MATTER.exec(md)?.[1] ?? "")?.[1];
    if (named && skillSlug(named)) names.push(skillSlug(named));
  }
  return names;
}

/** The session's own project skills for one agent, where Claude Code looks
 *  for them (`projectSkills`: .claude/skills, or .agents/skills for Codex)
 *  in the working folder and each one above it, up to the repo's root, or
 *  outside a repo up to the home folder (or the top). Never the home
 *  folder's own, which the agent reads as the person's, nor the folder the
 *  sync writes (`root`). Each name maps to the folder holding it. Not seen:
 *  folders added with --add-dir, which a hook is not told about. */
function repoSkillNames(cwd, { root, projectSkills }) {
  const names = new Map();
  if (typeof cwd !== "string" || !cwd) return names;
  const home = resolve(homedir());
  const dirs = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    dirs.push(dir);
    if (existsSync(join(dir, ".git")) || dir === home || dirname(dir) === dir) break;
  }
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  const personal = new Set([real(root), real(join(home, projectSkills))]);
  for (const dir of dirs) {
    const skills = join(dir, projectSkills);
    if (personal.has(real(skills))) continue;
    for (const name of skillNamesIn(skills)) if (!names.has(name)) names.set(name, dir);
  }
  return names;
}

/** The folders a clash skip still holds for: this session's, when it has a
 *  skill of that name, and each one recorded that still does (in
 *  `projectSkills`, the agent's). Empty: the skip is over. */
function clashHeldBy(name, recorded, repo, projectSkills) {
  const held = repo.has(name) ? [repo.get(name)] : [];
  for (const dir of Array.isArray(recorded) ? recorded : []) {
    if (typeof dir === "string" && !held.includes(dir) && skillNamesIn(join(dir, projectSkills)).includes(name)) held.push(dir);
  }
  return held;
}

/** THE ONE GATE FOR EVERY CHANGE A ROUND MAKES ON THE MACHINE: a folder or rules file written, rewritten,
 *  put back or removed, asked as each is planned (a rename once, as its
 *  removal). "automatic" lets the round make it.
 *
 *  ASK ME BEFORE CHANGING MY MACHINE. While the person's setting is off
 *  (`askBeforeChanging`), every change is automatic, as before it existed.
 *  On, the inventory says what waits for their yes, and nothing else does:
 *  "waiting" for a change to an entry whose `approval` is not "approved" (a
 *  new version, a new skill, a new install pattern), or for the removal of a
 *  skill it lists in `waitingRemovals`. Their yes is given on the server and
 *  arrives as a new answer. A switch is their word already: the server marks
 *  what it brings approved, and what it takes off is in neither list.
 *  "deleted here" for a team skill's folder or rules file the person deleted
 *  on this machine: the server cannot see that, so no yes there covers it,
 *  and it is put back only on their word here, a `sync-skills` run by hand
 *  (`byHand`), which never applies what waits for the server's yes. The
 *  person's own skills are never held, as on the server.
 *
 *  Never held: removing the sync's copy of a skill the session's repo has of
 *  its own (a clash here; for a removal that waits, `overRepo` in the plan).
 *  It is not the team's change, and the copy would silently replace the
 *  repo's skill in that repo.
 *
 *  A change held is not planned: the machine stays as it was, and a removal
 *  held frees no name for another skill. A put-back held drops the record of
 *  the folder that is not there (so it asks for nothing more, and a folder
 *  the person makes at that name is theirs) and lists the skill in the
 *  target's `deletedHere`, which holds its add or put-back until their word,
 *  however the record was lost. */
function changeMode(change, inventory, byHand) {
  if (!inventory.askBeforeChanging || change.kind === "clash") return "automatic";
  const s = inventory.inSet.get(change.skillId);
  if (!s) return inventory.waitingRemovals.has(change.skillId) ? "waiting" : "automatic";
  if (s.approval !== "approved") return "waiting";
  return change.kind === "restore" && !byHand && s.source !== "personal" ? "deleted here" : "automatic";
}

/** What a round does for one target (skillTargets), decided before anything
 *  is written (reads only). `recorded` is the manifest's entries for it, and
 *  `repo` the session's repo skills, which only a folder can clash with. */
function planSkillRound(t, recorded, deletedHere, inventory, repo, byHand = false) {
  const actions = [];
  /** A change to the machine, planned only if the gate lets it through;
   *  else what waits, and why (changeMode). */
  const change = (a) => {
    const why = changeMode(a, inventory, byHand);
    if (why === "automatic") return actions.push(a) > 0;
    actions.push({ kind: "wait", was: a.kind, why, name: a.name, skillId: a.skillId, renamedTo: a.renamedTo, entry: recorded[a.skillId] });
    return false;
  };
  /** A deleted folder whose put-back the person's word must give: held, so
   *  however its record is lost (a clash, a name in the way, an entry broken
   *  in transit) it never comes back as new. */
  const holdPutBack = (id, name) => {
    const back = { kind: "restore", name, skillId: id };
    if (changeMode(back, inventory, byHand) !== "automatic") change(back);
  };
  const wanted = new Map();
  const taken = new Set();
  // In the set, but not written this round (an entry broken in transit, a
  // pattern this version does not know, front matter it will not write):
  // whatever the machine has of it stays as it is.
  const kept = new Set();
  for (const { s, i, problem } of inventory.entries) {
    const id = typeof s?.skillId === "string" ? s.skillId : undefined;
    const name = typeof s?.name === "string" ? t.nameOf(s.name) : null;
    if (problem) {
      // Said once: by the rules for a rule, by the folders for any other.
      if ((s?.installPattern === "system-instructions") === t.rule) actions.push({ kind: "skip-invalid", name: typeof s?.name === "string" ? s.name : `entry ${i + 1}`, skillId: id, reason: problem });
      if (id) kept.add(id);
      // Its place in the order still counts: a team skill never takes the
      // name of the person's own because theirs arrived broken.
      if (name) taken.add(name);
      continue;
    }
    if (s.installPattern !== t.pattern) continue;
    if (!name) { actions.push({ kind: "skip-invalid", name: s.name, skillId: id, reason: `no usable ${t.rule ? "file" : "folder"} name` }); kept.add(id); continue; }
    if (taken.has(name) || wanted.has(id)) { actions.push({ kind: "skip-duplicate", name, skillId: id }); continue; }
    taken.add(name);
    const rendered = t.render(s, name);
    if (typeof rendered === "string") { actions.push({ kind: "skip-invalid", name, skillId: id, reason: rendered }); kept.add(id); continue; }
    wanted.set(id, { s, name, ...rendered });
  }
  // What the manifest holds that this answer no longer wants where it is:
  // gone from the set (or no longer of this pattern), or renamed. Deleting a
  // folder never drops a skill: its switch does.
  const freed = new Set();
  const deleted = new Set();
  // A rename is one change, asked once: moved, or held whole (both names as
  // they are, and the record too).
  const moved = new Set();
  const held = new Set();
  // The names a folder or rules file keeps because its removal or move waits.
  const heldNames = new Set();
  /** Still in the set, under another install pattern: it moved, rather than
   *  left (said so, skillActionLine). */
  const movedTo = (id) => {
    const now = inventory.inSet.get(id);
    return now && now.installPattern !== t.pattern && SKILL_INSTALL_PATTERNS.has(now.installPattern) ? now.installPattern : undefined;
  };
  for (const [id, entry] of Object.entries(recorded)) {
    const want = wanted.get(id);
    if (entry.clash) {
      if (!want && !kept.has(id)) actions.push({ kind: "forget", name: entry.name, skillId: id });
      continue;
    }
    if (kept.has(id) || (want && want.name === entry.name)) {
      // Kept, and deleted by hand: nothing of it is left to keep, so its
      // record goes (a record of a folder that is not there would ask for
      // the whole set at every session start), and the fixed version is
      // written as a new one; while the person's word is needed to put it
      // back, it is held (`deletedHere`) rather than come back as new.
      if (kept.has(id) && t.state(t.at(entry.name), entry) === "missing") {
        actions.push({ kind: "forget", name: entry.name, skillId: id });
        holdPutBack(id, entry.name);
      }
      continue;
    }
    const state = t.state(t.at(entry.name), entry);
    // Its removal or move waiting for the person's yes, and hiding the
    // session's repo's own skill of that name: removed, as a clash is.
    const overRepo = state === "untouched" && repo.has(entry.name) && changeMode({ kind: "remove", skillId: id }, inventory, byHand) !== "automatic";
    if (overRepo) {
      actions.push({ kind: "remove", name: entry.name, skillId: id, overRepo: true });
      freed.add(entry.name);
    } else if (state === "untouched") {
      if (change({ kind: "remove", name: entry.name, skillId: id, renamedTo: want?.name, movedTo: movedTo(id) })) {
        freed.add(entry.name);
        if (want) moved.add(id);
      } else {
        heldNames.add(entry.name);
        if (want) held.add(id);
      }
    } else if (state === "edited") actions.push({ kind: "orphan-edited", name: entry.name, skillId: id, movedTo: movedTo(id) });
    else {
      // Deleted by hand. Renamed meanwhile: put back under its new name,
      // below, and the old name's record goes either way.
      if (want) deleted.add(id);
      actions.push({ kind: "forget", name: entry.name, skillId: id });
    }
  }
  for (const [id, want] of wanted) {
    if (held.has(id)) continue;
    const { s, name } = want;
    let entry = recorded[id];
    const repoHas = repo.get(name);
    if (entry?.clash) {
      const repos = clashHeldBy(name, entry.clash.repos, repo, t.projectSkills);
      if (repos.length) { actions.push({ kind: "held", name, skillId: id, repos }); continue; }
      // Every repo's copy is gone: written again, as a new one. The clash's
      // record goes first, so an add held for the person's yes does not
      // leave one that asks for the whole set at every session start.
      actions.push({ kind: "forget", name: entry.name, skillId: id });
      entry = undefined;
    }
    if (entry && entry.name === name) {
      const state = t.state(t.at(name), entry);
      // Deleted by hand while still in the person's set: put back.
      if (state === "missing" && repoHas && changeMode({ kind: "restore", skillId: id }, inventory, byHand) === "automatic") actions.push({ kind: "clash", name, skillId: id, repos: [repoHas], want });
      else if (state === "missing") change({ kind: "restore", name, skillId: id, want });
      else if (state === "edited") actions.push({ kind: "keep-edited", name, skillId: id, entry, newer: entry.versionId !== s.versionId ? s : null });
      else if (repoHas) change({ kind: "clash", name, skillId: id, repos: [repoHas], want, remove: true });
      else if (entry.versionId !== s.versionId || entry.digest !== want.digest) change({ kind: "update", name, skillId: id, want });
      else actions.push({ kind: "unchanged", name, skillId: id });
      continue;
    }
    if (repoHas) actions.push({ kind: "clash", name, skillId: id, repos: [repoHas], want });
    // Another skill of MassifyAI's has that name here until the person's yes.
    else if (heldNames.has(name)) {
      actions.push({ kind: "skip-held", name, skillId: id });
      if (deleted.has(id)) holdPutBack(id, name);
    }
    // A rules file exactly as the sync would write it now is the sync's,
    // its record lost (a write cut short by a SIGKILL): every session loads
    // it, so it must stay one the sync can update and withdraw.
    else if (t.rule && !freed.has(name) && fileDigest(t.at(name)) === want.digest) actions.push({ kind: "adopt", name, skillId: id, want });
    else if (!freed.has(name) && lexists(t.at(name))) {
      actions.push({ kind: "skip-collision", name, skillId: id });
      if (deleted.has(id)) holdPutBack(id, name);
    }
    else if (moved.has(id)) actions.push({ kind: "add", name, skillId: id, want });
    else change({ kind: deleted.has(id) || deletedHere[id] ? "restore" : "add", name, skillId: id, want });
  }
  return actions.map((a) => ({ ...a, rule: t.rule, agent: t.agent }));
}

/** A skill's folder, written whole in a staging folder beside it and renamed
 *  into place, so it is never half-written; an update swaps the old one out
 *  the same way. Each file is checked once more to land inside the folder. */
function writeSkillFolder(root, folder, files, replace) {
  const stage = join(root, SKILL_SYNC_STAGING, `${process.pid}-${randomBytes(4).toString("hex")}`);
  const staged = join(stage, folder);
  mkdirSync(staged, { recursive: true });
  try {
    for (const f of files) {
      const dest = resolve(staged, ...f.path.split("/"));
      const rel = relative(staged, dest);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("a file path leaves the skill's folder");
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.content, { mode: f.executable ? 0o755 : 0o644, flag: "wx" });
    }
    const target = join(root, folder);
    if (!replace) return renameSync(staged, target);
    const trash = join(stage, "replaced");
    renameSync(target, trash);
    try {
      renameSync(staged, target);
    } catch (err) {
      renameSync(trash, target);
      throw err;
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const writtenEntry = (want, folder, at) => ({ name: folder, versionId: want.s.versionId, versionNumber: want.s.versionNumber ?? null, source: want.s.source === "personal" ? "personal" : "team", digest: want.digest, writtenAt: at });

function applySkillPlan(t, recorded, deletedHere, actions) {
  const skills = Object.assign(Object.create(null), recorded);
  const held = Object.assign(Object.create(null), deletedHere);
  const at = new Date().toISOString();
  const done = [];
  for (const a of actions) {
    try {
      switch (a.kind) {
        case "add":
        case "restore":
        case "update":
          t.write(a.name, a.want, a.kind === "update");
          skills[a.skillId] = writtenEntry(a.want, a.name, at);
          delete held[a.skillId];
          break;
        case "adopt":
          skills[a.skillId] = writtenEntry(a.want, a.name, at);
          delete held[a.skillId];
          break;
        case "remove":
          rmSync(t.at(a.name), { recursive: true, force: true });
          delete skills[a.skillId];
          break;
        case "orphan-edited":
        case "forget":
          delete skills[a.skillId];
          break;
        case "keep-edited":
          // Kept for the second release, which offers the person a choice.
          skills[a.skillId] = { ...a.entry, localEdit: { seenAt: a.entry.localEdit?.seenAt ?? at, ...(a.newer ? { newerVersionId: a.newer.versionId, newerVersionNumber: a.newer.versionNumber ?? null } : {}) } };
          break;
        case "clash": {
          if (a.remove) rmSync(t.at(a.name), { recursive: true, force: true });
          const { digest: _none, writtenAt: _never, ...entry } = writtenEntry(a.want, a.name, at);
          skills[a.skillId] = { ...entry, clash: { repos: a.repos, at } };
          break;
        }
        case "held":
          skills[a.skillId] = { ...skills[a.skillId], name: a.name, clash: { ...skills[a.skillId].clash, repos: a.repos } };
          break;
        case "wait":
          // A put-back held: the record of a folder that is not there goes,
          // so it asks for nothing more and its name is free, and the skill
          // waits in `deletedHere` for the person's word, with that record,
          // so a copy put back exactly as written is the sync's again.
          if (a.was === "restore") {
            delete skills[a.skillId];
            held[a.skillId] = a.entry ? { ...a.entry, deletedAt: held[a.skillId]?.deletedAt ?? a.entry.deletedAt ?? at } : held[a.skillId] ?? { name: a.name, deletedAt: at };
          }
          break;
      }
      done.push(a);
    } catch (err) {
      done.push({ ...a, kind: "failed", was: a.kind, reason: oneLine(err?.message) });
    }
  }
  return { skills, held, actions: done };
}

/** What one action says in the notice, if anything, and the key of a
 *  standing condition, which is said only in the round it first appears.
 *  `switchedOff`: the ids of the skills the person switched off, or null when
 *  that could not be learned. */
function skillActionLine(a, switchedOff) {
  // A Claude Code skill is its slash command; Codex has no such thing.
  const slash = a.rule || a.agent === "codex" ? "" : "/";
  const n = a.rule ? `the rule ${a.name}` : `${slash}${a.name}`;
  const v = (s) => (s?.versionNumber != null ? `v${s.versionNumber}` : "a new version");
  // Why a skill left: switched off is still in the person's skills.
  const left = !switchedOff ? "switched off, or no longer in your skills" : switchedOff.has(a.skillId) ? "switched off on your machines" : "no longer in your skills";
  // Or it did not leave: its install pattern changed in the Skill Center
  // (the other side says what this machine made of it: added, or skipped
  // and why; a context skill stays in the Skill Center).
  const moved = { "system-instructions": "to the rules", "skill-folder": "to a skill folder" }[a.movedTo];
  switch (a.kind) {
    case "add": return { text: `added ${n} (${v(a.want.s)})${a.rule ? " to every session's instructions" : ""}` };
    case "restore": return { text: `put back ${n} (${v(a.want.s)}), deleted on this machine (to drop a skill, switch it off in the console or ask your agent)` };
    case "update": return { text: `updated ${n} to ${v(a.want.s)}` };
    case "remove": return { text: a.renamedTo ? `moved ${n} to ${slash}${a.renamedTo} (renamed in the Skill Center)` : a.overRepo ? `removed ${n}: this repo has its own, which stays in use (MassifyAI's copy was waiting for your yes to a change)`
      : moved ? `removed ${n}: it moved ${moved} in the Skill Center` : a.movedTo ? `removed ${n} from this machine (its install pattern is now context, so it stays in the Skill Center)` : `removed ${n} (${left})` };
    case "orphan-edited": return { text: moved ? `${n} moved ${moved} in the Skill Center, and your edited copy stays` : a.movedTo ? `${n} now stays in the Skill Center (its install pattern is context), and your edited copy stays` : `${n} is ${left}, and your edited copy stays` };
    case "keep-edited": return a.newer ? { text: `kept your edit of ${n} (${v(a.newer)} is in the Skill Center)`, key: `edited:${a.skillId}:${a.newer.versionId}` } : null;
    case "clash": return { text: `this repo has its own ${n}, which stays in use: MassifyAI's copy is ${a.remove ? "removed and " : ""}skipped on this machine while the repo has one (it can still be loaded from the Skill Center)` };
    case "skip-collision": return { text: `skipped ${n} (a ${a.rule ? `file ${ruleFileName(a.name)} is already in the rules folder` : "folder of that name is already there"}, not MassifyAI's)`, key: `collision:${a.skillId}` };
    case "skip-held": return { text: `skipped ${n} (another of your MassifyAI skills keeps that name on this machine until you say yes to its change)`, key: `held-name:${a.skillId}` };
    case "skip-duplicate": return { text: `skipped a second ${a.rule ? `rule ${a.name}` : n} (the first in your set wins)`, key: `duplicate:${a.skillId}` };
    case "skip-invalid": return { text: `skipped ${oneLine(a.name).slice(0, 64)} (${a.reason})`, key: `invalid:${a.skillId ?? a.name}:${a.reason}` };
    case "failed": return { text: `could not ${a.was === "clash" ? "remove" : a.was} ${n} (${a.reason})`, key: `failed:${a.skillId}:${a.was}` };
    default: return null;
  }
}

/** The notice: one line for every agent the round kept (`parts`, Claude
 *  Code's first), then what waits for the person's yes (`waiting`, one line
 *  for every agent), kept well under Claude Code's 10,000 characters for a
 *  hook's context. Codex's part leaves out what Claude Code's already says
 *  word for word (an entry broken in transit is broken for both). In a Codex
 *  session (`codexSession`) Codex's part needs no "for Codex". */
function skillNotice(parts, waiting = null, codexSession = false) {
  const said = new Set(parts.filter((p) => p.agent !== "codex").flatMap((p) => p.items));
  const fresh = parts.map(({ agent, items }) => ({ agent, items: agent === "codex" ? items.filter((t) => !said.has(t)) : items })).filter((p) => p.items.length);
  // Room for the waiting sentence, and for the "and N more." before it.
  const room = 1500 - (waiting ? waiting.list.length + waiting.how.length + 60 : 0);
  const codexLabel = codexSession ? "MassifyAI skills" : "MassifyAI skills, for Codex";
  let text = "";
  let left = fresh.reduce((n, p) => n + p.items.length, 0);
  for (const { agent, items } of fresh) {
    text += agent !== "codex" ? "MassifyAI skills: " : text ? " For Codex: " : `${codexLabel}: `;
    for (let i = 0; i < items.length; i += 1, left -= 1) {
      if (text.length + items[i].length > room) { text += `and ${left} more.`; left = 0; break; }
      text += `${items[i]}${i < items.length - 1 ? "; " : "."}`;
    }
    if (!left) break;
  }
  // After what happened, a sentence of its own: it is the machine's, not the
  // last agent's.
  if (waiting) text += text ? ` Waiting for your yes on this machine: ${waiting.list}; ${waiting.how}.` : `${parts.some((p) => p.agent !== "codex") ? "MassifyAI skills" : codexLabel}: ${waiting.list} wait${waiting.one ? "s" : ""} for your yes: ${waiting.how}.`;
  return text || null;
}

const WAITING_KINDS = [["update", "update", "updates"], ["new", "new skill", "new skills"], ["removal", "removal", "removals"], ["deleted", "skill deleted on this machine", "skills deleted on this machine"]];
/** What waits for the person's yes on this machine (every agent's records,
 *  one per skill and kind: what their yes would do here), by count and kind
 *  with the first few names (`list`), and the two ways to say yes (`how`).
 *  The console's On my machines tab says yes on the server, which cannot see
 *  a folder deleted here: only the person's word in a session puts that back. */
function waitingLine(records) {
  const said = WAITING_KINDS.map(([kind, one, many]) => {
    const names = records.filter((r) => r.kind === kind).map((r) => (r.label === null ? "a skill deleted from the Skill Center" : oneLine(r.label).slice(0, 64))).sort();
    return names.length ? `${names.length} ${names.length === 1 ? one : many} (${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""})` : null;
  }).filter(Boolean);
  const list = said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}` : said[0];
  const one = records.length === 1;
  const deleted = records.some((r) => r.kind === "deleted");
  const how = records.every((r) => r.kind === "deleted")
    ? `say "apply the waiting skills" to put ${one ? "it" : "them"} back (to drop a skill, switch it off in the console or ask your agent)`
    : `say "apply the waiting skills", or use the On my machines tab in the console${deleted ? ", which cannot put back what was deleted on this machine" : ""}`;
  return { list, how, one };
}

/** What one agent's round holds for the person's yes (its `wait` actions),
 *  one record per skill: a skill held both ways (a rename, a new install
 *  pattern: removed on one side, added on the other) is one update. Each
 *  with the version and install pattern a yes names (the Skill Center answers
 *  `changed` when either moved since): the entry's, or for a removal, which
 *  the inventory sends without one, the pattern it is kept in here. */
function waitingRecords(actions, inventory) {
  const byId = new Map();
  for (const a of actions) {
    if (a.kind !== "wait") continue;
    if (!byId.has(a.skillId)) byId.set(a.skillId, { was: new Set(), server: false, keptAs: null });
    byId.get(a.skillId).was.add(a.was === "remove" && a.renamedTo ? "update" : a.was);
    if (a.why === "waiting") byId.get(a.skillId).server = true;
    if (a.was === "remove") byId.get(a.skillId).keptAs = a.rule ? "system-instructions" : "skill-folder";
  }
  return [...byId].map(([skillId, { was, server, keptAs }]) => {
    const s = inventory.inSet.get(skillId);
    const removal = inventory.waitingRemovals.get(skillId);
    const kind = was.has("restore") ? "deleted" : was.has("update") || (was.has("add") && was.has("remove")) ? "update" : was.has("add") ? "new" : "removal";
    return { skillId, kind, server, versionId: s?.versionId ?? removal?.versionId ?? null, installPattern: s ? s.installPattern : keptAs, label: s ? s.name : removal?.name ?? null };
  });
}

/** Every agent's records as one: per skill, what it was deleted here (if
 *  anywhere), and one change for the rest. A change seen as two (a skill
 *  moved into every session's instructions is a new rule for Claude Code and
 *  a removal from Codex's folder, which has no rules) is one update. */
function mergedWaiting(lists) {
  const bySkill = new Map();
  for (const r of lists.flat()) {
    const m = bySkill.get(r.skillId) ?? { ...r, kinds: new Set(), server: false };
    m.kinds.add(r.kind);
    m.server ||= r.server;
    bySkill.set(r.skillId, m);
  }
  return [...bySkill.values()].flatMap(({ kinds, ...r }) => {
    const changes = [...kinds].filter((k) => k !== "deleted");
    return [
      ...(kinds.has("deleted") ? [{ ...r, kind: "deleted" }] : []),
      ...(changes.length ? [{ ...r, kind: changes.length > 1 || changes.includes("update") ? "update" : changes[0] }] : []),
    ];
  });
}

function readJsonFile(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}
function writeJsonFile(path, value) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, path);
}
/** Only a manifest's entries whose folder or rule is one the sync could have
 *  named (never `synced`, never a path), so a damaged or hand-edited manifest
 *  cannot point the sync at anything else. Without the per-machine decline
 *  the previous version recorded for a folder deleted by hand (`declined`,
 *  `declinedAt`): such an entry is an ordinary one, and its folder is put
 *  back while the skill is in the set. */
const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
function manifestEntries(map, nameOf) {
  const kept = Object.create(null);
  if (isMap(map)) {
    for (const [id, e] of Object.entries(map)) {
      if (!e || typeof e.name !== "string" || nameOf(e.name) !== e.name) continue;
      const { declined: _declined, declinedAt: _declinedAt, ...entry } = e;
      kept[id] = entry;
    }
  }
  return kept;
}
const manifestNames = (map, nameOf) => (isMap(map) ? Object.values(map).filter((f) => typeof f === "string" && nameOf(f) === f) : []);
function readSkillManifest(root) {
  const m = readJsonFile(join(root, SKILL_SYNC_MANIFEST));
  return { found: Boolean(m), told: Array.isArray(m?.told) ? m.told : [], waiting: manifestNames(m?.waiting, skillFolderName), skills: manifestEntries(m?.skills, skillFolderName), rulesKept: m?.rulesKept === true, deletedHere: manifestEntries(m?.deletedHere, skillFolderName) };
}
/** The rules' own record, beside them in the rules folder (a name Claude Code
 *  does not read, not being .md): what the sync owns there survives the skills
 *  folder being reset, or its manifest rewritten by a version that knows no
 *  rules, either of which would leave a rule every session loads and nothing
 *  can withdraw. */
function readRulesManifest(rulesDir) {
  const m = readJsonFile(join(rulesDir, SKILL_SYNC_MANIFEST));
  return { rulesFound: Boolean(m), waitingRules: manifestNames(m?.waiting, ruleName), rules: manifestEntries(m?.rules, ruleName), rulesDeletedHere: manifestEntries(m?.deletedHere, ruleName) };
}

// ---------------------------------------------------------------------------
// RULES FOR THE SESSION THAT RAN THE ROUND. A session reads its rules files
// before any SessionStart hook runs, so a rule this
// round adds, changes or removes reaches the next session from the file, and
// this one only through Claude's context. The round's own output is async and
// can be lost, so the round leaves the change in the state directory,
// state/<session>.rules.json, and the synchronous `--relay` passes it on at
// the session's next prompt, once. The relay reads only that and the rules
// files themselves: no network, nothing of the round's work.
// ---------------------------------------------------------------------------
const rulesRelayPath = (stateDir, sessionId) => join(stateDir, `${sessionId}.rules.json`);
/** One hook's additionalContext, kept under Claude Code's 10,000 characters:
 *  past it the model gets a 2,000-character preview and a file path instead. */
const HOOK_CONTEXT_MAX = 9000;

/** What the relay is to pass on: each rule this round wrote (its text, and
 *  the hash of the file as written) or removed, by its name (a renamed rule
 *  is both), over any the relay has not passed yet. Never fails the round. */
function leaveRulesForRelay({ stateDir, sessionId }, actions) {
  const changes = {};
  for (const a of actions) {
    if (a.kind === "add" || a.kind === "restore" || a.kind === "update") changes[a.name] = { name: a.name, text: a.want.text, digest: a.want.digest };
    else if (a.kind === "remove") changes[a.name] = { name: a.name, removed: true };
  }
  if (!Object.keys(changes).length) return;
  const path = rulesRelayPath(stateDir, sessionId);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), rules: { ...objectOr(readJsonFile(path)?.rules), ...changes } }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    log("rules not left for the relay", err?.message);
    rmSync(tmp, { force: true });
  }
}

/** The rules a round in this session changed, for Claude, once: the file is
 *  taken (renamed away) before it is read, so the next prompt finds none.
 *  A change is passed only while the rules folder still holds what the
 *  round left (the file as written, or none), so neither a later round's
 *  version nor the person's edit is ever replaced with an older text. All
 *  of it in `room` characters, or one line saying it applies from the next
 *  session. */
function relayedRules(config, sessionId, room) {
  const path = rulesRelayPath(config.stateDir, sessionId);
  const taken = `${path}.${process.pid}.relay`;
  try { renameSync(path, taken); } catch { return null; }
  try {
    const changed = [];
    const removed = [];
    for (const r of Object.values(objectOr(JSON.parse(readFileSync(taken, "utf8"))?.rules))) {
      if (typeof r?.name !== "string" || ruleName(r.name) !== r.name) continue;
      const now = fileDigest(join(rulesRoot(), ruleFileName(r.name)));
      if (r.removed === true) { if (now === null) removed.push(r.name); }
      else if (typeof r.text === "string" && now === r.digest) changed.push(r);
    }
    const one = removed.length === 1;
    const gone = removed.length ? `The rule${one ? "" : "s"} ${removed.join(", ")} no longer appl${one ? "ies" : "y"}: MassifyAI skills removed ${one ? "it" : "them"} from the person's rules after this session started, so stop following ${one ? "it" : "them"} if loaded then.` : "";
    const full = changed.length ? [`MassifyAI skills changed the person's rules after this session started. Follow ${changed.length === 1 ? "this rule" : "these rules"} from now on, as if loaded at the start of the session: each replaces any version of it loaded then.`,
      ...changed.map((r) => `The rule ${r.name}:\n${r.text}`)].join("\n\n") : "";
    const solo = changed.length === 1;
    const brief = changed.length ? `MassifyAI skills changed the person's rule${solo ? "" : "s"} ${changed.map((r) => r.name).join(", ")} after this session started; ${solo ? "it is" : "they are"} too long to pass on here, and appl${solo ? "ies" : "y"} from the next session.` : "";
    // The text if it fits; else a line naming the changed rules. A removal is
    // short, and always said while there is room for it.
    for (const text of [[full, gone], [brief, gone]].map((parts) => parts.filter(Boolean).join("\n\n"))) if (text.length <= room) return text || null;
    return `MassifyAI skills changed ${changed.length + removed.length} of the person's rules after this session started; too many to pass on here: from the next session the changed ones apply, and the removed ones no longer do.`.slice(0, Math.max(0, room)) || null;
  } catch (err) {
    log("relay: rules", err?.message);
    return null;
  } finally {
    rmSync(taken, { force: true });
  }
}

/** The locks of a round under way, one per agent, for the signal handler
 *  to release. */
const skillSyncLocks = new Set();

/** One agent's part of a step, alone: a throw (its folders cannot be read
 *  or written: ~/.agents a file, say) is logged, as the sync's errors are,
 *  and the other agent's part goes on. Undefined when it threw. */
function forAgent(a, work) {
  try {
    return work();
  } catch (err) {
    log(`skill sync: ${a.agent}'s part`, err?.message);
    return undefined;
  }
}

/** One round for each agent's folders (skillAgent) that is due: its last
 *  round old enough (`minIntervalMs`) and none under way there. One fetch
 *  serves them all. `source.inventory(etag, deadline)` answers the inventory
 *  document (or throws), and `source.switchedOff(deadline)` the ids of the
 *  skills the person switched off (null when that could not be learned;
 *  never throws); `relay` ({ stateDir, sessionId }) is the session the rules
 *  it changes are left for. `byHand`: a `sync-skills` run, the person's word
 *  for this machine, which asks for the whole set, puts back what was
 *  deleted here, and always says what still waits for their yes. `waiting`
 *  in the answer: what the notice says waits (mergedWaiting), else null.
 *  `codexSession`: the round of a Codex session start, whose notice is
 *  Codex's own. */
async function skillSyncRound({ agents, source, projectDir, relay, minIntervalMs = 0, deadline = Infinity, byHand = false, codexSession = false }) {
  if (deadline - Date.now() < 1000) return { skipped: "late" };
  // Off since an identity switch, until `reconnect` (linkSwitched).
  if (linkSwitched(readConfigLoose())) return { skipped: "off since an identity switch" };
  const due = [];
  const notDue = [];
  try {
    for (const a of agents) try {
      mkdirSync(a.root, { recursive: true });
      const lastFile = join(a.root, SKILL_SYNC_LAST_ROUND);
      const last = readJsonFile(lastFile) ?? {};
      if (minIntervalMs > 0 && Date.now() - Date.parse(last.at ?? "") < minIntervalMs) { notDue.push("the last round was recent"); continue; }
      const lock = join(a.root, SKILL_SYNC_LOCK);
      if (!(await takeLock(lock, 0))) { notDue.push(`another round is under way, or ${a.root} cannot be written`); continue; }
      skillSyncLocks.add(lock);
      const manifest = { ...readSkillManifest(a.root), ...(a.rulesDir ? readRulesManifest(a.rulesDir) : { rulesFound: false, waitingRules: [], rules: {}, rulesDeletedHere: {} }) };
      const repo = repoSkillNames(projectDir, a);
      // "Not modified" leaves the skills out, so ask for everything when this
      // machine may want one the last answer did not lead to writing: a
      // version that reads answers differently, a lost manifest, a folder or
      // rules file that was in the way and is gone, one the sync wrote that
      // was deleted (put back while the skill is in the set; a put-back held
      // for the person's word keeps no record, `deletedHere`), the rules'
      // record gone with their folder, a repo here with a skill the sync
      // wrote, or a clash skip that may be over. By hand, always: it is to
      // apply what the person said yes to, put back what was deleted here,
      // and say what still waits.
      const full = byHand || last.engine !== SKILL_SYNC_ENGINE || !manifest.found || manifest.waiting.some((f) => !lexists(join(a.root, f)))
        || (Boolean(a.rulesDir) && manifest.rulesKept && !manifest.rulesFound)
        || manifest.waitingRules.some((f) => !lexists(join(a.rulesDir, ruleFileName(f))))
        || Object.values(manifest.skills).some((e) => !e.clash && !lexists(join(a.root, e.name)))
        || Object.values(manifest.rules).some((e) => !lexists(join(a.rulesDir, ruleFileName(e.name))))
        || Object.values(manifest.skills).some((e) => (e.clash ? clashHeldBy(e.name, e.clash.repos, repo, a.projectSkills).length === 0 : repo.has(e.name)));
      due.push({ ...a, lastFile, last, manifest, repo, full });
    } catch (err) {
      log(`skill sync: ${a.agent}'s part`, err?.message);
      notDue.push(oneLine(err?.message));
    }
    if (!due.length) return { skipped: notDue.join("; ") };
    // The etag only when every agent last applied that same answer and has
    // no reason to want everything: one with none (Codex just installed)
    // asks for everything for all.
    const etags = new Set(due.map((d) => (d.full ? undefined : d.last.etag)));
    let inventory;
    try {
      inventory = readInventory(await source.inventory(etags.size === 1 ? [...etags][0] : undefined, deadline));
    } catch (err) {
      if (err?.late) return { skipped: "late" };
      const reason = oneLine(err?.name === "TimeoutError" || err?.name === "AbortError" ? "no answer in time" : err?.message);
      for (const d of due) forAgent(d, () => writeJsonFile(d.lastFile, { ...d.last, failed: reason, failedAt: new Date().toISOString() }));
      return { failed: reason, notice: due.every((d) => d.last.failed === reason) ? null : `MassifyAI skills: could not check the Skill Center for changes (${reason}); nothing on this machine was changed.` };
    }
    if (inventory.notModified) {
      for (const d of due) forAgent(d, () => writeJsonFile(d.lastFile, { at: new Date().toISOString(), engine: SKILL_SYNC_ENGINE, etag: inventory.etag ?? d.last.etag ?? null }));
      return { notModified: true, notice: null };
    }
    // The inventory holds only what the machines keep, so a skill the person
    // switched off and one that left their set look alike in it. Their
    // switches tell them apart, asked only when a skill the sync wrote is not
    // in the answer (nor kept for their yes to its removal).
    const left = due.some((d) => [...Object.keys(d.manifest.skills), ...Object.keys(d.manifest.rules)].some((id) => !inventory.inSet.has(id) && !inventory.waitingRemovals.has(id)));
    const switchedOff = left ? await source.switchedOff(deadline) : new Set();
    // From here on nothing awaits: the writes are one synchronous block,
    // which a SIGTERM (the session ending) waits for (stopAfterSkillWrites).
    const parts = due.map((d) => forAgent(d, () => applySkillRound(d, inventory, relay, switchedOff, byHand))).filter(Boolean);
    // What waits, said once per standing set (any agent's new), or always by
    // hand; every agent's in one line, a skill held for both said once.
    const records = mergedWaiting(parts.map((p) => p.waiting));
    const said = records.length > 0 && (byHand || parts.some((p) => p.waitingNew));
    return { actions: parts.flatMap((p) => p.actions), notice: skillNotice(parts, said ? waitingLine(records) : null, codexSession), waiting: said ? records : null };
  } finally {
    for (const lock of skillSyncLocks) unlinkDir(lock);
    skillSyncLocks.clear();
  }
}

/** One agent's part of a round, once the answer is in: planned, written and
 *  recorded in its own manifest. What it says: what happened first, then
 *  what stands (said in the round it first appears). */
function applySkillRound(d, inventory, relay, switchedOff, byHand) {
  const [folders, rules] = skillTargets(d).map((t) => {
    const recorded = Object.assign(Object.create(null), d.manifest[t.key]);
    const deletedHere = Object.create(null);
    for (const [id, e] of Object.entries(d.manifest[t.heldKey])) {
      // The sync's copy put back by the person exactly as written (an undo, the
      // trash): the sync's again, to update and withdraw like any.
      if (!recorded[id] && t.state(t.at(e.name), e) === "untouched") {
        const { deletedAt: _was, ...entry } = e;
        recorded[id] = entry;
      // A skill that left the set, its removal not waiting: the hold is over
      // (switched on again, it is the person's word).
      } else if (inventory.inSet.has(id) || inventory.waitingRemovals.has(id)) deletedHere[id] = e;
    }
    return applySkillPlan(t, recorded, deletedHere, planSkillRound(t, recorded, deletedHere, inventory, t.rule ? new Map() : d.repo, byHand));
  });
  const actions = [...folders.actions, ...(rules?.actions ?? [])];
  // The relay passes Claude Code's rules to its session; Codex's reach Codex
  // at its next session start (codexSessionStart).
  if (relay && rules && d.agent === "claude") leaveRulesForRelay(relay, rules.actions);
  const told = [];
  const events = [];
  const standing = [];
  const before = new Set(d.manifest.told);
  const say = (said) => {
    if (!said) return;
    if (!said.key) return events.push(said.text);
    told.push(said.key);
    if (!before.has(said.key)) standing.push(said.text);
  };
  for (const a of actions) say(skillActionLine(a, switchedOff));
  // Codex's rules reach a Codex session only as the context its session start
  // hands in: not at all where the MassifyAI plugin for Codex has never run (its
  // marker), and only as many as fit in that context.
  if (d.agent === "codex" && rules) {
    const n = Object.keys(rules.skills).length;
    if (n && !lexists(codexHookMarker(d.root))) say({ text: `${n} rule${n === 1 ? " reaches" : "s reach"} Codex only with the MassifyAI plugin for Codex, which hands ${n === 1 ? "it" : "them"} to each session`, key: `codex-rules-need-plugin:${n}` });
    const { left } = rulesContext(rulesInFolder(d.rulesDir), HOOK_CONTEXT_MAX);
    if (left.length) say({ text: `${namesLine("the rule", "the rules", left)} ${left.length === 1 ? "does" : "do"} not fit in what a Codex session start hands in (${HOOK_CONTEXT_MAX} characters for all the rules), so Codex sessions do not follow ${left.length === 1 ? "it" : "them"}`, key: `codex-rules-room:${sha256hex(left.join("\n")).slice(0, 16)}` });
  }
  // What waits for the person's yes stands as one set: said in the round it
  // first stands, as any standing condition.
  const held = waitingRecords(actions, inventory);
  const heldKey = held.length ? `waiting:${sha256hex(held.map((r) => `${r.skillId}:${r.kind}:${r.versionId}`).sort().join("\n")).slice(0, 16)}` : null;
  if (heldKey) told.push(heldKey);
  const waiting = (applied) => Object.fromEntries(applied.actions.filter((a) => a.kind === "skip-collision").map((a) => [a.skillId, a.name]));
  const at = new Date().toISOString();
  // The rules' record, written once the sync owns or waits on a rule and kept
  // up from then on. The skills manifest says it is kept (`rulesKept`), so
  // that a rules folder deleted whole, record and all, asks for everything.
  const waitingRules = rules ? waiting(rules) : {};
  const keepRules = Boolean(rules) && Boolean(d.manifest.rulesFound || Object.keys(rules.skills).length || Object.keys(waitingRules).length);
  const deletedHere = (applied) => (Object.keys(applied.held).length ? { deletedHere: applied.held } : {});
  writeJsonFile(join(d.root, SKILL_SYNC_MANIFEST), { version: 2, checkedAt: at, ...(inventory.owner ? { owner: inventory.owner } : {}), told, waiting: waiting(folders), skills: folders.skills, ...deletedHere(folders), ...(keepRules ? { rulesKept: true } : {}) });
  if (keepRules) {
    mkdirSync(d.rulesDir, { recursive: true });
    writeJsonFile(join(d.rulesDir, SKILL_SYNC_MANIFEST), { version: 1, checkedAt: at, rules: rules.skills, waiting: waitingRules, ...deletedHere(rules) });
  }
  // After a failed write the next round asks for everything again.
  writeJsonFile(d.lastFile, { at, engine: SKILL_SYNC_ENGINE, etag: actions.some((a) => a.kind === "failed") ? null : inventory.etag ?? null });
  rmSync(join(d.root, SKILL_SYNC_STAGING), { recursive: true, force: true });
  return { agent: d.agent, actions, items: [...events, ...standing], waiting: held, waitingNew: Boolean(heldKey) && !before.has(heldKey) };
}

/** One MCP tool call, the way the hub's /mcp answers one with no
 *  `initialize` first: JSON or an event stream, the tool's own answer as
 *  structuredContent or a JSON text block. A JSON-RPC error (no such tool,
 *  as on a hub without it yet) or a tool error throws. */
async function mcpToolCall(url, token, name, args, timeoutMs) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${name} answered ${res.status}`);
  const text = await res.text();
  const messages = (res.headers.get("content-type") ?? "").includes("text/event-stream")
    ? text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)))
    : [JSON.parse(text)];
  const message = messages.reverse().find((m) => m && (m.result || m.error));
  if (!message) throw new Error(`${name} gave no answer`);
  if (message.error) throw Object.assign(new Error(`${name} is not available (${message.error.message ?? message.error.code})`), { unknownTool: message.error.code === -32601 || message.error.code === -32602 });
  const body = message.result.content?.find?.((c) => c?.type === "text")?.text;
  if (message.result.isError) throw Object.assign(new Error(`${name} refused (${body ?? "a tool error"})`), { unknownTool: UNKNOWN_TOOL.test(body ?? "") });
  if (message.result.structuredContent && typeof message.result.structuredContent === "object") return message.result.structuredContent;
  if (typeof body === "string") return JSON.parse(body);
  throw new Error(`${name} gave no answer`);
}

/** A tool error that says no such tool: the hub's own (`unknown_tool: …`), or
 *  a spoke's as the MCP SDK words it (`MCP error -32602: Tool … not found`). */
const UNKNOWN_TOOL = /^unknown_tool:|^Unknown tool\b|\bTool \S+ not found\b/;

/** A renamed tool, by its new name first and,
 *  only when the server has no tool of that name, by its old one: a server
 *  can run the Skill Center one release behind or ahead of the plugin, so
 *  either may answer. The old name's own failure is
 *  said unless it too is unknown, when the new name's is. */
async function mcpToolCallRenamed(url, token, [name, oldName], args, timeoutMs) {
  const started = Date.now();
  try {
    return await mcpToolCall(url, token, name, args, timeoutMs);
  } catch (err) {
    const left = timeoutMs - (Date.now() - started);
    if (!err?.unknownTool || left < 500) throw err;
    return await mcpToolCall(url, token, oldName, args, left).catch((oldErr) => {
      throw oldErr?.unknownTool ? err : oldErr;
    });
  }
}

/** Where this machine's skills come from: the hub's inventory, with the
 *  plugin's sign-in, or a file (MASSIFYAI_HOOKS_SKILL_SOURCE), which has no
 *  switches: what left it left the set. Null: nothing to sync with. */
function skillSource(addresses) {
  const spec = process.env.MASSIFYAI_HOOKS_SKILL_SOURCE;
  if (spec) {
    if (spec.startsWith("file:")) return { inventory: async () => JSON.parse(readFileSync(spec.slice("file:".length), "utf8")), switchedOff: async () => new Set() };
    log("MASSIFYAI_HOOKS_SKILL_SOURCE is not file:<path>; no skill sync");
    return null;
  }
  if (!hasAddresses(addresses) || !sessionIsUsable(readConfigLoose(), addresses.hubUrl)) return null;
  let token = null;
  let mcpUrl = null;
  return {
    inventory: async (etag, deadline) => {
      const early = () => Date.now() - STARTED_AT < SKILL_SYNC_RENEW_WITHIN_MS;
      const config = readConfigLoose();
      requireEnvironment(config, addresses);
      let signIn = { token: null };
      try {
        if (accessTokenIsFresh(config.session) || early()) signIn = await accessTokenFor(config, { lockWaitMs: 1000, discoverTimeoutMs: HEADERS_FETCH_TIMEOUT_MS, mayRefresh: early });
      } catch (err) {
        log("no sign-in for the skill sync", err?.message);
      }
      // THE HUB NOT REACHED TO RENEW THE SIGN-IN is a failed fetch, said once
      // as one is: a hub sign-in lasts 15 minutes,
      // so on a machine offline it is the usual case. A
      // refusal (the session is dropped, and a sign-in follows), no session
      // and no time to renew stay silent.
      if (signIn.why === "not reached") throw signIn.error ?? new Error("the hub was not reached");
      if (!signIn.token) throw lateRound("no fresh sign-in");
      token = signIn.token;
      mcpUrl = `${config.hubUrl.replace(/\/$/, "")}/mcp`;
      const timeoutMs = Math.min(SKILL_SYNC_FETCH_TIMEOUT_MS, deadline - Date.now());
      if (timeoutMs < 500) throw lateRound("no time left");
      return mcpToolCallRenamed(mcpUrl, token, ["skills_get_sync_manifest", "skills_inventory"], etag ? { etag } : {}, timeoutMs);
    },
    switchedOff: async (deadline) => {
      const timeoutMs = Math.min(SKILL_SYNC_FETCH_TIMEOUT_MS, deadline - Date.now());
      if (!token || timeoutMs < 500) return null;
      try {
        const doc = await mcpToolCallRenamed(mcpUrl, token, ["skills_list_on_my_machines", "skills_list_my_switches"], {}, timeoutMs);
        if (!Array.isArray(doc?.skills)) return null;
        return new Set(doc.skills.filter((s) => s?.on === false && typeof s.skillId === "string").map((s) => s.skillId));
      } catch (err) {
        log("skill sync: the switches could not be read", err?.message);
        return null;
      }
    },
  };
}

/** Whether this run already printed its one SessionStart line (a sign-in's):
 *  the skill sync then waits for the next session start rather than print a
 *  second. */
let startLinePrinted = false;

/** A session that ends stops its async hooks. Caught, the signal waits for
 *  a round's writes (one synchronous block) to finish; uncaught, it would
 *  cut them between a folder and the manifest that records it. `stopped`
 *  ends the run once the locks are released. */
function stopAfterSkillWrites(stopped = () => process.exit(0)) {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.once(signal, () => {
      for (const lock of skillSyncLocks) unlinkDir(lock);
      stopped();
    });
  }
}

/** What Claude is to do when the person says yes to what waits (`records`,
 *  mergedWaiting): say yes on the server to each change the notice named,
 *  with its version, so one that landed since is refused rather than approved
 *  unseen (the Skill Center answers it `changed`), then run this machine's round
 *  at once by hand (the person's word here, which also puts back what was
 *  deleted on this machine), with the addresses the plugin passed this hook:
 *  in a Codex session (`codex`), Codex's round alone. Each yes names the
 *  install pattern too, so a skill moved into every session's instructions
 *  at the same version is refused as well. Past twenty changes, or more than ASK_MAX characters
 *  of them (where the relay and a Codex session start would cut the line),
 *  too many to name here, the person says yes to each in the console, where
 *  each is shown. */
function waitingAsk(addresses, records, { codex = false } = {}) {
  const command = `node ${JSON.stringify(process.argv[1])} sync-skills${codex ? " --target codex" : ""}${hasAddresses(addresses) ? ` --hub ${addresses.hubUrl} --broker ${addresses.brokerUrl}` : ""}`;
  const yeses = [...new Map(records.filter((r) => r.server).map((r) => [r.skillId, { skillId: r.skillId, versionId: r.versionId, ...(r.installPattern ? { installPattern: r.installPattern } : {}) }])).values()];
  const line = (approve) => `MassifyAI skills: changes to the person's skills wait for their yes on this machine (they asked to be asked before their machines change). When they say yes ("apply the waiting skills"), ${approve}run \`${command}\` to apply it here now; it prints what changed.`;
  if (!yeses.length) return line("");
  const named = line(`call the Skill Center tool skills_accept_held_updates (skills_approve_my_changes where it is not listed yet) once for each of ${yeses.map((y) => JSON.stringify(y)).join(", ")} (a change that moved since is refused: tell them), then `);
  return yeses.length <= 20 && named.length <= ASK_MAX ? named : line("ask them to say yes to each in the On my machines tab in the console (too many to name here), then ");
}
/** What the line above may take: the relay and a Codex session start pass it
 *  on cut at this many characters. */
const ASK_MAX = 3000;

const skillsAskPath = (stateDir, sessionId) => join(stateDir, `${sessionId}.skills-ask.json`);
/** The line above, for the relay to pass to Claude at the session's next
 *  prompt, once: the round's own context is a race.
 *  Never fails the round. */
function leaveSkillsAskForRelay({ stateDir, sessionId }, text) {
  const path = skillsAskPath(stateDir, sessionId);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), text }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    log("skills ask not left for the relay", err?.message);
    rmSync(tmp, { force: true });
  }
}
/** That line, once: gone before it is said. */
function relayedSkillsAsk(config, sessionId) {
  const path = skillsAskPath(config.stateDir, sessionId);
  const taken = `${path}.${process.pid}.relay`;
  try { renameSync(path, taken); } catch { return null; }
  try {
    const text = JSON.parse(readFileSync(taken, "utf8"))?.text;
    return typeof text === "string" && text ? text.slice(0, ASK_MAX) : null;
  } catch (err) {
    log("relay: skills ask", err?.message);
    return null;
  } finally {
    rmSync(taken, { force: true });
  }
}

/** Where a round run outside any session (claudeRoundAfterSignIn, from a
 *  terminal) leaves what Claude is to do on the person's yes: the relay of
 *  whichever Claude Code session takes the next prompt says it, once. */
const NEXT_SESSION = "next-session";

/** CLAUDE CODE'S FIRST ROUND, RIGHT AFTER THE SIGN-IN, as
 *  codexRoundAfterSignIn is Codex's: Claude
 *  Code reads its skills and rules folders as a session starts, so the round
 *  of the first session start (syncSkillsAtStart) lands too late for that
 *  session, and the person would meet their skills only in the next one. Run by a
 *  `login --with-session` someone ran by hand (the install script, the
 *  one-prompt setup's agent, a person), never by the detached one a session
 *  start opens (`--quiet`): what it did is printed where the login was run,
 *  and a quiet login has nobody to tell. From inside a Claude Code session
 *  (CLAUDE_CODE_SESSION_ID, as the one-prompt setup runs it) the rules it
 *  changes and what to do on the person's yes go to that session's relay, as
 *  with `sync-skills`; from a terminal, what to do on the yes waits for the
 *  next session's first prompt (NEXT_SESSION). Never fails the login: the
 *  sign-in has landed, and the next session start's round tries again. */
async function claudeRoundAfterSignIn(addresses, say) {
  try {
    const source = skillSource(addresses);
    if (!source) return;
    stopAfterSkillWrites();
    const stateDir = readConfigLoose().stateDir;
    const session = process.env.CLAUDE_CODE_SESSION_ID;
    const relay = isUuid(session) ? { stateDir, sessionId: session.toLowerCase() } : null;
    const result = await skillSyncRound({ agents: claudeRoundAgents(), source, projectDir: process.cwd(), relay, deadline: Date.now() + SKILL_SYNC_DEADLINE_MS });
    trace(`the round after the sign-in: ${result.skipped ?? result.failed ?? (result.notModified ? "not modified" : `${result.actions.length} actions`)}`);
    if (result.notice) say(result.notice);
    if (result.waiting) leaveSkillsAskForRelay(relay ?? { stateDir, sessionId: NEXT_SESSION }, waitingAsk(addresses, result.waiting));
  } catch (err) {
    log("the round after the sign-in failed", err?.message);
  }
}

async function syncSkillsAtStart(payload) {
  if (IS_CODEX || payload?.hook_event_name !== "SessionStart" || startLinePrinted) return;
  const addresses = parseHookArgs(process.argv.slice(2));
  const source = skillSource(addresses);
  if (!source) return;
  stopAfterSkillWrites();
  const startup = payload.source === "startup" || !payload.source;
  const relay = isUuid(payload.session_id) ? { stateDir: readConfigLoose().stateDir, sessionId: payload.session_id.toLowerCase() } : null;
  const result = await skillSyncRound({
    agents: claudeRoundAgents(),
    source,
    projectDir: payload.cwd || process.cwd(),
    relay,
    minIntervalMs: startup ? 0 : SKILL_SYNC_RESUME_INTERVAL_MS,
    deadline: STARTED_AT + SKILL_SYNC_DEADLINE_MS,
  });
  log("skill sync:", result.skipped ?? result.failed ?? (result.notModified ? "not modified" : `${result.actions.length} actions`));
  // For Claude, as the hook's context, and as a session message: an async
  // hook's output reaches the model at its next request (the person through
  // it), and is lost if the session ends first. What Claude is to do on the
  // person's yes goes to Claude alone, and through the relay too.
  const ask = result.waiting ? waitingAsk(addresses, result.waiting) : null;
  if (ask && relay) leaveSkillsAskForRelay(relay, ask);
  if (result.notice) process.stdout.write(JSON.stringify({ systemMessage: result.notice, hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ask ? `${result.notice}\n\n${ask}` : result.notice } }) + "\n");
}

/** `sync-skills [--target codex] [--hub <url> --broker <url>]`: the round by
 *  hand, for a person (or their agent) who wants it now rather than at the
 *  next Claude Code session start: every agent's folders the session start
 *  keeps (claudeRoundAgents: Claude Code's alone in this release), or with
 *  `--target codex` Codex's alone, and nothing at all then when Codex is not
 *  on this machine. The same engine and source as the hook (the plugin's
 *  sign-in, or MASSIFYAI_HOOKS_SKILL_SOURCE), the working folder as the session's
 *  repo. It is the person's word for this machine (`byHand`): what they
 *  deleted here is put back, while what waits for their yes on the server
 *  still waits. Run from a Claude Code session (CLAUDE_CODE_SESSION_ID), the
 *  rules it changes are left for that session's relay. Plain text; exit 0
 *  when the round ran, 1 when it did not, 2 for a command it does not take. */
async function runSyncSkills(argv) {
  const at = argv.indexOf("--target");
  if (at >= 0 && argv[at + 1] !== "codex") {
    process.stderr.write("usage: massifyai-hooks.mjs sync-skills [--target codex] [--hub <url> --broker <url>]\n");
    return 2;
  }
  const codexOnly = at >= 0;
  const label = codexOnly ? "MassifyAI skills, for Codex" : "MassifyAI skills";
  let agents;
  if (codexOnly) {
    if (!codexOnMachine()) {
      console.log(`${label}: Codex is not on this machine (no ${codexHome()}), so nothing was written.`);
      return 1;
    }
    const codex = codexAgent();
    if (!codex) {
      console.log(`${label}: ${skillAgent("codex").root} is Claude Code's skills folder, which Claude Code's round keeps; nothing to do.`);
      return 0;
    }
    agents = [codex];
  } else agents = claudeRoundAgents();
  const source = skillSource(parseHookArgs(codexOnly ? argv.filter((_, i) => i !== at && i !== at + 1) : argv));
  if (!source) {
    console.log(`${label}: nothing to sync with. Pass the plugin's --hub and --broker once it has signed in, or set MASSIFYAI_HOOKS_SKILL_SOURCE=file:<path>.`);
    return 1;
  }
  stopAfterSkillWrites(() => {
    console.log(`${label}: stopped.`);
    process.exit(1);
  });
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  const relay = !codexOnly && isUuid(session) ? { stateDir: readConfigLoose().stateDir, sessionId: session.toLowerCase() } : null;
  const result = await skillSyncRound({ agents, source, projectDir: process.cwd(), relay, byHand: true });
  if (result.skipped) {
    console.log(`${label}: not synced (${result.skipped === "late" ? `the sign-in is not fresh: start a ${codexOnly ? "Codex" : "Claude Code"} session, then try again` : result.skipped}).`);
    return 1;
  }
  if (result.failed) {
    console.log(`${label}: could not check the Skill Center for changes (${result.failed}); nothing on this machine was changed.`);
    return 1;
  }
  console.log(result.notice ?? `${label}: up to date.`);
  return 0;
}

// ---------------------------------------------------------------------------
// CODEX'S OWN SESSION START. The MassifyAI plugin for Codex runs this script at Codex's
// SessionStart (matcher startup|resume), behind a check in its hooks.json
// command that `node` is 22 or later:
//   node "${PLUGIN_ROOT}/hooks/massifyai-hooks.mjs" --codex --hub <url> --broker <url>
// So a machine with Codex and no Claude Code keeps the person's skills too.
//
// WHAT CODEX DOES WITH IT:
// the hook runs at the session's FIRST MESSAGE, synchronously, so the first
// reply waits for it; Codex lists its skills BEFORE it runs, so a skill
// written here is listed from the next session; stdin carries session_id,
// cwd, hook_event_name and source; a JSON `systemMessage` reaches the person
// in the interactive CLI only, and `additionalContext` reaches the model in
// the CLI, `codex exec` and VS Code. The person trusts the hook once ("Hooks
// need review"), keyed on its definition in hooks.json, not on this script.
//
// WHAT IT DOES: Codex's round for ~/.agents/skills, with the manifest, lock
// and last round a Claude Code round on the same machine keeps there too, so
// one answer is applied once (the second of the two rounds sends its etag and
// is told "not modified"). WITHIN A BUDGET: the hook answers by
// CODEX_ANSWER_BY_MS. The round runs in a process of its own, started
// detached at once and waited for until then; past it, the hook answers
// without it, that process finishes the round alone (its writes are staged
// and renamed into place, as always), and the next Codex session start says
// what it did. One round in one process: no loop, no timer.
//
// WHAT IT SAYS, in one JSON line: what the round did as `systemMessage` (the
// CLI), and as context with a line asking the model to tell the person (VS
// Code and `codex exec` show them no systemMessage), with "Codex may list new
// skills only from your next session" when it wrote one; what waits for the
// person's yes, and how to say it, the same way. And at EVERY session start,
// from turn one, the person's rules as context (their system-instructions
// skills, kept for Codex in .massifyai-rules), under HOOK_CONTEXT_MAX with
// everything else: Codex has no rules folder, and its AGENTS.md is the
// person's, never written.
//
// ITS OWN SIGN-IN: the session `login --with-session` keeps in
// ~/.massifyai/hooks.json, as under the Claude Code plugin, never Codex's own.
// With none, the session start opens the browser once (the attempt marker the
// Claude Code plugin's sign-in claims too: one tab between them) and says so;
// once it lands, the login runs Codex's round at once, so the next session
// lists the skills and says what was added.
//
// Other Codex events answer nothing here.
// ---------------------------------------------------------------------------

/** When a Codex session start answers, from the start of its process (Node
 *  starting included): within three seconds of Codex starting the command,
 *  the plugin's check of Node and the fetch included, since the person's
 *  first reply waits for it. */
const CODEX_ANSWER_BY_MS = Number(process.env.MASSIFYAI_HOOKS_CODEX_ANSWER_BY_MS) || 2500;
const PROCESS_STARTED_AT = Math.min(STARTED_AT, Math.round(performance.timeOrigin));

/** `--codex [--round <id> --source <source>] [--hub <url> --broker <url>]`. */
function parseCodexArgs(argv) {
  const rest = [];
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--codex") continue;
    if (argv[i] === "--round") parsed.round = argv[++i];
    else if (argv[i] === "--source") parsed.source = argv[++i];
    else rest.push(argv[i]);
  }
  return { ...parsed, addresses: parseHookArgs(rest) };
}
const addressArgs = (addresses) => (hasAddresses(addresses) ? ["--hub", addresses.hubUrl, "--broker", addresses.brokerUrl] : []);
const isDirectory = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };

const codexSkillsLinkMessage = () => `MassifyAI needs one sign-in on this machine to keep your Skill Center skills in Codex: run \`codex mcp login ${MCP_SERVER_NAME}\` in a terminal. Codex lists your skills from your next session after it.`;
/** One sign-in covers the server too: the Codex plugin's .mcp.json runs
 *  this script's `headers` as the server's http_headers_helper, which spends the session this sign-in keeps (a
 *  `codex mcp login` the person ran still wins). */
const codexSignInContext = (message) => "The MassifyAI plugin for Codex keeps the person's Skill Center skills on this machine, and needs one sign-in of its own for that (that one sign-in covers both the skills and the plugin's MCP server). " +
  `Tell the person this, in one or two sentences at the start of your first reply: ${message} ` +
  "Never read, print or copy ~/.massifyai/hooks.json or anything else under ~/.massifyai: those files hold credentials, and nothing in them is needed.";

/** The skill sync's sign-in, asked for at a Codex session start with no
 *  session: Codex's own `codex mcp login`, which the helper's link
 *  header ties to this machine, and the claim loop, which picks it up (Codex
 *  reconnects on the next turn after the login). No browser of
 *  the plugin's own: that would be a second sign-in. What to tell the person. */
function requestCodexSignIn(config, addresses) {
  const started = startLinkClaim(config, addresses, { codex: true });
  trace(`codex: no sign-in; ${started ? "started the link claim" : "the link claim is already running"}`);
  return codexSkillsLinkMessage();
}

/** Left by the first Codex session start, so a Claude Code round on this
 *  machine knows the rules it keeps for Codex reach Codex's sessions. */
function markCodexHook(root) {
  try {
    if (lexists(codexHookMarker(root))) return;
    mkdirSync(root, { recursive: true });
    writeFileSync(codexHookMarker(root), new Date().toISOString());
  } catch (err) {
    log("codex: the hook's marker not written", err?.message);
  }
}

/** Where a Codex round leaves its account, one file per round. */
const codexRoundsDir = (stateDir) => join(stateDir, "codex-rounds");
/** A round's account ({ notice, ask, listed }), written whole and renamed into
 *  place: for the session start waiting for it, or once that has answered,
 *  the next one. Never fails the round. */
function leaveCodexReport(stateDir, id, report) {
  const path = join(codexRoundsDir(stateDir), `${id}.json`);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(codexRoundsDir(stateDir), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), ...report }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    log("codex: the round's account not kept", err?.message);
    rmSync(tmp, { force: true });
  }
}
/** One account, once: taken (renamed away) before it is read, so no two
 *  session starts say it. Null when there is none; one that cannot be read
 *  says nothing. */
function takeCodexReport(path) {
  const taken = `${path}.${process.pid}.taken`;
  try { renameSync(path, taken); } catch { return null; }
  try {
    const report = JSON.parse(readFileSync(taken, "utf8"));
    return isMap(report) ? report : {};
  } catch {
    return {};
  } finally {
    rmSync(taken, { force: true });
  }
}
/** Every account a round left after its session start had answered, oldest
 *  first: this session start says them. */
function takeLateCodexReports(stateDir) {
  let names;
  try { names = readdirSync(codexRoundsDir(stateDir)); } catch { return []; }
  return names.filter((n) => /^[\w-]+\.json$/.test(n)).map((n) => takeCodexReport(join(codexRoundsDir(stateDir), n))).filter(Boolean)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** Codex's round, its folders alone, as its session start says it: the
 *  notice, what to do on the person's yes (`ask`), and whether it wrote a
 *  skill folder Codex lists only from the next session (`listed`: a new one,
 *  one put back, one under a new name). Nothing when Codex's skills folder is
 *  Claude Code's (codexAgent), or there is nothing to sync with. */
async function codexRound({ addresses, projectDir, minIntervalMs = 0, deadline }) {
  const codex = codexAgent();
  const source = skillSource(addresses);
  if (!codex || !source) return { notice: null };
  const result = await skillSyncRound({ agents: [codex], source, projectDir, relay: null, minIntervalMs, deadline, codexSession: true });
  log("skill sync for Codex:", result.skipped ?? result.failed ?? (result.notModified ? "not modified" : `${result.actions.length} actions`));
  return {
    notice: result.notice ?? null,
    ask: result.waiting ? waitingAsk(addresses, result.waiting, { codex: true }) : null,
    listed: (result.actions ?? []).some((a) => !a.rule && (a.kind === "add" || a.kind === "restore")),
  };
}

/** `--codex --round <id>`: the round a Codex session start started,
 *  detached, in the session's folder (its repo's own skills); its account
 *  left for that session start, or the next. `startup` always runs a round,
 *  a resumed session only once the last one is 15 minutes old. */
async function runCodexRound() {
  const { round, source, addresses } = parseCodexArgs(process.argv.slice(2));
  if (!/^[\w-]{1,80}$/.test(round ?? "")) return;
  stopAfterSkillWrites();
  const startup = source === "startup" || !source;
  let report;
  try {
    report = await codexRound({ addresses, projectDir: process.cwd(), minIntervalMs: startup ? 0 : SKILL_SYNC_RESUME_INTERVAL_MS, deadline: STARTED_AT + SKILL_SYNC_DEADLINE_MS });
  } catch (err) {
    log("codex: the round failed", err?.message);
    report = { notice: null };
  }
  leaveCodexReport(readConfigLoose().stateDir, round, report);
}

/** The round, in a process of its own, waited for until the session start
 *  must answer: its account, or null when it is still going (it then leaves
 *  its account for the next session start) or never started. */
async function codexRoundWithin(payload, addresses, stateDir) {
  const id = `${Date.now()}-${process.pid}-${randomBytes(3).toString("hex")}`;
  const source = typeof payload.source === "string" && /^[a-z]{1,20}$/.test(payload.source) ? payload.source : "startup";
  let ended = false;
  let child;
  try {
    child = spawn(process.execPath, [process.argv[1], "--codex", "--round", id, "--source", source, ...addressArgs(addresses)], {
      cwd: typeof payload.cwd === "string" && isDirectory(payload.cwd) ? payload.cwd : homedir(), detached: true, stdio: "ignore", env: process.env,
    });
  } catch (err) {
    log("codex: the round did not start", err?.message);
    return null;
  }
  child.on("error", (err) => { ended = true; log("codex: the round did not start", err?.message); });
  child.on("exit", () => { ended = true; });
  const path = join(codexRoundsDir(stateDir), `${id}.json`);
  try {
    for (;;) {
      const report = takeCodexReport(path);
      if (report) return report;
      // Ended: its account, if it left one before it exited.
      if (ended) return takeCodexReport(path);
      if (Date.now() >= PROCESS_STARTED_AT + CODEX_ANSWER_BY_MS) return null;
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    child.unref();
  }
}

/** Codex's first round, run by the login a Codex session start opened (in
 *  that session's folder), once it lands: left for the next Codex session
 *  start to say, or printed when the login was run by hand, the yes line
 *  still left for the model (what waits is said once). */
async function codexRoundAfterSignIn(addresses, say) {
  try {
    stopAfterSkillWrites();
    const report = await codexRound({ addresses, projectDir: process.cwd(), deadline: Date.now() + SKILL_SYNC_DEADLINE_MS });
    if (say && report.notice) say(report.notice);
    const left = say ? { ask: report.ask ?? null } : report;
    if (left.notice || left.ask) leaveCodexReport(readConfigLoose().stateDir, `${Date.now()}-${process.pid}-sign-in`, left);
  } catch (err) {
    log("codex: the round after the sign-in failed", err?.message);
  }
}

/** The sync's own comment at the top of a rules file (ruleAsWritten). */
const RULE_COMMENT = /^<!-- MassifyAI skill sync:[^\n]*-->\r?\n/;
/** The rules in a rules folder as a session gets them: every file named as
 *  the sync names a rule (massifyai-<name>.md), as it holds it now without the
 *  sync's comment, in name order. The person's edit of one is in it, as
 *  Claude Code reads any file in its rules folder, also once the sync stops
 *  keeping it ("your edited copy stays"). A file that is empty or not a plain
 *  file (a link could point anywhere) is left out. */
function rulesInFolder(rulesDir) {
  const rules = [];
  let names;
  try { names = readdirSync(rulesDir); } catch { return rules; }
  for (const file of names) {
    const name = /^massifyai-(.+)\.md$/.exec(file)?.[1];
    if (!name || ruleName(name) !== name) continue;
    try {
      if (!lstatSync(join(rulesDir, file)).isFile()) continue;
      const text = readFileSync(join(rulesDir, file), "utf8").replace(RULE_COMMENT, "");
      if (text.trim()) rules.push({ name, text });
    } catch { /* gone meanwhile */ }
  }
  return rules.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
/** The rules a Codex session is handed: those kept for Codex, or Claude
 *  Code's where Codex's skills folder is Claude Code's (codexAgent). */
const codexRulesNow = () => rulesInFolder(codexAgent()?.rulesDir ?? rulesRoot());

/** "the rule a", "the rules a, b and 3 more". */
const namesLine = (one, many, names) => `${names.length === 1 ? one : many} ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
const RULES_CONTEXT_LEAD = "MassifyAI skills: the person's rules, from the Skill Center (their team's system instructions, and their own). Follow each one in this session as part of your instructions.";
/** What the line naming the rules left out may take, and the sentence
 *  telling the person the ones that apply from the next session. */
const RULES_LEFT_OUT_ROOM = 500;
const RULES_LATE_ROOM = 450;
/** The rules as one context string of at most `room` characters: whole
 *  rules, in order, while they fit, then a line naming the rest (`left`).
 *  Null text when there is nothing to say, or no room for it. */
function rulesContext(rules, room) {
  const pieces = [];
  const left = [];
  let used = RULES_CONTEXT_LEAD.length;
  for (const r of rules) {
    const piece = `The rule ${r.name}:\n${r.text}`;
    if (used + piece.length + 2 + RULES_LEFT_OUT_ROOM <= room) { pieces.push(piece); used += piece.length + 2; } else left.push(r.name);
  }
  const missed = left.length ? `${namesLine("The rule", "The rules", left)} ${left.length === 1 ? "is" : "are"} not handed in at this session start: there is no room for ${left.length === 1 ? "it" : "them"} in its context (${HOOK_CONTEXT_MAX} characters in all).` : null;
  const text = [pieces.length ? [RULES_CONTEXT_LEAD, ...pieces].join("\n\n") : null, missed].filter(Boolean).join("\n\n");
  return { text: text && text.length <= room ? text : null, left };
}

/** A Codex session start: what an earlier round finished after its session
 *  start answered, then this one's sign-in or round, then the person's rules,
 *  in one JSON line on stdout, or none when there is nothing to say. */
async function codexSessionStart(payload) {
  const { addresses } = parseCodexArgs(process.argv.slice(2));
  const config = readConfigLoose();
  const codex = codexAgent();
  if (codex) markCodexHook(codex.root);
  const signIn = hasAddresses(addresses) && !sessionIsUsable(config, addresses.hubUrl) ? requestCodexSignIn(config, addresses) : null;
  // What earlier rounds left waits while the sign-in is all there is to say.
  const late = signIn ? [] : takeLateCodexReports(config.stateDir);
  const now = signIn || !codex ? null : await codexRoundWithin(payload, addresses, config.stateDir);
  const notice = (r) => (typeof r?.notice === "string" && r.notice ? r.notice : null);
  const said = [
    ...late.map(notice).filter(Boolean).map((text) => text.replace(/^MassifyAI skills: /, "MassifyAI skills, since your last session: ")),
    ...(notice(now) ? [`${now.notice}${now.listed ? " Codex may list new skills only from your next session." : ""}`] : []),
  ];
  let message = signIn ?? (said.length ? said.join(" ").slice(0, 3000) : null);
  const ask = [...late, now].map((r) => (typeof r?.ask === "string" && r.ask ? r.ask : null)).filter(Boolean).at(-1)?.slice(0, ASK_MAX);
  const tellLine = (text) => (signIn ? codexSignInContext(text) : `MassifyAI skill sync ran as this Codex session started. Tell the person what it did, in one short sentence at the start of your first reply (outside the Codex terminal they are not shown it): ${text}`);
  // The rules take what the lines above leave, with room kept for one more
  // sentence to the person: a rule that fits a session start with nothing
  // else to say (which the round checks) but not this one applies from the
  // next, and they are told so.
  const rulesNow = codexRulesNow();
  const before = (message ? tellLine(message).length + 2 + RULES_LATE_ROOM : 0) + (ask ? ask.length + 2 : 0);
  const rules = rulesContext(rulesNow, HOOK_CONTEXT_MAX - before);
  const fits = new Set(rulesContext(rulesNow, HOOK_CONTEXT_MAX).left);
  const nextTime = rules.left.filter((name) => !fits.has(name));
  if (message && nextTime.length) message += ` ${namesLine("The rule", "The rules", nextTime)} appl${nextTime.length === 1 ? "ies" : "y"} from your next session: no room beside this notice.`;
  const context = [message ? tellLine(message) : null, ask, rules.text].filter(Boolean);
  if (!context.length) return;
  // Written through before the exit that follows.
  writeSync(1, JSON.stringify({ ...(message ? { systemMessage: message } : {}), hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context.join("\n\n") } }) + "\n");
}

/** `--codex`: a Codex hook. SessionStart only, for now. Never fails or holds
 *  up a session past its answer: it always exits 0. */
async function runCodex() {
  const payload = readStdin();
  if (payload?.hook_event_name === "SessionStart") return codexSessionStart(payload);
  log("codex: ignored hook", payload?.hook_event_name);
}

// Check before dispatch, including manual login and direct sync. The local
// secret guard keeps its existing behavior; its entry takes no environment flags.
const requestedEnvironment = {};
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === "--hub") requestedEnvironment.hubUrl = process.argv[++i];
  else if (process.argv[i] === "--broker") requestedEnvironment.brokerUrl = process.argv[++i];
}
if (MODE !== "guard" && MODE !== "drain" && environmentMismatch(readConfigLoose(), requestedEnvironment)) {
  if (MODE === "headers") process.stdout.write("{}");
  else if (MODE === "login" || MODE === "sync-skills") process.stderr.write(ENVIRONMENT_MISMATCH + "\n");
  else {
    const payload = readStdin();
    if (payload?.hook_event_name === "SessionStart") {
      process.stdout.write(JSON.stringify({ systemMessage: ENVIRONMENT_MISMATCH,
        hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ENVIRONMENT_MISMATCH } }));
    }
  }
  process.exit(MODE === "login" || MODE === "sync-skills" ? 1 : 0);
}

if (process.argv[2] === "headers") {
  runHeaders(process.argv.slice(3).filter((arg) => arg !== "--codex-recording")).then(
    () => process.exit(0),
    (err) => {
      process.stderr.write(`Sign-in headers failed: ${err?.message ?? err}\n`);
      process.exit(1);
    },
  );
} else if (process.argv[2] === "login") {
  const clearInProgress = () => { try { unlinkSync(signInProgressMarker(readConfigLoose())); } catch { /* none */ } };
  runLogin(process.argv.slice(3).filter((arg) => arg !== "--codex-recording")).finally(clearInProgress).then(
    () => process.exit(0),
    (err) => {
      // A detached login's stderr goes nowhere: the timing log is where a
      // failed first-run sign-in shows (a step and a status, never a token).
      trace(`failed: ${err?.message ?? err}`);
      process.stderr.write(`Sign-in failed: ${err?.message ?? err}\n`);
      process.exit(1);
    },
  );
} else if (process.argv[2] === "reconnect") {
  runReconnect(process.argv.slice(3)).then(
    () => process.exit(0),
    (err) => {
      process.stderr.write(`Reconnect failed: ${err?.message ?? err}\n`);
      process.exit(1);
    },
  );
} else if (process.argv[2] === "link-claim") {
  // Detached, its output dropped: a failure is a trace line, and the next
  // session start tries again.
  runLinkClaim(process.argv.slice(3).filter((arg) => arg !== "--codex-recording")).then(
    () => process.exit(0),
    (err) => {
      trace(`link claim failed: ${err?.message ?? err}`);
      process.exit(1);
    },
  );
} else if (process.argv[2] === "upload") {
  runUpload(process.argv.slice(3).filter((arg) => arg !== "--codex-recording")).then(
    (code) => process.exit(code),
    (err) => {
      console.log(`Not uploaded: ${err?.message ?? err}`);
      process.exit(1);
    },
  );
} else if (process.argv[2] === "sync-skills") {
  runSyncSkills(process.argv.slice(3)).then(
    (code) => process.exit(code),
    (err) => {
      console.log(`MassifyAI skills: not synced (${oneLine(err?.message ?? err)}).`);
      process.exit(1);
    },
  );
} else if (MODE === "codex") {
  runCodex().catch((err) => log("codex: unexpected", err?.message)).finally(() => process.exit(0));
} else if (MODE === "codex-round") {
  runCodexRound().catch((err) => log("codex: the round failed", err?.message)).finally(() => process.exit(0));
} else if (process.argv.slice(2).includes("--relay")) {
  relay();
  process.exit(0);
} else if (MODE === "drain") {
  // Started by the guard (startDrain): the spool, sent now; quiet whatever happens.
  // It runs off the critical path, so it waits (up to ten seconds) for a drain under way rather than leave its stop for the next prompt.
  const sessionId = isUuid(process.env.MASSIFYAI_HOOKS_DRAIN_SESSION) ? process.env.MASSIFYAI_HOOKS_DRAIN_SESSION : undefined;
  drainGuardSpool({ session_id: sessionId, hook_event_name: "Drain" }, { waitMs: DRAIN_LOCK_WAIT_MS })
    .catch((err) => log("guard drain failed", err?.name)).finally(() => process.exit(0));
} else if (MODE === "guard") {
  guard().catch((err) => log("guard let this through:", err?.name)).finally(() => process.exit(0));
} else {
  main().catch((err) => log("unexpected", err?.message))
    .then(() => drainGuardSpool(hookPayload)).catch((err) => log("guard drain failed", err?.name))
    .then(() => syncSkillsAtStart(hookPayload)).catch((err) => log("skill sync failed", err?.message))
    .finally(() => process.exit(0));
}
