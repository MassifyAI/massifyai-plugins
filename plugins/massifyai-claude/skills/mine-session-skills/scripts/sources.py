"""Readers for coding agents other than Claude Code and Codex (those two live in
extract_prompts.py). Each reader yields the same prompt rows,
    (tool, ts, cwd, session, text, key, n)
and records the agent's visible replies in REPLIES[key] as (n, text), so
episodes and --replies work the same for every tool. Whole selected files or
databases may be read; only prompts and visible replies are extracted.
Everything is opened read-only.

Checked against real installs: Cursor (agent transcripts and IDE chats),
VS Code Copilot Chat, OpenCode (SQLite), OpenHands.
From the tools' public formats, not yet seen on a real install: Pi, OpenClaw,
Gemini CLI, Qwen Code, Cline / Roo Code / Kilo Code, Aider, Goose, and
OpenCode's older JSON storage. `--sources` shows "found, 0 prompts" when one of
these formats has changed.
"""
from __future__ import annotations

import glob
import json
import ntpath
import os
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote, urlparse

HOME = os.path.expanduser("~")
REPLIES: dict[str, list[tuple[int, str]]] = {}
FOUND: Counter = Counter()  # tool -> sessions found on disk
UNREADABLE: dict[str, str] = {}  # tool -> why its history can't be read
DETECT_NOTES: list[str] = []  # sources whose counts require a consented scan
CLAUDE_FOLDERS: Counter = Counter()  # Claude Code transcript folder -> sessions read from it
CURSOR_IDE_PROMPTS: dict[str, int] = {}  # composer id -> prompts read from the IDE database
NAMES = {"claude": "Claude Code", "codex": "Codex", "cursor": "Cursor", "copilot": "GitHub Copilot",
         "vscodium-chat": "VSCodium chat", "windsurf": "Windsurf", "opencode": "OpenCode",
         "openhands": "OpenHands", "pi": "Pi", "openclaw": "OpenClaw", "gemini": "Gemini CLI",
         "qwen": "Qwen Code", "cline": "Cline", "roo": "Roo Code", "kilo": "Kilo Code",
         "aider": "Aider", "goose": "Goose"}


def announce(tool, n):
    """Progress on stderr, so the person sees work happening while history loads."""
    if n:
        print(f"Scanning {n} {NAMES.get(tool, tool)} sessions to identify potentially reusable skills...",
              file=sys.stderr, flush=True)

# Editors built on VS Code keep chats and extension data under the same layout.
VSCODE_APPS = {"Code": "copilot", "Code - Insiders": "copilot", "VSCodium": "vscodium-chat",
               "Cursor": "cursor", "Windsurf": "windsurf"}


def _app_dirs():
    """<app> -> its User folder, on macOS, Linux and Windows."""
    bases = [os.path.join(HOME, "Library", "Application Support"), os.path.join(HOME, ".config"),
             os.environ.get("APPDATA", "")]
    for app in VSCODE_APPS:
        for b in bases:
            d = os.path.join(b, app, "User")
            if b and os.path.isdir(d):
                yield app, d


def tilde(path):
    """A path under the home folder written from ~, for what the person is shown."""
    home = HOME.rstrip(os.sep)
    return "~" + path[len(home):] if path == home or path.startswith(home + os.sep) else path


def claude_project_dirs():
    """Every folder Claude Code keeps transcripts in: ~/.claude/projects, and
    <folder>/projects for the folder CLAUDE_CONFIG_DIR names (a second account
    or environment), each once however it is spelled. A folder that exists but
    can't be opened is left out and named in UNREADABLE, so the counts say what
    was skipped instead of silently coming up short."""
    candidates = [os.path.join(HOME, ".claude", "projects")]
    config = os.environ.get("CLAUDE_CONFIG_DIR", "").strip()
    if config:
        candidates.append(os.path.join(os.path.abspath(os.path.expanduser(config)), "projects"))
    found, seen = [], set()
    for folder in candidates:
        real = os.path.realpath(folder)
        if real in seen or not os.path.isdir(folder):
            continue
        seen.add(real)
        if not os.access(folder, os.R_OK | os.X_OK):
            why = f"{tilde(folder)} can't be opened, permission denied, so its sessions are left out"
            if why not in UNREADABLE.get("claude", ""):
                UNREADABLE["claude"] = "; ".join(filter(None, [UNREADABLE.get("claude"), why]))
            continue
        found.append(folder)
    return found


