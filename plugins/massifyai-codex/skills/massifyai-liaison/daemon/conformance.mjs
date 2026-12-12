// liaison conformance: does this channel, on this server, answer the liaison contract the client relies on?
//
// One run, in a thread of its own: the required operations (status, capabilities, me, open, a reply, paged reads,
// threads, a mention reaching the listener's socket, follow and unfollow), a thread that does not exist, then each
// optional operation (search, brief, dm, add, leave). An optional operation the channel's capabilities do not list
// must be refused as capability_missing naming that capability: that is "declared unsupported", not a failure.
// Anything else is a failure. `--read-only` runs everything that writes nothing on an existing thread.
//
// Pure logic over an `io` the caller provides, so the command (daemon/client.mjs `conformance`) and the CI suite
// (test/liaison-conformance.test.ts, against the fake server) run exactly this code:
//   io.call(op, args) -> { status, body }   one POST /liaison/<op>; never throws on an HTTP status
//   io.listen()       -> { ready, next(match, ms), close() }   the listener's socket; `next` resolves the first
//                                                             liaison frame's data that `match` accepts, or null
// Ids are opaque: compared for equality and passed back unchanged, never parsed.

import { NEEDS } from "./common.mjs";

/** The capabilities the server publishes (the data broker's LIAISON_CAPABILITIES). */
export const KNOWN_CAPABILITIES = Object.freeze(["dm", "search", "briefs", "multiChannel", "atAll"]);
export const REQUIRED = Object.freeze(["status", "capabilities", "me", "open", "send", "read", "threads", "mention", "follow", "unfollow"]);
export const OPTIONAL = Object.freeze(["search", "brief", "dm", "add", "leave"]);
/** Which capability each optional operation needs. `dm` is an `open` with recipients. */
export const OPTIONAL_NEEDS = Object.freeze({ search: NEEDS.search, brief: NEEDS.brief, dm: NEEDS.dm, add: NEEDS.add, leave: NEEDS.leave });
/** An id no server issued, for the missing-thread check: a constant, never built from or compared with another id.
 * Both backends accept its shape (the server's id check answers first otherwise, as invalid_id). */
export const MISSING_THREAD = "1000000000.000001";
export const S6B_GAP =
  "known S6b gap: this server answers a missing Slack thread with 422 slack_refused, not 409 not_a_thread_root (data broker S6b, not yet deployed here); not a client failure";
const MENTION_WAIT_MS = 20000;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const describeAnswer = (a) => `${a.status}${a.body?.error ? ` ${a.body.error}` : ""}${a.body?.capability ? ` (capability ${a.body.capability})` : ""}${a.body?.detail ? `: ${String(a.body.detail).slice(0, 200)}` : ""}`;
const replies = (body) => (Array.isArray(body?.messages) ? body.messages.slice(1) : []);
const ids = (messages) => messages.map((m) => m?.ts);

/** A 426 stops the run: every later call would be refused the same way. */
export class UpgradeRequired extends Error {}

// ── Verdicts ──────────────────────────────────────────────────────────────────

/** A required operation passes only on a 200 whose body `check` accepts. A capability_missing refusal is a failure
 * here: a required operation can't be declared unsupported. */
export function judgeRequired(answer, check = () => null) {
  if (answer.status === 200) {
    const problem = check(answer.body);
    return problem ? { verdict: "fail", detail: problem } : { verdict: "pass" };
  }
  if (answer.body?.error === "capability_missing")
    return { verdict: "fail", detail: `refused as capability_missing (${answer.body.capability ?? "?"}): a required operation can't be declared unsupported` };
  return { verdict: "fail", detail: `answered ${describeAnswer(answer)}` };
}

/** An optional operation: done when the channel lists its capability, refused as capability_missing naming that
 * capability when it does not ("declared unsupported"). Anything else either way is a failure. */
