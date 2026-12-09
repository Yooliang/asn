// 開窗中的暫時列與 codex「僅顯示」列的終端入口（#3113）：什麼時候放「終端」鈕、什麼時候才說超過 1 分鐘。
// 只算畫面要顯示什麼；認哪一個窗在 Rust 端（launch/term/open_wait.rs），這裡不比對、不代按任何鍵。
import { hasTyped, procPidOf, resolveTyped } from '../partner-id.mjs'

export const OPEN_WAIT_MS = 60_000
export const OPEN_WAIT_POLL_MS = 2_000
export const OPENING_TEXT = '開啟中'
export const SLOW_OPEN_TEXT = '超過 1 分鐘還沒連上，可能停在登入或詢問畫面，請按「終端」處理。'
export const OPEN_TERM_LABEL = '終端'
export const LOOKUP_FAIL_TEXT = '查不到它的終端視窗，稍後會再試。'

// 剛消失的暫時列要交給誰：[{ from, to }]；名單上認得出那位就給他的 id，認不出（開不起來）給 null
export const pendingHandover = (before, after, friends) =>
  (before ?? []).filter(p => !after.some(x => x.id === p.id)).map(p => ({ from: p.id, to: resolveTyped(friends, p.node, p.agent)?.id ?? null }))

// 這一列要拿什麼去找窗：這台的暫時列給打的名字，這台的 codex 僅顯示列給程序編號；其他（含別台）都不找
export function openWaitQuery(friend, selfNode) {
  if (!friend || !selfNode || friend.node !== selfNode) return null
  if (friend.pending) return { typed: friend.agent }
  if (friend.entryKind !== 'process' || friend.engine !== 'codex') return null
  const pid = Number(procPidOf(friend.agent))
  return pid > 0 ? { pid } : null
}

// 後端回的是白話（例如同名視窗要先關一個）就照著講，重試不會好的事使用者才知道要做什麼；夾英文原文的用通用句
const plainWhy = text => (/^[「\u4e00-\u9fff]/.test(text) && !/[A-Za-z]{2}/.test(text) ? text : LOOKUP_FAIL_TEXT)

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
    label: pending ? OPENING_TEXT : '',
    button: show && pane ? OPEN_TERM_LABEL : '',
    note: slow ? SLOW_OPEN_TEXT : pending && state?.failed ? state.why : '',
  }
}
