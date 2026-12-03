import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BlenderJob } from '../types'
import {
  applyLines,
  bar,
  estimate,
  existingLog,
  frameCount,
  isBlenderWork,
  mentionsBlender,
  scriptPaths,
  progress,
  summary,
} from './parse'

const PANE = 'blender-eta'
const LOG_DIR = '/tmp/claude-blender-eta'
/** A background job whose log has not grown for this long is marked stale. */
const STALE_MS = 15 * 60 * 1000
/** A script (a bake) may print nothing for a long step: wait this long */
const SCRIPT_STALE_MS = 6 * 60 * 60 * 1000

/** How long a job may go quiet before it is marked stale. */
function staleAfter(job: BlenderJob): number {
  if (job.usesMarkers && job.markerAt !== null && job.framesDone > 0) {
    // three of its own steps, and never less than the usual wait
    const perStep = (job.markerAt - job.startedAt) / job.framesDone

    return Math.max(STALE_MS, 3 * perStep)
  }

  return job.isScript ? SCRIPT_STALE_MS : STALE_MS
}

/** Whether a script the command runs calls Blender; read from its first 64 KiB. */
async function runsBlenderScript($: EngineInterface, command: string): Promise<boolean> {
  let home: string | null = null
  try {
    home = (await $.env.get('HOME')) ?? null
  } catch {
    // no home folder known: `~` paths are skipped
  }
  for (const path of scriptPaths(command, home)) {
    try {
      const text = await $.fs.read(path, { offset: 0, length: 65536 })
      if (typeof text === 'string' && mentionsBlender(text)) return true
    } catch {
      // not a file here (a path relative to a `cd` in the command): skip it
    }
  }

  return false
}
const jobs = atom({ plugin: 'blender-eta', key: 'jobs' } as const, [], {
  shape: 'jobs-3',
})

/** The log the plugin makes for a call when the command writes none itself. */
function ownLog(id: string): string {
  return `${LOG_DIR}/${id.replace(/[^\w-]/g, '')}.log`
}

/**
 * Deletes the job's log once it has ended, when the plugin made it. A log the
 * command writes itself (`> render.log`) is the person's and stays.
 */
async function cleanUp($: EngineInterface, job: BlenderJob) {
  if (job.logPath === null || job.logPath !== ownLog(job.id)) return
  try {
    await $.fs.remove(job.logPath)
  } catch {
    // already gone, or not ours to remove: nothing else depends on it
  }
}

function newJob(id: string, label: string, now: number): BlenderJob {
  return {
    id,
    toolUseId: id,
    label: label.slice(0, 80),
    kind: 'cli',
    status: 'running',
    startedAt: now,
    endedAt: null,
    logPath: null,
    offset: 0,
    partial: '',
    lastGrowthAt: now,
    total: null,
    framesDone: 0,
    curFrame: null,
    curElapsed: null,
    curRemaining: null,
    curFraction: null,
    curSeenAt: null,
    frameTimeSum: 0,
    frameTimeCount: 0,
    expected: null,
    etaSec: null,
    lastLine: '',
    isScript: false,
    usesMarkers: false,
    markerAt: null,
    unitLabel: null,
  }
}

/** When the tick under way started, or 0: one at a time, and none left stuck */
let tickStartedAt = 0
/** The `debugLog` option: write what is shown, tick by tick, beside the log */
let debugLog = false
const shown = new Map<string, string[]>()

/** Adds what the job shows now to its debug log, when the option is on. */
async function record($: EngineInterface, job: BlenderJob, now: number) {
  if (!debugLog) return
  const rows = shown.get(job.id) ?? ['seconds\tetaSec\tstatus\tshown']
  const eta = job.etaSec === null ? '' : job.etaSec.toFixed(1)
  rows.push(`${((now - job.startedAt) / 1000).toFixed(1)}\t${eta}\t${job.status}\t${summary(job, now)}`)
  shown.set(job.id, rows.slice(-5000))
  try {
    await $.fs.write(`${LOG_DIR}/${job.id.replace(/[^\w-]/g, '')}.eta.tsv`, `${rows.join('\n')}\n`)
  } catch {
    // a debug log that cannot be written changes nothing else
  }
}
let hadRunning = false

