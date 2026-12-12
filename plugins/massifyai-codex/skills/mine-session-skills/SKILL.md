---
name: mine-session-skills
description: Turn a person's own past coding-agent sessions (Claude Code, Codex, Cursor, GitHub Copilot Chat and a dozen more) into skills, from the bugs they fought to a fix, the results they polished until right, the corrections they keep repeating. Coders first, and the same for designers, writers, analysts and any other work. With thin history it offers a first skill for their kind of work instead, and it always offers a Fresh Eyes Reviewer agent profile. Also turns one verified episode (a debugging lab, a bug just fixed) into a skill, with no history scan. Says what it will read and asks first (90 days unless told otherwise; fewer days, one folder or some agents, or skip), finds wins in the person's own words, reads the agent's key replies, climbs to a method for the whole class of problem, and presents drafts with checkable evidence. Use when someone says "what do I keep telling my agent", "what skills could I extract from my sessions", "mine my history", "turn this fix into a skill", or right after connecting.
---

# Mine past sessions for hard-won skills

**The goal is a moment of recognition.** In under five minutes the person sees
their own wins handed back as skills: *"On Sep 29 you spent 2½ hours getting
beta back up after a migration failed. Here's what fixed it, so next time takes
five minutes."* The test for every item: **if it could have been written
without their history, cut it.** That applies to the evidence and the
non-obvious insights. The method built on them reaches the whole class of
problem (step 3.5), and anything beyond what the episode showed is labeled
guidance.

Three sources, in order of value:

1. **Bugs they fixed:** an outage, a failing build, a crash, a wrong result
   fought to a fix. **Lead with these.** Bugs are fixed under pressure, so they're
   remembered vividly, and the skill pays off exactly when the person is
   stressed again.
2. **Results they polished until right:** a report, a design, a paper section
   that took many rounds. The skill is the recipe that finally worked.
3. **Lessons:** corrections repeated across days ("too long", "you made that
   term up"). They become rules and sharpen the skills above.

Wins are found from the person's words: problem messages, then praise ("works
now", "YESSS"), adoption ("let's go with this"), or simply moving on, which is
how most outages end. Every kind of work has these sources (a designer's layout
that kept breaking, an analyst's numbers that wouldn't reconcile); name the
person's kind of work (step 1) and judge wins by its standards.

**Nobody leaves empty-handed.** With thin history or nothing worth keeping,
offer a **first skill** (step 2b). Always offer the **Fresh Eyes Reviewer**
agent profile too (step 6).

## Ground rules

- **Typed prompts first.** Everything is found from what the person typed, via
  the script. Never open any agent's raw history yourself (transcripts,
  `state.vscdb`, `opencode.db`): it holds reasoning, tool output and sometimes
  credentials. The script reads it read-only and returns only prompts and
  visible replies.
- **One exception, said out loud:** to write up *how* a win happened, the
  script reads the agent's **visible replies** inside the picked episodes only.
  Never its reasoning, tool calls or tool output. Say so in one line first.
- **Local until approved.** Nothing is saved until they pick it, and nothing is
  uploaded unless they say yes (step 7). What you read goes to your model
  provider like the rest of the chat, so read only what the script hands you.
- **Real numbers only:** from the script, or in episode mode from the test
  output and logs. Quotes are a few words, with dates.
- **Scrub** names of people and customers, emails, home paths, hosts, tokens
  and anything secret from everything you show or save.

## Drafts and links (a broken link ruins the result)

The person clicks the draft links at the moment they decide whether this is
impressive. A link that opens "Couldn't find this file" there reads as careless.
It has happened with a `/tmp` link and with a `../../.mined-skills/…` link
written after a `cd`. So, without exception:

1. **Find the root once: the folder the host app opened.** Usually that's
   `pwd` at the start. If the work runs in a subfolder of it (a tutorial
   folder, a worktree), links are written from the host's folder, not the
   subfolder. If you can't tell, add the absolute path as plain text beside
   the link.
2. **Never `cd`.** Use absolute paths, or a subshell `(cd x && …)`. A `cd` moves
   the shell, not the app, which still resolves links from its own root.
3. **Drafts live under the root:** `.mined-skills/<folder>/SKILL.md`, where
   `<folder>` is the skill's name, or the path a request or tutorial gave
   (step 3.5). Never `/tmp` or a scratchpad. Before each round of changes
   (after trials, after a review), copy the current draft to
   `.mined-skills/.revisions/<folder>/SKILL.r<N>.md`, outside the draft
   folder, so the folder holds only what would be uploaded.
