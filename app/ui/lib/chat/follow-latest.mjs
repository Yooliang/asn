import { perf } from '../perf/perf-trace.mjs'
import { BOTTOM_SLACK } from '../term/term-history.mjs'
import { isIncoming } from './read-sync.mjs'

const { computed, ref, nextTick } = Vue

const rowKey = m => (m?.id ? `i${m.id}` : Number.isFinite(m?.seq) ? `s${m.seq}` : `${m?.k}|${m?.t}|${m?.text ?? ''}`)
const isOwn = m => m?.k === 'me' || m?.k === 'unsent' || (m?.k === 'sys' && m.nudge === true && m.mine === true)

export function rowKeys(log) {
  const seen = new Map()
  return (log ?? []).map(m => {
    const k = rowKey(m), n = seen.get(k) ?? 0
    seen.set(k, n + 1)
    return n ? `${k}#${n}` : k
  })
}

function appended(next, prev) {
  const seen = new Set(prev.map(rowKey))
  let at = next.length
  while (at > 0 && (next[at - 1].k === 'unsent' || !seen.has(rowKey(next[at - 1])))) at--
  return next.slice(at).filter(m => !seen.has(rowKey(m)))
}

export const LATEST_CORRECTION_MAX_FRAMES = 30
export const LATEST_CORRECTION_MAX_MS = 1000
export const LATEST_CORRECTION_STABLE_FRAMES = 3

export function latestCorrectionStep(state, sample) {
  if (!sample.pinned) return { done: true, reason: 'unpinned', top: null, state }
  if (state && sample.top < state.expectedTop - 2) return { done: true, reason: 'user-scroll', top: null, state }
  const frames = (state?.frames ?? 0) + 1
  const startedAt = state?.startedAt ?? sample.now
  const stable = state && sample.height === state.height && Math.abs(sample.top - state.expectedTop) <= 1 ? state.stable + 1 : 0
  const next = { frames, stable, height: sample.height, expectedTop: sample.targetTop, startedAt }
  if (stable >= LATEST_CORRECTION_STABLE_FRAMES) return { done: true, reason: 'stable', top: sample.targetTop, state: next }
  if (frames >= LATEST_CORRECTION_MAX_FRAMES || sample.now - startedAt >= LATEST_CORRECTION_MAX_MS) return { done: true, reason: 'bound', top: sample.targetTop, state: next }
  return { done: false, reason: 'correct', top: sample.targetTop, state: next }
}

const sizeOf = el => `${el.clientWidth}x${el.clientHeight}`
const offsetIn = (el, row) => row.getBoundingClientRect().top - el.getBoundingClientRect().top

function topRow(el) {
  const rows = el.querySelectorAll('.msg[data-i]'), top = el.getBoundingClientRect().top
  let lo = 0, hi = rows.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].getBoundingClientRect().bottom > top) hi = mid; else lo = mid + 1 }
  return rows[lo] ?? null
}

export function useFollowLatest(msgsEl) {
  let pinned = true, atEnd = true, lastTop = 0, correctionGen = 0, size = '', place = null
  const missed = ref(false)
  const askSeen = ref(false)
  const showLatest = computed(() => missed.value && !askSeen.value)

  const askAt = () => {
    const el = msgsEl.value
    const box = el?.querySelector('.asn-askbox')
    if (!box) return null
    const area = el.getBoundingClientRect(), r = box.getBoundingClientRect()
    return { top: r.top - area.top, seen: r.bottom > area.top && r.top < area.bottom }
  }

  const noteAsk = () => { askSeen.value = askAt()?.seen === true }

  const latestTop = el => {
    const ask = askAt()
    if (!ask) return el.scrollHeight
    const pad = parseFloat(getComputedStyle(el).paddingTop) || 0
    return Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + ask.top - pad)
  }

  const goLatest = () => {
    pinned = true
    missed.value = false
    const gen = ++correctionGen
    const step = perf.timed('捲到最新一格', (state, now) => {
      const el = msgsEl.value
      if (!el || gen !== correctionGen) return
      const decision = latestCorrectionStep(state, { pinned, now, height: el.scrollHeight, top: el.scrollTop, targetTop: latestTop(el) })
      if (decision.top !== null) {
        el.scrollTop = decision.top
        lastTop = el.scrollTop
        decision.state.expectedTop = el.scrollTop
      }
      if (decision.done || typeof requestAnimationFrame !== 'function') return
      requestAnimationFrame(t => step(decision.state, t))
    })
    return nextTick(() => step(null, typeof performance !== 'undefined' ? performance.now() : Date.now()))
  }

  const followTail = () => { if (pinned) return goLatest() }

  const holdAsk = top => { correctionGen++; return nextTick(() => {
    const el = msgsEl.value, ask = askAt()
    if (!ask) return
    el.scrollTop += ask.top - top
    lastTop = el.scrollTop
  }) }

  const noteScroll = () => {
    noteAsk()
    const el = msgsEl.value
    if (!el || !el.clientHeight) return
    if (size && sizeOf(el) !== size) return noteSize()
    atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK
    if (atEnd) { pinned = true; missed.value = false }
    else if (el.scrollTop < lastTop) { pinned = false; correctionGen++ }
    lastTop = el.scrollTop
    const row = topRow(el)
    place = row && { row, offset: offsetIn(el, row) }
  }

  const noteSize = () => {
    const el = msgsEl.value
    if (!el || !el.clientHeight) return
    const changed = size && sizeOf(el) !== size
    size = sizeOf(el)
    if (!changed) return
    if (place?.row.isConnected) {
      el.scrollTop += offsetIn(el, place.row) - place.offset
      lastTop = el.scrollTop
    }
    if (!pinned || !atEnd) return
    el.scrollTop = el.scrollHeight
    lastTop = el.scrollTop
    if (!askAt()) void goLatest()
  }

  const holdRow = (next, prev) => {
    correctionGen++
    const el = msgsEl.value
    if (!el || !el.clientHeight) return
    const row = topRow(el)
    const m = row && prev[Number(row.dataset.i)]
    if (!m) return
    const key = rowKey(m), offset = offsetIn(el, row)
    nextTick(() => {
      const at = next.findIndex(x => rowKey(x) === key)
      const same = at < 0 ? null : el.querySelector(`.msg[data-i="${at}"]`)
      if (same) el.scrollTop += offsetIn(el, same) - offset
      lastTop = el.scrollTop
    })
  }

  const onLog = (next, prev, busy) => {
    noteScroll()
    const fresh = appended(next ?? [], prev ?? [])
    const replaced = prev?.length > 0 && next?.length > 0 && fresh.length === next.length
    if (!busy && (replaced || fresh.some(isOwn))) return goLatest()
    if (!pinned && fresh.some(isIncoming)) missed.value = true
    if (busy) return
    const ask = askAt()
    if (!pinned) holdRow(next, prev ?? [])
    else if (ask?.seen) holdAsk(ask.top)
    else goLatest()
  }

  const atLatest = () => pinned

  return { showLatest, goLatest, followTail, atLatest, noteAsk, noteScroll, noteSize, onLog }
}