def _ts(x):
    """Milliseconds, seconds or ISO text -> an aware datetime. Naive ISO is local time."""
    if x in (None, ""):
        return None
    try:
        if isinstance(x, (int, float)) or re.fullmatch(r"\d+(\.\d+)?", str(x)):
            v = float(x)
            return datetime.fromtimestamp(v / 1000 if v > 1e11 else v, timezone.utc)
        d = datetime.fromisoformat(str(x).replace("Z", "+00:00"))
        return d if d.tzinfo else d.astimezone()
    except (ValueError, OverflowError, OSError):
        return None


def _fresh(path, since):
    try:
        return datetime.fromtimestamp(os.path.getmtime(path), timezone.utc) >= since
    except OSError:
        return False


def within(folder, root):
    """Resolve symlinks and compare directory boundaries, never string prefixes."""
    if not folder or not root or not os.path.isabs(folder):
        return False
    try:
        return os.path.commonpath((os.path.realpath(folder), os.path.realpath(root))) == os.path.realpath(root)
    except (OSError, ValueError):
        return False


def _text(content):
    """A message's plain text, from a string or a list of content blocks."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b if isinstance(b, str) else b.get("text", "") for b in content
                         if isinstance(b, str) or (isinstance(b, dict) and b.get("type", "text") in ("text", "input_text")))
    return ""


def _emit(tool, cwd, session, key, msgs, since):
    """msgs: [(role, ts, text)] in order, role 'user' or 'agent'. Yields the
    person's prompts; stores the agent's visible replies for --replies."""
    FOUND[tool] += 1
    replies = REPLIES.setdefault(key, [])
    last = None
    for n, (role, ts, text) in enumerate(msgs):
        ts = ts.astimezone(timezone.utc) if ts else last  # one clock, so duplicates line up
        last = ts
        if not text or not text.strip():
            continue
        if role == "agent":
            replies.append((n, text))
        elif role == "user" and ts and ts >= since:
            yield tool, ts, cwd, str(session)[:8], text, key, n


def _sqlite(path):
    return sqlite3.connect(f"file:{path}?mode=ro&immutable=1", uri=True)


def _folder(uri):
    """A workspace folder URI -> a path (remote folders keep their remote path)."""
    return unquote(urlparse(uri).path) if uri else ""


def _local_folder(uri, windows=None):
    """Only local file URIs can establish a local project boundary; no UNC hosts."""
    if not isinstance(uri, str):
        return ""
    parsed = urlparse(uri)
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        return ""
    result = unquote(parsed.path)
    if result.startswith("//"):
        return ""
    if windows is None:
        windows = os.name == "nt"
    if windows:
        if not re.match(r"^/[A-Za-z]:/", result):
            return ""
        return ntpath.normpath(result[1:])
    return result


# --- Cursor -----------------------------------------------------------------

CURSOR_WHEN = re.compile(r"<timestamp>\s*\w+, (.+?) \(UTC([+-]\d+)(?::?(\d\d))?\)\s*</timestamp>")
CURSOR_QUERY = re.compile(r"<user_query>\s*(.*?)\s*</user_query>", re.S)


def _cursor_when(text):
    m = CURSOR_WHEN.search(text)
    if not m:
        return None
    hours = int(m[2])
    tz = timezone(timedelta(hours=hours, minutes=(1 if hours >= 0 else -1) * int(m[3] or 0)))
    for fmt in ("%b %d, %Y, %I:%M %p", "%B %d, %Y, %I:%M %p"):
        try:
            return datetime.strptime(m[1], fmt).replace(tzinfo=tz)
        except ValueError:
            pass
    return None


def _undash(name):
    """Cursor names a project folder by its path with '/', '_' and '.' turned
    into '-'. Rebuild the real path by matching folder names on disk."""
    tokens, base = name.split("-"), os.sep
    while tokens:
        try:
            entries = os.listdir(base)
        except OSError:
            break
        for k in range(len(tokens), 0, -1):
            want = "-".join(tokens[:k])
            hit = next((e for e in entries if re.sub(r"[_. ]", "-", e) == want), None)
            if hit:
                base, tokens = os.path.join(base, hit), tokens[k:]
                break
        else:
            break
    return os.path.join(base, "-".join(tokens)) if tokens else base


def cursor_agent(since):
    """Cursor's agent transcripts: ~/.cursor/projects/<path>/agent-transcripts/<id>/<id>.jsonl."""
    paths = [p for p in glob.glob(os.path.join(HOME, ".cursor", "projects", "*", "agent-transcripts", "*", "*.jsonl"))
             if _fresh(p, since)]
    announce("cursor", len(paths))
    for path in paths:
        cwd = _undash(path.split(os.sep + "projects" + os.sep)[1].split(os.sep)[0])
        # The IDE database has the same chat with exact times; use the transcript
        # only when it holds more (the database can lag behind).
        lines = open(path, errors="ignore").read().splitlines()
        sid = os.path.basename(path)[:-len(".jsonl")]
        if sum('"role":"user"' in x.replace(" ", "") for x in lines) <= CURSOR_IDE_PROMPTS.get(sid, -1):
            continue
        end = datetime.fromtimestamp(os.path.getmtime(path), timezone.utc)
        msgs, when = [], None
        for n, line in enumerate(lines):
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            text = _text((d.get("message") or {}).get("content"))
            if d.get("role") == "user":
                when = _cursor_when(text) or when
                q = CURSOR_QUERY.search(text)
                # No <timestamp> tag: before the file's last write, in order.
                msgs.append(("user", when or end - timedelta(seconds=len(lines) - n), q.group(1) if q else text))
            elif d.get("role") == "assistant":
                msgs.append(("agent", None, text))
        yield from _emit("cursor", cwd, os.path.basename(path), path, msgs, since)


