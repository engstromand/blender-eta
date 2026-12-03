import { expect, test } from 'claude-code/testing'

import type { BlenderJob } from '../types'
import {
  applyLines,
  estimate,
  existingLog,
  mentionsBlender,
  scriptPaths,
  frameCount,
  isBlenderWork,
  summary,
} from '../hooks/parse'

const round = (n: number | null) => (n === null ? null : Math.round(n * 1000) / 1000)

function job(total: number | null): BlenderJob {
  return {
    id: 't', toolUseId: 't', label: 'blender', kind: 'cli', status: 'running',
    startedAt: 0, endedAt: null, logPath: '/x.log', offset: 0, partial: '',
    lastGrowthAt: 0, total, framesDone: 0, curFrame: null, curElapsed: null,
    curRemaining: null, curFraction: null, curSeenAt: null, frameTimeSum: 0, frameTimeCount: 0,
    expected: null, etaSec: null, lastLine: '',
    isScript: false, usesMarkers: false, markerAt: null, unitLabel: null,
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
  // only Blender's own arguments count, not `rm -f` or `tail -3` around it
  expect(
    frameCount('cd /x && rm -f ./*.png && blender -b --python-expr "import bpy" -o ./r_#### -s 1 -e 10 -a | tail -3; echo done'),
  ).toBe(10)
  expect(frameCount('blender -b a.blend -s 1 -e 4 -a; ls -f /tmp')).toBe(4)
  // a `;` inside a quoted --python-expr does not end Blender's arguments
  expect(
    frameCount(`S=/x; cd $S && rm -f ./*.png && blender -b -E CYCLES --python-expr "import bpy; s=bpy.context.scene; s.cycles.samples=300" -o ./real_#### -s 1 -e 10 -a | tail -3; echo "exit=\${PIPESTATUS[0]}"`),
  ).toBe(10)
  expect(frameCount("blender -b a.blend --python-expr 'x=1; y=2' -f 3")).toBe(1)
  expect(existingLog('blender -b a.blend -a > render.log 2>&1')).toBe('render.log')
})

test('estimates from Cycles output, and counts down between lines', async () => {
  // before Blender's first progress line: no frame number yet
  expect(summary(job(10), 500)).toBe('starting · estimating… · 1s elapsed')
  // Blender 4.x prints Remaining once, at the first sample, read at 1 s
  let j = applyLines(job(10), [
    'Fra:1 Mem:19M | Time:00:00.05 | Remaining:00:12.00 | Mem:10M, Peak:10M | Scene, ViewLayer | Sample 1/300',
  ], 1000)
  // frame 1: 12 s left in it, then 9 more frames of 12.05 s each
  expect(round(estimate(j, 1000))).toBe(round(12 + 9 * 12.05))
  // 5 s later, with no new line, the clock has run on
  expect(round(estimate(j, 6000))).toBe(round(7 + 9 * 12.05))

  j = applyLines(j, ["Saved: '/tmp/0001.png'", ' Time: 00:10.00 (Saving: 00:00.10)'], 11000)
  j = applyLines(j, ['Fra:2 Mem:19M | Time:00:00.05 | Remaining:00:12.00 | Sample 1/300'], 11000)
  expect(j.framesDone).toBe(1)
  // the finished frame (10 s) now guides the estimate, not Blender's first guess
  expect(round(estimate(j, 15000))).toBe(round(10 - 4.05 + 8 * 10))
  expect(summary({ ...j, etaSec: 86 }, 15000)).toBe('frame 2/10 · ~1m 26s left · 15s elapsed')

  j = applyLines(j, ['Blender quit'], 20000)
  expect(j.status).toBe('done')
})

test('estimates from EEVEE sample counts', async () => {
  const j = applyLines(job(2), ['Fra:1 Mem:80M | Time:00:03.00 | Rendering 16 / 64 samples'], 3000)
  expect(estimate(j, 3000)).toBe(9 + 1 * 12)
})