export function judgeOptional(capability, capabilities, answer, check = () => null) {
  const listed = capabilities.includes(capability);
  const missing = answer.status === 409 && answer.body?.error === "capability_missing";
  if (listed) {
    if (missing) return { verdict: "fail", detail: `the channel lists ${capability}, but the server refused it as capability_missing` };
    return judgeRequired(answer, check);
  }
  if (missing && answer.body?.capability === capability) return { verdict: "unsupported", detail: `declared unsupported: the channel lacks ${capability}, and the server refused it as capability_missing` };
  if (missing) return { verdict: "fail", detail: `refused as capability_missing, but naming ${answer.body?.capability ?? "nothing"} instead of ${capability}` };
  if (answer.status === 200) return { verdict: "fail", detail: `the channel does not list ${capability}, yet the server did it` };
  return { verdict: "fail", detail: `the channel does not list ${capability}: expected 409 capability_missing, got ${describeAnswer(answer)}` };
}

/** A thread that does not exist: 409 not_a_thread_root on every route. Slack's 422 slack_refused is the server's
 * known S6b gap, reported as such and never counted as the client's failure. */
export function judgeMissingThread(route, answer) {
  if (answer.status === 409 && answer.body?.error === "not_a_thread_root") return { verdict: "pass", detail: "refused 409 not_a_thread_root" };
  // Only Slack's thread_not_found ("no such thread in this channel"): slack_refused also covers a lost scope or token.
  if (route === "slack" && answer.status === 422 && answer.body?.error === "slack_refused" && /no such thread/i.test(String(answer.body?.detail ?? ""))) return { verdict: "gap", detail: S6B_GAP };
  return { verdict: "fail", detail: `expected 409 not_a_thread_root, got ${describeAnswer(answer)}` };
}

/** Paging by the server's since and limit. `limit` counts the thread's root, which leads every page (the server's
 * own conformance suite: read(since: thread, limit: 2) is the root and one reply). `first` is read(since: thread,
 * limit: 3), `second` read(since: the first reply of `first`, limit: 2): it must be exactly the reply after the one
 * named. With `sent` (the ids this run posted, oldest first), the first page must be the first two of them and say
 * there is more, and `rest` (read since the second, limit 6) must be the rest with no more after it. */
export function pagingProblem(thread, { first, second, rest = null }, sent = null) {
  for (const [name, page] of [["the first page", first], ["the second page", second], ["the last page", rest]]) {
    if (!page) continue;
    if (!Array.isArray(page.messages) || page.messages[0]?.ts !== thread) return `${name} does not start with the thread's root`;
  }
  const one = ids(replies(first));
  if (one.length !== 2) return `read --since ${thread} --limit 3 gave ${one.length} replies after the root, not 2`;
  const two = ids(replies(second));
  if (two.length !== 1 || two[0] !== one[1]) return `read --since ${one[0]} --limit 2 gave [${two.join(", ")}] after the root, not the next reply [${one[1]}]`;
  if (sent) {
    if (one[0] !== sent[0] || one[1] !== sent[1]) return `the first page is [${one.join(", ")}], not the first two replies posted [${sent.slice(0, 2).join(", ")}]`;
    if (first.more !== true) return "the first page did not say there is more";
    const three = ids(replies(rest));
    const want = sent.slice(2);
    if (three.length !== want.length || three.some((id, i) => id !== want[i])) return `read --since ${sent[1]} --limit 6 gave [${three.join(", ")}], not [${want.join(", ")}]`;
    if (rest.more === true) return "the last page says there is more, with nothing left";
  }
  return null;
}

/** Exit 0 only when nothing failed: every required operation that ran passed, and every optional one was done or
 * declared unsupported. A known server gap is reported and does not fail the run. */
export const exitCode = (results) => (results.length && !results.some((r) => r.verdict === "fail") ? 0 : 1);

const LABEL = { pass: "PASS", fail: "FAIL", unsupported: "UNSUPPORTED", skipped: "SKIPPED", gap: "GAP" };

export function formatResults(results, { route, channel, thread, readOnly }) {
  const lines = results.map((r) => `${LABEL[r.verdict].padEnd(11)} ${r.op.padEnd(14)} ${r.required ? "required" : r.op === "missing-thread" ? "check   " : "optional"}  ${r.detail ?? ""}`.trimEnd());
  const n = (v) => results.filter((r) => r.verdict === v).length;
  const requiredFailed = results.filter((r) => r.required && r.verdict === "fail").length;
  const requiredSkipped = results.filter((r) => r.required && r.verdict === "skipped").length;
  lines.push(
    `conformance ${route} #${channel}${thread ? ` thread ${thread}` : ""}${readOnly ? " (read-only)" : ""}: ${n("pass")} passed, ${n("fail")} failed (${requiredFailed} required), ${n("unsupported")} declared unsupported, ${n("skipped")} skipped${requiredSkipped ? ` (${requiredSkipped} required, not run read-only)` : ""}, ${n("gap")} known server gap${n("gap") === 1 ? "" : "s"}`,
  );
  lines.push(exitCode(results) === 0 ? "result: conforms" : "result: does not conform");
  return lines.join("\n");
}

