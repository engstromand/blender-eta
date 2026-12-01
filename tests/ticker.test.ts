import { expect, mock, test } from 'claude-code/testing'

test('the estimate of a running Blender MCP call counts down each second', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  mock.store(on, { 'mean:mcp__blender__render': { mean: 40, n: 1 } })
  on('command.register', () => ({ value: { command: 'blender-eta' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  const statuses: (string | undefined)[] = []
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })

  let finishTool = () => {}
  on('tool.call', () =>
    new Promise(resolve => {
      finishTool = () => resolve({ result: 'rendered' })
    }),
  )

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const call = $.tool.call({ tool: 'mcp__blender__render' } as never)
  await clock.settle()

  const first = statuses.at(-1)
  await clock.advance(5000)
  const later = statuses.at(-1)

  finishTool()
  await call
  expect(first).toBe('Blender: running · ~40s left · 0s elapsed')
  expect(later).toBe('Blender: running · ~35s left · 5s elapsed')
})
