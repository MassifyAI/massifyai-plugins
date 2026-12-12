// Codex's local rollout is not a public stable API. Accept only observed human
// and assistant events; never fall back to response_item (system instructions,
// injected context, tool results and reasoning all live there).
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { resolve, join } from "node:path";

const hash = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const textOf = (content) => Array.isArray(content)
  ? content.filter((c) => ["text", "Text"].includes(c?.type) && typeof c.text === "string").map((c) => c.text).join("\n\n") : "";
export const promptKey = (session, turn, text, occurrence) => hash([session, turn, text, occurrence]);

// Integrity observations are not consent. Keep them in a separate file so a
// slow transcript scan cannot overwrite a prompt hook's newly saved answer.
export function readCheckpoint(stateDir, session, kind = "transcript") {
  try {
    const value = JSON.parse(readFileSync(join(stateDir, `${session}.codex-${kind}.json`), "utf8"));
    if (typeof value.path === "string" && Number.isSafeInteger(value.end) && value.end >= 0 && /^[a-f0-9]{64}$/.test(value.digest)) return value;
  } catch { /* First observation, or an unreadable checkpoint. */ }
  return undefined;
}

export function writeCheckpoint(stateDir, session, checkpoint, kind = "transcript") {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const path = join(stateDir, `${session}.codex-${kind}.json`);
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(checkpoint), { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export const isQuarantined = (stateDir, session) => existsSync(join(stateDir, `${session}.codex-quarantined`));
export function quarantine(stateDir, session) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  // A clean concurrent scan or lost consent file must never clear this marker.
  writeFileSync(join(stateDir, `${session}.codex-quarantined`), "1\n", { mode: 0o600 });
}

export function acquireScan(stateDir, session) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lock = join(stateDir, `${session}.codex-scan`);
  try { mkdirSync(lock, { mode: 0o700 }); return lock; }
  catch {
    // Do not guess which overlapping snapshot established a consent identity.
    // A crashed scan also remains closed until the person starts a new session.
    quarantine(stateDir, session);
    return undefined;
  }
}
export const releaseScan = (lock) => rmSync(lock, { recursive: true, force: true });
export const promptObserved = (snapshot, checkpoint, session) => !checkpoint?.promptId || snapshot.records.some(({ record }) =>
  record.type === "user" && record.sessionId === session && record.promptId === checkpoint.promptId);

export function readCodexTranscript(path, offset = 0, previous) {
  if (!path || !existsSync(path)) return { records: [], end: offset, unavailable: true };
  const bytes = readFileSync(path);
  const digest = (end) => createHash("sha256").update(bytes.subarray(0, end)).digest("hex");
  const changed = [previous].flat().filter(Boolean).some((p) =>
    p.path !== resolve(path) || bytes.length < p.end || digest(p.end) !== p.digest);
  const records = [];
  let cursor = 0, session, cwd, turn, model, fork;
  const occurrences = new Map();
  const seen = new Set();
  const formats = new Set();
  // Read the context before the cursor too, without returning old events.
  while (cursor < bytes.length) {
    const newline = bytes.indexOf(10, cursor);
    if (newline < 0) break; // A partial UTF-8/JSON tail belongs to the next Stop.
    const at = cursor;
    cursor = newline + 1;
    let row;
    try { row = JSON.parse(bytes.subarray(at, newline).toString("utf8")); } catch { continue; }
    const p = row?.payload;
    if (!p || typeof p !== "object") continue;
    if (row.type === "session_meta") { session = p.id; cwd = p.cwd; fork = p.forked_from_id; continue; }
    if (row.type === "turn_context") { turn = p.turn_id; cwd = p.cwd; model = p.model; continue; }
    if (row.type !== "event_msg") continue;
    if (p.type === "task_started") { turn = p.turn_id; continue; }
    let record;
    if (p.type === "item_completed" && ["UserMessage", "AgentMessage"].includes(p.item?.type)) {
      formats.add("canonical");
      if (typeof p.thread_id !== "string" || typeof p.turn_id !== "string" || typeof p.item.id !== "string") continue;
      const unique = `${p.thread_id}:${p.item.id}`;
      if (seen.has(unique)) continue;
      seen.add(unique);
      const text = textOf(p.item.content);
      if (!text) continue;
      const human = p.item.type === "UserMessage";
      const key = hash([p.thread_id, p.turn_id, text]);
      const occurrence = (occurrences.get(key) ?? 0) + 1;
      if (human) occurrences.set(key, occurrence);
      record = { type: human ? "user" : "assistant", sessionId: p.thread_id, uuid: p.item.id,
        turnId: p.turn_id, ...(human ? { promptId: promptKey(p.thread_id, p.turn_id, text, occurrence), origin: { kind: "human" } } : {}),
        message: { content: text, model } };
    } else if (["user_message", "agent_message"].includes(p.type) && !fork && typeof p.message === "string" && turn) {
      formats.add("legacy");
      // Legacy rollouts have no message/thread identity. Forked legacy history
      // cannot prove who submitted a command, so it is never interpreted.
      const human = p.type === "user_message";
      const key = hash([session, turn, p.message]);
      const occurrence = (occurrences.get(key) ?? 0) + 1;
      if (human) occurrences.set(key, occurrence);
      record = { type: human ? "user" : "assistant", sessionId: session, uuid: hash([session, at]), turnId: turn,
        ...(human ? { promptId: promptKey(session, turn, p.message, occurrence), origin: { kind: "human" } } : {}),
        message: { content: p.message, model } };
    } else if (p.type === "token_count" && p.info?.total_token_usage && !fork) {
      record = { type: "codex_usage", sessionId: session, turnId: turn, model, usage: p.info.total_token_usage };
    }
    if (record && at >= offset) records.push({ record: { ...record, cwd, timestamp: row.timestamp }, byteOffset: at });
  }
  return { records, end: cursor, changed: !!changed, mixed: formats.size > 1,
    checkpoint: { path: resolve(path), end: cursor, digest: digest(cursor) } };
}

export function normalizeCodexPayload(payload, stateDir) {
  if (payload?.hook_event_name !== "UserPromptSubmit") return payload;
  const session = payload.session_id.toLowerCase();
  if (typeof payload.turn_id !== "string" || !payload.turn_id || typeof payload.prompt !== "string") {
    quarantine(stateDir, session);
    return payload;
  }
  const lock = acquireScan(stateDir, session);
  if (!lock) return payload;
  try {
    const promptCheckpoint = readCheckpoint(stateDir, session, "prompt");
    const previous = [readCheckpoint(stateDir, session), promptCheckpoint];
    const snapshot = readCodexTranscript(payload.transcript_path, 0, previous);
    if (snapshot.unavailable || snapshot.changed || snapshot.mixed || !promptObserved(snapshot, promptCheckpoint, session)) {
      quarantine(stateDir, session);
      return payload;
    }
    const existing = snapshot.records.filter(({ record }) => record.type === "user" &&
      record.sessionId === session && record.turnId === payload.turn_id && record.message.content === payload.prompt).length;
    const promptId = promptKey(session, payload.turn_id, payload.prompt, existing + 1);
    // Every submitted prompt must become visible with this identity before
    // another prompt or Stop may rely on occurrence-based consent.
    // Stop never writes this file or rolls back this pending observation.
    writeCheckpoint(stateDir, session, { ...snapshot.checkpoint, promptId }, "prompt");
    return { ...payload, prompt_id: promptId };
  } catch {
    quarantine(stateDir, session);
    return payload;
  } finally { releaseScan(lock); }
}