// ── The run ───────────────────────────────────────────────────────────────────

const header = (agent, about) => `[liaison] update · ${agent} → ${agent} · re: ${about} · blocking: no`;

/**
 * Run the suite. `opts`: { route: "massifyai"|"slack", channel, agent, emoji, slackMe, readOnly, thread, title }.
 * Returns { results, thread }: one row per operation, in order, each { op, required, verdict, detail }.
 */
export async function runConformance(io, opts) {
  const { route, channel, agent, emoji, readOnly = false, title = "liaison conformance" } = opts;
  const slackMe = route === "slack" ? opts.slackMe || "" : "";
  const results = [];
  const row = (op, required, judged) => (results.push({ op, required, ...judged }), judged.verdict);
  const skip = (op, required, why) => row(op, required, { verdict: "skipped", detail: why });
  const arg = (extra = {}) => ({ channel, ...extra });
  const call = async (op, args) => {
    const a = await io.call(op, args);
    if (a.status === 426 || a.body?.error === "client_upgrade_required") throw new UpgradeRequired(String(a.body?.detail || "the server requires a newer liaison client"));
    return { status: a.status, body: isObject(a.body) ? a.body : {} };
  };
  // Slack has no login: the client passes the person's member id as `me` where it matters.
  const withMe = (extra) => arg(slackMe ? { ...extra, me: slackMe } : extra);
  let thread = readOnly ? opts.thread : null;
  let socket = null;
  let followedByRun = false; // an open follows the thread for the person: unfollowed before the run ends

  try {
    // status and capabilities
    const status = await call("status", arg());
    let capabilities = [];
    row("status", true, judgeRequired(status, (b) => (isObject(b.channel) ? null : "the answer names no channel")));
    const caps = status.body.channel?.capabilities;
    row("capabilities", true, status.status !== 200 ? { verdict: "fail", detail: "status failed, so no capabilities" } : judgeRequired(status, () => {
      if (!Array.isArray(caps) || caps.some((c) => typeof c !== "string")) return "channel.capabilities is not a list of names";
      const unknown = caps.filter((c) => !KNOWN_CAPABILITIES.includes(c));
      return unknown.length ? `unknown capabilities: ${unknown.join(", ")}` : null;
    }));
    // The list decides what is refused and what is done, so it is used whenever the server gave one, even with a name
    // this client doesn't know (that row still fails). capsKnown false: read-only does no optional write at all.
    const capsKnown = status.status === 200 && Array.isArray(caps);
    if (capsKnown) capabilities = caps.filter((c) => typeof c === "string");
    if (results.at(-1).verdict === "pass") results.at(-1).detail = capabilities.join(", ") || "none";
    if (results[0].verdict === "pass") results[0].detail = `#${status.body.channel.name ?? channel} (${status.body.channel.id ?? "?"})`;

    // me: MassifyAI's status names the login; on Slack the person declares a member id in slack.env
    const me = route === "slack" ? slackMe : typeof status.body.me === "string" ? status.body.me : "";
    if (route === "slack") row("me", true, me ? { verdict: "pass", detail: `${me} (MASSIFYAI_LIAISON_ME in slack.env; Slack has no login to check it against)` } : { verdict: "fail", detail: "no Slack member id: set MASSIFYAI_LIAISON_ME in slack.env" });
    else row("me", true, me ? { verdict: "pass", detail: me } : { verdict: "fail", detail: status.status === 200 ? "status names no `me`" : "status failed" });

    // the listener's socket, open before anything is written so the mention can't be missed
    let socketError = null;
    if (!readOnly) {
      socket = io.listen();
      try {
        await socket.ready;
      } catch (e) {
        socketError = e?.message || String(e);
      }
    }

    // open, then three replies
    const sent = [];
    if (readOnly) {
      skip("open", true, "--read-only");
      skip("send", true, "--read-only");
    } else {
      const opened = await call("open", arg({ text: `${header(agent, title)}\n${title}: a thread for \`liaison conformance\`. Replies here are the check's own.`, agent, emoji }));
      row("open", true, judgeRequired(opened, (b) => (typeof b.thread !== "string" || !b.thread ? "the answer names no thread" : b.followed === false ? "opened, but not followed" : null)));
      if (opened.status === 200 && typeof opened.body.thread === "string") {
        thread = opened.body.thread;
        followedByRun = true;
        results.at(-1).detail = `thread ${thread}`;
      }
      if (!thread) skip("send", true, "no thread was opened");
      else {
        let problem = null;
        for (const n of [1, 2, 3]) {
          const r = await call("send", arg({ thread, text: `${header(agent, title)}\nreply ${n} of 3`, agent }));
          const j = judgeRequired(r, (b) => (typeof b.ts !== "string" || !b.ts ? "the answer names no message id" : b.thread !== undefined && b.thread !== thread ? `the answer names thread ${b.thread}` : null));
          if (j.verdict !== "pass") {
            problem = `reply ${n}: ${j.detail}`;
            break;
          }
          sent.push(r.body.ts);
        }
        row("send", true, problem ? { verdict: "fail", detail: problem } : { verdict: "pass", detail: `3 replies: ${sent.join(", ")}` });
      }
    }

    // read, paged by since and limit
    if (!thread) skip("read", true, "no thread");
    else if (!readOnly && sent.length < 3) skip("read", true, "the replies were not posted");
    else {
      const first = await call("read", withMe({ thread, since: thread, limit: 3 }));
      if (first.status !== 200) row("read", true, judgeRequired(first));
      else if (readOnly && replies(first.body).length < 2) skip("read", true, `thread ${thread} has fewer than two replies, so paging can't be checked`);
      else {
        const second = await call("read", withMe({ thread, since: replies(first.body)[0].ts, limit: 2 }));
        const rest = readOnly ? null : await call("read", withMe({ thread, since: sent[1], limit: 6 }));
        const bad = [second, rest].find((a) => a && a.status !== 200);
        if (bad) row("read", true, judgeRequired(bad));
        else {
          const problem = pagingProblem(thread, { first: first.body, second: second.body, rest: rest?.body ?? null }, readOnly ? null : sent);
          row("read", true, problem ? { verdict: "fail", detail: problem } : { verdict: "pass", detail: `pages with since and limit (${readOnly ? "2 pages" : "3 pages"}), root first on each` });
        }
      }
    }

    // threads
    const listed = await call("threads", arg({ limit: 50 }));
    row("threads", true, judgeRequired(listed, (b) => {
      if (!Array.isArray(b.threads) || b.threads.some((t) => !isObject(t) || typeof t.ts !== "string")) return "the answer is not a list of threads with ids";
      if (!readOnly && thread && !b.threads.some((t) => t.ts === thread)) return `thread ${thread} is not in the newest 50`;
      return null;
    }));
    if (results.at(-1).verdict === "pass") results.at(-1).detail = `${listed.body.threads.length} threads${!readOnly && thread ? `, ${thread} among them` : ""}`;

    // a mention reaches the listener's socket, as a frame with kind and actor and no text
    if (readOnly) skip("mention", true, "--read-only");
    else if (!thread) skip("mention", true, "no thread");
    else if (!me) row("mention", true, { verdict: "fail", detail: "no id of yours to mention (see me)" });
    else if (socketError) row("mention", true, { verdict: "fail", detail: socketError });
    else {
      const r = await call("send", arg({ thread, text: `${header(agent, title)}\n<@${me}> mention check: this reply names you`, agent }));
      if (r.status !== 200 || typeof r.body.ts !== "string") row("mention", true, judgeRequired(r, () => "the answer names no message id"));
      else {
        const frame = await socket.next((d) => d?.ts === r.body.ts, MENTION_WAIT_MS);
        if (!frame) row("mention", true, { verdict: "fail", detail: `no event for ${r.body.ts} reached the listener's socket within ${MENTION_WAIT_MS / 1000} s` });
        else if (frame.kind !== "mention") row("mention", true, { verdict: "fail", detail: `the event for ${r.body.ts} came as kind ${frame.kind ?? "none"}, not mention` });
        else if (!("actor" in frame)) row("mention", true, { verdict: "fail", detail: "the mention event names no actor" });
        else if ("text" in frame) row("mention", true, { verdict: "fail", detail: "the mention event carries the message's text" });
        else row("mention", true, { verdict: "pass", detail: `kind mention, actor ${frame.actor ?? "null"}, thread ${frame.threadTs ?? "?"}` });
      }
    }

    // follow, then unfollow: the thread is left unfollowed, so later replies wake nobody
    if (readOnly) {
      skip("follow", true, "--read-only");
      skip("unfollow", true, "--read-only");
    } else if (!thread) {
      skip("follow", true, "no thread");
      skip("unfollow", true, "no thread");
    } else {
      row("follow", true, judgeRequired(await call("follow", withMe({ thread, emoji }))));
      const unfollowed = await call("unfollow", withMe({ thread, emoji }));
      if (unfollowed.status === 200) followedByRun = false;
      row("unfollow", true, judgeRequired(unfollowed));
    }

    // a thread that does not exist
    row("missing-thread", false, judgeMissingThread(route, await call("read", withMe({ thread: MISSING_THREAD, limit: 1 }))));

    // the optional operations
    const on = thread ?? MISSING_THREAD;
    const optional = async (op, run, check) => {
      const capability = OPTIONAL_NEEDS[op];
      const listedCap = capabilities.includes(capability);
      if (readOnly && op !== "search" && !capsKnown) return skip(op, false, "--read-only, and the channel's capabilities are unknown, so it could write");
      if (readOnly && listedCap && op !== "search") return skip(op, false, `--read-only (the channel lists ${capability}, and doing it writes)`);
      return row(op, false, judgeOptional(capability, capabilities, await run(), check));
    };
    await optional("search", () => call("search", arg({ query: title, limit: 20 })), (b) => (!readOnly && thread && !JSON.stringify(b).includes(thread) ? `the results do not include thread ${thread}` : null));
    await optional("brief", () => call("brief", arg({ thread: on, text: `${title}: the conformance check's brief`, throughTs: sent.at(-1) ?? on, agent })));
    let privateThread = null;
    if (readOnly && !capabilities.includes(OPTIONAL_NEEDS.dm)) skip("dm", false, "--read-only (a dm is an open: its refusal is checked through add and leave, which never post)");
    else
      await optional("dm", async () => {
        const a = await call("open", arg({ text: `${header(agent, title)}\n${title}: a private thread with only you in it`, agent, emoji, recipients: [me] }));
        if (a.status === 200 && typeof a.body.thread === "string") privateThread = a.body.thread;
        return a;
      }, (b) => (b.private !== true ? "the server opened it but did not say it is private" : null));
    const inPrivate = privateThread ?? on;
    if (capabilities.includes(OPTIONAL_NEEDS.dm) && !privateThread && !readOnly) {
      skip("add", false, "no private thread to add to (dm failed)");
      skip("leave", false, "no private thread to leave (dm failed)");
    } else {
      // The only person this check may add is you, who are already in the thread you opened: the server's
      // already_in_thread refusal comes after its dm check and its thread check, so it shows add is done.
      await optional("add", async () => {
        const a = await call("add", arg({ thread: inPrivate, users: [me || "nobody"] }));
        return privateThread && a.status === 409 && a.body?.error === "already_in_thread" ? { status: 200, body: { ...a.body, alreadyIn: true } } : a;
      });
      await optional("leave", () => call("leave", arg({ thread: inPrivate })));
    }
  } catch (e) {
    if (e instanceof UpgradeRequired) results.push({ op: "upgrade", required: true, verdict: "fail", detail: `the server requires a newer liaison client: ${e.message}` });
    else results.push({ op: "stopped", required: true, verdict: "fail", detail: `the run stopped: ${e?.message || e}` });
  } finally {
    socket?.close();
    if (followedByRun) {
      try {
        await io.call("unfollow", withMe({ thread, emoji }));
      } catch {}
    }
  }
  return { results, thread };
}
