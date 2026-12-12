// liaison-delivery: the MassifyAI liaison urgent watcher, moved into the engine.
//
// Today `liaison watch <id8>` is a background shell task: it polls <root>/<id8>/urgent, exits when
// the file appears, and that exit costs the session two model calls (the task notification, then
// the re-arm whose result carries the mail). This mod polls the same file on the engine's clock and,
// when the session is idle, runs liaison's own `deliver` (so filing is identical: new/ -> delivered/,
// urgent removed) and submits the delivered text as ONE prompt. One model call, nothing to re-arm.
// While a main-loop turn is running it does nothing: the PostToolUse `deliver` hook folds the mail
// into the next tool result at zero added calls, as it does today.
//
// The prompt is plugin-framed, never `asUser`: mail from other people is data, and liaison's own
// header says so. No approval counts through this route.
//
// Known gap: a module reload between `deliver` (mail moved to delivered/) and `$.prompt.submit`
// loses that one wake; the mail stays readable in <root>/<id8>/delivered/.
import type { Register } from 'claude-code'

// Unset options are resolved per machine at session.start, from the liaison folder: MASSIFYAI_LIAISON_HOME
// when set (an absolute path, as liaison itself requires), else ~/.massifyai-liaison. Root from
// MASSIFYAI_LIAISON_ROOT, else <folder>/mail; the script is setup's copy, <folder>/app/liaison.mjs; node from PATH.
const DEFAULTS = { pollMs: 2000 }
const RUN_TIMEOUT_MS = 5000
const FAILS_BEFORE_BACKOFF = 3
const BACKOFF_TICKS = 5
// A main-loop turn whose turn.complete never arrived stops counting as busy after this long.
// Harmless if wrong: prompt.submit queues behind a running turn, and deliver's rename means the
// hook and this mod never both deliver one message.
const STALE_TURN_MS = 30 * 60 * 1000

const str = (v: unknown, d: string) => (typeof v === 'string' && v !== '' ? v : d)

// One line per event into <mailbox>/wake.log, so a soak can be scored without a transcript read.
// $.fs has write but no append: read, add a line, write back. Never throws into the caller.
const logWake = async ($: any, box: string, line: string) => {
  const file = `${box}/wake.log`
  try {
    let old = ''
    try {
      old = await $.fs.read(file)
    } catch {}
    await $.fs.write(file, `${old}${new Date().toISOString()} ${line}\n`)
  } catch {}
}

