import type { BlenderJob } from '../types'

// `blender`, `Blender`, `blender.exe`, `/Applications/Blender.app/Contents/MacOS/Blender`
const BLENDER = /(^|[\s;&|(`/'"=])blender(\.exe)?(?=[\s'"]|$)/im
const WORKFLAGS = /\s(-b|--background|-a|--render-anim|-f|--render-frame|-P|--python|--python-expr)(\s|$)/

/** Whether a shell command runs Blender to do work (not `blender --version`). */
export function isBlenderWork(command: string): boolean {
  return BLENDER.test(command) && WORKFLAGS.test(` ${command} `)
}

/** Whether a script's text calls Blender, by name or by path. */
export function mentionsBlender(text: string): boolean {
  return BLENDER.test(text)
}

/**
 * The script files a command runs (`./bake.sh`, `bash bake.sh`), up to 3,
 * each taken from the folder a `cd` earlier in the command moved to.
 */
export function scriptPaths(command: string, home: string | null = null): string[] {
  // `~/x`, `$HOME/x` and `${HOME}/x` name the home folder, when it is known
  const expand = (w: string) =>
    home ? w.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, home.replace(/\/+$/, '')) : w
  const words = shellWords(command)
  const found: string[] = []
  let base = ''
  for (let i = 0; i < words.length && found.length < 3; i += 1) {
    const w = expand(words[i] ?? '')
    if (w === 'cd' && i + 1 < words.length) {
      const dir = expand(words[i + 1] ?? '').replace(/\/+$/, '')
      if (!/^[;&|]/.test(dir) && !dir.includes('$') && !dir.startsWith('~')) {
        base = dir.startsWith('/') || base === '' ? dir : `${base}/${dir}`
      }
      i += 1
      continue
    }
    const isScript = /\.(sh|bash|zsh|command)$/.test(w) || /^\.{1,2}\//.test(w)
    if (!isScript || /(^|\/)blender(\.exe)?$/i.test(w)) continue
    found.push(base !== '' && !w.startsWith('/') ? `${base}/${w}` : w)
  }

  return found
}

/** A log file the command already writes Blender's output to, if any. */
export function existingLog(command: string): string | null {
  const m =
    /\btee\s+(?:-a\s+)?(['"]?)([^\s;&|'"]+)\1/.exec(command) ??
    /(?:^|[^0-9&])>>?\s*(['"]?)([^\s;&|'"]+\.(?:log|txt|out))\1/.exec(command)

  return m?.[2] ?? null
}

function frameList(spec: string): number | null {
  let n = 0
  for (const part of spec.split(',')) {
    const r = /^(\d+)\.\.(\d+)$/.exec(part)
    if (r) n += Math.max(0, Number(r[2]) - Number(r[1]) + 1)
    else if (/^[+-]?\d+$/.test(part)) n += 1
    else return null
  }

  return n || null
}

/**
 * Splits a shell command into words, as the shell does for quoting: text in
 * '…' or "…" stays in one word, and an unquoted `|`, `||`, `&&`, `&`, `;` or
 * newline is a word of its own.
 */
export function shellWords(command: string): string[] {
  const words: string[] = []
  let word = ''
  let hasWord = false
  let quote: '"' | "'" | null = null
  const end = () => {
    if (hasWord) words.push(word)
    word = ''
    hasWord = false
  }

  for (let i = 0; i < command.length; i += 1) {
    const c = command[i] ?? ''
    if (quote !== null) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < command.length) word += command[++i]
      else word += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      hasWord = true
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[++i]
      hasWord = true
    } else if (c === ' ' || c === '\t') {
      end()
    } else if (c === '\n' || c === ';' || c === '|' || c === '&') {
      end()
      const two = command.slice(i, i + 2)
      if (two === '||' || two === '&&') {
        words.push(two)
        i += 1
      } else {
        words.push(c === '\n' ? ';' : c)
      }
    } else {
      word += c
      hasWord = true
    }
  }
  end()

  return words
}

/**
 * How many frames the command renders, read from Blender's own arguments:
 * the words after `blender`, up to the next `|`, `;`, `&&` or `||` outside
 * quotes, so `rm -f` or `tail -3` around it is not read. Null when it cannot
 * be told (e.g. `-a` with the scene's own range).
 */
export function frameCount(command: string): number | null {
  const words = shellWords(command)
  const at = words.findIndex(w => /(^|\/)blender(\.exe)?$/i.test(w))
  if (at === -1) return null
  const argv: string[] = []
  for (const w of words.slice(at + 1)) {
    if (/^(\||\|\||&&|&|;)$/.test(w)) break
    argv.push(w)
  }
  let start: number | null = null
  let end: number | null = null
  let step = 1
  let total: number | null = null
  let hasAny = false

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] ?? ''
    const v = argv[i + 1] ?? ''
    if (a === '-s' || a === '--frame-start') start = Number(v)
    else if (a === '-e' || a === '--frame-end') end = Number(v)
    else if (a === '-j' || a === '--frame-jump') step = Math.max(1, Number(v) || 1)
    else if (a === '-f' || a === '--render-frame') {
      const n = frameList(v)
      hasAny = true
      if (n === null) return null
      total = (total ?? 0) + n
    } else if (a === '-a' || a === '--render-anim') {
      hasAny = true
      if (start !== null && end !== null && end >= start) {
        total = (total ?? 0) + Math.floor((end - start) / step) + 1
      } else {
        return null
      }
    }
  }

  return hasAny ? total : null
}

/** `01:02.50` or `1:01:02.50` to seconds. */
export function clock(text: string): number | null {
  const parts = text.trim().split(':').map(Number)
  if (parts.some(Number.isNaN) || parts.length < 2) return null
  const sec = parts.reduce((sum, p) => sum * 60 + p, 0)

  // a bake prints `Time:498952:22:24.52`: no frame takes a week
  return sec > 7 * 24 * 3600 ? null : sec
}

/** Folds new lines of Blender's output into the job. */
export function applyLines(job: BlenderJob, lines: string[], now: number): BlenderJob {
  const next = { ...job }

  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') continue

    // the wrapped command's own exit status, written to the log alone
    const exit = /^BLENDER_ETA_EXIT\s+(\d+)$/.exec(line)
    if (exit) {
      next.status = exit[1] === '0' ? 'done' : 'failed'
      continue
    }

    // progress a script reports itself: `BLENDER_ETA 3/12 room 2:2`
    const marker = /^BLENDER_ETA\s+(\d+)\s*\/\s*(\d+)\s*(.*)$/.exec(line)
    if (marker) {
      next.usesMarkers = true
      next.framesDone = Number(marker[1])
      next.total = Number(marker[2]) || null
      next.unitLabel = marker[3]?.trim() || null
      next.markerAt = now
      next.curFrame = null
      next.curElapsed = null
      next.curRemaining = null
      next.curFraction = null
      next.curSeenAt = null
      next.lastLine = line.slice(0, 160)
      if (next.total !== null && next.framesDone >= next.total && !next.isScript) next.status = 'done'
      continue
    }

    const fra = /^Fra:\s*(-?\d+)/.exec(line)
    if (fra && next.usesMarkers) {
      // the script's own steps count; Blender's frame lines are detail
      next.lastLine = line.slice(0, 160)
      continue
    }
    if (fra) {
      const frame = Number(fra[1])
      if (frame !== next.curFrame) {
        next.curFrame = frame
        next.curRemaining = null
        next.curFraction = null
      }
      const t = /\|\s*Time:\s*([\d:.]+)/.exec(line)
      if (t?.[1]) next.curElapsed = clock(t[1])
      const rem = /\|\s*Remaining:\s*([\d:.]+)/.exec(line)
      if (rem?.[1]) next.curRemaining = clock(rem[1])
      const s =
        /Sample\s+(\d+)\s*\/\s*(\d+)/i.exec(line) ??
        /Rendering\s+(\d+)\s*\/\s*(\d+)\s+samples/i.exec(line) ??
        /Tile\s+(\d+)\s*\/\s*(\d+)/i.exec(line)
      if (s && Number(s[2]) > 0) next.curFraction = Number(s[1]) / Number(s[2])
      next.curSeenAt = now
      next.lastLine = line.slice(0, 160)
      continue
    }

    const done = /^Time:\s*([\d:.]+)\s*\(Saving/.exec(line)
    if (done) {
      const sec = clock(done[1] ?? '')
      next.framesDone += 1
      if (sec !== null) {
        next.frameTimeSum += sec
        next.frameTimeCount += 1
      }
      next.curFrame = null
      next.curElapsed = null
      next.curRemaining = null
      next.curFraction = null
      next.curSeenAt = null
      continue
    }

    // a script may run Blender many times: it ends with its own exit
    if (/^Blender quit\b/.test(line) && !next.isScript) {
      next.status = next.status === 'failed' ? 'failed' : 'done'
      continue
    }

    if (next.isScript && !/^(Fra:|Blender quit|Read blend|Info:|Warning:)/.test(line)) {
      next.lastLine = line.slice(0, 160)
      continue
    }

    if (/^(Error|Unable to open|Warning: Unable to open)\b/i.test(line)) {
      next.lastLine = line.slice(0, 160)
    }
  }

  return next
}

/** Seconds left for the job, or null when it cannot be estimated yet. */
export function estimate(job: BlenderJob, now: number): number | null {
  const elapsed = (now - job.startedAt) / 1000

  if (job.kind === 'mcp') {
    return job.expected === null ? null : Math.max(0, job.expected - elapsed)
  }

  if (job.usesMarkers) {
    // steps the script reported: the mean step so far, less the time the
    // current step has already run
    if (job.framesDone === 0 || job.markerAt === null || job.total === null) return null
    const perStep = (job.markerAt - job.startedAt) / 1000 / job.framesDone
    const inStep = (now - job.markerAt) / 1000

    return Math.max(0, (job.total - job.framesDone) * perStep - inStep)
  }

  const inFrame = job.curFrame !== null
  // Blender is quiet between its lines (4.x prints Remaining once, at the
  // first sample): run the clock on from when the last line was read
  const quiet = job.curSeenAt === null ? 0 : Math.max(0, (now - job.curSeenAt) / 1000)
  const curElapsed = (job.curElapsed ?? 0) + quiet
  let perFrame: number | null =
    job.frameTimeCount > 0 ? job.frameTimeSum / job.frameTimeCount : null
  let curLeft: number | null = null

  if (inFrame) {
    if (perFrame !== null) {
      // a finished frame is the best guide to this one
      curLeft = Math.max(0, perFrame - curElapsed)
    } else if (job.curFraction !== null && job.curFraction > 0.02 && job.curRemaining === null) {
      curLeft = (curElapsed * (1 - job.curFraction)) / job.curFraction
    } else if (job.curRemaining !== null) {
      curLeft = Math.max(0, job.curRemaining - quiet)
      perFrame = (job.curElapsed ?? 0) + job.curRemaining
    }
    if (perFrame === null && curLeft !== null) perFrame = curElapsed + curLeft
  } else if (job.framesDone > 0 && perFrame === null) {
    perFrame = elapsed / job.framesDone
  }

  if (job.total === null) return inFrame ? curLeft : null
  const after = Math.max(0, job.total - job.framesDone - (inFrame ? 1 : 0))
  if (perFrame === null) return null

  return (curLeft ?? 0) + after * perFrame
}

export function duration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return `${m}m ${String(r).padStart(2, '0')}s`

  return `${r}s`
}

/** The fraction done, 0..1, or null when unknown. */
export function progress(job: BlenderJob, now: number): number | null {
  if (job.status === 'done') return 1
  if (job.kind === 'cli' && job.total) {
    return Math.min(1, (job.framesDone + (job.curFraction ?? 0)) / job.total)
  }
  if (job.kind === 'cli' && job.curFraction !== null) return job.curFraction
  if (job.etaSec !== null) {
    const elapsed = (now - job.startedAt) / 1000

    return Math.min(0.99, elapsed / (elapsed + job.etaSec))
  }

  return null
}

export function bar(fraction: number, width = 20): string {
  const filled = Math.round(fraction * width)

  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

/** One line for the status line, the tool row and the pane. */
export function summary(job: BlenderJob, now: number): string {
  const frames =
    job.kind === 'cli' && job.usesMarkers
      ? `${job.framesDone}/${job.total ?? '?'} done${job.unitLabel ? ` (last: ${job.unitLabel})` : ''}`
      : job.kind === 'cli'
      ? job.framesDone === 0 && job.curFrame === null
        ? 'starting'
        : job.total
        ? `frame ${Math.min(job.total, job.framesDone + (job.curFrame !== null ? 1 : 0))}/${job.total}`
        : job.curFrame !== null
          ? `frame ${job.curFrame}${job.framesDone ? ` (${job.framesDone} done)` : ''}`
          : job.framesDone
            ? `${job.framesDone} frames done`
            : 'starting'
      : 'running'
  if (job.status !== 'running') {
    const took = duration(((job.endedAt ?? now) - job.startedAt) / 1000)

    const count = job.usesMarkers ? `${job.framesDone}/${job.total ?? '?'} steps` : `${job.framesDone} frames`

    return `${job.status} in ${took}${job.kind === 'cli' && job.framesDone ? ` · ${count}` : ''}`
  }
  const left =
    job.etaSec === null
      ? 'estimating…'
      : `~${duration(job.etaSec)} left${job.kind === 'cli' && job.total === null && job.curFrame !== null ? ' (this frame)' : ''}`

  return `${frames} · ${left} · ${duration((now - job.startedAt) / 1000)} elapsed`
}