def cursor_ide(since):
    """Cursor's IDE chats (Composer / Agent panel): bubbles in globalStorage/state.vscdb."""
    for app, user in _app_dirs():
        if app != "Cursor":
            continue
        db_path = os.path.join(user, "globalStorage", "state.vscdb")
        if not os.path.exists(db_path) or not _fresh(db_path, since):
            continue
        folder_of = {}  # composerId -> workspace folder; a transcript's project folder is a fallback
        for t in glob.glob(os.path.join(HOME, ".cursor", "projects", "*", "agent-transcripts", "*", "*.jsonl")):
            folder_of[os.path.basename(t)[:-len(".jsonl")]] = _undash(t.split(os.sep + "projects" + os.sep)[1].split(os.sep)[0])
        for ws in glob.glob(os.path.join(user, "workspaceStorage", "*", "state.vscdb")):
            try:
                row = _sqlite(ws).execute("select value from ItemTable where key='composer.composerData'").fetchone()
                meta = json.load(open(os.path.join(os.path.dirname(ws), "workspace.json")))
            except (sqlite3.Error, OSError, ValueError):
                continue
            for c in json.loads(row[0]).get("allComposers", []) if row else []:
                folder_of[c.get("composerId")] = _folder(meta.get("folder"))
        try:
            db = _sqlite(db_path)
            bubbles = {k[len("bubbleId:"):]: v for k, v in
                       db.execute("select key, value from cursorDiskKV where key like 'bubbleId:%'")}
            composers = db.execute("select key, value from cursorDiskKV where key like 'composerData:%'").fetchall()
        except sqlite3.Error:
            UNREADABLE["cursor-ide"] = "chat database is locked or has changed format"
            continue
        announce("cursor", len(composers))
        for key, value in composers:
            try:
                c = json.loads(value or "{}")
            except ValueError:
                continue
            cid, started = c.get("composerId") or key.split(":", 1)[1], _ts(c.get("createdAt"))
            if started and started < since - timedelta(days=365):
                continue
            order = c.get("fullConversationHeadersOnly") or c.get("conversation") or []
            msgs = []
            for h in order:
                b = h if "text" in h else json.loads(bubbles.get(f"{cid}:{h.get('bubbleId')}") or "{}")
                role = {1: "user", 2: "agent"}.get(b.get("type"))
                if role:
                    msgs.append((role, _ts(b.get("createdAt")) or (started if role == "user" else None), b.get("text", "")))
            CURSOR_IDE_PROMPTS[cid] = sum(m[0] == "user" for m in msgs)
            yield from _emit("cursor", folder_of.get(cid, ""), cid, f"cursor-ide:{cid}", msgs, since)


