import { t } from '../i18n/t.mjs'
import { hasTyped, procPidOf, resolveTyped } from '../partner-id.mjs'
import { stuckAskOf, stuckHintOf, stuckShortOf, stuckTailOf, stuckViewable } from './stuck-where.mjs'

export const OPEN_WAIT_MS = 60_000
export const OPEN_WAIT_POLL_MS = 2_000
export const OPEN_WAIT_TEXT = Object.freeze({
  get opening() { return t('open_wait.opening') },
  get slow() { return t('open_wait.slow') },
  get term() { return t('open_wait.term') },
  get lookupFailed() { return t('open_wait.lookup_failed') },
  get remoteOpening() { return t('open_wait.remote_opening') },
  get remoteNoView() { return t('open_wait.remote_no_view') },
  get remoteAsking() { return t('open_wait.remote_asking') },
  get remoteNoInput() { return t('open_wait.remote_no_input') },
  get remoteNoApi() { return t('open_wait.remote_no_api') },
})
export const REMOTE_AVAIL_RETRY_MS = 10_000
const PANE_BY_PROCESS = ['codex', 'pi']

export const pendingHandover = (before, after, friends) =>
  (before ?? []).filter(p => !after.some(x => x.id === p.id)).map(p => ({ from: p.id, to: resolveTyped(friends, p.node, p.agent)?.id ?? null }))

export function createPendingRecordCarry(limit = 20) {
  const held = new Map(), moved = new Map()
  return {
    movedTo: id => moved.get(id) ?? '',
    hold(id, entry) { held.set(id, [...(held.get(id) ?? []), entry]) },
    handover(from, to) {
      const list = held.get(from) ?? []
      held.delete(from)
      if (!to) return []
      moved.set(from, to)
      while (moved.size > limit) moved.delete(moved.keys().next().value)
      return list
    },
  }
}

export const isRemotePending = (friend, selfNode) => friend?.pending === true && Boolean(friend.node) && Boolean(selfNode) && friend.node !== selfNode

export function remotePendingView(friend, { hasView = false, hasInput = false, avail = null, refused = false } = {}) {
  const stuck = typeof friend?.stuck === 'string' ? friend.stuck : ''
  const base = stuck ? stuckNoteOf(friend, avail === true, !hasInput || refused) : hasView && avail === true ? OPEN_WAIT_TEXT.remoteOpening : ''
  const why = !hasView ? OPEN_WAIT_TEXT.remoteNoApi : avail === false ? OPEN_WAIT_TEXT.remoteNoView : avail === null ? OPEN_WAIT_TEXT.remoteAsking : !hasInput ? OPEN_WAIT_TEXT.remoteNoInput : ''
  return {
    show: true,
    label: stuck ? stuckShortOf(stuck) : OPEN_WAIT_TEXT.opening,
    button: hasView && (!stuck || stuckViewable(stuck)) ? OPEN_WAIT_TEXT.term : '',
    buttonOff: avail !== true,
    typeButton: hasView && avail === true,
    typeOff: !hasInput,
    note: [base, why].filter(Boolean).join(' '),
  }
}

function stuckNoteOf(friend, withHint, noAnswer) {
  const hint = noAnswer ? stuckAskOf(friend.stuck, friend.agent) : stuckHintOf(friend.stuck, friend.agent)
  return (withHint && hint !== stuckShortOf(friend.stuck) ? hint : '') + stuckTailOf(friend)
}

export function openWaitQuery(friend, selfNode) {
  if (!friend || !selfNode || friend.node !== selfNode) return null
  if (friend.pending) return { typed: friend.agent }
  if (friend.entryKind !== 'process' || !PANE_BY_PROCESS.includes(friend.engine)) return null
  const pid = Number(procPidOf(friend.agent))
  return pid > 0 ? { pid } : null
}

// 後端回的是白話（例如同名視窗要先關一個）就照著講，重試不會好的事使用者才知道要做什麼；夾英文原文的用通用句
const plainWhy = text => (/^[「\u4e00-\u9fff]/.test(text) && !/[A-Za-z]{2}/.test(text) ? text : OPEN_WAIT_TEXT.lookupFailed)

// 問一次窗格。state＝{ pane, since, failed, why }：since 是窗開成的時間（後端不知道就用第一次看到窗的時間）
export async function probeOpenWait(api, query, state, { now = Date.now, log = line => console.warn(line), after = 0 } = {}) {
  try {
    const pane = await api.pane(query)
    // 開成時間早於這一列的是舊的同名窗，不是這次開的
    if (!pane || (pane.since_ms != null && pane.since_ms < after)) return { pane: null, since: state?.since ?? null, failed: false }
    return { pane, since: pane.since_ms ?? state?.since ?? now(), failed: false }
  } catch (e) {
    const text = String(e?.message ?? e)
    if (state?.error !== text) log(`[ASN] 找夥伴的終端視窗失敗（#3113）：${text}`)
    return { pane: null, since: state?.since ?? null, failed: true, error: text, why: plainWhy(text) }
  }
}

// 畫面要顯示什麼。僅顯示列：沒找到窗、或那位夥伴已經在名單上（連上了）就整塊不顯示
export function openWaitView(friend, state, { friends = [], now = Date.now() } = {}) {
  const pane = state?.pane ?? null
  const pending = friend?.pending === true
  const show = pending || Boolean(pane && !hasTyped(friends, friend.node, pane.name))
  const slow = Boolean(show && pane && state.since !== null && now - state.since >= OPEN_WAIT_MS)
  return {
    show,
    label: pending ? OPEN_WAIT_TEXT.opening : '',
    button: show && pane ? OPEN_WAIT_TEXT.term : '',
    note: slow ? OPEN_WAIT_TEXT.slow : pending && state?.failed ? state.why : '',
  }
}
