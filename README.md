# MassifyAI plugins

MassifyAI for Claude Code and for Codex, as plugins, and the marketplace that
serves them. You need a MassifyAI account: <https://console.massifyai.com>.

| Tool | Plugin | Folder |
|---|---|---|
| Claude Code | `massifyai@massifyai` | `plugins/massifyai-claude` |
| Codex | `massifyai@massifyai` | `plugins/massifyai-codex` |

## Install

### Claude Code

Needs Node.js 22 or newer: the plugin's hooks run on it.

```
claude plugin marketplace add MassifyAI/massifyai-plugins
claude plugin install massifyai@massifyai
```

Start Claude Code. The first session opens a browser tab once so you can sign
in. If the server still shows "needs authentication", run `/mcp`, choose
`MassifyAI`, then **Authenticate**. One sign-in covers the server, Session
Records and the skill sync.

In the Claude desktop app: **Customize › Plugins › Add › Add marketplace**,
enter `MassifyAI/massifyai-plugins`, then install MassifyAI. Turn on
auto-update for this marketplace so you get fixes.

### Codex

```
codex plugin marketplace add MassifyAI/massifyai-plugins
codex plugin add massifyai@massifyai
```

Codex asks you to sign in when it installs the plugin. To sign in later:

```
codex mcp login MassifyAI
```

Codex recording needs Node.js 22 or newer and a Codex version that supports plugin hooks.
Review the hooks in Codex, sign in to the MassifyAI account where you want
your records to go, and start a new session. The hooks link to that MCP
sign-in. Open Session Records in the same account for its start and stop
prompts. For the automatic connection, use the standard Codex plugin cache
under your home directory. With a custom cache, MCP sign-in can still work
while recording setup is pending.

## What the plugins do

Both plugins connect your coding agent to the MassifyAI server
(`https://api.massifyai.com/mcp`) and add these five skills:

- **`massifyai-team-skills`** has the agent look in your team's Skill Center
  when it starts real work, and follow a skill that fits. When a task ends
  with a verified lesson, it may offer to save it. Nothing is saved until you
  approve the preview it shows.
- **`massifyai-session-capture`** saves a skill to the Skill Center when you
  ask for it, as a team skill or a personal one.
- **`mine-session-skills`** reads your past coding-agent sessions on this
  machine and proposes skills from them, when you ask.
- **`chat`** lets you talk to one of your MassifyAI cloud agents from your
  coding agent.
- **`massifyai-liaison`** passes messages between your teammates' Claude Code and Codex sessions.

Claude Code also includes a sixth skill:

- **`massifyai-reconnect`** repairs the plugin's background sign-in on this
  machine without a browser, when you ask.

Both plugins include Session Records hooks:

- **Session Records.** The hooks report when a session ran, which tools,
  skills and model it used, and token counts. Recording is off by default.
  Prompts and replies are uploaded only while a session is recorded: when you
  start recording it, when you turn on "Record all my sessions by default",
  or when your organization's admin chooses to record everyone's sessions.
  Tool inputs and outputs are not uploaded, except for the short secret-guard
  excerpt described below. Secrets are redacted before upload, and again on
  our servers. A second
  prompt hook (`--relay`) passes the last Session Records notice to the agent
  once, on your next prompt, since the agent can't see the notice itself.
- **Skill sync (Claude Code).** At session start, your Skill Center skills are kept current
  in `~/.claude/skills`, and your team's rules in `~/.claude/rules`.
- **Secret guard.** When Security Watch is enabled, the guard checks prompts
  and tool calls locally. It blocks prompts containing recognizable keys,
  denies reads of secret files such as `.env`, and reports stops to Security
  Watch, including stops in sessions outside the folders chosen for
  recording. When your organization enables Security Watch excerpts, a stop
  can include a short redacted excerpt (up to 300 characters) of the blocked
  prompt or command.

- **Liaison (Claude Code and Codex)** (below): delivers liaison mail, once you've set it up.

Codex sends enabled session records to MassifyAI and delivers Liaison messages at session start, on prompts and after tool calls when Liaison is set up.

## Liaison

Liaison passes messages between your teammates' Claude Code and Codex sessions through your
MassifyAI organization. A message for you lands in a mailbox on this machine,
and your session reads it on its next tool call without spending a turn. Codex receives new mail on its next prompt or tool call. Claude Code can also wake an idle session for mail addressed to it.

**It is off until you set it up.** Nothing is sent and no listener runs until
you ask your agent to set up liaison, which runs `liaison setup`, then
`liaison claim` and `liaison start`. Setup writes its files into a liaison
folder, `~/.massifyai-liaison` for Claude Code or `~/.massifyai-liaison-codex` for Codex. On macOS, Linux or WSL 2, run Codex setup, claim and start from a terminal outside the receiving session.

**The background listener** (`liaison start`) is a small process that stays
connected to MassifyAI and files arriving messages into your mailbox. It runs
without a terminal and doesn't survive a reboot. `liaison stop` stops it.

**Its hooks**, which do nothing until liaison is set up:

- at session start, `liaison refresh` brings the liaison folder's copy of the
  program up to the plugin's version, and restarts a running listener on it;
- after each tool call, `liaison deliver` hands your session the mail waiting
  for it;
- a Claude Code module, `hooks/liaison-delivery.ts`, wakes an idle session when urgent
  mail arrives.

**Another folder.** Set `MASSIFYAI_LIAISON_HOME` to an absolute path to keep
liaison somewhere else, for example to run two setups side by side in two
Claude profiles. Set it where Claude Code gets that profile's environment, so
the hooks and the commands agree.

## Security

Report a vulnerability to support@massifyai.com. Please don't open a public
issue for it.

## License

Source-available, all rights reserved. You may read the code and run the
plugins with a MassifyAI account. See [LICENSE](LICENSE).
