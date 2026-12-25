import { observeLongWork } from './perf-observe.mjs'

export const PERF_SLOW_MS = 50
export const PERF_SEVERE_MS = 2000
export const PERF_RING_MAX = 200
export const PERF_LINES_PER_MIN = 20
export const PERF_CHILD_MIN_MS = 2
export const PERF_CHILD_SHOWN = 6
const TOTAL_TAG = '（總計）'
export const PERF_HEAD = '[ASN] 效能'

const STEP_LABELS = {
  core: { trimOlder: '裁掉舊訊息', markRead: '標已讀', syncHistory: '補歷史（同步段）', snapshot: '整理名單快照', paneViewOf: '取對話窗訊息', flush: '存檔（含整份記錄轉字串）' },
  narrowBack: { enter: '切到對話窗格' },
}

const TAB_NAMES = { partners: '夥伴', chats: '對話', settings: '設定', notice: '通知' }
const tabName = key => TAB_NAMES[key] ?? '其他'
const round = n => Math.round(n)

const browserEnv = () => ({
  now: () => performance.now(),
  raf: typeof requestAnimationFrame === 'function' ? requestAnimationFrame.bind(globalThis) : null,
  micro: f => queueMicrotask(f),
  info: line => console.info(line),
  warn: line => console.warn(line),
  observer: typeof PerformanceObserver === 'function' ? PerformanceObserver : null,
  minuteMs: 60_000,
})

