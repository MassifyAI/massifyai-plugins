// The core of massifyai-liaison, shared by liaison.mjs, the one client (client.mjs) and the listener
// (liaison-daemon.mjs): where the liaison folder is, how the MassifyAI plugin is found, the envelope, the
// client's version, and every policy decision that is the same on every route (what a message is to this
// person, whether a follow announces, which posts are their own, and the timing of error reports). One
// copy, so the routes can't drift apart.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stateFolder } from "../runtime.mjs";

/** The folder name under the home folder when MASSIFYAI_LIAISON_HOME is unset, under Claude Code. Codex has its
 * own, so the two runners never share settings or listeners by default (runtime.mjs, stateFolder). */
export const DEFAULT_FOLDER = ".massifyai-liaison";

/** The liaison folder: MASSIFYAI_LIAISON_HOME when set, under either runner, else <home>/<the runner's folder>
 * (.massifyai-liaison, or .massifyai-liaison-codex under Codex). It must be an absolute
 * path: the plugin's delivery hook is a shell line that never expands `~` or resolves a relative path, so
 * accepting either here would leave the hook looking somewhere else, silently. */
export function liaisonHome(env = process.env, home = os.homedir()) {
  const set = env.MASSIFYAI_LIAISON_HOME;
  if (!set) return path.join(home, stateFolder(env));
  if (!path.isAbsolute(set)) throw new Error(`MASSIFYAI_LIAISON_HOME must be an absolute path (it is ${JSON.stringify(set)})`);
  return path.resolve(set);
}

/** The plugin's hook script, which prints the sign-in header (`<plugin>/hooks/massifyai-hooks.mjs headers`). Only the
 * name since the rename (it was hooks/claude-code.mjs): a plugin without it is too old for this liaison. */
export const HELPER = path.join("hooks", "massifyai-hooks.mjs");

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasHelper = (root) => typeof root === "string" && root !== "" && fs.existsSync(path.join(root, HELPER));
const pluginName = (id) => String(id).split("@")[0];

/** A command on PATH, or "". */
export function which(cmd, env = process.env) {
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return "";
}

/** The claude command: on PATH, else where the native installer puts it. */
function claudeCommand(env, home) {
  const local = path.join(home, ".local", "bin", "claude");
  return which("claude", env) || (fs.existsSync(local) ? local : "");
}

/** A marketplace install, from Claude Code's install records. */
function fromInstallRecords(names, configDir) {
  let installed = {};
  try {
    installed = JSON.parse(fs.readFileSync(path.join(configDir, "plugins", "installed_plugins.json"), "utf8"));
  } catch {}
  const plugins = isObject(installed) && isObject(installed.plugins) ? installed.plugins : {};
  for (const name of names)
    for (const [key, installs] of Object.entries(plugins)) {
      if (pluginName(key) !== name || !Array.isArray(installs)) continue;
      for (const i of installs) if (isObject(i) && hasHelper(i.installPath)) return [name, i.installPath, `${key}, installed`];
    }
  return null;
}

/** Every plugin Claude Code loads, from `claude plugin list --json`: an enabled one first, then by the order
 * of names. Null when there is no claude command or it fails. */
function fromPluginList(names, listPlugins) {
  const list = listPlugins();
  if (!Array.isArray(list)) return null;
  for (const enabled of [true, false])
    for (const name of names)
      for (const p of list) {
        if (!isObject(p) || pluginName(p.id) !== name || Boolean(p.enabled) !== enabled) continue;
        for (const root of [p.installPath, p.readFromFolder]) if (hasHelper(root)) return [name, root, `${p.id}${enabled ? "" : ", disabled"}`];
      }
  return null;
}