4. **Link exactly as `[<folder>/SKILL.md](<sub>.mined-skills/<folder>/SKILL.md)`,**
   where `<sub>` is the path from the host's folder to where the drafts live
   (empty when they're directly under it, `tutorial/` for a subfolder). Never
   start a link with `/`, `..` or `~`.
5. **Before presenting, `ls "<root>/<sub>".mined-skills/*/*.md` and match every
   link character for character.** Never move or rename a draft after linking it.

In a git repo, keep drafts out of commits from the start (step 1's exclude
line). The `.mined-skills/` folder isn't a skills folder, so nothing loads the
drafts.

## Episode mode: one verified episode, no history scan

Use this when the person, or a tutorial they follow, hands you one solved
episode with its evidence: a debugging lab you just fixed, a bug fixed earlier
in this session, or fix notes they point to.

- **Skip steps 1, 2 and 4.** Nothing is scanned: no consent ask, no episode
  list, no corrections, no `.work` folder. Say in one line that no history is
  read. Never run a scan to get a number; this mode has no totals. Still find
  the root, and if it's in a repository run step 1's exclude line.
- **Step 3 runs on the evidence instead of `--replies`:** fix notes, before and
  after test output, browser or log observations. A lab has no person's
  quotes to find pivots by: the turning points are the **decisive checks**
  (the probe whose result changed what was done next) and what the trials
  exposed, and they stand in for the pivots in steps 3 and 6. Skip the prompt
  tagging (3.2). Don't invent a struggle the evidence doesn't show.
- **Climb (3.5) as for a mined bug.** One episode is the thinnest evidence
  there is, so the family table and the "two other settings" matter more, and
  everything beyond what ran is labeled guidance.
- **Label the evidence by what it is.** A lab's responses are simulated; a
  fixture suite proves the logic it tests, not model quality or production
  behavior.
- **Order:** step 5's check for an existing skill on the same class (if there
  is one, the draft is an update to it); the draft; any trials the person or
  tutorial asks for (revise if they expose a gap); step 6's tests and review;
  the final trigger run. In step 6, open with one line naming the episode
  instead of the totals, write **What happened (from <the lab or the fix
  notes>):**, dated, and take the Fresh Eyes Reviewer's criteria from step 3
  alone. In step 7, a local save goes to the skills folder of the agent you're
  running in plus any other agents' skills folders that already exist.

## Step 1: extract (about a minute)

**Detect first, instantly.** It only lists files. If the person already named a
folder, agents or a period, build `SCOPE` from that first (below) and detect
with it instead of `--all`. A folder-scoped detect gives no counts: name the
agents without numbers, and never rerun `--all` to get them.

```bash
S=<this skill's folder>/scripts/extract_prompts.py
D=90   # the look-back for bugs: 90, or the period they named, always whole days ("since June" = days since June 1)
python3 "$S" --days "$D" --all --detect     # ~0.1 s: per-agent session counts
```

**Then ask before the long scan.** Past sessions can hold work the person
wouldn't want anyone near; a scan that started without warning once drew "is
this actually a good idea?". So say what will be read, and scan nothing until
they answer:

> I can look through your past sessions for the problems you fought to a fix
> and hand them back as skills. Here is what that reads:
> - 3,231 Codex, 150 Cursor, 40 GitHub Copilot and 48 Claude Code sessions on
>   this machine, every project, the last 90 days (plus Cursor's chat database
>   and any Aider history, counted once read).
> - A script on this machine reads those sessions in full, including anything
>   pasted into them, and hands me only what you typed and the agent's visible
>   replies. What I read goes to my model provider, like anything else in this
>   chat. Nothing is saved to MassifyAI unless you approve uploading a skill.
>
> **Say *go*, or narrow it (*last 30 days*, *only this project*, *only
> ~/work/lib*, *only Claude Code*), or *skip* and I'll build you a first skill
> from this repository instead, or *no thanks* to stop here.** The choices are
> days, folders and agents; single prompts can't be picked.

- **Name every agent found,** with `--detect`'s counts, the ones other than the
  agent you're running in first. **Never say "all agents"**, in chat or in a
  command's description. If only your own agent is found, say so; it's still
  worth mining. The parenthesis lists only what `--detect` reported.
- **Claude Code can keep sessions in two folders:** `~/.claude` and the one
  `CLAUDE_CONFIG_DIR` names (a second account or environment). The script reads
  both. When `--detect` says the sessions are in two folders, name both with
  their counts; when it says a folder is unreadable, say its sessions are left
  out. If the person says they also use a config folder this shell doesn't set,
  put `CLAUDE_CONFIG_DIR="<that folder>"` before every `python3 "$S"` command,
  `--detect` included, and say so in the scope line.
- **Keep the second bullet's three facts** (read in full, what I read goes to
  the model provider, nothing saved without approval) however you shorten it.
- **Offer *only this project* only when the root is a repository or project
  folder;** from a home or scratch folder it could include everything. A named
  folder works from anywhere.
- **A folder scope reads only agents that record their folder outside the
  session:** Claude Code, VS Code-family chats (Copilot) and Aider. When they
  pick a folder, say which of their agents that leaves out.
- **This is the one ask.** During setup, don't also ask whether they want a
  first win. Asked for by name ("mine my history"), the request is not the
  *go* either: it names the skill, not the scope. Show the quoted message above
  (with any scope they already named filled in) and wait for their answer.
