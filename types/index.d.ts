export type BlenderJob = {
  id: string
  toolUseId: string
  label: string
  kind: 'cli' | 'mcp'
  status: 'running' | 'done' | 'failed' | 'stale'
  startedAt: number
  endedAt: number | null
  /** cli: the file the log is tailed from, and how far it has been read */
  logPath: string | null
  offset: number
  partial: string
  lastGrowthAt: number
  /** frames */
  total: number | null
  framesDone: number
  curFrame: number | null
  curElapsed: number | null
  curRemaining: number | null
  curFraction: number | null
  /** when the latest line of the current frame was read (ms) */
  curSeenAt: number | null
  frameTimeSum: number
  frameTimeCount: number
  /** mcp: the mean duration of earlier calls of the same tool, in seconds */
  expected: number | null
  /** the latest estimate, seconds left, or null when unknown */
  etaSec: number | null
  lastLine: string
}

declare module 'claude-code' {
  interface PluginState {
    'blender-eta': { jobs: Shaped<BlenderJob[]> }
  }
}
