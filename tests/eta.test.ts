import { expect, test } from 'claude-code/testing'

import type { BlenderJob } from '../types'
import {
  applyLines,
  estimate,
  existingLog,
  frameCount,
  isBlenderWork,
  summary,
} from '../hooks/parse'

function job(total: number | null): BlenderJob {
  return {
    id: 't', toolUseId: 't', label: 'blender', kind: 'cli', status: 'running',
    startedAt: 0, endedAt: null, logPath: '/x.log', offset: 0, partial: '',
    lastGrowthAt: 0, total, framesDone: 0, curFrame: null, curElapsed: null,
    curRemaining: null, curFraction: null, frameTimeSum: 0, frameTimeCount: 0,
    expected: null, etaSec: null, lastLine: '',
  }
}

test('tells Blender work from other commands', async () => {
  expect(isBlenderWork('blender -b scene.blend -a')).toBe(true)
  expect(isBlenderWork('cd x && /opt/blender/blender --background a.blend -f 1')).toBe(true)
  expect(isBlenderWork('blender --version')).toBe(false)
  expect(isBlenderWork('ls blender-files -a')).toBe(false)
})

test('reads the frame range from the arguments', async () => {
  expect(frameCount('blender -b a.blend -s 1 -e 250 -a')).toBe(250)
  expect(frameCount('blender -b a.blend -s 1 -e 100 -j 10 -a')).toBe(10)
  expect(frameCount('blender -b a.blend -f 1,5,10..12')).toBe(5)
  expect(frameCount('blender -b a.blend -a')).toBe(null)
  expect(existingLog('blender -b a.blend -a > render.log 2>&1')).toBe('render.log')
})

test('estimates from Cycles output', async () => {
  let j = applyLines(job(10), [
    "Fra:1 Mem:120.58M (Peak 121.86M) | Time:00:08.00 | Remaining:00:12.00 | Mem:47M, Peak:47M | Scene, ViewLayer | Sample 40/100",
  ])
  // first frame: 12s left in it, 20s per frame for the 9 after it
  expect(estimate(j, 9000)).toBe(12 + 9 * 20)

  j = applyLines(j, ["Saved: '/tmp/0001.png'", ' Time: 00:20.00 (Saving: 00:00.10)'])
  j = applyLines(j, ['Fra:2 Mem:120M | Time:00:05.00 | Remaining:00:15.00 | Sample 25/100'])
  expect(j.framesDone).toBe(1)
  expect(estimate(j, 30000)).toBe(15 + 8 * 20)
  expect(summary({ ...j, etaSec: 175 }, 30000)).toBe('frame 2/10 · ~2m 55s left · 30s elapsed')

  j = applyLines(j, ['Blender quit'])
  expect(j.status).toBe('done')
})

test('estimates from EEVEE sample counts', async () => {
  const j = applyLines(job(2), ['Fra:1 Mem:80M | Time:00:03.00 | Rendering 16 / 64 samples'])
  expect(estimate(j, 3000)).toBe(9 + 1 * 12)
})

test('rewrites a Blender command to tee its log, and leaves others', async ($, on) => {
  const seen: string[] = []
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash') seen.push(e.command)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.now', () => ({ value: 1000 }))
  on('fs.stat', () => ({ value: { size: 0, kind: 'file', mtimeMs: 0, isLink: false } }))

  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.tool.call({ tool: 'Bash', command: 'blender -b a.blend -s 1 -e 5 -a' })

  expect(seen[0]).toBe('ls')
  expect(seen[1]).toContain('| tee /tmp/claude-blender-eta/')
  expect(seen[1]).toContain('blender -b a.blend -s 1 -e 5 -a')
  expect(seen[1]).toContain('PIPESTATUS[0]')
})