- ***Skip*** means no history is read: go to step 2b, take the kind of work from
  the repository (never from their sessions), and still offer the Fresh Eyes
  Reviewer. ***No thanks*** means nothing is read or built: say so and stop.
  After either answer, don't offer the scan again this session.

**Their answer sets the scope, once, for every scan:**

```bash
SCOPE=(--all)               # go: every project, every agent found
# only this project:         SCOPE=(--project "<root>")   (the script's own default is the shell's cwd, not the root)
# only one folder:           SCOPE=(--project "/Users/pat/work/my lib")   (one element, spaces preserved)
# some agents:               SCOPE+=(--tool claude,cursor)
#   --tool keys are the script's, not --detect's display names: claude, codex, cursor, copilot,
#   opencode, openhands, pi, openclaw, gemini, qwen, cline, roo, kilo, aider, goose. Unknown keys are rejected.
# a period:                  D=30
C=$(( D < 14 ? D : 14 ))   # the corrections window (step 4): 14 days, never more than they agreed to
```

Repeat the scope back in one line, in their words ("Claude Code only, every
project, the last 30 days"). **Each command block may run in a fresh shell**, so
start every block by setting `S`, `D`, `C`, `W` and `SCOPE` again, written out.
An unset `SCOPE` silently means "this folder"; an unset `D` or `C` fails.

**After *go*, show the work, one line per agent** (others first), since a silent
minute feels broken and seeing their Cursor or Copilot history read is the
exciting part. The script prints these on stderr, but say them yourself:

> Scanning 3,231 Codex sessions to identify potentially reusable skills...
> Scanning 48 Claude Code sessions to identify potentially reusable skills...

Then scan (keep `"${SCOPE[@]}"` quoted):

```bash
W="<root>/.mined-skills/.work"; mkdir -p "$W" && chmod 700 "$W"   # never /tmp: these hold their prompts
E=$(git -C "<root>" rev-parse --git-path info/exclude 2>/dev/null) && { mkdir -p "$(dirname "$E")"; grep -qxF .mined-skills/ "$E" 2>/dev/null || echo .mined-skills/ >> "$E"; }   # out of commits, once (works in worktrees)
python3 "$S" --days "$C" "${SCOPE[@]}" --max-chars 200 > "$W/tp.txt"     # recent prompts, for step 4
head -1 "$W/tp.txt"
git -C "<root>" rev-parse --show-toplevel 2>/dev/null || echo "not in a repository"
```

**If the header shows fewer than ~40 prompts,** widen `C` and rerun before
saying anything, then write the widened value in every later block: step 4's
ids depend on the window. Never widen past `$D`:

```bash
C=$(( D < 30 ? D : 30 ))
python3 "$S" --days "$C" "${SCOPE[@]}" --max-chars 200 > "$W/tp.txt"
```

Still under ~20: the history is thin. Say so, with the scope the count is for,
and go to step 2b.

**Name their kind of work** from a sample (`sed -n 5,154p "$W/tp.txt"`, never the
whole file): coding, design, writing, data analysis or research, product
management, or something else; mixed work takes the largest share. With no
prompts, take it from the folder. Say it in one line with what it rests on
("mostly coding, in 3 repositories, with some writing").

**Say plainly what can't be read:** a tool `--detect` marks *unreadable*
(Windsurf encrypts its history), or an agent `--sources` shows as *found but
nothing parsed* (its format changed). The script's win and problem detectors
match English words, so work done mostly in another language may yield few
episodes: say so if their prompts are mostly in another language.

**Bugs use the long window, corrections the short one.** Hard bugs stay vivid
for months, so a 30-day window can miss them. Step 2 searches `$D`; step 4
keeps `$C`, where recency matters.

## Step 2: find the wins

```bash
python3 "$S" --days "$D" "${SCOPE[@]}" --episodes | head -80
```

Each line is an episode: an id range; `fix` (a problem fought), `break` (a hard
number pushed until it moved) or `polish` (a result corrected until right); `*`
if they just moved on with no praise; then prompts, minutes, problem messages,
and the first and last prompt.

**Present three by default: two bugs and one of another kind,** so they see
their history holds more than firefighting. Fewer than two bugs: fill with the
most memorable other kinds. No other kind: a third bug. A different number or
mix asked for: follow it.

**Rank bugs by:** a `fix` beats a `polish` (the list already raises pressure
signs: "still", "down", "!!", beta or prod); recent and vivid beats old; it
would come back (a class: migrations, CI, deploys, auth, flaky tests), so skip
one-off decisions and pure chat; harder (more prompts, minutes, problem messages)
saves more next time. **A stall is not a bug:** "are we getting stuck?" feeds
the lessons (step 4), not a fix skill.

**The third pick, in this order,** each with a bug's shape (a hard goal, a fight,
a turn, an ending):
1. **Breakthroughs:** a number that finally moved (beat a baseline or the state
   of the art, a 10× speedup, a proof that checks). Signals: numbers repeated
   across prompts, "SOTA", "beat", "new best", a rival's result pasted in. The
   skill is the search method that got there.