# --- VS Code chat (GitHub Copilot Chat, and the same panel in its forks) -----

def _vscode_state(path):
    """A chat session file: plain JSON, or a JSONL log of patches
    (kind 0 = initial state, 1 = set the value at path k, 2 = append to the list at k)."""
    if path.endswith(".json"):
        return json.load(open(path, errors="ignore"))
    state = {}
    for line in open(path, errors="ignore"):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        if d.get("kind") == 0:
            state = d.get("v") or {}
            continue
        keys, target = d.get("k") or [], state
        try:
            for k in keys[:-1]:
                target = target[k]
            if d.get("kind") == 1 and keys:
                target[keys[-1]] = d.get("v")
            elif d.get("kind") == 2 and keys:
                arr = target.setdefault(keys[-1], []) if isinstance(target, dict) else target[keys[-1]]
                arr[d.get("i", len(arr)):] = d.get("v") or []
        except (KeyError, IndexError, TypeError):
            continue
    return state


def vscode_chat(since, wanted=None, project=None):
    for app, user in _app_dirs():
        tool = VSCODE_APPS[app]
        if wanted is not None and tool not in wanted:
            continue
        files = glob.glob(os.path.join(user, "workspaceStorage", "*", "chatSessions", "*.json*")) + \
            glob.glob(os.path.join(user, "globalStorage", "emptyWindowChatSessions", "*.json*"))
        files = [p for p in files if _fresh(p, since)]
        if project is None:
            announce(tool, len(files))  # a folder scope counts only what it reads, below
        for path in files:
            try:
                if project is not None:
                    storage = os.path.join(user, "workspaceStorage")
                    if os.path.islink(storage) or not within(storage, user) or not within(path, storage):
                        continue
                meta = os.path.join(path.split(os.sep + "chatSessions")[0], "workspace.json")
                if project is not None and (not os.path.exists(meta) or not within(meta, os.path.dirname(meta))):
                    continue
                uri = json.load(open(meta)).get("folder") if os.path.exists(meta) else ""
                cwd = _local_folder(uri) if project is not None else _folder(uri)
                if project is not None:
                    workspace = os.path.dirname(meta)
                    if not within(cwd, project) or not within(path, workspace):
                        continue
                s = _vscode_state(path)
            except (OSError, ValueError):
                continue
            msgs = []
            for r in s.get("requests") or []:
                msgs.append(("user", _ts(r.get("timestamp")), ((r.get("message") or {}).get("text") or "")))
                parts = []
                for x in r.get("response") or []:
                    v = x.get("value") if isinstance(x, dict) else None
                    v = v.get("value") if isinstance(v, dict) else v
                    if isinstance(v, str) and x.get("kind") in (None, "markdownContent"):
                        parts.append(v)
                msgs.append(("agent", None, "".join(parts)))
            yield from _emit(tool, cwd, os.path.basename(path), path, msgs, since)


# --- OpenCode ---------------------------------------------------------------

