import { FOURTH_SLOT } from '../mobile/mobile.mjs'
import { fourthExpired, fourthOnNotice, samePage } from '../mobile/mobile-fourth.mjs'
import { createHistoryGate } from '../core/history-gate.mjs'
import { narrowNormalizePage, narrowPageLayers, narrowPageTabName, narrowPageTitle } from './narrow-settings.mjs'

export const NARROW_PAGE = 'narrow-page'
export const FOURTH_CHECK_MS = 15_000

const KEY = 'asnNarrow'
const record = depth => ({ [KEY]: NARROW_PAGE, depth })
const depthOf = s => (s?.[KEY] === NARROW_PAGE && Number.isInteger(s.depth) && s.depth > 0 ? s.depth : 0)

export const narrowFourthState = () => ({ fourth: null, viewing: false })

export const narrowFourthLabel = (fourth, ctx = {}) => (fourth?.page ? narrowPageTabName(fourth.page, ctx) || narrowPageTitle(fourth.page, ctx) : null)

export function createNarrowFourth({ history, st, isNarrow, column, showList, phone = () => false, caps = null, now = () => Date.now(), guard = null }) {
  const gate = createHistoryGate(history)
  const ctx = () => ({ phone: phone() === true, caps })
  let held = 0
  let inflight = []
  let drained = []
  let returning = false
  let parked = 0
  let after = null
  let stepOpen = false
  let stepHeld = false

  const sent = () => inflight.reduce((a, b) => a + b, 0)
  const busy = () => gate.busy() || inflight.length > 0
  const whenSettled = () => (inflight.length ? new Promise(resolve => drained.push(resolve)) : gate.whenSettled())

  const whenIdle = run => { if (busy()) void whenSettled().then(() => whenIdle(run)); else run() }

  const push = depth => history.pushState(record(depth), '')
  const off = () => { held = 0; st.viewing = false }

  function syncStep() {
    if (!st.viewing || stepOpen === stepHeld) return
    stepHeld = stepOpen
    if (stepHeld) push(++held)
    else request(1)
  }

  function request(steps) {
    inflight.push(steps)
    history.go(-steps)
  }

  function drain() {
    if (inflight.length) inflight.shift()
    if (inflight.length || !drained.length) return
    const waiting = drained
    drained = []
    for (const resolve of waiting) resolve()
  }

  function show() {
    const layers = narrowPageLayers(st.fourth?.page, ctx())
    if (!layers.length) return false
    const at = depthOf(history.state)
    for (let i = at + 1; i <= layers.length; i++) push(i)
    held = Math.max(at, layers.length)
    stepHeld = at > layers.length
    parked = 0
    st.fourth = { ...st.fourth, leftAt: 0 }
    st.viewing = true
    syncStep()
    return true
  }

  function finish(then) {
    if (then.close) st.fourth = null
    if (then.page) { st.fourth = { page: then.page, leftAt: 0 }; show() }
    if (then.returning) returning = true
    if (then.run) then.run()
  }

  function park() {
    parked = held
    returning = true
    off()
    st.fourth = { ...st.fourth, leftAt: now() }
  }

  function leaveNow(then = {}) {
    if (busy()) return false
    if (!st.viewing || held < 1) { off(); finish(then); return true }
    if (then.returning) { park(); finish(then); return true }
    gate.go(then, -held)
    return true
  }

  function leave(then = {}) {
    if (busy()) return false
    if (st.viewing && guard?.needs()) {
      guard.ask(() => leaveNow(then))
      return true
    }
    return leaveNow(then)
  }

  function openNow(page) {
    if (!page || busy() || !isNarrow() || column() !== 'list') return false
    if (st.viewing) return leaveNow({ page })
    st.fourth = { page, leftAt: 0 }
    showList()
    return show()
  }

  function open(raw) {
    const page = narrowNormalizePage(raw, ctx())
    if (!page || busy() || !isNarrow() || column() !== 'list') return false
    if (st.viewing && guard?.needs() && !samePage(st.fourth?.page, page)) {
      guard.ask(() => openNow(page))
      return true
    }
    return openNow(page)
  }

  function resume() {
    if (!st.fourth || st.viewing || busy() || !isNarrow() || column() !== 'list') return false
    returning = false
    return show()
  }

  function comeBack() {
    if (!returning) return false
    returning = false
    whenIdle(resume)
    return true
  }

  const forget = () => { returning = false }

  let stepBack = () => false
  const useStepBack = fn => { stepBack = fn }
  const holdStep = on => { stepOpen = on; whenIdle(syncStep) }
  const stepOrPop = () => { if (!stepBack()) request(1) }

  function back() {
    if (!st.viewing || gate.busy() || sent() >= held) return false
    if (guard?.needs()) {
      guard.ask(stepOrPop)
      return true
    }
    stepOrPop()
    return true
  }

  function close() {
    if (!st.viewing || busy() || held < 1) return false
    if (guard?.needs()) {
      const steps = held
      guard.ask(() => request(steps))
      return true
    }
    request(held)
    return true
  }

  function pushLayer(raw, opts = {}) {
    const page = narrowNormalizePage(raw, ctx())
    if (!page || !st.viewing || busy()) return false
    if (guard?.needs() && !samePage(st.fourth?.page, page)) {
      guard.ask(() => pushLayerNow(page, opts))
      return true
    }
    return pushLayerNow(page, opts)
  }

  function pushLayerNow(raw, { replace = false } = {}) {
    const page = narrowNormalizePage(raw, ctx())
    if (!page || !st.viewing || busy()) return false
    if (replace && held > 1) history.replaceState(record(held), '')
    else push(++held)
    st.fourth = { ...st.fourth, page }
    return true
  }

  function onPop(state) {
    land(depthOf(state))
    drain()
    const run = after
    after = null
    if (run) run()
    gate.settle()
  }

  function land(depth) {
    const then = gate.take()
    if (then) {
      off()
      if (st.fourth) st.fourth = { ...st.fourth, leftAt: now() }
      finish(then)
      return
    }
    if (st.viewing) {
      if (column() === 'chat') { park(); return }
      if (depth >= held) return
      const restore = () => { for (let i = depth + 1; i <= held; i++) push(i) }
      if (guard && inflight.length === 0 && guard.needs()) {
        const from = held
        restore()
        guard.ask(() => { if (!stepBack()) request(from - depth) })
        return
      }
      if (inflight.length === 0 && stepHeld) {
        stepHeld = false
        if (stepBack() === 'busy') { stepHeld = true; history.go(held - depth); return }
        if (depth === --held) return
      } else if (inflight.length === 0 && stepBack()) { restore(); return }
      stepHeld = false
      if (depth === 0) { off(); st.fourth = null; return }
      held = depth
      st.fourth = { ...st.fourth, page: narrowPageLayers(st.fourth.page, ctx())[depth - 1] }
      return
    }
    if (!isNarrow() || column() !== 'list') return
    const kept = parked
    const wanted = st.fourth && (!kept || returning)
    parked = 0
    if (kept) returning = false
    if (!depth) return
    if (!wanted) { after = () => request(depth); return }
    const layers = narrowPageLayers(st.fourth.page, ctx())
    if (depth > layers.length + (kept ? 1 : 0)) return
    held = depth
    stepHeld = depth > layers.length
    st.fourth = { ...st.fourth, page: layers[Math.min(depth, layers.length) - 1], leftAt: 0 }
    st.viewing = true
    if (stepHeld) after = syncStep
  }

  function check(keep) {
    if (st.viewing || !fourthExpired(st.fourth, now(), keep)) return false
    st.fourth = null
    return true
  }

  function noticeArrived() {
    if (!st.fourth || st.viewing) return false
    st.fourth = fourthOnNotice(st.fourth)
    return st.fourth === null
  }

  const holds = () => !!st.fourth

  const under = () => (returning && st.fourth ? 0 : parked)

  function release() {
    parked = 0
    if (!st.viewing) return
    off()
    if (st.fourth) st.fourth = { ...st.fourth, leftAt: now() }
  }

  return { open, resume, comeBack, forget, back, close, leave, pushLayer, onPop, check, noticeArrived, holds, release, under, useStepBack, holdStep, held: () => held, busy, whenSettled, whenIdle, SLOT: FOURTH_SLOT }
}