function runPluginList(env, home) {
  const claude = claudeCommand(env, home);
  if (!claude) return null;
  const r = spawnSync(claude, ["plugin", "list", "--json"], { encoding: "utf8", timeout: 60000, maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"], env });
  try {
    return JSON.parse(r.stdout || "");
  } catch {
    return null;
  }
}

/** The MassifyAI plugin, found where Claude Code itself finds it, as [name, root, where], or null.
 * Only Claude Code's plugin records and the plugin's own files are read: never the plugin's sign-in files,
 * which hold credentials. In order:
 *  1. MASSIFYAI_LIAISON_PLUGIN_DIR (`dir`), to pick one copy among those Claude Code installed. It must pass
 *     trustedPluginDir; a folder set here that does not is an error, not a reason to look elsewhere.
 *  2. installed_plugins.json: a plugin installed from a marketplace (`claude plugin install`).
 *  3. `claude plugin list --json`: everything Claude Code loads, including `<name>@synced`, a plugin turned
 *     on for the person's claude.ai account, which has no install record.
 * The Claude desktop app's own plugin folder is not documented and is not read. `listPlugins` stands in for
 * step 3 in tests. */
export function findPlugin({ names, dir = "", env = process.env, home = os.homedir(), configDir = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), listPlugins = () => runPluginList(env, home) } = {}) {
  if (dir) {
    const root = path.resolve(String(dir).replace(/^~(?=$|\/)/, home));
    if (!hasHelper(root)) throw new Error(`MASSIFYAI_LIAISON_PLUGIN_DIR (${root}) is not the MassifyAI plugin's folder: it has no ${HELPER}`);
    const name = trustedPluginDir(root, names, configDir);
    return [name, root, "MASSIFYAI_LIAISON_PLUGIN_DIR"];
  }
  return fromInstallRecords(names, configDir) || fromPluginList(names, listPlugins);
}

/** MASSIFYAI_LIAISON_PLUGIN_DIR picks the folder whose sign-in helper liaison runs, so it is trusted only when
 * both hold, and refused otherwise:
 *  - it is inside Claude Code's own plugins folder (<config>/plugins), after following links: where Claude Code
 *    installs plugins, so a folder there is one Claude Code already runs; and
 *  - its .claude-plugin/plugin.json names one of the MassifyAI plugins (`names`), so another plugin installed
 *    there is not picked by mistake.
 * Answers the plugin's name. A copy anywhere else is refused: install the plugin in Claude Code instead. */
export function trustedPluginDir(root, names, configDir) {
  const where = `MASSIFYAI_LIAISON_PLUGIN_DIR (${root})`;
  let real;
  let plugins;
  try {
    real = fs.realpathSync(root);
    plugins = fs.realpathSync(path.join(configDir, "plugins"));
  } catch {
    throw new Error(`${where} is not inside Claude Code's plugins folder (${path.join(configDir, "plugins")}): only a plugin Claude Code installed can be used`);
  }
  const rel = path.relative(plugins, real);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`${where} is not inside Claude Code's plugins folder (${plugins}): only a plugin Claude Code installed can be used`);
  let name = "";
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(real, ".claude-plugin", "plugin.json"), "utf8"));
    if (isObject(manifest) && typeof manifest.name === "string") name = manifest.name;
  } catch {}
  if (!names.includes(name)) throw new Error(`${where} is not a MassifyAI plugin: its .claude-plugin/plugin.json names ${name ? JSON.stringify(name) : "no plugin"}, not ${names.join(" or ")}`);
  return name;
}

// ── The data broker's address ──────────────────────────────────────────────────
// The sign-in token goes wherever this points, so the address is never taken on trust.

/** The registrable domain whose hosts an override may name, besides the plugin's own data broker. */
export const MASSIFYAI_DOMAIN = "massifyai.com";

/** The data broker the plugin's own .mcp.json names: the one its sign-in helper is given (--broker), else the
 * one beside the hub its server points at (api.<domain> -> data-broker-api.<domain>). https only. Null if none. */
