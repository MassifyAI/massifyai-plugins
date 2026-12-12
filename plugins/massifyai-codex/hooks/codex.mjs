#!/usr/bin/env node
// Keep provider selection across the shared engine's detached login/drain.
// Credentials and consent state are separate from Claude Code's installation.
import { join } from "node:path";
import { homedir } from "node:os";
const broker = process.argv.indexOf("--broker");
if (!process.env.MASSIFYAI_HOOKS_CONFIG && broker >= 0) {
  const host = new URL(process.argv[broker + 1]).host.replace(/[^a-zA-Z0-9.-]/g, "-");
  process.env.MASSIFYAI_HOOKS_CONFIG = join(homedir(), ".massifyai", "codex", host, "hooks.json");
}
process.argv.push("--codex-recording");
await import("./massifyai-hooks.mjs");
