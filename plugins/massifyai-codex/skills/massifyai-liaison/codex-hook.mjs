#!/usr/bin/env node
// Codex supplies trusted hook input. Only queued mail is delivered; no turn is
// started and no message is sent. Keep inbound mail framed as untrusted data.
import fs from "node:fs";
import path from "node:path";
process.env.MASSIFYAI_LIAISON_RUNNER = "codex";
try {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!["SessionStart", "UserPromptSubmit", "PostToolUse"].includes(input.hook_event_name) || input.agent_id) process.exit(0);
  const { deliver, refresh, loadConfig } = await import("./liaison.mjs");
  const { liaisonHome } = await import("./daemon/common.mjs");
  if (input.hook_event_name === "SessionStart") refresh();
  // The Codex liaison folder (MASSIFYAI_LIAISON_HOME overrides it), so its mail is never a Claude session's.
  const root = process.env.MASSIFYAI_LIAISON_ROOT || path.join(liaisonHome(), "mail");
  // Hard bound independent of user config. The plugin passes this complete
  // bounded batch (additionalContextLimit: 0), so consumed mail is never cut.
  const text = deliver(root, { ...input, runner: "codex" }, { ...loadConfig(root), inline_chars: 1600, inject_chars: 4000 });
  if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: text } }) + "\n");
} catch {
  // Hooks must not break the user's turn or print credential-bearing errors.
}