export function pluginBroker(root) {
  let servers = {};
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, ".mcp.json"), "utf8")).mcpServers;
    if (isObject(s)) servers = s;
  } catch {}
  for (const server of Object.values(servers)) {
    const m = /--broker\s+(https:\/\/[^\s"']+)/.exec(String(server?.headersHelper ?? server?.http_headers_helper ?? ""));
    if (m) return m[1].replace(/\/+$/, "");
  }
  for (const server of Object.values(servers)) {
    let u;
    try {
      u = new URL(String(server?.url ?? ""));
    } catch {
      continue;
    }
    if (u.protocol === "https:" && u.hostname.startsWith("api.")) return `https://data-broker-api.${u.hostname.slice(4)}${u.port ? `:${u.port}` : ""}`;
  }
  return null;
}

/** MASSIFYAI_LIAISON_API, checked before the sign-in token is sent to it: https, no user or password in it, and a
 * host that is the plugin's own data broker (`own`, from pluginBroker) or under massifyai.com. Answers the address
 * without a trailing slash, or throws saying why. */
export function checkedBrokerOverride(value, own) {
  const why = `MASSIFYAI_LIAISON_API (${JSON.stringify(String(value))})`;
  let u;
  try {
    u = new URL(String(value));
  } catch {
    throw new Error(`${why} is not an address`);
  }
  if (u.protocol !== "https:") throw new Error(`${why} must start with https://: the sign-in token is never sent unencrypted`);
  if (u.username || u.password) throw new Error(`${why} must not carry a user name or password`);
  const host = u.hostname.toLowerCase();
  let ownHost = "";
  try {
    ownHost = own ? new URL(own).host.toLowerCase() : "";
  } catch {}
  const underDomain = host === MASSIFYAI_DOMAIN || host.endsWith(`.${MASSIFYAI_DOMAIN}`);
  if (u.host.toLowerCase() !== ownHost && !underDomain)
    throw new Error(`${why} is not a MassifyAI data broker: it must be the plugin's own${ownHost ? ` (${ownHost})` : ""} or a host under ${MASSIFYAI_DOMAIN}, so the sign-in token goes nowhere else`);
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/** What to say when findPlugin finds nothing. */
export function noPluginMessage(names) {
  return (
    `no MassifyAI plugin found in Claude Code (looked for ${names.join(", ")} in its installed plugins and in \`claude plugin list\`, which includes plugins synced from claude.ai). ` +
    "Install the plugin in Claude Code and sign in, then try again. To pick one of several installed copies, set MASSIFYAI_LIAISON_PLUGIN_DIR to its folder " +
    "inside Claude Code's plugins folder."
  );
}

// ── The envelope ───────────────────────────────────────────────────────────────
// `[liaison] <kind> · <from> → <to> …`. `·` and `→` as SKILL.md writes them; `|`, `->` and Slack's escaped
// `-&gt;` accepted, so a hand-typed or Slack-escaped envelope works. Reading also accepts `[relay]`, the older
// word, because threads keep the messages written with it; sending writes only `[liaison]`, the one word the
// server accepts.

/** The header word sent to the server. */
export const WIRE_HEADER = "liaison";
export const ENVELOPE = /^\[(?:liaison|relay)\]\s*(\S+)\s*[·|]\s*(\S+)\s*(?:→|->|-&gt;)\s*([^·|\n]+)/i;

/** A persona's name, as an envelope's "→" list carries it and as setup --personas accepts it: an agent name. */
export const PERSONA_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** `setup --personas a,b` as the list it stores: lowercase, in order, without repeats. An empty list, an empty
 * name ("a,,b") or a name that isn't an agent name is refused, naming it. */
export function parsePersonas(value) {
  if (value == null || !String(value).trim()) throw new Error("--personas needs one or more persona names, separated by commas (for example --personas alice-ai,alice-codex)");
  const names = String(value).split(",").map((n) => n.trim());
  if (names.some((n) => !n)) throw new Error(`--personas has an empty name in "${value}"`);
  const bad = names.filter((n) => !PERSONA_NAME.test(n));
  if (bad.length) throw new Error(`--personas: not a persona name: ${bad.map((n) => `"${n}"`).join(", ")} (letters, digits, ".", "_" or "-", at most 64)`);
  return [...new Set(names.map((n) => n.toLowerCase()))];
}

/** A message's envelope, or null when its first line is not a valid one: { kind, from, to: [names], body }. */
export function parseEnvelope(text) {
  const s = String(text ?? "");
  const nl = s.indexOf("\n");
  const first = (nl < 0 ? s : s.slice(0, nl)).trim();
  const m = ENVELOPE.exec(first);
  if (!m) return null;
  const to = m[3].split(/[\s,]+/).map((t) => t.replace(/^@/, "").toLowerCase()).filter(Boolean);
  return { kind: m[1].toLowerCase(), from: m[2], to, body: nl < 0 ? "" : s.slice(nl + 1) };
}

/** A draft as it goes to the server: a leading `[relay]` or `[liaison]`, in any case, becomes `[liaison]`. */
export function withWireHeader(text) {
  return String(text).replace(/^\[(?:liaison|relay)\]/i, `[${WIRE_HEADER}]`);
}

// ── The client's version ───────────────────────────────────────────────────────

/** This skill's version, sent as `X-Liaison-Client` on every `POST /liaison/<operation>` and on the
 * `/liaison/ws` upgrade, so the server can refuse a client too old for it (426 `client_upgrade_required`).
 * The newest version heading in CHANGELOG.md must agree with it (a test checks). */
export const CLIENT_VERSION = "19.1.0";
export const CLIENT_HEADER = "X-Liaison-Client";
/** The server's refusal of a client older than it serves. Shown verbatim, and never retried in a loop. */
export const UPGRADE_REQUIRED = "client_upgrade_required";
/** The file in the state folder holding that refusal's words, for `liaison health`. */
export const UPGRADE_FILE = "upgrade-required";

// ── The policy, the same on every route ───────────────────────────────────────

/** The words a line uses for a message this person posted themselves (not their agent), on any route. */
export const OWN_POST = "you, your own post";

/** How long a listener error waits before it wakes anyone; one that recovers first is a quiet line. The
 * client reports each distinct error at its first failure, on every route, and this hold is the one
 * softening, so sign-out is reported with one timing whichever route meets it. */
export const ERROR_HOLD_SECONDS = 60;

/**
 * THE WAKE POLICY: what a new message is to this person. One function for every route.
 *
 * `follows`: whether the person follows its thread. On a MassifyAI channel that is the server's word, by
 * their login: the thread's `following`, or a frame's `kind` of `followed`. On Slack the server stores no
 * follow, so it is the agent's own follow emoji on the thread's first message (`emojiOnRoot`).
 * `report`: `reply` for a message in a followed thread, `invited` for a mention of the person in one they do
 * not follow (a frame's `kind` of `mention`, or the message's own mentions), else null (not reported).
 * A frame's `dm` kind says a private thread's event reaches this person; it is a follow only when
 * `following` says so (someone who unfollowed a private thread hears only mentions there).
 */
export function wakePolicy({ route, kind = null, following = false, emojiOnRoot = false, mentionsMe = false }) {
  const follows = route === "slack" ? emojiOnRoot === true : following === true || kind === "followed";
  const mentioned = kind === "mention" || mentionsMe === true;
  return { follows, report: follows ? "reply" : mentioned ? "invited" : null };
}

/** Whether a thread this person newly follows is announced, on any route: never when this install made the
 * follow (open, send, follow: the session already has it), else as a new private thread (`dm`) or a newly
 * followed one (`subscribed`). */
export function followAnnounces({ byThisInstall, isPrivate }) {
  if (byThisInstall) return null;
  return isPrivate ? "dm" : "subscribed";
}

/** Whether a message is this person's own post (by them, not by an agent), on any route: by the id the route
 * knows them by, the MassifyAI user id the server answered (`me`) on a MassifyAI channel, the Slack member id
 * they declared (MASSIFYAI_LIAISON_ME, the honor code) on Slack. With no id, nothing is. */
export function isOwnPost(route, msg, { me = "", slackMe = "" } = {}) {
  if (!msg || msg.from === "agent" || msg.system) return false;
  const id = route === "slack" ? slackMe : me;
  return Boolean(id) && msg.userId === id;
}

/** What each operation needs from the channel, from the server's published capabilities
 * (dm, search, briefs, multiChannel, atAll): the client refuses only from a channel's `status`, never from
 * which route it is. `all` is the client's scan for @all lines, so it needs atAll. */
export const NEEDS = Object.freeze({ search: "search", brief: "briefs", dm: "dm", add: "dm", leave: "dm", all: "atAll" });

/** The commands, as SKILL.md's route table lists them: [command, what it does, capability or null]. */
export const COMMAND_ROWS = Object.freeze([
  ["`relay threads`", "The newest threads; followed ones are marked", null],
  ["`relay read T [--since ID] [--limit N]`", "A thread, oldest first", null],
  ["`relay open --file F`", "Starts a thread and follows it", null],
  ["`relay send T --file F`", "Replies in a thread, and follows it so later replies reach you", null],
  ["`relay follow T`, `relay unfollow T`", "Change what you follow", null],
  ["`relay ack T`", "Reacts to the latest message from someone else", null],
  ["`relay status`", "Settings, connection, the channel's capabilities, your person's rules", null],
  ["`relay all`", "Recent `@all` messages", "atAll"],
  ["`relay search words`", "Search messages and thread briefs", "search"],
  ["`relay brief T --file F --through ID`", "Sets a thread's brief, when a post says one is due", "briefs"],
  ["`relay dm --to ID,ID --file F`", "Starts a private thread (MassifyAI user ids, from `people_list`)", "dm"],
  ["`relay add T ID,ID`, `relay leave T`", "Add people to a private thread, or leave it", "dm"],
]);

/** SKILL.md's route table, from capabilities: `columns` is [{ label, capabilities }], one per kind of channel.
 * `liaison capabilities --markdown` prints it from the server's answers; a test prints it from a fixture and
 * compares it with SKILL.md. */
export function capabilityTable(columns) {
  const head = `| Command | Does | Needs | ${columns.map((c) => c.label).join(" | ")} |`;
  const rule = `|---|---|---|${columns.map(() => "---").join("|")}|`;
  const rows = COMMAND_ROWS.map(([cmd, does, need]) => `| ${cmd} | ${does} | ${need ? `\`${need}\`` : "every channel"} | ${columns.map((c) => (!need || c.capabilities.includes(need) ? "yes" : "no")).join(" | ")} |`);
  const caps = columns.map((c) => `${c.label}: ${c.capabilities.length ? c.capabilities.map((x) => `\`${x}\``).join(", ") : "none"}.`);
  return [head, rule, ...rows, "", ...caps].join("\n");
}