def opencode(since):
    root = os.path.join(HOME, ".local", "share", "opencode")
    db_path = os.path.join(root, "opencode.db")
    if os.path.exists(db_path) and _fresh(db_path, since):
        try:  # only the session, message and part tables: the file also holds credentials
            rows = _sqlite(db_path).execute(
                "select s.id, s.directory, m.id, m.time_created, m.data, p.data from session s "
                "join message m on m.session_id = s.id join part p on p.message_id = m.id "
                "where s.parent_id is null order by s.time_created, m.time_created, p.time_created").fetchall()
        except sqlite3.Error:
            rows, UNREADABLE["opencode"] = [], "database is locked or has changed format"
        by_session = defaultdict(list)
        for sid, cwd, mid, created, mdata, pdata in rows:
            by_session[(sid, cwd)].append((mid, created, json.loads(mdata), json.loads(pdata)))
        announce("opencode", len(by_session))
        for (sid, cwd), parts in by_session.items():
            msgs, texts = [], defaultdict(list)
            for mid, created, m, p in parts:
                if p.get("type") == "text" and not p.get("synthetic"):
                    if mid not in texts:
                        msgs.append((mid, "user" if m.get("role") == "user" else "agent", _ts(created)))
                    texts[mid].append(p.get("text", ""))
            yield from _emit("opencode", cwd, sid, f"opencode:{sid}",
                             [(role, ts, "\n".join(texts[mid])) for mid, role, ts in msgs], since)
    # Older versions: one JSON file per session, message and part.
    infos = [p for p in glob.glob(os.path.join(root, "storage", "session", "*", "*.json")) if _fresh(p, since)]
    announce("opencode", len(infos))
    for info_path in infos:
        try:
            info = json.load(open(info_path))
        except (OSError, ValueError):
            continue
        if info.get("parentID"):
            continue
        msgs = []
        for mp in glob.glob(os.path.join(root, "storage", "message", info.get("id", "?"), "*.json")):
            try:
                m = json.load(open(mp))
                parts = [json.load(open(pp)) for pp in sorted(glob.glob(os.path.join(root, "storage", "part", m["id"], "*.json")))]
            except (OSError, ValueError, KeyError):
                continue
            text = "\n".join(p.get("text", "") for p in parts if p.get("type") == "text" and not p.get("synthetic"))
            msgs.append(("user" if m.get("role") == "user" else "agent", _ts((m.get("time") or {}).get("created")), text))
        msgs.sort(key=lambda x: x[1] or datetime.min.replace(tzinfo=timezone.utc))
        yield from _emit("opencode", info.get("directory", ""), info.get("id", ""), info_path, msgs, since)


# --- OpenHands --------------------------------------------------------------

def openhands(since):
    dirs = [d for d in glob.glob(os.path.join(HOME, ".openhands-state", "sessions", "*")) +
            glob.glob(os.path.join(HOME, ".openhands", "sessions", "*")) if _fresh(os.path.join(d, "events"), since)]
    announce("openhands", len(dirs))
    for sdir in dirs:
        events = sorted(glob.glob(os.path.join(sdir, "events", "*.json")),
                        key=lambda p: int(re.sub(r"\D", "", os.path.basename(p)) or 0))
        try:
            meta = json.load(open(os.path.join(sdir, "metadata.json")))
        except (OSError, ValueError):
            meta = {}
        msgs = []
        for p in events:
            try:
                e = json.load(open(p))
            except (OSError, ValueError):
                continue
            args = e.get("args") or {}
            if e.get("action") == "message" and e.get("source") in ("user", "agent"):
                msgs.append(("user" if e["source"] == "user" else "agent", _ts(e.get("timestamp")), args.get("content", "")))
            elif e.get("action") == "finish" and e.get("source") == "agent":
                msgs.append(("agent", _ts(e.get("timestamp")), args.get("final_thought") or args.get("message", "")))
        yield from _emit("openhands", meta.get("selected_repository") or "", os.path.basename(sdir), sdir, msgs, since)


# --- Pi and OpenClaw (OpenClaw runs on Pi's session format) -----------------

def pi_family(since, wanted=None):
    roots = {"pi": [os.path.join(HOME, ".pi", "agent", "sessions", "**", "*.jsonl")],
             "openclaw": [os.path.join(HOME, d, "agents", "*", "sessions", "*.jsonl")
                          for d in (".openclaw", ".clawdbot", ".moltbot")]}
    for tool, patterns in roots.items():
        if wanted is not None and tool not in wanted:
            continue
        paths = [p for pat in patterns for p in glob.glob(pat, recursive=True) if _fresh(p, since)]
        announce(tool, len(paths))
        for path in paths:
            cwd, msgs = "", []
            for line in open(path, errors="ignore"):
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if d.get("type") == "session":
                    cwd = d.get("cwd") or cwd
                m = d.get("message") if d.get("type") == "message" else None
                if isinstance(m, dict) and m.get("role") in ("user", "assistant"):
                    msgs.append(("user" if m["role"] == "user" else "agent",
                                 _ts(d.get("timestamp") or m.get("timestamp")), _text(m.get("content"))))
            yield from _emit(tool, cwd, os.path.basename(path).rsplit("_", 1)[-1], path, msgs, since)


# --- Gemini CLI and Qwen Code (Qwen Code is a Gemini CLI fork) ---------------