2. **Fights with the environment:** out of memory, jobs running twice,
   permissions, a toolchain that won't install, a quota.
3. **First launches:** taken to production for the first time. The skill is the
   runbook, with the steps that almost went wrong.
4. **Hard-won deliverables** (`polish`): the recipe that finally landed.
5. **Catches:** the person stopping a wrong step ("the root cause is X, not Y").
   Fold them into a skill above or into step 4's rules.

**Merge a campaign into one skill.** Weeks on one goal show up as dozens of
`break` episodes: read the two or three with the clearest turns and write one
method. Check installed skills first: if a domain skill for it already exists,
the mined skill is the general method across domains, and says so.

Label each by its kind ("a breakthrough"), not as a bug. Nothing at all: say so
and go to step 2b.

## Step 2b: the first skill, when history is thin or mining finds nothing

One skill for their most common recurring task, by kind of work:

| Kind of work | The first skill | Built from |
| --- | --- | --- |
| Coding | `repo-onboarding-playbook`: real build, test and run commands, conventions, newcomer gotchas | README, CLAUDE.md or AGENTS.md, manifests, Makefile, CI config, their prompts about it |
| Design | `design-handoff-checklist`: what a design must specify before it's built (states, breakpoints, tokens, accessibility, copy) | Their design system or style docs, their prompts |
| Writing | `house-style-guide`: tone, structure, terms to use and avoid | Two or three documents they consider good, their corrections |
| Data analysis or research | `analysis-checklist`: checking data, joins, numbers and claims before they go out | Their queries or notebooks, their corrections |
| Product management | `spec-checklist`: what a spec must answer before it goes to the team | Their specs, their prompts |
| Anything else | Their most frequent recurring task, as a checklist or method | Their prompts |

