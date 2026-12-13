import { BOTTOM_SLACK } from '../term/term-history.mjs'
import { isIncoming } from './read-sync.mjs'

const { ref, nextTick } = Vue

const rowKey = m => (m?.id ? `i${m.id}` : Number.isFinite(m?.seq) ? `s${m.seq}` : `${m?.k}|${m?.t}|${m?.text ?? ''}`)
const isOwn = m => m?.k === 'me' || (m?.k === 'sys' && m.nudge === true && m.mine === true)

function appended(next, prev) {
  const seen = new Set(prev.map(rowKey))
  let at = next.length
  while (at > 0 && !seen.has(rowKey(next[at - 1]))) at--
  return next.slice(at)
}

export function useFollowLatest(msgsEl) {
  let pinned = true, lastTop = 0
  const missed = ref(false)

  const goLatest = () => {
    pinned = true
    missed.value = false
    return nextTick(() => {
      const el = msgsEl.value
      if (!el) return
      el.scrollTop = el.scrollHeight
      lastTop = el.scrollTop
    })
  }

  const noteScroll = () => {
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
    if (pinned) goLatest()
    else holdRow(next, prev ?? [])
  }

  return { missed, goLatest, noteScroll, onLog }
}