def gemini_family(since, wanted=None):
    for tool, home in (("gemini", ".gemini"), ("qwen", ".qwen")):
        if wanted is not None and tool not in wanted:
            continue
        projects = glob.glob(os.path.join(HOME, home, "tmp", "*"))
        announce(tool, sum(_fresh(p, since) for pr in projects
                           for p in glob.glob(os.path.join(pr, "chats", "*.json")) or [os.path.join(pr, "logs.json")]))
        for proj in projects:
            chats = glob.glob(os.path.join(proj, "chats", "*.json"))
            for path in chats:
                if not _fresh(path, since):
                    continue
                try:
                    s = json.load(open(path))
                except (OSError, ValueError):
                    continue
                msgs = [("user" if m.get("type") == "user" else "agent" if m.get("type") in ("gemini", "model", "qwen") else "",
                         _ts(m.get("timestamp")), _text(m.get("content"))) for m in s.get("messages", [])]
                yield from _emit(tool, "", s.get("sessionId", os.path.basename(path)), path, msgs, since)
            logs = os.path.join(proj, "logs.json")
            if not chats and os.path.exists(logs) and _fresh(logs, since):  # prompts only, no replies
                try:
                    entries = json.load(open(logs))
                except (OSError, ValueError):
                    continue
                by_session = defaultdict(list)
                for e in entries:
                    if e.get("type") == "user":
                        by_session[e.get("sessionId", "")].append(("user", _ts(e.get("timestamp")), e.get("message", "")))
                for sid, msgs in by_session.items():
                    yield from _emit(tool, "", sid, f"{logs}:{sid}", msgs, since)


# --- Cline, Roo Code, Kilo Code (VS Code extensions sharing one task format) --

CLINE_EXTENSIONS = {"saoudrizwan.claude-dev": "cline", "rooveterinaryinc.roo-cline": "roo",
                    "kilocode.kilo-code": "kilo"}
CLINE_CWD = re.compile(r"Current Working Directory \(([^)]+)\)")


def cline_family(since, wanted=None):
    for _app, user in _app_dirs():
        for ext, tool in CLINE_EXTENSIONS.items():
            if wanted is not None and tool not in wanted:
                continue
            tasks = [t for t in glob.glob(os.path.join(user, "globalStorage", ext, "tasks", "*"))
                     if _fresh(os.path.join(t, "ui_messages.json"), since)]
            announce(tool, len(tasks))
            for task in tasks:
                ui = os.path.join(task, "ui_messages.json")
                try:
                    events = json.load(open(ui))
                except (OSError, ValueError):
                    continue
                try:
                    head = open(os.path.join(task, "api_conversation_history.json"), errors="ignore").read(20000)
                except OSError:
                    head = ""
                m = CLINE_CWD.search(head)
                msgs = []
                for e in events:
                    say = e.get("say") if e.get("type") == "say" else None
                    if say in ("task", "user_feedback"):
                        msgs.append(("user", _ts(e.get("ts")), e.get("text", "")))
                    elif say in ("text", "completion_result"):
                        msgs.append(("agent", _ts(e.get("ts")), e.get("text", "")))
                yield from _emit(tool, m.group(1) if m else "", os.path.basename(task), ui, msgs, since)


# --- Aider (a markdown log in each repo it ran in) ---------------------------

AIDER_START = re.compile(r"^# aider chat started at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)", re.M)
SKIP_DIRS = {"node_modules", ".git", "Library", "venv", ".venv", "__pycache__", "dist", "build", "target", "go"}


def aider(since, roots, depth=5, project=None):
    paths = []
    for root in roots:
        base = root.rstrip(os.sep).count(os.sep)
        for d, dirs, files in os.walk(root):
            dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not x.startswith(".")]
            if d.count(os.sep) - base >= depth:
                dirs[:] = []
            path = os.path.join(d, ".aider.chat.history.md")
            if ".aider.chat.history.md" in files and (project is None or within(path, project)) and _fresh(path, since):
                paths.append(path)
    announce("aider", len(paths))
    for path in paths:
        d = os.path.dirname(path)
        text = open(path, errors="ignore").read()
        starts = list(AIDER_START.finditer(text))
        for i, m in enumerate(starts):
            chunk = text[m.end(): starts[i + 1].start() if i + 1 < len(starts) else len(text)]
            ts, msgs, agent = _ts(m.group(1)), [], []
            for line in chunk.splitlines():
                if line.startswith("#### "):
                    if agent:
                        msgs.append(("agent", None, "\n".join(agent)))
                        agent = []
                    if msgs and msgs[-1][0] == "user":  # a multi-line prompt
                        msgs[-1] = ("user", ts, msgs[-1][2] + "\n" + line[5:])
                    else:
                        msgs.append(("user", ts, line[5:]))
                elif not line.startswith(">"):
                    agent.append(line)
            if agent:
                msgs.append(("agent", None, "\n".join(agent)))
            yield from _emit("aider", d, f"{m.group(1)}", f"{path}:{i}", msgs, since)


