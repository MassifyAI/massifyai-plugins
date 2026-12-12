import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

export function runnerOf(env = process.env) {
  if (env.MASSIFYAI_LIAISON_RUNNER) {
    if (!["codex", "claude-code"].includes(env.MASSIFYAI_LIAISON_RUNNER)) throw new Error("unknown Liaison runner");
    return env.MASSIFYAI_LIAISON_RUNNER;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (fs.existsSync(path.resolve(here, "..", "..", ".codex-plugin", "plugin.json"))) return "codex";
  if (fs.existsSync(path.resolve(here, "..", "..", ".claude-plugin", "plugin.json"))) return "claude-code";
  try {
    const runner = JSON.parse(fs.readFileSync(path.join(here, "source.json"), "utf8")).runner;
    if (["codex", "claude-code"].includes(runner)) return runner;
  } catch {}
  return env.CODEX_THREAD_ID ? "codex" : "claude-code";
}
export const stateFolder = (env = process.env) => runnerOf(env) === "codex" ? ".massifyai-liaison-codex" : ".massifyai-liaison";

/** Codex ids are opaque. Hash the complete id; never use it as a path or truncate it. */
export function sessionMailbox(id, runner = runnerOf()) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) throw new Error("no valid session id: pass the receiving session's id with --session ID");
  if (runner === "codex") return `codex-${createHash("sha256").update(id).digest("hex")}`;
  if (!/^[0-9a-f]{8}(?:$|-)/i.test(id)) throw new Error("not a Claude Code session id");
  return id.slice(0, 8).toLowerCase();
}
