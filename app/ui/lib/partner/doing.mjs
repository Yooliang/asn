import { t } from '../i18n/t.mjs'

export const DOING_EVENT = 'partner-doing'
const QUIET_MS = 120000
const PAUSE_MS = 3000
const RUNS_KEPT = 20

const STEP_TEXT = Object.freeze({
  read: {
    doing: file => (file ? t('doing.read_doing_file', { file }) : t('doing.read_doing')),
    done: file => (file ? t('doing.read_done_file', { file }) : t('doing.read_done')),
    failed: file => (file ? t('doing.read_failed_file', { file }) : t('doing.read_failed')),
    was: file => (file ? t('doing.was_read_file', { file }) : t('doing.was_read')),
  },
  look: {
    doing: file => (file ? t('doing.look_doing_file', { file }) : t('doing.look_doing')),
    done: file => (file ? t('doing.look_done_file', { file }) : t('doing.look_done')),
    failed: file => (file ? t('doing.look_failed_file', { file }) : t('doing.look_failed')),
    was: file => (file ? t('doing.was_look_file', { file }) : t('doing.was_look')),
  },
  edit: {
    doing: file => (file ? t('doing.edit_doing_file', { file }) : t('doing.edit_doing')),
    done: file => (file ? t('doing.edit_done_file', { file }) : t('doing.edit_done')),
    failed: file => (file ? t('doing.edit_failed_file', { file }) : t('doing.edit_failed')),
    was: file => (file ? t('doing.was_edit_file', { file }) : t('doing.was_edit')),
  },
  drop: {
    doing: file => (file ? t('doing.drop_doing_file', { file }) : t('doing.drop_doing')),
    done: file => (file ? t('doing.drop_done_file', { file }) : t('doing.drop_done')),
    failed: file => (file ? t('doing.drop_failed_file', { file }) : t('doing.drop_failed')),
    was: file => (file ? t('doing.was_drop_file', { file }) : t('doing.was_drop')),
  },
  run: {
    doing: () => t('doing.run_doing'),
    done: () => t('doing.run_done'),
    failed: () => t('doing.run_failed'),
    was: () => t('doing.was_run'),
  },
  web: {
    doing: () => t('doing.web_doing'),
    done: () => t('doing.web_done'),
    failed: () => t('doing.web_failed'),
    was: () => t('doing.was_web'),
  },
  tool: {
    doing: () => t('doing.tool_doing'),
    done: () => t('doing.tool_done'),
    failed: () => t('doing.tool_failed'),
    was: () => t('doing.was_tool'),
  },
})
const MARKS = Object.freeze({ doing: () => t('doing.mark_doing'), done: () => t('doing.mark_done'), failed: () => t('doing.mark_failed') })

const str = v => (typeof v === 'string' ? v : '')
const span = v => (Number.isFinite(v) && v >= 0 ? v : 0)

function cleanStep(s) {
  const how = Object.hasOwn(MARKS, s?.s) ? s.s : 'doing'
  return { kind: Object.hasOwn(STEP_TEXT, s?.k) ? s.k : 'tool', file: str(s?.f), note: str(s?.d), how }
}

function cleanRun(raw, at) {
  if (!raw || typeof raw !== 'object' || !str(raw.mail)) return null
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map(cleanStep)
  return { mail: raw.mail, began: at - span(raw.age), moved: at - span(raw.idle), took: Number.isFinite(raw.took) ? span(raw.took) : null, count: Math.max(span(raw.n), steps.length), steps }
}

export const cleanRuns = (raws, at) => (Array.isArray(raws) ? raws : []).map(r => cleanRun(r, at)).filter(Boolean)

export function joinRuns(runs, more) {
  const out = [...runs]
  for (const run of more) {
    const going = out.findIndex(r => r.mail === run.mail && r.took === null)
    const at = going >= 0 ? going : out.findIndex(r => r.mail === run.mail && r.took === run.took)
    if (at >= 0) out[at] = run
    else out.push(run)
  }
  return out.slice(-RUNS_KEPT)
}

export const liveRun = runs => { const last = runs.at(-1); return last && last.took === null ? last : null }

export function doneRuns(runs, log) {
  const out = new Map()
  for (const m of Array.isArray(log) ? log : []) {
    if (m?.k !== 'them' || !m.re || [...out.values()].some(r => r.mail === m.re)) continue
    const run = runs.findLast(r => r.mail === m.re && r.took !== null && r.count > 0)
    if (run) out.set(m, run)
  }
  return out
}

export function spanText(ms) {
  const all = Math.floor(span(ms) / 1000)
  if (all < 60) return t('doing.seconds', { count: all })
  if (all < 3600) return t('doing.min_sec', { min: Math.floor(all / 60), sec: all % 60 })
  return t('doing.hour_min', { hour: Math.floor(all / 3600), min: Math.floor(all / 60) % 60 })
}

const quietText = ms => {
  const min = Math.floor(ms / 60000)
  return min < 60 ? t('doing.minutes', { count: min }) : t('doing.hour_min', { hour: Math.floor(min / 60), min: min % 60 })
}

export const stepText = step => STEP_TEXT[step.kind][step.how](step.file)
export const markText = step => MARKS[step.how]()

export function doingView(run, now, cut = false) {
  const step = run.steps.findLast(s => s.how === 'doing') ?? run.steps.at(-1) ?? null
  if (cut) return { head: step ? stepText({ ...step, how: 'was' }) : t('doing.was_thinking'), sub: t('doing.cut'), still: false, cut }
  const idle = Math.max(0, now - run.moved)
  const still = idle >= QUIET_MS
  const paused = step && step.how !== 'doing' && idle >= PAUSE_MS
  const head = !step ? t('doing.thinking') : paused ? t('doing.next') : stepText({ ...step, how: 'doing' })
  const time = still ? quietText(idle) : spanText(now - run.began)
  if (!run.count) return { head, sub: still ? t('doing.still', { time }) : time, still, cut }
  return { head, sub: still ? t('doing.sub_still', { n: run.count, time }) : t('doing.sub', { n: run.count, time }), still, cut }
}

export const tookText = run => t('doing.took', { count: run.count, time: spanText(run.took) })
export const earlierText = run => (run.count > run.steps.length ? t('doing.earlier', { count: run.count - run.steps.length }) : '')