# --- Goose ------------------------------------------------------------------

def goose(since):
    paths = [p for p in glob.glob(os.path.join(HOME, ".local", "share", "goose", "sessions", "*.jsonl")) if _fresh(p, since)]
    announce("goose", len(paths))
    for path in paths:
        cwd, msgs = "", []
        for i, line in enumerate(open(path, errors="ignore")):
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if i == 0 and "working_dir" in d:
                cwd = d["working_dir"]
            elif d.get("role") in ("user", "assistant"):
                msgs.append(("user" if d["role"] == "user" else "agent", _ts(d.get("created")), _text(d.get("content"))))
        yield from _emit("goose", cwd, os.path.basename(path)[:-6], path, msgs, since)


def unreadable():
    """Agents whose history exists but can't be read locally."""
    if glob.glob(os.path.join(HOME, ".codeium", "windsurf", "cascade", "*.pb")):
        UNREADABLE["windsurf"] = "Cascade history is stored as encrypted protobuf"


def detect(since, wanted=None, project=None):
    """Which agents have recent history, and how many sessions: file listing and
    ids only, no parsing, so it answers in about a second (Aider is skipped: it
    needs a folder walk)."""
    def count(*pattern):
        return sum(_fresh(p, since) for p in glob.glob(os.path.join(HOME, *pattern), recursive=True))
    allowed = lambda tool: wanted is None or tool in wanted
    DETECT_NOTES.clear()
    if project is not None:
        DETECT_NOTES.append("Folder-scoped session counts are unknown until a consented scan; other folders are not inspected")
        if allowed("aider"):
            DETECT_NOTES.append("Aider history files under the selected folder are not counted until a consented scan")
        return {}
    patterns = {"codex": (".codex", "sessions", "**", "*.jsonl"),
                "pi": (".pi", "agent", "sessions", "**", "*.jsonl"),
                "gemini": (".gemini", "tmp", "*", "chats", "*.json"),
                "qwen": (".qwen", "tmp", "*", "chats", "*.json"),
                "goose": (".local", "share", "goose", "sessions", "*.jsonl"),
                "cursor": (".cursor", "projects", "*", "agent-transcripts", "*", "*.jsonl")}
    found = Counter({tool: count(*pattern) for tool, pattern in patterns.items() if allowed(tool)})
    if allowed("claude"):
        per_folder = {d: sum(_fresh(p, since) for p in glob.glob(os.path.join(d, "*", "*.jsonl")))
                      for d in claude_project_dirs()}
        found["claude"] = sum(per_folder.values())
        if len(per_folder) > 1:
            DETECT_NOTES.append("Claude Code sessions are in " + " and ".join(
                f"{tilde(d)} ({n:,})" for d, n in per_folder.items()) + ", both read")
    if allowed("openhands"):
        found["openhands"] = sum(_fresh(os.path.join(d, "events"), since) for d in
                                  glob.glob(os.path.join(HOME, ".openhands-state", "sessions", "*")))
    if allowed("openclaw"):
        found["openclaw"] = sum(count(d, "agents", "*", "sessions", "*.jsonl") for d in (".openclaw", ".clawdbot", ".moltbot"))
    for app, user in _app_dirs():
        if allowed(VSCODE_APPS[app]): found[VSCODE_APPS[app]] += sum(_fresh(p, since) for p in
                                       (glob.glob(os.path.join(user, "workspaceStorage", "*", "chatSessions", "*.json*")) +
                                        glob.glob(os.path.join(user, "globalStorage", "emptyWindowChatSessions", "*.json*"))))
        for ext, tool in CLINE_EXTENSIONS.items():
            if not allowed(tool): continue
            found[tool] += sum(_fresh(os.path.join(t, "ui_messages.json"), since)
                               for t in glob.glob(os.path.join(user, "globalStorage", ext, "tasks", "*")))
        db = os.path.join(user, "globalStorage", "state.vscdb")
        if allowed("cursor") and app == "Cursor" and os.path.exists(db) and _fresh(db, since):
            DETECT_NOTES.append("Cursor shared database present; its session count is unknown until a consented scan")
    oc = os.path.join(HOME, ".local", "share", "opencode", "opencode.db")
    if allowed("opencode") and os.path.exists(oc) and _fresh(oc, since):
        DETECT_NOTES.append("OpenCode shared database present; its session count is unknown until a consented scan")
    if allowed("opencode"): found["opencode"] += count(".local", "share", "opencode", "storage", "session", "*", "*.json")
    for tool, home in (("gemini", ".gemini"), ("qwen", ".qwen")):
        if allowed(tool):
            for project_dir in glob.glob(os.path.join(HOME, home, "tmp", "*")):
                if not glob.glob(os.path.join(project_dir, "chats", "*.json")):
                    found[tool] += int(_fresh(os.path.join(project_dir, "logs.json"), since))
    if allowed("windsurf"): unreadable()
    if allowed("aider"):
        DETECT_NOTES.append("Aider history files under the selected scan roots are not counted until a consented scan")
    return {t: n for t, n in found.items() if n}


