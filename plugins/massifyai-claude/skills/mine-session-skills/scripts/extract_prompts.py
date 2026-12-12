#!/usr/bin/env python3
"""Pull ONLY the prompts a person typed out of their local coding-agent history
(Claude Code, Codex, Cursor, GitHub Copilot Chat, OpenCode, OpenHands, Pi,
OpenClaw, Gemini CLI, Qwen Code, Cline, Roo Code, Kilo Code, Aider, Goose), for
mining reusable skills, rules and agent profiles. Readers for tools other than
Claude Code and Codex live in sources.py; `--sources` shows what was found.

Left out on purpose: model replies, reasoning/chain-of-thought, tool calls and
their output, injected context (system reminders, AGENTS.md, environment and
plugin blocks), compaction summaries, and subagent/guardian threads (which
repeat their parent's messages). Nothing is sent anywhere; this reads files and
prints.

    python3 extract_prompts.py                     # this repo, last 14 days
    python3 extract_prompts.py --days 30 --all     # every project
    python3 extract_prompts.py --repeats           # only the repeated prompts
    python3 extract_prompts.py --all --ids p12,p40,p311   # how spread out these are
    python3 extract_prompts.py --all --episodes           # problems solved, results polished
    python3 extract_prompts.py --all --episode p691-p704  # one of them, with the agent's final answer
    python3 extract_prompts.py --all --sources            # which agents' history was found

Output: a header with counts, then one line per prompt with a stable id,
    p12 [2026-09-29 claude billing-service s:3f9a01c2] (C) no, use pnpm, not npm
(C) marks a correction or pushback, (R) a standing rule. Cite the ids as
evidence; --ids turns a list of them into real counts (prompts, sessions,
days, projects, tools), so a candidate's numbers can be checked, not guessed.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sources  # noqa: E402  (readers for the other coding agents)

HOME = os.path.expanduser("~")

# Wrappers that carry injected context, not something the person typed.
INJECTED_PREFIXES = (
    "<environment_context", "<recommended_plugins", "<codex_internal_context", "<model_switch",
    "<user_instructions", "<turn_aborted", "<task-notification", "<local-command-caveat",
    "<local-command-stdout", "<bash-stdout", "<bash-input", "<bash-stderr", "<system-reminder",
    "# AGENTS.md instructions", "The following is the Codex agent history",
    "This session is being continued from a previous conversation",
    "Another Claude session sent a message", "[Request interrupted by user",
    "The app was quit while you were working",
)
# Commands that operate the tool rather than ask it for work.
BUILTIN_COMMANDS = {"/mcp", "/model", "/fast", "/exit", "/compact", "/clear", "/resume", "/config", "/login",
                    "/logout", "/help", "/cost", "/status", "/permissions", "/doctor", "/hooks", "/agents",
                    "/memory", "/effort", "/theme", "/vim", "/terminal-setup", "/usage", "/rewind", "/export"}
BLOCK_TAGS = ("system-reminder", "pasted_content", "local-command-stdout", "command-message", "command-name")
# A short reply that carries no instruction ("ok", "yes plz", "great").
ACK = re.compile(r"^(ok(ay)?|yes|yep|sure|great|good|thanks?|thx|go( ahead)?|continue|proceed|lgtm|nice|cool|y|n|no)\b[\s,.!]*"
                 r"(plz|please|pls|go ahead|thanks?)?[\s.!]*$", re.I)
# Pushback on what the agent did: the most valuable signal, since each one is a
# lesson the agent had to be taught.
CORRECTION = re.compile(r"^(no|nope|wait|really|hmm+|actually|why|hey|still|again|worse|not what)\b|\?\?|!!|"
                        r"\b(too (long|short|complicated|dense|verbose|technical)|longer than (before|the original)|"
                        r"hard to (understand|read)|confusing|doesn'?t make sense|out-of-context|abrupt|i mean|"
                        r"you always|as i said|i said|not (what|how) i|that'?s wrong|incorrect|isn'?t (right|correct)|"
                        r"don'?t|do not|stop|shouldn'?t|instead of|rather than|speak human|be concise|less text)\b", re.I)
# A problem being fought, and the person's positive reaction when it is solved.
# A broken thing, not a stalled agent: "are we getting stuck?" is a progress
# question (see the progress lesson), not a bug.
# Production incidents sound like status codes and resource trouble, not only
# "error": "Got 502s", "Cloud SQL seems saturated", "CPU spiked since 7AM".
PROBLEM = re.compile(r"\b(errors?|fail(s|ed|ing|ure)?|broken|bug|crash(es|ed|loop)?|exception|deadlock|panic|"
                     r"hang(s|ing)?|50[0-4]|5xx|40[134]|not work(ing)?|doesn'?t work|isn'?t working|can'?t|cannot|"
                     r"won'?t|unable|root cause|debug(ging)?|outage|incident|is down|went down|timed? ?out|timeouts?|"
                     r"regression|saturat(ed|ion)|spik(e|ed|ing)|slow(ness|er)?|latency|oom|out of memory|leak(s|ing)?|"
                     r"unhealthy|degraded|unresponsive|not responding|stuck in|restart(s|ing)|pending|rejected)\b|"
                     r"what the heck|got this|still (getting|seeing|broken|failing|not)", re.I)
WIN = re.compile(r"\b((it|that|this) (works|worked)|works now|working now|(it'?s )?fixed( now)?|solved|resolved|"
                 r"that did it|perfect|awesome|excellent|great|nice|much better|(looks?|sounds?|reads?) (good|great|better)|"
                 r"love (it|this)|landed|(it'?s|we'?re) (up|back)|finally|yes+!|yess+|yay|hell yeah|well done|good job|"
                 r"thanks|thank you)\b|🎉|👍", re.I)
# Adopting a result is praise too: "let's go with this one", "add it to CLAUDE.md".
ADOPT = re.compile(r"\b((generate|create|write|make|save) (a |an )?(skill|runbook|postmortem|post-mortem|playbook)|"
                   r"let'?s go with|go with (this|that|it|option)|this (version|one) (looks|is|works|reads)|"
                   r"(add|put|apply) (it|this|these|them) (to|in)|provide (me )?(with )?the (full |entire )?"
                   r"(latex|source|code)|ship it|lgtm|approved)\b", re.I)
# Signs the person was under pressure while fixing it: these are the fixes they
# remember, and the skills that make the best first impression.
PRESSURE = re.compile(r"what the heck|wtf|!!|\?\?|\b(5\d\d|asap|urgent|now|still|again|down|outage|broken|blocking|"
                      r"prod(uction)?|beta|customers?|users? (can'?t|are)|deadline|demo)\b", re.I)
# Working the problem, not moving on from it: "check the controller code",
# "run k get pods", "identify the root cause" are the fight itself.
ACTION = re.compile(r"\b(check|look (at|into)|investigate|run|logs?|kubectl|k get|pods?|root cause|curl|trace|"
                    r"reproduce|find out|identify|analy[sz]e|diagnos|code|commit|deploy(ment)?|config|gcloud|"
                    r"cluster|db|database|query|cpu|memory|metrics|dashboard|instance|cloud ?sql|server|api)\b", re.I)
SAVE_SKILL = re.compile(r"\b(generate|create|write|make|save) (a |an )?(skill|runbook|postmortem|post-mortem|playbook)", re.I)
# Pushing a hard number: "beat the SOTA", "reduce the latency", "still 1212 ms",
# "10x faster". Not broken, but fought and remembered like a bug.
GOAL = re.compile(r"\b(sota|state[- ]of[- ]the[- ]art|beat(s|ing)?|record|new best|baseline|benchmark|leaderboard|"
                  r"score|speed ?up|\d+(\.\d+)?x faster|faster|reduce|minimi[sz]e|maximi[sz]e|optimi[sz](e|ation)|"
                  r"improve (the )?(count|score|speed|accuracy|throughput)|(<=|>=|below|under|beyond) ?\d+)\b|[<>]=? ?\d+", re.I)
EPISODE_GAP_MIN = 90  # a longer pause starts a new piece of work


def framing(text: str) -> str:
    """The person's own words at the start of a prompt, before any pasted block:
    a paper about "phase errors" is not a bug report."""
    return re.split(r"```|\\(sub)*section|\\begin|\$", text, maxsplit=1)[0][:160]


def is_problem(text: str) -> bool:
    return bool(PROBLEM.search(framing(text)))


def is_goal(text: str) -> bool:
    return bool(GOAL.search(framing(text)))


def is_win(text: str) -> bool:
    # A reaction to what the agent just did: near the start, not a question,
    # not a new problem.
    if SAVE_SKILL.search(text[:80]):
        return True  # "generate a skill for this" is the strongest praise there is
    head = text[:60]
    return bool(WIN.search(head) or ADOPT.search(head)) and not text.rstrip().endswith("?") and not PROBLEM.search(head)


RULE_HINT = re.compile(r"\b(always|never|don'?t|do not|stop|instead|make sure|remember|avoid|prefer|should(n'?t)?|must|"
                       r"from now on|every time|each time|by default|use \S+ (not|instead))\b", re.I)


def clean(text: str) -> str:
    # A reply that quotes an earlier answer ("> …" lines, often after a
    # "<!-- reply -->" marker): the quoted lines are the model's words, so only
    # the person's own lines stay.
    text = "\n".join(l for l in text.replace("<!-- reply -->", "").splitlines() if not l.lstrip().startswith(">"))
    # Keep a slash command's arguments: they are the person's intent.
    m = re.search(r"<command-name>(.*?)</command-name>", text, re.S)
    args = re.search(r"<command-args>(.*?)</command-args>", text, re.S)
    if m:
        text = f"{m.group(1).strip()} {args.group(1).strip() if args else ''}".strip()
    # A pasted document counts as its size, not its words.
    text = re.sub(r"<pasted_content[^>]*>(.*?)</pasted_content[^>]*>",
                  lambda p: f"[pasted {len(p.group(1))} chars]", text, flags=re.S)
    for tag in BLOCK_TAGS:
        text = re.sub(rf"<{tag}[^>]*>.*?</{tag}>", " ", text, flags=re.S)
    # Codex wraps a request that mentions files, or that annotates an earlier
    # reply. Keep the request, and any comment the person attached to an
    # annotation; the annotated text itself is the model's words, so it goes.
    req = re.search(r"##\s*My request(?: for Codex)?:\s*(.*)", text, re.S)
    if req:
        comments = re.findall(r'"comment"\s*:\s*"((?:[^"\\]|\\.)*)"', text)
        text = " ".join([*(f"[on an earlier reply: {c}]" for c in comments), req.group(1)])
    text = re.sub(r"<image\b[^>]*>", "[image]", text)
    return re.sub(r"\s+", " ", text).strip()


def keep(text: str) -> bool:
    if not text or text.startswith(INJECTED_PREFIXES) or ACK.match(text):
        return False
    if text.split(" ", 1)[0] in BUILTIN_COMMANDS:
        return False
    # A lone app event such as <external_codex_apps_open_page>…</…>.
    return not re.fullmatch(r"<([\w-]+)[^>]*>.*</\1>", text)


def parse_ts(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def claude_folder_names(spellings: list[str], depth: int = 4) -> set[str]:
    """Claude Code's transcript-folder names for a folder and its real subfolders
    (symlinks not followed, at most `depth` levels down). Each spelling of the
    folder counts (/var/x and its resolved /private/var/x), since Claude Code
    names the folder after the path the session was started in."""
    encode = lambda path: re.sub(r"[^A-Za-z0-9]", "-", path)
    names = set()
    for project in dict.fromkeys(spellings):
        names.add(encode(project))
        for root, dirs, _ in os.walk(project):
            if root[len(project):].count(os.sep) >= depth:
                dirs[:] = []
            names.update(encode(os.path.join(root, d)) for d in dirs)
    return names


def claude_prompts(since: datetime, project: str | None = None, spellings: list[str] | None = None):
    # Top-level transcripts only; subagent transcripts live in subfolders.
    # Claude Code names each project's transcript folder after the project's
    # path, every character but letters and digits turned into "-". A folder
    # scope opens only transcript folders named after the chosen folder or one
    # of its real subfolders (never a prefix match: /a/b-old is not /a/b); main()
    # still drops any prompt whose cwd is outside the folder.
    # Transcripts can sit in more than one folder: ~/.claude/projects and the
    # one under CLAUDE_CONFIG_DIR (sources.claude_project_dirs).
    names = None if project is None else claude_folder_names([project, *(spellings or [])])
    paths = [(folder, p) for folder in sources.claude_project_dirs()
             for p in glob.glob(os.path.join(folder, "*", "*.jsonl"))
             if (names is None or os.path.basename(os.path.dirname(p)) in names)
             and datetime.fromtimestamp(os.path.getmtime(p), timezone.utc) >= since]
    sources.announce("claude", len(paths))
    for folder, path in paths:
        sources.FOUND["claude"] += 1
        sources.CLAUDE_FOLDERS[folder] += 1
        session = os.path.basename(path)[:8]
        for n, line in enumerate(open(path, errors="ignore")):
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if (d.get("type") != "user" or d.get("isMeta") or d.get("isCompactSummary")
                    or d.get("isSidechain") or "toolUseResult" in d):
                continue
            content = (d.get("message") or {}).get("content")
            if isinstance(content, list):
                if any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
                    continue
                content = " ".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
            if not isinstance(content, str) or content.lstrip().startswith(INJECTED_PREFIXES):
                continue
            ts = parse_ts(d.get("timestamp"))
            if ts and ts >= since:
                yield "claude", ts, d.get("cwd") or "", session, clean(content), path, n


def codex_prompts(since: datetime):
    # A forked or resumed thread replays its parent's history into its own file,
    # re-stamped at fork time. Read files oldest first (names start with the
    # date) and, in a fork, skip prompts the earlier threads already had.
    seen: set[str] = set()
    paths = glob.glob(os.path.join(HOME, ".codex", "sessions", "**", "*.jsonl"), recursive=True)
    paths = [p for p in paths if datetime.fromtimestamp(os.path.getmtime(p), timezone.utc) >= since]
    sources.announce("codex", len(paths))
    for path in sorted(paths, key=os.path.basename):
        sources.FOUND["codex"] += 1
        cwd, session, top_level, forked = "", os.path.basename(path)[-14:-6], None, False
        for n, line in enumerate(open(path, errors="ignore")):
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            p = d.get("payload") if isinstance(d.get("payload"), dict) else {}
            if d.get("type") == "session_meta":
                # Subagent and guardian threads repeat their parent's messages.
                top_level = p.get("thread_source") == "user" or not isinstance(p.get("source"), dict)
                forked = bool(p.get("forked_from_id"))
                cwd = p.get("cwd") or cwd
                if not top_level:
                    break
                continue
            if d.get("type") == "turn_context":
                cwd = p.get("cwd") or cwd
            if d.get("type") == "response_item" and p.get("type") == "message" and p.get("role") == "user":
                text = " ".join(b.get("text", "") for b in p.get("content", []) if isinstance(b, dict))
                if text.lstrip().startswith(INJECTED_PREFIXES):
                    continue
                text = clean(text)
                key = norm(text)
                if forked and key in seen:
                    continue
                seen.add(key)
                ts = parse_ts(d.get("timestamp"))
                if ts and ts >= since:
                    yield "codex", ts, cwd, session, text, path, n


def norm(text: str) -> str:
    t = re.sub(r"\b(plz|please|pls|kindly|can you|could you)\b", " ", text.lower())
    return re.sub(r"[^a-z0-9 ]+", " ", re.sub(r"\s+", " ", t)).strip()


def episodes(rows):
    """Work that ended well, found from the person's own words:
    - fix: problem messages ("error", "still getting this") that end in a
      positive reaction, or that simply stop, with the person moving on for
      three prompts (they never say "great" when an outage is over);
    - polish: a result corrected at least twice before a positive reaction.
    A pause longer than EPISODE_GAP_MIN starts a new piece of work."""
    by_session = defaultdict(list)
    for i, r in enumerate(rows, 1):
        by_session[(r[1], r[3])].append((i, r))
    found = []

    def close(span, how):
        first_problem = next((j for j, x in enumerate(span) if is_problem(x[1][4]) or is_goal(x[1][4])), None)
        if first_problem is not None:
            span = span[first_problem:]  # a fix starts where the trouble started
        problems = sum(bool(is_problem(x[1][4])) for x in span)
        goals = sum(bool(is_goal(x[1][4])) for x in span)
        corrections = sum(bool(CORRECTION.search(x[1][4])) for x in span)
        if problems == 0 and corrections < 2 and goals < 2:
            return  # an approval, not a hard-won result
        minutes = (span[-1][1][0] - span[0][1][0]).total_seconds() / 60
        # A number pushed across the span is a breakthrough even when prompts say "errors".
        kind = "break" if goals >= max(2, problems) else "fix" if problems else "polish"
        pressure = sum(bool(PRESSURE.search(framing(x[1][4]))) for x in span)
        # Bugs first: a fix is what the person remembers, most of all under pressure.
        score = 3 * problems + 2 * corrections + len(span) + min(minutes, 180) / 15 \
            + 2 * goals + (15 + 2 * pressure if problems or goals >= 2 else 0)
        found.append((score, f"{kind}{'' if how == 'win' else '*'}", span, problems, minutes, pressure))

    for items in by_session.values():
        start, calm = 0, 0
        for k, (i, r) in enumerate(items):
            if k and (r[0] - items[k - 1][1][0]).total_seconds() > EPISODE_GAP_MIN * 60:
                start, calm = k, 0
            span = items[max(start, k - 40):k + 1]
            if is_win(r[4]):
                if len(span) >= 3:
                    close(span, "win")
                start, calm = k + 1, 0
                continue
            if is_problem(r[4]) or is_goal(r[4]) or ACTION.search(framing(r[4])):
                calm = 0  # still fighting it
                continue
            calm += 1
            fought = sum(bool(is_problem(x[1][4]) or is_goal(x[1][4])) for x in span)
            if calm == 3 and fought >= 2:
                close(span[:-2], "moved on")  # ends at the first calm prompt
                start, calm = k + 1, 0
    return sorted(found, key=lambda e: -e[0])


def print_episodes(rows, limit=40):
    print("# Episodes: work that ended well. fix = a problem was fought; break = a hard number pushed until it"
          " moved (a breakthrough); polish = a result was corrected until it was right; * = no explicit praise,"
          " the person moved on. Highest effort first.")
    found = episodes(rows)
    n = lambda k: sum(e[1].startswith(k) for e in found)
    print(f"# {n('fix')} problems fought to a fix, {n('break')} breakthroughs, {n('polish')} results polished until right.")
    print("# Read one with --episode pA-pB (includes the agent's final answer before the win).\n")
    for score, kind, span, problems, minutes, pressure in found[:limit]:
        (i0, r0), (i1, r1) = span[0], span[-1]
        first_problem = next((x[1][4] for x in span if is_problem(x[1][4]) or is_goal(x[1][4])), r0[4])
        print(f"p{i0}-p{i1} {kind:6} [{r0[0]:%m-%d} {r0[1]} {r0[2]}] {len(span)} prompts, {minutes:.0f} min"
              + (f", {problems} problem msgs" if problems else "") + (f", pressure {pressure}" if pressure else ""))
        print(f"   started: {first_problem[:150]}")
        print(f"   won:     {r1[4][:150]}")


def visible_texts(path: str, start: int, end: int, tool: str) -> list[str]:
    """The agent's visible messages between two lines of one transcript: its
    words to the person only, never reasoning, tool calls or tool output."""
    if tool not in ("claude", "codex"):
        return [t for n, t in sources.REPLIES.get(path, []) if start < n < end]
    out = []
    for n, line in enumerate(open(path, errors="ignore")):
        if n <= start:
            continue
        if n >= end:
            break
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        if tool == "claude" and d.get("type") == "assistant" and not d.get("isSidechain"):
            parts = [b.get("text", "") for b in (d.get("message") or {}).get("content") or []
                     if isinstance(b, dict) and b.get("type") == "text"]
        elif tool == "codex" and d.get("type") == "response_item" and (d.get("payload") or {}).get("role") == "assistant":
            parts = [b.get("text", "") for b in d["payload"].get("content", []) if isinstance(b, dict)
                     and b.get("type") in ("output_text", "text")]
        else:
            continue
        text = "\n".join(p for p in parts if p.strip())
        if text.strip():
            out.append(text)
    return out


# A reply that states a diagnosis, a verdict or a fix: where the methodology is.
DIAGNOSIS = re.compile(r"root cause|caused by|because|the (issue|problem|cause|bottleneck) (is|was)|culprit|"
                       r"confirmed|verified|ruled out|not the cause|this means|which explains|so the|the fix|"
                       r"\bverdict\b|no-go|\bgo\b|saturat|timeline|evidence", re.I)


def last_visible_answer(path: str, before_line: int, tool: str, cap: int = 2500) -> str:
    """The agent's last visible reply before a given line: its final text only,
    never its reasoning, tool calls or tool output."""
    if tool not in ("claude", "codex"):
        earlier = [t for n, t in sources.REPLIES.get(path, []) if n < before_line]
        answer = earlier[-1] if earlier else ""
        return answer if len(answer) <= cap else answer[:cap] + f" …[+{len(answer) - cap}]"
    answer = ""
    for n, line in enumerate(open(path, errors="ignore")):
        if n >= before_line:
            break
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        if tool == "claude" and d.get("type") == "assistant" and not d.get("isSidechain"):
            parts = [b.get("text", "") for b in (d.get("message") or {}).get("content") or []
                     if isinstance(b, dict) and b.get("type") == "text"]
            if any(p.strip() for p in parts):
                answer = "\n".join(parts)
        if tool == "codex" and d.get("type") == "response_item":
            p = d.get("payload") or {}
            if p.get("type") == "message" and p.get("role") == "assistant":
                parts = [b.get("text", "") for b in p.get("content", []) if isinstance(b, dict)
                         and b.get("type") in ("output_text", "text")]
                if any(x.strip() for x in parts):
                    answer = "\n".join(parts)
    return answer if len(answer) <= cap else answer[:cap] + f" …[+{len(answer) - cap}]"


def print_episode(span, replies: bool = False, top: int = 4, cap: int = 1800):
    if not span:
        print("no such episode")
        return
    ts, tool, proj, session, _t, path, n = span[-1]
    print(f"# Episode {span[0][0]:%Y-%m-%d %H:%M} to {ts:%H:%M}, {tool}, {proj}, {len(span)} prompts\n")
    print("## What the person typed, and how their next prompt reacted to the result")
    print("# -> praised / adopted / corrected / problem: the reaction to what this prompt produced."
          " A prompt followed by praise likely carried the weight; one followed by a correction was a turn caught.")

    def reaction(text: str) -> str:
        if is_win(text):
            return "praised" if WIN.search(text[:60]) else "adopted"
        if is_problem(text):
            return "problem"
        return "corrected" if CORRECTION.search(text) else ""

    scored = []  # (score, index, reply, why)
    for k, r in enumerate(span):
        nxt = reaction(span[k + 1][4]) if k + 1 < len(span) else ""
        print(f"- {r[0]:%H:%M} {r[4][:300]}" + (f"  -> {nxt}" if nxt else ""))
        if not replies or k + 1 >= len(span):
            continue
        # The agent's answer to this prompt: its visible messages up to the next
        # prompt in the same file (the last one is usually the conclusion).
        end = span[k + 1][6] if span[k + 1][5] == r[5] else 10**9
        texts = visible_texts(r[5], r[6], end, r[1])
        if not texts:
            continue
        answer = texts[-1]
        gist = re.sub(r"\s+", " ", answer)[:220]
        print(f"    agent: {gist}")
        why = []
        score = 0
        if nxt in ("praised", "adopted"):
            score += 3; why.append(f"then {nxt}")
        if nxt in ("corrected", "problem"):
            score += 2; why.append(f"then {nxt}: a turn caught, or new evidence")
        hits = len(DIAGNOSIS.findall(answer))
        if hits:
            score += min(hits, 3); why.append("diagnosis")
        if "```" in answer:
            score += 1; why.append("commands")
        if k + 2 == len(span):
            score += 3; why.append("final answer")
        scored.append((score, k, answer, why))

    if replies and scored:
        print(f"\n## High-value replies (top {top} of {len(scored)}, in order): where the methodology is")
        for score, k, answer, why in sorted(sorted(scored, key=lambda x: -x[0])[:top], key=lambda x: x[1]):
            shown = answer if len(answer) <= cap else answer[:cap] + f" …[+{len(answer) - cap}]"
            print(f"\n### Reply to the {span[k][0]:%H:%M} prompt ({', '.join(why)})\n{shown}")
    elif not replies:
        print("\n## The agent's final answer before the win (visible text only)")
        print(last_visible_answer(path, n, tool) or "(none found)")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--days", type=int, default=14, help="a whole number of days, 1 to 3650")
    ap.add_argument("--all", action="store_true", help="every project, not just this directory")
    ap.add_argument("--project", help="directory to match (default: current)")
    ap.add_argument("--tool", default="all",
                    help="all (default), or a comma list: claude,codex,cursor,copilot,opencode,openhands,pi,"
                         "openclaw,gemini,qwen,cline,roo,kilo,aider,goose")
    ap.add_argument("--sources", action="store_true", help="list which agents' history was found, then stop")
    ap.add_argument("--detect", action="store_true",
                    help="in about a second: which agents have history and how many sessions, without parsing")
    ap.add_argument("--max-chars", type=int, default=400, help="truncate each prompt")
    ap.add_argument("--repeats", action="store_true", help="print only prompts said more than once")
    ap.add_argument("--ids", help="comma-separated prompt ids (p12,p40): print how spread out they are")
    ap.add_argument("--episodes", action="store_true",
                    help="list solved problems and praised results: the work before each positive reaction")
    ap.add_argument("--episode", help="pA-pB: show one episode, with the agent's final visible answer before the win")
    ap.add_argument("--replies", action="store_true",
                    help="with --episode: the agent's reply to each prompt, and the high-value ones in full")
    ap.add_argument("--top", type=int, default=4, help="with --replies: how many replies to print in full")
    a = ap.parse_args()

    if not 0 < a.days <= 3650:
        ap.error("--days must be a whole number from 1 to 3650")
    if a.all and a.project is not None:
        ap.error("--all and --project cannot be combined")
    if a.project is not None:
        # An empty or missing folder must fail, never fall back to a wider scope.
        a.project = os.path.expanduser(a.project)
        if not a.project.strip() or not os.path.isdir(a.project):
            ap.error(f"--project must name an existing folder: {a.project!r}")
    else:
        a.project = os.getcwd()
    wanted = None if a.tool == "all" else ({"claude", "codex"} if a.tool == "both" else set(a.tool.split(",")))
    unknown = (wanted or set()) - set(sources.NAMES)
    if unknown:
        ap.error("unknown --tool: " + ", ".join(sorted(unknown)))

    since = datetime.now(timezone.utc) - timedelta(days=a.days)
    if a.detect:
        found = sources.detect(since, wanted, None if a.all else os.path.realpath(a.project))
        counts = ", ".join(f"{n:,} {sources.NAMES.get(t, t)}" for t, n in sorted(found.items(), key=lambda x: -x[1]))
        print((counts + " sessions" if counts else "no session counts") + "".join(f"; {sources.NAMES.get(t, t)} unreadable ({why})"
                                      for t, why in sources.UNREADABLE.items())
              + "".join(f"; {note}" for note in sources.DETECT_NOTES))
        return 0

    project = os.path.realpath(a.project)
    # Most formats store cwd only inside content, or use lossy directory names.
    # A folder-scoped scan must not open them to discover whether they qualify.
    scoped = None if a.all else project
    if scoped is not None:
        print("# Folder scope: Claude Code, editor chats with workspace metadata and Aider files are read; "
              "other formats are skipped because their folder cannot be proved before reading.", file=sys.stderr)

    def others():  # other agents' raw text gets the same cleaning as Claude Code's and Codex's
        for tool, ts, cwd, session, text, key, n in sources.all_sources(since, [HOME if a.all else project], wanted, scoped):
            yield tool, ts, cwd, session, clean(text), key, n

    readers = []
    if wanted is None or "claude" in wanted: readers.append(claude_prompts(since, scoped, [os.path.abspath(a.project)]))
    if a.all and (wanted is None or "codex" in wanted): readers.append(codex_prompts(since))
    readers.append(others())
    seen, rows = set(), []
    for src in readers:
        for tool, ts, cwd, session, text, path, n in src:
            if wanted and tool not in wanted:
                continue
            if not keep(text):
                continue
            # Outside --all, keep only prompts known to be from this project.
            if not a.all and not sources.within(cwd, project):
                continue
            key = (tool, norm(text), ts.strftime("%Y%m%d%H%M"))  # resumed sessions copy history
            if key in seen:
                continue
            seen.add(key)
            rows.append((ts, tool, os.path.basename(cwd.rstrip("/")) or "?", session, text, path, n))
    rows.sort()

    if a.sources:
        per_tool = Counter(r[1] for r in rows)
        print(f"# Coding-agent history on this machine, last {a.days} days"
              f" ({'all projects' if a.all else project})")
        for tool in sorted(set(sources.FOUND) | set(per_tool)):
            print(f"{sources.NAMES.get(tool, tool):16} {sources.FOUND[tool]:5} sessions, {per_tool[tool]:6} typed prompts"
                  + ("   <- found but nothing parsed: the format may have changed"
                     if sources.FOUND[tool] and not per_tool[tool] else ""))
            if tool == "claude" and len(sources.CLAUDE_FOLDERS) > 1:
                print(" " * 17 + "from " + " and ".join(
                    f"{sources.tilde(d)} ({n:,})" for d, n in sources.CLAUDE_FOLDERS.items()))
        for tool, why in sources.UNREADABLE.items():
            print(f"{sources.NAMES.get(tool, tool):16} unreadable: {why}")
        return 0

    ids = {f"p{i}": r for i, r in enumerate(rows, 1)}
    if a.ids:
        chosen = [ids[i.strip()] for i in a.ids.split(",") if i.strip() in ids]
        missing = [i.strip() for i in a.ids.split(",") if i.strip() and i.strip() not in ids]
        days = sorted({r[0].date() for r in chosen})
        print(f"{len(chosen)} prompts, {len({r[3] for r in chosen})} sessions, {len(days)} days"
              + (f" ({days[0]:%m-%d} to {days[-1]:%m-%d})" if days else "")
              + f", projects: {', '.join(sorted({r[2] for r in chosen}))}"
              + f", tools: {', '.join(sorted({r[1] for r in chosen}))}"
              + f", corrections: {sum(bool(CORRECTION.search(r[4])) for r in chosen)}"
              + (f"; unknown ids: {', '.join(missing)}" if missing else ""))
        return 0

    if a.episodes:
        print_episodes(rows)
        return 0
    if a.episode:
        first, last = (int(x.strip().lstrip("p")) for x in a.episode.split("-"))
        end = rows[last - 1]  # the same session only: ids interleave across sessions
        print_episode([r for r in rows[first - 1:last] if (r[1], r[3]) == (end[1], end[3])],
                      replies=a.replies, top=a.top)
        return 0

    counts = Counter(norm(r[4]) for r in rows)
    sessions_of = defaultdict(set)
    for r in rows:
        sessions_of[norm(r[4])].add(r[3])

    by_tool = Counter(r[1] for r in rows)
    print(f"# {len(rows)} typed prompts, last {a.days} days, "
          f"{'all projects' if a.all else project}: "
          + ", ".join(f"{k} {v}" for k, v in sorted(by_tool.items())))
    print("# Only what the person typed; replies, reasoning, tool output and injected context are excluded.")
    corrections = sum(bool(CORRECTION.search(r[4])) for r in rows)
    print(f"# (C) marks a correction or pushback ({corrections} of them), (R) a standing rule."
          " Cite ids; check spread with --ids.\n")

    if not a.repeats:
        for pid, (ts, tool, proj, session, text, _path, _n) in ids.items():
            shown = text if len(text) <= a.max_chars else text[: a.max_chars] + f" …[+{len(text) - a.max_chars}]"
            flag = (" (C)" if CORRECTION.search(text) else "") + (" (R)" if RULE_HINT.search(text) else "")
            print(f"{pid} [{ts:%Y-%m-%d} {tool} {proj} s:{session}]{flag} {shown}")

    repeated = [(k, n) for k, n in counts.items() if n > 1 and len(k) > 8]
    if repeated:
        print("\n## Said more than once (count, sessions, first wording)")
        first = {}
        for r in rows:
            first.setdefault(norm(r[4]), r[4])
        for k, n in sorted(repeated, key=lambda x: -x[1])[:60]:
            print(f"{n}x in {len(sessions_of[k])} session(s): {first[k][: a.max_chars]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