export const register: Register = (on, options) => {
  let root = str(options.root, '')
  let liaison = str(options.liaison, '')
  const nodeArgv = str(options.node, '') ? [str(options.node, '')] : ['/usr/bin/env', 'node']
  const pollMs = typeof options.pollMs === 'number' && options.pollMs >= 100 ? options.pollMs : DEFAULTS.pollMs

  const turns = new Map<string, number>() // main-loop turnId -> started at (Date.now of the module)
  let delivering = false
  let fails = 0
  let skip = 0
  let tick: { cancel: () => void } | null = null

  const busy = () => {
    const now = Date.now()
    for (const [id, at] of turns) if (now - at > STALE_TURN_MS) turns.delete(id)
    return turns.size > 0
  }

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) turns.set(e.turnId, Date.now())
    return next(e)
  })

  // Every reason ends the turn: answer, aborted, refusal, error.
  on('turn.complete', ($, e, next) => {
    if (e.agentId === undefined) turns.delete(e.turnId)
    return next(e)
  })

  on('session.end', ($, e, next) => {
    tick?.cancel()
    tick = null
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    tick?.cancel()
    tick = null
    let sessionId = ''
    try {
      sessionId = await $.session.id()
    } catch {
      return next(e)
    }
    if (!root || !liaison) try {
      const home = (await $.env.get('HOME')) ?? ''
      const set = str(await $.env.get('MASSIFYAI_LIAISON_HOME'), '')
      // A relative MASSIFYAI_LIAISON_HOME is refused by liaison itself, so nothing was set up there: stay quiet.
      if (set && !set.startsWith('/')) return next(e)
      const dir = set ? set.replace(/\/+$/, '') : `${home}/.massifyai-liaison`
      if (!root) root = str(await $.env.get('MASSIFYAI_LIAISON_ROOT'), `${dir}/mail`)
      // Liaison runs from the stable copy setup makes in <folder>/app, and only from there.
      if (!liaison) liaison = `${dir}/app/liaison.mjs`
    } catch {
      return next(e)
    }
    const id8 = sessionId.slice(0, 8)
    const box = `${root}/${id8}`
    // Part of the MassifyAI plugin, so it loads in sessions that never claim a mailbox: say
    // nothing for those, and speak only once this session has one.
    try {
      if (await $.fs.exists(`${box}/new`)) $.ui.status('MassifyAI liaison: watching your inbox')
    } catch {}

    const poll = async () => {
      if (skip > 0) {
        skip--
        return
      }
      if (delivering || busy()) return
      // The urgent file exists only inside a claimed mailbox, so this also covers a claim made
      // after the session started.
      if (!(await $.fs.exists(`${box}/urgent`))) return
      delivering = true
      let text = ''
      try {
        const ran = await $.process.run([...nodeArgv, liaison, 'deliver'], {
          env: { MASSIFYAI_LIAISON_ROOT: root },
          stdin: JSON.stringify({ session_id: sessionId, hook_event_name: 'PostToolUse' }),
          timeoutMs: RUN_TIMEOUT_MS,
        })
        if (ran.exitCode !== 0) throw new Error(`deliver exited ${ran.exitCode}`)
        const out = ran.stdout.trim()
        if (out) {
          const parsed: unknown = JSON.parse(out)
          const ctx = (parsed as { hookSpecificOutput?: { additionalContext?: unknown } })
            ?.hookSpecificOutput?.additionalContext
          if (typeof ctx !== 'string') throw new Error('deliver answered an unexpected shape')
          text = ctx
        }
        fails = 0
      } catch (err) {
        fails++
        if (fails >= FAILS_BEFORE_BACKOFF) {
          skip = BACKOFF_TICKS
          fails = 0
        }
        $.ui.status(`MassifyAI liaison: deliver failed: ${String(err).slice(0, 100)}`)
        await logWake($, box, `deliver-failed ${String(err).slice(0, 100)}`)
        return
      } finally {
        delivering = false
      }
      if (!text) {
        // The PostToolUse hook already took it, or new/ was empty; deliver removed the urgent file.
        $.ui.status('MassifyAI liaison: nothing to deliver')
        await logWake($, box, 'urgent-flag-cleared nothing-to-deliver (hook took it, or new/ empty)')
        return
      }
      // The mail is now in delivered/: submit unconditionally. prompt.submit queues until idle.
      $.ui.status('MassifyAI liaison: woke this session')
      const ids = Array.from(text.matchAll(/^#(\w+) from /gm), m => `#${m[1]}`).join(' ') || '(ids unknown)'
      await logWake($, box, `wake submitted ${ids}`)
      $.prompt
        .submit({
          text: `MassifyAI liaison: new mail in your inbox. Act on it below.\n\n${text}`,
        })
        .then(
          r => {
            if (r.drop !== undefined) {
              $.ui.status(`MassifyAI liaison: wake dropped; mail is in ${box}/delivered/`)
              void logWake($, box, `wake dropped ${ids}`)
            }
          },
          () => {
            $.ui.status(`MassifyAI liaison: wake refused; mail is in ${box}/delivered/`)
            void logWake($, box, `wake refused ${ids}`)
          },
        )
    }

    tick = $.clock.every(pollMs, () => {
      poll().catch(err => {
        delivering = false
        try {
          $.ui.status(`MassifyAI liaison: poll failed: ${String(err).slice(0, 100)}`)
        } catch {}
      })
    })
    return next(e)
  })
}