def all_sources(since, aider_roots, wanted=None, project=None):
    """Never start an excluded reader. Scoped mode skips unverifiable stores."""
    allowed = lambda tool: wanted is None or tool in wanted
    readers = []
    if project is None:
        if allowed("cursor"): readers.extend([cursor_ide(since), cursor_agent(since)])
        if allowed("opencode"): readers.append(opencode(since))
        if allowed("openhands"): readers.append(openhands(since))
        if allowed("pi") or allowed("openclaw"): readers.append(pi_family(since, wanted))
        if allowed("gemini") or allowed("qwen"): readers.append(gemini_family(since, wanted))
        if any(allowed(t) for t in ("cline", "roo", "kilo")): readers.append(cline_family(since, wanted))
        if allowed("goose"): readers.append(goose(since))
    if any(allowed(t) for t in VSCODE_APPS.values()): readers.append(vscode_chat(since, wanted, project))
    if allowed("aider"): readers.append(aider(since, aider_roots, project=project))
    if allowed("windsurf"): unreadable()
    for reader in readers:
        try:
            yield from reader
        except Exception as e:  # one broken reader must not stop the others
            print(f"# warning: {reader.__name__} failed: {type(e).__name__}: {e}", file=sys.stderr)


if __name__ == "__main__":  # self-check: python3 sources.py
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        log = os.path.join(tmp, "s.jsonl")
        with open(log, "w") as f:
            for rec in ({"kind": 0, "v": {"requests": []}},
                        {"kind": 2, "k": ["requests"], "v": [{"message": {"text": "fix the bug"}, "timestamp": 1774956061529}]},
                        {"kind": 1, "k": ["requests", 0, "response"], "v": [{"value": "Fixed it."}]}):
                f.write(json.dumps(rec) + "\n")
        st = _vscode_state(log)
        assert st["requests"][0]["message"]["text"] == "fix the bug" and st["requests"][0]["response"][0]["value"] == "Fixed it."
        os.makedirs(os.path.join(tmp, "my_repo.v2", "sub"))
        real = os.path.join(tmp, "my_repo.v2", "sub")
        assert _undash(re.sub(r"[/_. ]", "-", real).lstrip("-")) == real, _undash(re.sub(r"[/_. ]", "-", real).lstrip("-"))
    t = _cursor_when("<timestamp>Tuesday, Apr 28, 2026, 9:52 PM (UTC+8)</timestamp>")
    assert t and t.astimezone(timezone.utc).hour == 13 and t.minute == 52
    rows = list(_emit("t", "/r", "abc", "k", [("user", t, "hi"), ("agent", None, "hello"), ("user", None, "again")],
                      t - timedelta(days=1)))
    assert [r[4] for r in rows] == ["hi", "again"] and REPLIES["k"] == [(1, "hello")] and rows[1][1] == rows[0][1]
    print("sources.py self-check passed")