- **Build it from what is real,** never general knowledge alone.
- **At most one question, in bold, only when you can't build from what you
  have:** the kind of work ("**Say *coding*, *design*, *writing*, *data* or
  *product*…**"), the repository's path, or the path of one file that shows how
  they work.
- Present it in step 6 with **What it's built from** in place of **What
  happened**. Skip steps 3 and 4; still do step 5.

## Step 3: read the top wins

For each pick, say you're reading the agent's replies for those exchanges only,
then:

```bash
python3 "$S" --days "$D" "${SCOPE[@]}" --episode p691-p704 --replies --top 5 > "$W/ep.txt"   # same --days and scope as the listing: ids depend on them
```

It prints what the person typed, a gist of each reply, then the top replies in
full: praised or adopted ones, ones that brought new evidence or got
corrected, and the final answer. Read the whole file: the person supplies the
turns, the agent supplies the method. **Check the final answer resolves the
problem the episode started with;** topics switch inside sessions. Cut the
episode to the stretch from the problem to its resolution, and ignore reaction
tags across a topic switch. If nothing resolves, drop it or use the problem
prompts alone.

1. **The arc, in four lines:** how it showed up; where it stalled; the turn; the
   result.
2. **Tag each of the person's inputs** using the `-> praised / adopted /
   corrected / problem` reaction the script prints: **evidence** the agent
   didn't have (logs, a teammate's diagnosis, a rival's solution: usually the
   heaviest); a **reframe** (a different approach, not wording); a **catch** (a
   wrong step stopped); **taste** (length, tone, terms: these become rules).
3. **Weigh them:** an input is pivotal when the trajectory changed after it:
   praise or adoption followed, the final answer uses it, or the stalling
   stopped. Name two or three pivots with their time and a few words of quote.
4. **Extract the method from the replies:**
   - **Discriminating checks:** the probe, and what each outcome means ("direct
     504 + website 502 → the proxy error is secondary"). A probe / if it fails /
     if it works table is the most reusable part of a bug skill.
   - **Decision rules** ("pods Running but queries waiting → go to the DB"),
     **mitigations** in priority order with how fast each helps, **traps and
     dead ends** (including the agent's own mistakes), **numbers** that made the
     case, and **artifacts** that made it work.
5. **Climb from the record to the method,** and ship only the top rung:
   - **Record:** "the nightly export failed in production on a date format
     that passed locally." True, useless on the next outage.
   - **Recipe:** "read the job log, change the date parsing." Only helps when the
     same thing breaks the same way.
   - **Mechanism:** the cause without the system ("the failing environment
     differs from where the change was tested"). The method is built on it and
     the description states it.
   - **Method:** how to solve the class on any system ("localize the failing
     component, read its own error before theorizing, list how the failing
     environment differs, prove the fix under those differences, confirm the
     fix is what's running").

   To climb, ask of each pivot and check **"why did this work?"** until the
   answer no longer mentions this system. Then:

   - **Find the class and its mechanism,** not the domain. "Duplicate payment
     webhook" still names a domain: emails, inventory counts and queued jobs all
     apply twice when a delivery is retried, so that is the class. The class sets
     the skill's scope; it is not the name.
   - **Name the skill first, then write the description's "Use when" clause to match it.**
     Name it for the task, the way curated skills are named: a verb and an
     object in the words of the person who will load it, not of a skeptic in
     the episode (`reproduce-bug`, `build-dashboard`,
     `pulumi-debug-failed-operation`, `dedupe-repeated-deliveries`), or a
     domain and an activity (`api-testing`). **Then add the twist:** the
     situation that makes it harder than it sounds, so the reader recognizes
     their predicament and sees why the skill matters.
     - **Where the twist comes from:** ask "when does the obvious approach
       fail here?" The answer is in the episode's stall or pivot: the call
       failed *only from one client*, the bug showed *only in one
       environment*, tuning had *stalled*, workers sat idle *while jobs
       queued*. Design and writing episodes have them too: the design kept
       growing *after each round added options*, the proposal met *"the current
       tool seems enough"*, the reply needed *evidence*.
     - **A twist is what the stuck person sees, not the cause.** Test: could
       they say it before knowing the answer? "Matching invisible text" passes;
       "broken by a hidden accessible label" is the mechanism.
     - **Shapes that carry a twist:** `…-only-from-X`, `…-only-in-X`,
       `…-while-X`, `…-after-X`, `…-before-X`, `…-with-X`, `…-on-X`. For
       example `debug-calls-failing-only-from-one-client`,
       `fix-failure-only-in-one-environment`,
       `beat-best-result-after-tuning-stalls`,
       `answer-design-review-questions-with-evidence`.
     - **Names that read as obvious or as everything:** a goal
       (`pass-high-stakes-review`, `beat-state-of-the-art`), a chore
       (`reply-to-design-questions`), a bare activity
       (`check-if-service-is-down`, `fix-breakage-after-change`), or an
       adjective every case wants (`…-readers-can-follow`, `…-clearly`).
     - **Keep it to about seven words;** the description carries the rest.

     Never the mechanism (`effective-vs-declared-state` meant
     nothing until you knew the answer) or the incident's symptom
     (`same-design-renders-differently` read as one incident). Step 6's name
     comparison picks among candidates.
   - **A folder name a request or tutorial gives you is only a path:** keep the
     path, put the task name in `name:`, and say which name you chose and why.
     Links, the reviewer's path and the link check use that folder; the heading,
     `skillName` (step 7) and any install folder use the `name:`.
   - **Use the standard skill format.** The file starts with front matter and
     nothing before it: a `---` line, `name:`, `description:`, a `---` line,
     then the `# ` heading. No other front matter keys. **No `: ` (colon,
     space) or ` #` in the description:** YAML reads them as a new key or a
     comment and the skill won't load. Use a comma or a dash instead.
   - **Write the description** the way curated skills read: **"Use when
     <the problem, as the stuck person sees it>, to <what the skill does, the
     method in one clause>."** For example: "Use when reviewing a plan's UI and
     UX design before building it, to rate and fix information hierarchy,
     interaction states, … one decision at a time." After that sentence, the
     symptoms across the whole family, the phrases the person typed last time
     ("beta is down") and any exact error text people paste ("503 no healthy
     upstream"). End with what it's not for. At most **300 characters** (the
     Skill Center cuts longer ones). No product, lab or domain nouns. When a
     reviewer wants a common search word added ("race condition") and another
     says it misfires, the word people type wins; prevent the misfire with the
     "not for" clause.
   - **Map the family and its branches,** as a table: each setting that shares
     the mechanism, and whether the incident's fix applies there. Every branch
     where it would be wrong goes in "when not to use" **with the policy that's
     right there:** "drop repeats by event id" is wrong for two real purchases
     of the same item (use an idempotency key per purchase) and for a refund
     that arrives before its charge (hold it until the charge lands). Put at
     least one counterexample that looks similar but is out of scope in "when
     not to use" too.
   - **Write out every case** when the mechanism depends on order, repetition or
     input: each place the work writes (success, failure, cleanup) against each
     order or input it can meet, with both outcomes on each side (the newer
     work succeeding or failing, and the older), one row per pair in the
     verification table, or
     a line on why it can't happen. The missing pairs are where the next bug is
     (for a retried delivery: "the original fails after the retry succeeded").
   - **State each move as a principle plus a decision rule,** shown in at least
     two settings other than the incident (a web API and a batch job; a deploy
     and a CI-only failure). If you can't, it's not a principle yet: climb
     again.
   - **Every check runs without the incident's own tools.** If a probe used
     something only the incident had (a lab's buttons, an internal admin page),
     say how to get the same control elsewhere: request interception, a fake
     service, a deferred promise, two transactions committed in a chosen order.
   - **Keep it self-contained and short.** No links into local folders; name the
     evidence instead. No rules about this session (upload approval) and no
     review notes or scores: those go in the presentation (step 6). Aim for
     under about 150 lines; if it runs over, cut prose and the worked example
     first, never a table row.

   **The test:** delete every proper noun, service name and date. If what's left
   would help a stranger on a different system with the same class of problem,
   it's a method; if it reads as a timeline, climb again. **Stop climbing** when
   the mechanism no longer drives specific checks: "read the logs and run the
   tests" is past the class, so come back down to the mechanism.

   **Shape it by kind:**
   - **fix:** open with **"The first five minutes"**: the moves in the order
     that would have saved the afternoon, starting with the check that rules out
     look-alikes, so the skill says early when it doesn't apply. Put a short code
     snippet of the fix near the top when there is one. Then the diagnostic
     table (symptom → likely class → check that tells them apart), mitigations
     in priority order, traps, how to prove the fix, the prevention check (the
     guard that stops it shipping again), the "when not to use" table, and the
     evidence: the cases the episode actually ran, with the rest
     marked guidance. The incident goes last as the worked example, at most a
     quarter of the skill, with its real numbers. Stack-specific commands go in
     a short "on our stack" block. If a project skill already covers the system,
     propose only the missing specifics as an insert there.
   - **polish:** the recipe, climbed the same way (why did that draft land?),
     then the taste rules that finished it.
6. **Be honest about partial wins.** Solved by someone else, or not at all, it
   can still be a lesson, labeled as one.

## Step 4: the lessons (corrections)

```bash
grep -E "\(C\)" "$W/tp.txt"        # (C) = a correction or pushback
python3 "$S" --days "$C" "${SCOPE[@]}" --ids p73,p86,p150,p187   # check spread; same window and scope as tp.txt
```

Group by the lesson, not the topic ("too long", "shave 20%" are one lesson), and
name it as the rule in their words. Count **days**, not sessions, and drop
lessons confined to one day. Fold a lesson into a skill when it's about that
work; keep it as a standalone rule when it spans projects.

## Step 5: the rules check

Compare what each tool in the scope is already told: the repo's `CLAUDE.md` and
`AGENTS.md`, the global `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`,
`.cursor/rules`, installed skills (`~/.claude/skills`, `~/.codex/skills`, the
repo's `.claude/skills`) and, with MassifyAI connected, `skills_find_for_task`.
A win already saved as a skill is a good sign: "you already turned this one into
`deploy-rollback`".

## Step 6: test, review, then present

### Test and review each draft with fresh eyes

You wrote the draft from the episode, so you read the episode into it; naming,
the family's branches and counterexamples are exactly what the author misses.

**Every check below runs in a new context-free subagent:** never a fork or any
mode that inherits this conversation. Use a read-only agent type where the host
has one, and tell it to read the whole file (some read only excerpts by
default). Give it only what the check names: never the episode, the prompts or
your reasoning. Run the checks in the order below, one check at a time, each
for all drafts in parallel in one message. If you
can't start a context-free subagent, skip the checks, write "not reviewed", and
never run them yourself and call it fresh.

0. **Pick the name by comparison.** Write three candidates: the bare task, and
   two with different twists. Give one subagent only the candidates, the good
   and bad examples from step 3.5, and a few curated names near the topic
   (`skills_list`, source curated, with `text` set to a key word; offline, the
   examples alone): "Which best balances being general enough to reuse with
   being specific enough to feel worth loading? Give a better one if all are
   weak." Take its pick or its better name, rewrite the description's "Use when"
   clause to match, and let the name test (next) check it.
1. **The name test.** Give one subagent only the `name`: "Open no files and look
   nothing up. Judging from the name alone, guess in one sentence what problem
   this skill is for, and in one more what situation would make someone reach
   for it." (Asked without "guess", agents refuse it as a lookup.) If the
   problem doesn't match the description's "Use when" clause, or the situation is just
   the bare activity, rename (step 3.5) first.
2. **The trigger test.** Write eight requests that should load the skill, in
   other people's words and stacks, none using the incident's nouns, drawn
   mostly from the family table's *other* settings (requests from the
   incident's own setting can't show the class is drawn too narrow), and four
   look-alikes that shouldn't. For a repeated-delivery skill: "the welcome email
   went out twice", "a retry charged the customer twice"; a look-alike: "two
   separate purchases of the same item". Shuffle them into one list without
   saying which is which, and give a subagent only the `name`, the
   `description` and the list: "For each request, would you load this skill?
   Yes or no, one line each." The bar: at least 7 of 8 found and 0 of 4 false.
   Below it, change the name or description and retest with a new subagent, at
   most two rounds, and report the last result. Skip it for a first skill
   (step 2b).
3. **The review.** The brief: "You are reviewing a skill you did not write. It
   was extracted from one incident; assume it is overfit to it. Read all of
   `<absolute path of the draft>` and nothing else; run no command and edit
   nothing. Judge the `name:` field; the folder name may be fixed by the
   request. Score it 0 to 10 as a senior engineer judging its use to a
   stranger, where 9 means you'd ship it, on: (1) found by the right requests;
   (2) no misfires on look-alikes; (3) the right fix across the class, with
   exclusions that say what to do instead; (4) works without the incident's own
   tools; (5) covers every order, timing or input; (6) honest about what was
   proven; (7) no padding. Then give at most five findings from the lowest
   scores, most severe first, each with the quoted line, a concrete scenario and
   its wrong outcome, and the smallest fix." For a first skill, replace the
   first two sentences with "It was built from one repository's files and is
   meant to be specific to that work; flag only what is wrong or missing for
   it," and drop criteria 4 and 5.
4. **Fix what holds up,** in one pass per draft; write one line for each
   finding you reject. If an accepted fix changed a check, the name, the
   description or a "when not to use" branch, run **one more** review with a new
   subagent, and fix again. Stop after two rounds; report any score still under
   9 with its criterion.
5. **The final trigger run.** If the name or description changed after the last
   trigger test, run it once more with a new subagent on the final text, and
   make no more edits to either afterwards. If it falls below the bar, report
   that result as it is rather than editing again. The result you report is
   always for the words being shipped.

If a fix renames the skill, rename its folder now (unless the path was given);
nothing is linked yet.

### Present: the bug first, one block per skill

Open with the wins in one line of real numbers (the first line of `--episodes`),
over the look-back used:

> In the last 90 days you fought 75 problems to a fix, made 91 breakthroughs and
> polished 14 results until they were right. Here are the three worth keeping:
> two bugs, starting with the one you'll remember, and one breakthrough.

With a first skill instead, open with what it rests on, never zero counts: "Your
history here is still short, so here's a first skill for your design work, built
from your design system notes, and a reviewer for everything you ship." In
episode mode, open with one line naming the episode.

Then one block per skill, recognition first:

> **1. Skill name: `broke-after-change-triage`**
>
> - **What happened (extracted from a Claude Code session):** On Sep 29, 2026,
>   beta's sign-in service went down right after a migration merged; every call
>   returned `503 no healthy upstream`, and it stayed down after the fix because
>   another deploy shipped the old build.
> - **The core moves that solved it:** `503 no healthy upstream` meant no pod
>   ever became ready, so the cause was in the newest pod's startup log, not the
>   request path; …
> - **Covers / not for:** anything that breaks right after a change (a deploy, a
>   CI-only failure, a staging-only bug) / an outage with no recent change.
> - **The SKILL.md file:** [broke-after-change-triage/SKILL.md](.mined-skills/broke-after-change-triage/SKILL.md)
>   (a draft, not installed; name test passed; trigger test 8/8 found, 0/4 false
>   on the final text; fresh review: 2 rounds, 10 findings, 9 fixed, 1 rejected
>   because …).

- **The heading is the skill name only:** no date, duration or count.
- **What happened** names the source tool (`claude` → Claude Code, `codex` →
  Codex; say so if the story spans both) and opens with the date as "Mon D,
  YYYY". One or two sentences with the symptom in their words: this is the
  recognition line, so make it specific.
- **Core moves are insights, not a checklist:** three to five, each *signal →
  what it really means → what to do*, with a real number and the person's own
  pivots among them. The test: would a senior engineer who wasn't there learn
  something? "Localize the failing component" fails it; rewrite until each line
  carries a mechanism, a trap or a decision rule this episode taught. The same
  bar applies to the draft's first five minutes. No separate "lessons learned"
  line.
- **Covers / not for:** the class the method reaches, and its counterexample.
- **The file link** follows "Drafts and links". Say "not installed", then the
  test and review results, which live here, not in the skill. Check every link
  before presenting. If the host can open a file pane, open the first draft; if
  it can send files, attach the drafts. Never paste a whole SKILL.md.

Then at most three lessons, one line each, with their checked spread and the
exact rule text.

**Always offer the Fresh Eyes Reviewer,** an agent profile for every kind of
work. Draft it to `.mined-skills/fresh-eyes-reviewer/PROFILE.md` (linked the same
way) and present it as one block:

> **Agent profile: Fresh Eyes Reviewer**
>
> - **What it does:** before you ship, it reviews your work with a subagent on a
>   clean context, and reports blocking issues apart from suggestions.
> - **What it checks, for your work:** *(one line: the criteria below for their
>   kind of work)*
> - **The profile:** [fresh-eyes-reviewer/PROFILE.md](.mined-skills/fresh-eyes-reviewer/PROFILE.md)

`PROFILE.md` holds the name, a one-line specialty, these instructions and the
criteria for their work, adapted with their standards from steps 3 and 4:

> When asked to review work, don't review it yourself: you share the author's
> context and assumptions. Start an adversarial subagent reviewer with a clean
> context, and give it only the work and the criteria below, not the
> conversation. It reviews as a newcomer would. For every issue it gives the
> concrete case where it fails and what happens then; if it can't show one, it
> isn't an issue. Report its blocking issues first, then suggestions, marked
> optional. Don't rewrite what you weren't asked to.

Criteria: **code**, correctness, permissions checked on the server, data and
migrations, tests that fail if the change is reverted; **design**, usability,
accessibility, consistency with the design system, every state specified;
**writing**, claims backed, structure, the audience's questions answered;
**data or research**, numbers that reconcile, joins that don't duplicate,
conclusions the data supports; **product**, the decision and non-goals, a success
metric, open questions, edge cases owned; **anything else**, whether it does
what it set out to do, for whom, and what would make it fail. Add any step 4
lesson about reviewing. The profile itself isn't reviewed.

Finish with:

- **The proof:** "Next time it happens, paste the error or say 'beta is down' in
  any session, in any of your agents, and it starts from the first five minutes
  instead of the first theory." For a first skill: "Next time you start in this
  repository, your agent knows how to build and test it from the first prompt."
- **The ask, as the last line and in bold,** never buried in a paragraph. With
  MassifyAI connected (`whoami`, `skills_save` available): "They'd go to your
  project's Skill Center, where everyone in your project, and their agents, can
  use them. **Say *upload* and I'll add all three and the Fresh Eyes Reviewer,
  name the ones you want, say *just for me* to keep them private, or say *don't
  save* and I'll delete the drafts.**" Count what you actually have, the
  reviewer alone included. Without MassifyAI: "**Say *save* and I'll install all
  three and the reviewer for your agents, name the ones you want, or say *don't
  save* and I'll delete the drafts.**" Every choice that ends the run is in the
  bold line, so declining never takes a typed-out "no".

## Step 7: save what they approve

***Don't save*** (or any no to the ask, however it's worded): save, upload and
install nothing, and write no lessons. Then delete `.mined-skills/` with its
`.work/` prompts and drafts, and say in one line that nothing was kept and the
drafts are deleted. Don't offer them again this session.

