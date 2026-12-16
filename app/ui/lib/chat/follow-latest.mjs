import { BOTTOM_SLACK } from '../term/term-history.mjs'
import { isIncoming } from './read-sync.mjs'

const { computed, ref, nextTick } = Vue

const rowKey = m => (m?.id ? `i${m.id}` : Number.isFinite(m?.seq) ? `s${m.seq}` : `${m?.k}|${m?.t}|${m?.text ?? ''}`)
const isOwn = m => m?.k === 'me' || (m?.k === 'sys' && m.nudge === true && m.mine === true)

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
  while (at > 0 && !seen.has(rowKey(next[at - 1]))) at--
  return next.slice(at)
}

export function useFollowLatest(msgsEl) {
  let pinned = true, lastTop = 0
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
    return nextTick(() => {
      const el = msgsEl.value
      if (!el) return
      el.scrollTop = latestTop(el)
      lastTop = el.scrollTop
    })
  }

  const followTail = () => { if (pinned) return goLatest() }

  const holdAsk = top => nextTick(() => {
    const el = msgsEl.value, ask = askAt()
    if (!ask) return
    el.scrollTop += ask.top - top
    lastTop = el.scrollTop
  })

  const noteScroll = () => {
    noteAsk()
    const el = msgsEl.value
    if (!el || !el.clientHeight) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK) { pinned = true; missed.value = false }
    else if (el.scrollTop < lastTop) pinned = false
    lastTop = el.scrollTop
  }

  const holdRow = (next, prev) => {
    const el = msgsEl.value
    if (!el || !el.clientHeight) return
    const boxTop = () => el.getBoundingClientRect().top
    const row = [...el.querySelectorAll('.msg[data-i]')].find(r => r.getBoundingClientRect().bottom > boxTop())
    const m = row && prev[Number(row.dataset.i)]
    if (!m) return
    const key = rowKey(m), offset = row.getBoundingClientRect().top - boxTop()
    nextTick(() => {
      const at = next.findIndex(x => rowKey(x) === key)
      const same = at < 0 ? null : el.querySelector(`.msg[data-i="${at}"]`)
      if (same) el.scrollTop += same.getBoundingClientRect().top - boxTop() - offset
      lastTop = el.scrollTop
    })
  }

  const onLog = (next, prev, busy) => {
    noteScroll()
    const fresh = appended(next ?? [], prev ?? [])
    if (!busy && fresh.some(isOwn)) return goLatest()
    if (!pinned && fresh.some(isIncoming)) missed.value = true
    if (busy) return
    const ask = askAt()
    if (!pinned) holdRow(next, prev ?? [])
    else if (ask?.seen) holdAsk(ask.top)
    else goLatest()
  }

  return { showLatest, goLatest, followTail, noteAsk, noteScroll, onLog }
}