export function createPerfTrace(given = {}) {
  const env = { ...browserEnv(), ...given }
  const ring = []
  const gates = new Map()
  let on = false
  let broken = false
  let perfLog = null
  let perfLogFailed = false
  let contextOf = null
  let foregroundGen = 0
  let depth = 0
  let last = { start: -1, end: -1 }

  function toLogcat(text) {
    if (typeof perfLog !== 'function' || perfLogFailed) return
    try { perfLog(text) } catch (e) {
      perfLogFailed = true
      try { env.warn(`${PERF_HEAD} 寫進手機系統記錄失敗，之後只留在畫面記錄：${e?.message ?? e}`) } catch { perfLogFailed = true }
    }
  }

  const say = line => {
    const text = `${PERF_HEAD} ${line}`
    env.info(text)
    toLogcat(text)
  }

  function guard(f) {
    try { return f() } catch (e) {
      if (!broken) {
        broken = true
        try { say(`記錄功能自己出錯，這次略過：${e?.message ?? e}`) } catch { broken = true }
      }
      return undefined
    }
  }

  function emit(kind, line, force = false) {
    if (force) { say(line); return }
    const at = env.now()
    const gate = gates.get(kind) ?? { from: at, sent: 0, dropped: 0 }
    gates.set(kind, gate)
    if (at - gate.from >= env.minuteMs) {
      const lost = gate.dropped
      Object.assign(gate, { from: at, sent: 0, dropped: 0 })
      if (lost > 0) say(`上一分鐘有 ${lost} 行因為太多沒寫出來`)
    }
    if (gate.sent >= PERF_LINES_PER_MIN) { gate.dropped++; return }
    gate.sent++
    say(line)
  }

  function keep(name, start, ms) {
    ring.push({ name, start, ms })
    if (ring.length > PERF_RING_MAX) ring.splice(0, ring.length - PERF_RING_MAX)
  }

  function contextText() {
    if (typeof contextOf !== 'function') return ''
    const text = guard(() => String(contextOf() ?? '').replace(/\s+/g, ' ').trim().slice(0, 40))
    return text ? `，當時：${text}` : ''
  }

  function record(name, start, ms, extra = '') {
    keep(name, start, ms)
    if (ms >= PERF_SEVERE_MS) emit('severe', `${name} ${round(ms)} 毫秒${extra}（嚴重卡頓${contextText()}）`, true)
    else if (ms >= PERF_SLOW_MS) emit('slow', `${name} ${round(ms)} 毫秒${extra}`)
  }

  function step(name, fn) {
    if (!on) return fn()
    const t0 = env.now()
    try { return fn() } finally { guard(() => record(name, t0, env.now() - t0)) }
  }

  const timed = (name, fn) => (...args) => step(name, () => fn(...args))

  function childrenText(from, to) {
    const sums = new Map()
    for (const e of ring) {
      if (e.start < from || e.start > to || e.name.endsWith(TOTAL_TAG)) continue
      sums.set(e.name, (sums.get(e.name) ?? 0) + e.ms)
    }
    const top = [...sums].filter(([, ms]) => ms >= PERF_CHILD_MIN_MS).sort((a, b) => b[1] - a[1]).slice(0, PERF_CHILD_SHOWN)
    return top.length ? `；其間 ${top.map(([n, ms]) => `${n} ${round(ms)}`).join('、')}` : ''
  }

  function finish(label, t0, from, readKey, marks) {
    const end = env.now()
    last = { start: t0, end }
    const to = readKey()
    const parts = `同步 ${round(marks.sync)}、資料更新 ${round(marks.data - marks.sync)}、第一影格 ${round(marks.f1 - marks.data)}、畫上去 ${round(marks.f2 - marks.f1)}`
    const total = end - t0
    const kids = childrenText(t0, end)
    keep(`${label}${TOTAL_TAG}`, t0, total)
    emit('switch', `${label} ${tabName(from)}→${tabName(to)} 共 ${round(total)} 毫秒（${parts}）${kids}`)
  }

  function switchSpan(label, fn, readKey = () => '') {
    if (!on || depth > 0) return fn()
    const t0 = env.now()
    const from = guard(readKey) ?? ''
    const marks = { sync: 0, data: 0, f1: 0, f2: 0 }
    depth++
    try { return fn() } finally {
      depth--
      guard(() => {
        marks.sync = env.now() - t0
        const lap = name => () => guard(() => { marks[name] = env.now() - t0 })
        env.micro(() => {
          lap('data')()
          if (!env.raf) { marks.f1 = marks.f2 = marks.data; guard(() => finish(label, t0, from, () => guard(readKey) ?? '', marks)); return }
          env.raf(() => {
            lap('f1')()
            env.raf(() => { lap('f2')(); guard(() => finish(label, t0, from, () => guard(readKey) ?? '', marks)) })
          })
        })
      })
    }
  }

  function foreground() {
    if (!on) return false
    const gen = ++foregroundGen
    let t0 = 0
    const done = () => guard(() => {
      if (gen !== foregroundGen) return
      const end = env.now()
      record('回前景畫出', t0, end - t0, childrenText(t0, end))
    })
    const fail = e => {
      guard(() => { throw e })
      return false
    }
    try {
      t0 = env.now()
      if (!env.raf) env.micro(done)
      else env.raf(() => { try { env.raf(done) } catch (e) { fail(e) } })
    } catch (e) { return fail(e) }
    return true
  }

  function wrapMethods(target, labels, group) {
    for (const [method, label] of Object.entries(labels)) {
      const orig = target?.[method]
      if (typeof orig !== 'function') { say(`找不到要量的步驟：${group}.${method}`); continue }
      try {
        target[method] = function (...args) { return step(label, () => orig.apply(this, args)) }
      } catch (e) { say(`步驟「${label}」掛不上：${e?.message ?? e}`) }
    }
  }

  function install(targets = {}, { perfLog: sink, context } = {}) {
    if (on) return false
    on = true
    perfLog = typeof sink === 'function' ? sink : null
    contextOf = typeof context === 'function' ? context : null
    guard(() => {
      for (const [group, labels] of Object.entries(STEP_LABELS)) if (targets[group]) wrapMethods(targets[group], labels, group)
      say('已啟用（只記時間，不記內容；滑頁、開對話、長任務超過 50 毫秒會寫一行）')
      observeLongWork({ Observer: env.observer, say, record: (name, start, ms, extra) => guard(() => record(name, start, ms, extra + sinceRelease(start))), guard })
    })
    return true
  }

  function sinceRelease(start) {
    const d = start - last.start
    return last.start >= 0 && d >= -100 && d <= 3000 ? `（放手後 ${round(d)} 毫秒起）` : ''
  }

  return { install, step, timed, switchSpan, foreground, entries: () => ring.map(e => ({ ...e })), isOn: () => on }
}

export const perf = createPerfTrace()