**With MassifyAI connected, upload to the Skill Center.** On a yes:

- **Check each name first** (`skills_list` with `text` set to the name, or
  `skills_find_for_task`). If one exists, saving would replace it or propose a
  new version, so ask: "**Say *update* to make this a new version of your
  `<name>`**, or give me a new name." Never overwrite silently.
- **Scrub once more, then `skills_save`:** `userRequested: true`,
  `sanitized: true`, `skillName` the `name:`, a new `captureId` per skill (the
  same one on a retry), and a one-line `reason` saying it was mined from their
  own sessions. Scope `project` for *upload*, `personal` for *just for me*. A
  lone SKILL.md goes as `content`; a folder with other files goes without
  `content`, uploaded with the returned `folderCommand` in a subshell,
  `( <folderCommand> )`, since it starts with a `cd`.
- **Link each one by its receipt.** Call `whoami` once for `consoleUrl`; with
  none, say where the skills are and give no link.
  - `published`: link `[<name>](<consoleUrl>/skills/<skillId>)` with the
    receipt's `skillId`. Never build a link from `suggestionId` or
    `newVersionOf`.
  - `pending_review`: it waits under **To be Approved**; link
    `<consoleUrl>/skills?view=approvals` so it doesn't look like a failed upload.
  - A refusal: quote its reason in one line. `SKILL_NAME_TAKEN` means someone
    else has that name: offer a new one. Otherwise offer the local save below.
  - Finish with `<consoleUrl>/skills`.