/** Reads what the job's log gained since the last look. */
async function tail($: EngineInterface, job: BlenderJob, now: number) {
  if (job.kind !== 'cli' || job.logPath === null) return job
  try {
    const { size } = await $.fs.stat(job.logPath)
    const from = size < job.offset ? 0 : job.offset
    if (size === from) return job
    const added = await $.fs.read(job.logPath, {
      offset: from,
      length: Math.min(size - from, 4 * 1024 * 1024),
    })
    const text = job.partial + (typeof added === 'string' ? added : '')
    const lines = text.split(/\r\n|\r|\n/)
    const partial = lines.pop() ?? ''

    return {
      ...applyLines(job, lines, now),
      offset: size,
      partial: partial.slice(-4096),
      lastGrowthAt: now,
    }
  } catch {
    return job // the log is not there yet
  }
}

async function finish(
  $: EngineInterface,
  id: string,
  status: 'done' | 'failed',
) {
  const now = await $.clock.now()
  let ended: BlenderJob | undefined
  await update($, jobs, list =>
    list.map(job => {
      if (job.id !== id) return job
      ended = {
        ...job,
        status: job.status === 'running' ? status : job.status,
        endedAt: now,
        etaSec: 0,
      }

      return ended
    }),
  )
  if (ended?.kind === 'mcp') {
    const key = `mean:${ended.label}`
    const held = ((await $.store.get(key)) ?? { mean: 0, n: 0 }) as {
      mean: number
      n: number
    }
    const took = (now - ended.startedAt) / 1000
    const n = Math.min(held.n + 1, 20)
    await $.store.set(key, { mean: held.mean + (took - held.mean) / n, n })
  }
  if (ended) {
    $.ui.toast(`Blender ${ended.status}: ${summary(ended, now)}`)
    await record($, ended, now)
    await cleanUp($, ended)
  }
}

async function tick($: EngineInterface) {
  const startedAt = Date.now()
  if (tickStartedAt !== 0 && startedAt - tickStartedAt < 5000) return
  tickStartedAt = startedAt
  try {
    const list = await read($, jobs)
    if (!list.some(job => job.status === 'running')) {
      if (hadRunning) $.ui.status(undefined)
      hadRunning = false

      return
    }
    const now = await $.clock.now()
    const fresh = new Map<string, BlenderJob>()
    for (const job of list) {
      if (job.status !== 'running') continue
      let next = await tail($, job, now)
      if (next.status === 'running' && now - next.lastGrowthAt > staleAfter(next)) {
        next = { ...next, status: 'stale', endedAt: now }
      }
      if (next.status !== 'running' && next.endedAt === null) {
        next = { ...next, endedAt: now }
      }
      next = { ...next, etaSec: next.status === 'running' ? estimate(next, now) : 0 }
      fresh.set(job.id, next)
      await record($, next, now)
      if (next.status !== 'running') {
        $.ui.toast(`Blender ${next.status}: ${summary(next, now)}`)
        await cleanUp($, next)
      }
    }
    await update($, jobs, current =>
      current.map(job => {
        const next = fresh.get(job.id)
        // a finish recorded meanwhile by tool.call wins over this tick
        return next && job.status === 'running' ? next : job
      }),
    )
    const running = [...fresh.values()].filter(job => job.status === 'running')
    const shown = running[running.length - 1]
    hadRunning = shown !== undefined
    $.ui.status(
      shown
        ? `Blender${running.length > 1 ? ` (${running.length})` : ''}: ${summary(shown, now)}`
        : undefined,
    )
  } finally {
    if (tickStartedAt === startedAt) tickStartedAt = 0
  }
}