test('notices Blender by any case or path, and in scripts', async () => {
  expect(isBlenderWork('/Applications/Blender.app/Contents/MacOS/Blender -b x.blend -a')).toBe(true)
  expect(isBlenderWork('Blender --background x.blend --python bake.py')).toBe(true)
  expect(scriptPaths('./bake.sh --rooms all 2>&1 | grep BAKED')).toEqual(['./bake.sh'])
  // a script is found in the folder an earlier `cd` moved to
  expect(scriptPaths('cd /x/bake && ./bake.sh 2>&1 | grep BAKED')).toEqual(['/x/bake/./bake.sh'])
  expect(scriptPaths('cd /x && cd tools && bash bake.sh')).toEqual(['/x/tools/bake.sh'])
  expect(scriptPaths('bash tools/bake.sh; ls')).toEqual(['tools/bake.sh'])
  // a `cd` into `~` or `$HOME` is followed once the home folder is known
  expect(scriptPaths('cd ~/Downloads/fort/build && ./bake.sh 2>&1 | grep BAKED', '/Users/me')).toEqual([
    '/Users/me/Downloads/fort/build/./bake.sh',
  ])
  expect(scriptPaths('cd "$HOME/fort" && bash bake.sh', '/Users/me')).toEqual(['/Users/me/fort/bake.sh'])
  expect(scriptPaths('~/fort/bake.sh', '/Users/me')).toEqual(['/Users/me/fort/bake.sh'])
  expect(scriptPaths('cd ~/fort && ./bake.sh')).toEqual(['./bake.sh'])
  expect(mentionsBlender('BL="/Applications/Blender.app/Contents/MacOS/Blender"\n"$BL" -b')).toBe(true)
  expect(mentionsBlender('echo hello\nls -la\n')).toBe(false)
})

test('a bake script reports its own steps; a bake line\'s odd time is dropped', async () => {
  let j: BlenderJob = { ...job(null), isScript: true }
  j = applyLines(j, ['Fra:1 Mem:65M | Time:498952:22:24.52 | Mem:0M | Scene | Initializing'], 1000)
  expect(j.curElapsed).toBe(null)
  // Blender quitting after one room does not end a script
  j = applyLines(j, ['BAKED 1:1 in 1200s', 'BLENDER_ETA 1/12 room 1:1', 'Blender quit'], 1_200_000)
  expect(j.status).toBe('running')
  expect(j.total).toBe(12)
  // 1200 s a room, 11 to go, 600 s into the second
  expect(round(estimate(j, 1_800_000))).toBe(11 * 1200 - 600)
  expect(summary({ ...j, etaSec: 12600 }, 1_800_000)).toBe('1/12 done (last: room 1:1) · ~3h 30m left · 30m 00s elapsed')
  j = applyLines(j, ['BLENDER_ETA_EXIT 0'], 2_000_000)
  expect(j.status).toBe('done')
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
  on('ui.status', () => ({ value: undefined }))
  on('fs.read', (_, e) => ({
    value: e.path.endsWith('bake.sh') ? 'B=/Applications/Blender.app/Contents/MacOS/Blender\n"$B" -b -P bake.py\n' : 'echo hi\n',
  }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: '/Users/me' }))
  const removed: string[] = []
  on('fs.remove', (_, e) => {
    removed.push(e.path)
    return { value: undefined }
  })

  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.tool.call({ tool: 'Bash', command: 'blender -b a.blend -s 1 -e 5 -a' })

  expect(seen[0]).toBe('ls')
  expect(seen[1]).toContain('blender() { command blender "$@" > >(tee -a /tmp/claude-blender-eta/')
  expect((seen[1] ?? '').endsWith('\nblender -b a.blend -s 1 -e 5 -a')).toBe(true)

  await $.tool.call({ tool: 'Bash', command: 'timeout 60 blender -b a.blend -f 1' })
  expect(seen[2]).toContain('( timeout 60 blender -b a.blend -f 1\n) 2>&1 | tee -a /tmp/claude-blender-eta/')
  expect(seen[2]).toContain('PIPESTATUS[0]')

  // each log the plugin made is deleted once its job ends; one the command
  // writes itself is left alone
  await $.tool.call({ tool: 'Bash', command: 'blender -b a.blend -f 1 > render.log 2>&1' })
  expect(removed.length).toBe(2)
  expect(removed.every(path => path.startsWith('/tmp/claude-blender-eta/') && path.endsWith('.log'))).toBe(true)
  expect(removed.includes('render.log')).toBe(false)

  // a script that calls Blender is read, and wrapped whole with its exit noted
  await $.tool.call({ tool: 'Bash', command: './bake.sh 2>&1 | grep BAKED' })
  await $.tool.call({ tool: 'Bash', command: './other.sh' })
  await $.tool.call({ tool: 'Bash', command: 'cd ~/fort/build && ./bake.sh 2>&1 | grep BAKED' })
  expect(seen[4]).toContain('( ./bake.sh 2>&1 | grep BAKED\n) 2>&1 | tee -a /tmp/claude-blender-eta/')
  expect(seen[4]).toContain('export BLENDER_ETA_LOG=/tmp/claude-blender-eta/')
  expect(seen[4]).toContain('echo "BLENDER_ETA_EXIT $BLENDER_ETA_RC" >>')
  expect(seen[5]).toBe('./other.sh')
  expect(seen[6]).toContain('export BLENDER_ETA_LOG=')
})