- **The Fresh Eyes Reviewer, if kept:** look for an existing one
  (`agents_list`) and offer to update it rather than create a second. Then
  `agents_save`: `userRequested: true`, a new UUID `captureId`, one profile
  named "Fresh Eyes Reviewer" with the draft's instructions
  (`instructionsOrigin: "session"`, `profileId` when updating), the repository as
  `owner/name` under `repos` when there is one (from `git remote get-url origin`,
  never a local path), and `visibility: "personal"` for *just for me*. Save it on
  its own, with no skills inside. Report anything waiting under **To be
  Approved**.
- **Nothing else to install:** their agents find these through MassifyAI.

**Without MassifyAI, or to keep them local:** save the reviewer as a skill named
`fresh-eyes-review` (with `name:` and a `description`: "Use when work is about
to ship, to review it with a clean-context subagent that never saw the author's
reasoning"), and each skill, scrubbed, into every
agent's skills folder the person uses (from `--sources`; in episode mode, see
its Order bullet): `~/.claude/skills/<name>/`,
`~/.codex/skills/<name>/`, `~/.agents/skills/<name>/` (shared by several agents),
or the repo's `.claude/skills/`. For a tool whose location you're unsure of,
check its docs.

**Either way:** add lessons as exact lines to each tool's instructions (the repo's
`CLAUDE.md`, `AGENTS.md` and `.cursor/rules/` for project lessons, the global
files for lessons that span projects), asking first: these are their files.
Then delete `.mined-skills/` with its `.work/` prompts once the approved ones are
saved.
