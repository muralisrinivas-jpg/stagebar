import { expect, test } from 'claude-code/testing'

import { compose, fractionOf, secondsLeft, span } from './register'

const NOW = 10_000
const mine = (chat: string | undefined) => chat === 'me'

test('seconds read as a person says them', () => {
  expect(span(3)).toBe('5 s')
  expect(span(42)).toBe('40 s')
  expect(span(100)).toBe('1 min 40 s')
  expect(span(118)).toBe('2 min')
  expect(span(312)).toBe('5 min')
  expect(span(3900)).toBe('1 h 5 min')
})

test('a job says how far it is and how long it has left', () => {
  const job = { started: NOW - 60, done: 1, total: 4 }
  expect(fractionOf(job)).toBe(0.25)
  expect(Math.round(secondsLeft(job, NOW))).toBe(180)
  // Step 2 of 3, 30% through it.
  const stepped = { steps: ['a', 'b', 'c'], stepIndex: 1, done: 30, total: 100 }
  expect(Math.round(fractionOf(stepped) * 100)).toBe(43)
  // Nothing reported yet: an earlier run of the same name says how long.
  expect(secondsLeft({ started: NOW - 10, expect: 50 }, NOW)).toBe(40)
  expect(secondsLeft({ started: NOW - 10 }, NOW)).toBe(-1)
})

test('the band holds this chat only, parts filled by their jobs', () => {
  const bar = compose(
    [
      { id: 'a', name: 'Render part 2 preview', chat: 'me', status: 'running', started: NOW - 60, updated: NOW, done: 62, total: 100, part: 'Part 2', video: 'Demo', wrapped: true },
      { id: 'b', name: 'Someone else', chat: 'other', status: 'running', started: NOW - 60, updated: NOW },
      { id: 'c', name: 'Old one', chat: 'me', status: 'done', started: NOW - 900, ended: NOW - 600 },
      { id: 'd', name: 'Transcribe voiceover', chat: 'me', status: 'done', started: NOW - 58, ended: NOW - 10 },
      { id: 'f', name: 'Silent', chat: 'me', status: 'running', started: NOW - 3000, updated: NOW - 2400 },
    ],
    [
      { video: 'Demo', chat: 'me', updated: NOW - 5, stages: ['Storyboard', 'Animation', 'Sound', 'Review', 'Delivered'], parts: [{ name: 'Part 1', stage: 5 }, { name: 'Part 2', stage: 1 }, { name: 'Part 3', stage: 0 }] },
      { video: 'Not mine', chat: 'other', updated: NOW, stages: ['A'], parts: [{ name: 'X', stage: 0 }] },
    ],
    mine,
    NOW,
  )
  expect(bar.video).toBe('Demo')
  expect(bar.jobs.map(job => job.id)).toEqual(['f', 'a', 'd'])
  expect(bar.jobs[0]?.status).toBe('quiet')
  expect(bar.jobs[1]?.figure).toBe('62% · 35 s left')
  expect(bar.jobs[2]?.figure).toBe('took 50 s')
  expect(bar.parts).toEqual([
    { name: 'Part 1', stage: 5, fill: 0, note: 'delivered' },
    { name: 'Part 2', stage: 1, fill: 62, note: '35 s left' },
    { name: 'Part 3', stage: 0, fill: 0, note: '' },
  ])
})

const VIEW = {
  video: 'Demo',
  stages: ['Storyboard', 'Animation', 'Sound', 'Review', 'Delivered'],
  parts: [
    { name: 'Part 1', stage: 5, fill: 0, note: 'delivered' },
    { name: 'Part 2', stage: 1, fill: 62, note: '6 min left' },
  ],
  jobs: [
    { id: 'a', name: 'Render part 2 preview', status: 'running', fraction: 0.62, figure: '62% · 1 min 40 s left' },
  ],
}

test('the band draws the tracks and the jobs, on every surface', async ($, on) => {
  on('state.get', (_, e) => ({
    value: {
      value: e.key === 'view' ? VIEW : e.key === 'alerted' ? [] : false,
      version: 1,
    },
  }))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'stagebar',
      component: 'AbovePrompt',
      requestId: 'band',
      surface,
      props: { hasSurvey: false, isCollapsed: false, isWorking: true, bodyColumns: 100 },
    })
    expect((await ui.find({ type: 'Text', text: /Part 2/ }))?.text).toBe('Part 2')
    expect((await ui.find({ type: 'Text', text: /Animation/ }))?.text).toBe('Animation')
    expect((await ui.find({ type: 'Text', text: /6 min left/ }))?.text).toBe('6 min left')
    expect((await ui.find({ type: 'Text', text: /Render part 2/ }))?.text).toBe('Render part 2 preview')
    await ui.unmount()
  }
})