export const register: Register = (on, options) => {
  debugLog = options.debugLog === true

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'blender-eta',
      description: 'Show the Blender jobs pane with time left',
    })
    $.clock.every(1000, () => void tick($))

    return next(e)
  })

  on('command.run', { command: 'blender-eta' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Blender' })

    return { text: 'Blender pane opened.' }
  })

  on('tool.call', async ($, e, next) => {
    const isMcp = e.tool.startsWith('mcp__') && /blender/i.test(e.tool)
    const isDirect = e.tool === 'Bash' && isBlenderWork(e.command)
    const isScript = e.tool === 'Bash' && !isDirect && (await runsBlenderScript($, e.command))
    const isCli = isDirect || isScript
    if (!isMcp && !isCli) return next(e)

    const now = await $.clock.now()
    let job = newJob(e.tool_use_id, isCli && e.tool === 'Bash' ? e.command : e.tool, now)
    let input = e

    if (e.tool === 'Bash' && isCli) {
      const own = existingLog(e.command)
      const logPath = own ?? ownLog(e.tool_use_id)
      job = { ...job, logPath, isScript, total: isScript ? null : frameCount(e.command) }
      if (own === null) {
        // Copy Blender's output to a log the plugin tails; the model still
        // reads the same output and the command keeps its exit status.
        // BLENDER_ETA_LOG names the log, so a script can append its progress
        // lines to it directly, past any grep or pipe that would hold them
        const prep = `mkdir -p ${LOG_DIR} && : > ${logPath} && export BLENDER_ETA_LOG=${logPath}`
        input = {
          ...e,
          command: !isScript && /(^|[;&|(]\s*|\n\s*)blender\s/.test(e.command)
            ? // `blender` runs by name: a function copies its own output to the
              // log before any pipe or redirect the command adds, streams apart
              `${prep}; blender() { command blender "$@" > >(tee -a ${logPath}) 2> >(tee -a ${logPath} >&2); }\n${e.command}`
            : // run through a path, a wrapper (timeout, nice) or a script: copy
              // it all, then note its exit status in the log alone, so a
              // background run is seen to end even if it never says so
              `${prep} && ( ${e.command}\n) 2>&1 | tee -a ${logPath}; BLENDER_ETA_RC=\${PIPESTATUS[0]}; echo "BLENDER_ETA_EXIT $BLENDER_ETA_RC" >> ${logPath}; (exit $BLENDER_ETA_RC)`,
        }
      }
    } else {
      const held = (await $.store.get(`mean:${e.tool}`)) as { mean: number } | undefined
      job = { ...job, kind: 'mcp', expected: held?.mean ?? null }
    }

    await update($, jobs, list => [...list, job].slice(-20))
    void $.ui.open({ id: PANE, title: 'Blender' })
    void tick($)
    // tick from this call's own hook while it runs, as well as from the
    // session's timer, so the estimate moves during a long call
    const ticker = $.clock.every(1000, () => void tick($))

    const ran = await next(input).finally(() => ticker.cancel())
    const isBackground = e.tool === 'Bash' && e.run_in_background === true
    if (ran.deny !== undefined) {
      await update($, jobs, list => list.filter(one => one.id !== job.id))
    } else if (!isBackground) {
      // read the last of the log before marking the job done
      const last = await tail($, (await read($, jobs)).find(one => one.id === job.id) ?? job, await $.clock.now())
      await update($, jobs, list => list.map(one => (one.id === job.id ? { ...last, status: one.status } : one)))
      await finish($, job.id, ran.isError === true ? 'failed' : 'done')
    }

    return ran
  }).catch(($, e, next) =>
    // never let a fault here stop the tool: run it as it was asked
    next(e),
  )

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const list = await read($, jobs)
    const job = list.find(one => one.toolUseId === e.props.tool_use_id)
    if (!job) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const fraction = progress(job, now)

    return (
      <Box flexDirection="column">
        {await next(e)}
        <Text dimColor={job.status !== 'running'}>
          {fraction !== null ? `${bar(fraction, 16)} ${Math.round(fraction * 100)}% · ` : ''}
          {summary(job, now)}
        </Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const list = await read($, jobs)
    const now = await $.clock.now()
    const width = Math.max(10, Math.min(30, (e.props.bodyColumns ?? 40) - 10))

    return (
      <Box flexDirection="column">
        {list.length === 0 && (
          <Text dimColor>No Blender jobs yet. They show here when Claude runs Blender.</Text>
        )}
        {[...list].reverse().map(job => {
          const fraction = progress(job, now)

          return (
            <Box flexDirection="column" marginBottom={1}>
              <Text bold={job.status === 'running'} dimColor={job.status !== 'running'}>
                {job.status === 'running' ? '▶' : job.status === 'done' ? '✓' : '✗'} {job.label}
              </Text>
              {fraction !== null && (
                <Text>
                  {bar(fraction, width)} {Math.round(fraction * 100)}%
                </Text>
              )}
              <Text>{summary(job, now)}</Text>
              {job.lastLine !== '' && job.status === 'running' && (
                <Text dimColor>{job.lastLine}</Text>
              )}
            </Box>
          )
        })}
      </Box>
    )
  })
}
