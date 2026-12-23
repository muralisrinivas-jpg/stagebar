// StageBar, by Rolxx.
// A band above the prompt: each video part as a track cut into its stages,
// the running jobs with the time left, and an alert when a job ends.
// The jobs and stages are reported by helper/stagebar.py, which this module
// copies to ~/.claude/stagebar/ and reads the files of.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { BarView, JobView, PartView } from '../types'

const view = atom({ plugin: 'stagebar', key: 'view' } as const, null)
const alerted = atom({ plugin: 'stagebar', key: 'alerted' } as const, [])
const isHidden = atom({ plugin: 'stagebar', key: 'isHidden' } as const, false)

const POLL_MS = 2000
// A job that reports step by step and has said nothing for this long.
const QUIET_SECONDS = 20 * 60
// A finished job stays on the band this long.
const LINGER_SECONDS = 45
// A job shorter than this ends without an alert, unless it failed.
const ALERT_MIN_SECONDS = 30
// A video nobody touched for this long leaves the band.
const VIDEO_KEEP_SECONDS = 18 * 3600
const NAME_MAX = 32

const DONE_BACK = '#2f4434'
const DONE_INK = '#9bd3a4'
const NOW_BACK = '#4a4130'
const NOW_FILL = '#8a6f2a'
const NOW_INK = '#f2c14e'
const TODO_BACK = '#34322f'
const TODO_INK = '#8d887e'

const HOW = `# StageBar

StageBar is the band above the prompt. It shows a long job, the time it has left and a video part's stage only when they are reported with its helper, \`python3 ~/.claude/stagebar/stagebar.py\` (on Windows \`python\`):
- A command expected to run longer than about half a minute: \`python3 ~/.claude/stagebar/stagebar.py run --name "<what it does>" -- <command>\`. It reads the command's \`NN%\`, \`done/total\` and ffmpeg \`time=\` lines; a quick script prints one \`done/total\` line per item, flushed.
- Step by step: \`start "<name>" --steps "A,B,C"\` (or \`--total 12\`), then \`step "<name>" B 2 5\` or \`set "<name>" 2 12\`, then \`finish "<name>"\`, or \`fail "<name>" "<why>"\` when it stops with an error.
- A job that belongs to a part of a video adds \`--part "Part 2"\` to \`run\` or \`start\`, so that part's track fills as the job runs.
- When the work on a part of a video moves to another stage, say so once: \`stage "Part 2" animation\`. The stages are storyboard, animation, sound, review and delivered; \`stage "Part 2" done\` once it is delivered. \`--video "<name>"\` names the video the first time; \`--stages "A,B,C"\` gives a video its own stages.
A name is 32 characters at most: the same meaning in fewer words, never cut off. Each job has its own name. A job that is not reported does not show; that is fine for anything short.`

type RawJob = {
  id?: string
  name?: string
  chat?: string
  cwd?: string
  status?: string
  started?: number
  updated?: number
  ended?: number
  done?: number
  total?: number
  steps?: string[]
  stepIndex?: number
  expect?: number
  part?: string
  video?: string
  wrapped?: boolean
  error?: string
}

type RawVideo = {
  video?: string
  chat?: string
  cwd?: string
  updated?: number
  stages?: string[]
  parts?: { name?: string; stage?: number }[]
}

const clamp = (n: number) => Math.max(0, Math.min(1, n))

