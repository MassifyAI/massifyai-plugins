---
name: massifyai-reconnect
description: Repair the MassifyAI plugin's background sign-in on this machine, with no browser. Use when something says "MassifyAI is signed out on this machine" or "say 'reconnect MassifyAI'", when the person says "reconnect MassifyAI", or when session recording, skill sync or the MassifyAI liaison report they are not signed in while the MassifyAI tools still work. Checks the MassifyAI tools with whoami, asks the person, then runs the plugin's reconnect.
---

# Reconnect MassifyAI

The MassifyAI plugin keeps a background sign-in on this machine, separate from
the sign-in your MassifyAI tools use in this session. Session recording, skill
sync and the MassifyAI liaison use the background one. It can stop working, for
example after a network outage, while the MassifyAI tools keep working. The
plugin's `reconnect` repairs it from the MassifyAI tools' own sign-in: no
browser, no password.

## Steps

1. **Check the MassifyAI tools.** Call the MassifyAI server's `whoami`.
   - It answers: go on to step 2.
   - It says the server needs a sign-in, or the MassifyAI tools are missing: tell
     the person "Run /mcp, choose MassifyAI, then Authenticate", wait until they
     say it's done, and call `whoami` again. Use the plugin's own MassifyAI
     server, not another MassifyAI connection: only the plugin's server ties
     this machine to the sign-in.
2. **Ask the person.** One line: "MassifyAI's background sign-in on this
   machine is gone. OK to reconnect it? It reuses your MassifyAI sign-in; no
   browser." Go on only on their yes. Ask once.
3. **Run reconnect.** The plugin's hook script is two folders up from this
   skill's folder (the base directory shown when this skill loads), in
   `hooks/massifyai-hooks.mjs`:

   ```sh
   node "<this skill's folder>/../../hooks/massifyai-hooks.mjs" reconnect
   ```

   It waits up to a minute and prints one line.
4. **Tell the person what it printed.**
   - "MassifyAI: reconnected on this machine." Done. If the MassifyAI liaison
     still says it is signed out a minute later, restart its background
     listener: `~/.massifyai-liaison/liaison stop`, then `start`.
   - "MassifyAI: not reconnected yet. …": do what it says (step 1's sign-in),
     then run reconnect again.

## Never

- Don't run the plugin's `login` command or the MassifyAI setup script: each is
  a second sign-in.
- Never read, print or copy anything under `~/.massifyai`: those files hold
  credentials, and nothing in them is needed.
