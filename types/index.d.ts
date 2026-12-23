export type JobView = {
  id: string
  name: string
  status: 'running' | 'quiet' | 'done' | 'failed' | 'stopped'
  /** 0 to 1, or -1 while the end is unknown. */
  fraction: number
  /** What stands beside the name: "62% · 1 min 40 s left", "took 48 s". */
  figure: string
}

export type PartView = {
  name: string
  /** The stage in work, counted from 0; the number of stages when all are done. */
  stage: number
  /** How far the stage in work is, 0 to 100, from the part's running jobs. */
  fill: number
  note: string
}

export type BarView = {
  video: string
  stages: string[]
  parts: PartView[]
  jobs: JobView[]
}

declare module 'claude-code' {
  interface PluginState {
    stagebar: { view: BarView | null; alerted: string[]; isHidden: boolean }
  }
}