const shorten = (text: string) =>
  text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1)}…` : text

/** Seconds as a person reads them: "40 s", "1 min 40 s", "12 min", "1 h 5 min". */
export const span = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) {
    return `${Math.max(5, Math.round(s / 5) * 5)} s`
  }
  if (s < 300) {
    const rest = Math.round((s % 60) / 10) * 10
    const minutes = Math.floor(s / 60) + (rest === 60 ? 1 : 0)

    return rest === 0 || rest === 60 ? `${minutes} min` : `${minutes} min ${rest} s`
  }
  if (s < 3600) {
    return `${Math.round(s / 60)} min`
  }
  const minutes = Math.round((s % 3600) / 60)

  return minutes === 0
    ? `${Math.floor(s / 3600)} h`
    : `${Math.floor(s / 3600)} h ${minutes} min`
}

/** How far a job is, 0 to 1, or -1 when it has not said. */
export const fractionOf = (job: RawJob) => {
  const inner =
    job.total !== undefined && job.total > 0
      ? clamp((job.done ?? 0) / job.total)
      : -1
  const steps = job.steps?.length ?? 0
  if (steps > 0) {
    return clamp((Math.max(0, job.stepIndex ?? 0) + Math.max(0, inner)) / steps)
  }

  return inner
}

/** Seconds a running job still needs, or -1 when nothing says. */
export const secondsLeft = (job: RawJob, now: number) => {
  const elapsed = Math.max(0, now - (job.started ?? now))
  const fraction = fractionOf(job)
  if (fraction >= 0.03 && elapsed >= 2) {
    return (elapsed * (1 - fraction)) / fraction
  }
  if (job.expect !== undefined && job.expect > 0) {
    return Math.max(0, job.expect - elapsed)
  }

  return -1
}

const jobView = (job: RawJob, now: number): JobView => {
  const name = shorten(job.name ?? 'Job')
  const id = job.id ?? name
  const took = span((job.ended ?? now) - (job.started ?? now))
  if (job.status === 'done') {
    return { id, name, status: 'done', fraction: 1, figure: `took ${took}` }
  }
  if (job.status === 'failed' || job.status === 'stopped') {
    return {
      id,
      name,
      status: job.status,
      fraction: Math.max(0, fractionOf(job)),
      figure: job.status === 'failed' ? 'stopped: error' : 'stopped',
    }
  }
  const quietFor = now - (job.updated ?? now)
  if (job.wrapped !== true && quietFor > QUIET_SECONDS) {
    return {
      id,
      name,
      status: 'quiet',
      fraction: fractionOf(job),
      figure: `no news for ${span(quietFor)}`,
    }
  }
  const fraction = fractionOf(job)
  const left = secondsLeft(job, now)
  const parts: string[] = []
  if (fraction >= 0) {
    parts.push(`${Math.round(fraction * 100)}%`)
  }
  if (job.steps !== undefined && job.steps.length > 0) {
    const at = Math.min(job.steps.length, (job.stepIndex ?? 0) + 1)
    parts.push(`step ${at} of ${job.steps.length}`)
  } else if (job.total !== undefined && job.total > 0 && job.total !== 100) {
    parts.push(`${Math.floor(job.done ?? 0)} of ${Math.round(job.total)}`)
  }
  parts.push(
    left >= 0
      ? `${span(left)} left`
      : `running ${span(now - (job.started ?? now))}`,
  )

  return { id, name, status: 'running', fraction, figure: parts.join(' · ') }
}

/** The band's content from the helper's files, for one chat. */
export const compose = (
  jobs: readonly RawJob[],
  videos: readonly RawVideo[],
  mine: (chat: string | undefined, cwd: string | undefined) => boolean,
  now: number,
): BarView => {
  const own = jobs.filter(job => mine(job.chat, job.cwd))
  const shown = own
    .filter(
      job =>
        job.status === 'running' ||
        (job.ended !== undefined && now - job.ended <= LINGER_SECONDS),
    )
    .sort((a, b) => (a.started ?? 0) - (b.started ?? 0))
  const video = videos
    .filter(
      one =>
        mine(one.chat, one.cwd) && now - (one.updated ?? 0) <= VIDEO_KEEP_SECONDS,
    )
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0]
  const stages = video?.stages ?? []
  const parts: PartView[] = (video?.parts ?? []).map(part => {
    const name = part.name ?? 'Part'
    const stage = Math.max(0, Math.min(stages.length, part.stage ?? 0))
    const running = own.filter(
      job =>
        job.status === 'running' &&
        job.part !== undefined &&
        job.part.toLowerCase() === name.toLowerCase() &&
        (job.video === undefined || job.video === video?.video),
    )
    const known = running.map(fractionOf).filter(f => f >= 0)
    const fill =
      known.length > 0
        ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 100)
        : 0
    const lefts = running.map(job => secondsLeft(job, now)).filter(s => s >= 0)
    const note =
      stage >= stages.length
        ? 'delivered'
        : lefts.length > 0
          ? `${span(Math.max(...lefts))} left`
          : running.length > 0
            ? 'working'
            : ''

    return { name, stage, fill, note }
  })

  return {
    video: video?.video ?? '',
    stages,
    parts,
    jobs: shown.map(job => jobView(job, now)),
  }
}

export const register: Register = on => {
  // What the helper's files held when last read, by file name and time.
  const cache = new Map<string, { mtimeMs: number; value: unknown }>()
  let last = ''
  let isFirstPoll = true
  let isPolling = false

  on('session.start', async ($, e, next) => {
    const home =
      (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? ''
    const root = `${home}/.claude/stagebar`
    const info = await $.session.info()
    const ids = new Set<string>()
    for (const id of [
      await $.env.get('CLAUDE_CODE_SESSION_ID'),
      info.transcriptPath.split(/[\\/]/).pop()?.replace(/\.jsonl$/, ''),
    ]) {
      if (id !== undefined && id !== '') {
        ids.add(id)
      }
    }
    const mine = (chat: string | undefined, cwd: string | undefined) =>
      chat !== undefined && chat !== ''
        ? ids.has(chat)
        : cwd !== undefined && cwd === e.cwd

    // The helper travels with the mod: keep the copy people call up to date.
    try {
      const helper = await $.fs.read(`${$.plugin.root}/helper/stagebar.py`)
      const target = `${root}/stagebar.py`
      const current = (await $.fs.exists(target)) ? await $.fs.read(target) : ''
      if (current !== helper) {
        await $.fs.write(target, helper)
      }
    } catch {
      $.ui.toast('StageBar could not put its helper in ~/.claude/stagebar')
    }

    await $.command.register({
      name: 'stagebar',
      description: 'StageBar: show or hide the band (/stagebar hide, /stagebar show)',
    })

    const load = async <T,>(folder: string): Promise<T[]> => {
      const entries = await $.fs.list(`${root}/${folder}`).catch(() => [])
      const found: T[] = []
      for (const entry of entries) {
        if (entry.kind !== 'file' || !entry.name.endsWith('.json')) {
          continue
        }
        const key = `${folder}/${entry.name}`
        const held = cache.get(key)
        if (held !== undefined && held.mtimeMs === entry.mtimeMs) {
          found.push(held.value as T)
          continue
        }
        try {
          const value: unknown = JSON.parse(await $.fs.read(`${root}/${key}`))
          cache.set(key, { mtimeMs: entry.mtimeMs, value })
          found.push(value as T)
        } catch {
          // Half written: the next poll reads it whole.
        }
      }

      return found
    }

    const alert = async (job: RawJob) => {
      const name = shorten(job.name ?? 'Job')
      const took = span((job.ended ?? 0) - (job.started ?? 0))
      const isDone = job.status === 'done'
      const text = isDone
        ? `✓ ${name} finished (${took})`
        : `${name} stopped: ${job.error ?? 'error'}`
      $.ui.toast(text)
      if (info.platform !== 'macos') {
        return
      }
      const safe = text.replace(/[\\"]/g, ' ')
      await $.process
        .run([
          'osascript',
          '-e',
          `display notification "${safe}" with title "StageBar"`,
        ])
        .catch(() => undefined)
      await $.process
        .run([
          'afplay',
          `/System/Library/Sounds/${isDone ? 'Glass' : 'Basso'}.aiff`,
        ])
        .catch(() => undefined)
    }

    const poll = async () => {
      if (isPolling) {
        return
      }
      isPolling = true
      try {
        const now = (await $.clock.now()) / 1000
        const jobs = await load<RawJob>('jobs')
        const videos = await load<RawVideo>('videos')
        const drawn = compose(jobs, videos, mine, now)
        const text = JSON.stringify(drawn)
        if (text !== last) {
          last = text
          await update($, view, () => drawn)
        }

        const ended = jobs.filter(
          job => mine(job.chat, job.cwd) && job.ended !== undefined,
        )
        const seen = new Set(await read($, alerted))
        const fresh = ended.filter(job => !seen.has(`${job.id}:${job.ended}`))
        if (fresh.length > 0) {
          await update($, alerted, list =>
            [...list, ...fresh.map(job => `${job.id}:${job.ended}`)].slice(-300),
          )
          for (const job of fresh) {
            const lasted = (job.ended ?? 0) - (job.started ?? 0)
            const isOld = now - (job.ended ?? 0) > 60
            const isWorthIt = job.status !== 'done' || lasted >= ALERT_MIN_SECONDS
            if (!isFirstPoll && !isOld && isWorthIt) {
              await alert(job)
            }
          }
        }
        isFirstPoll = false
      } catch {
        // A poll that fails says nothing: the next one tries again.
      } finally {
        isPolling = false
      }
    }

    void poll()
    $.clock.every(POLL_MS, () => void poll())

    return next(e)
  })

  on('command.run', { command: 'stagebar' }, async ($, e) => {
    const word = e.args.trim().toLowerCase()
    if (word === 'hide' || word === 'show') {
      await update($, isHidden, () => word === 'hide')

      return { text: `StageBar is ${word === 'hide' ? 'hidden' : 'shown'}.` }
    }
    const now = await read($, view)
    const jobs = now?.jobs.map(job => `${job.name}: ${job.figure}`) ?? []
    const parts =
      now?.parts.map(
        part =>
          `${part.name}: ${part.stage >= now.stages.length ? 'delivered' : now.stages[part.stage]}`,
      ) ?? []
    const lines = [...parts, ...jobs]

    return {
      text:
        lines.length > 0
          ? lines.join('\n')
          : 'StageBar has nothing to show: no job or video part is reported in this chat.',
    }
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)

    return {
      ...composed,
      sections: [
        ...composed.sections,
        { id: 'stagebar:how', text: HOW, scope: 'session' as const },
      ],
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, view)
    const isQuiet =
      e.props.hasSurvey ||
      now === null ||
      (now.jobs.length === 0 && now.parts.length === 0) ||
      (await read($, isHidden))
    if (isQuiet) {
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)
    const share = `${Math.floor(100 / Math.max(1, now.stages.length))}%`

    return (
      <Box flexDirection="column" gap="xs">
        {now.parts.map(part => (
          <Box flexDirection="row" gap="sm" alignItems="center">
            <Box width={12}>
              <Text wrap="truncate-end">{part.name}</Text>
            </Box>
            <Box flexDirection="row" gap="xs" flexGrow={1}>
              {now.stages.map((stage, index) => {
                const isDone = index < part.stage
                const isNow = index === part.stage

                return (
                  <Box
                    width={share}
                    flexGrow={1}
                    flexShrink={1}
                    position="relative"
                    overflow="hidden"
                    justifyContent="center"
                    backgroundColor={
                      isDone ? DONE_BACK : isNow ? NOW_BACK : TODO_BACK
                    }
                  >
                    {isNow && part.fill > 0 && (
                      <Box
                        position="absolute"
                        top={0}
                        left={0}
                        bottom={0}
                        width={`${part.fill}%`}
                        backgroundColor={NOW_FILL}
                      />
                    )}
                    <Text
                      size="caption"
                      wrap="truncate-end"
                      color={isDone ? DONE_INK : isNow ? NOW_INK : TODO_INK}
                    >
                      {stage}
                    </Text>
                  </Box>
                )
              })}
            </Box>
            <Box width={14} justifyContent="flex-end">
              <Text dimColor size="footnote" tabular>
                {part.note}
              </Text>
            </Box>
          </Box>
        ))}
        {now.jobs.length > 0 && (
          <Box flexDirection="row" columnGap="lg" rowGap="xs" flexWrap="wrap">
            {now.jobs.map(job => (
              <Box flexDirection="row" gap="sm">
                <Text
                  size="footnote"
                  color={
                    job.status === 'done'
                      ? 'success'
                      : job.status === 'running'
                        ? 'text'
                        : 'error'
                  }
                >
                  {job.status === 'done' ? `✓ ${job.name}` : job.name}
                </Text>
                <Text dimColor size="footnote" tabular>
                  {job.figure}
                </Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    )
  }).catch(async ($, e, next) => {
    // A surface that refuses the tracks still gets the jobs, as plain bars.
    const now = await read($, view)
    if (now === null || now.jobs.length === 0) {
      return next(e)
    }
    const { Box, Progress } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {now.jobs.map(job => (
          <Progress
            label={job.name}
            value={job.fraction >= 0 ? job.fraction : undefined}
            valueText={job.figure}
          />
        ))}
      </Box>
    )
  })
}
