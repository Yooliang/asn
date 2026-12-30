import { sendDraftView, sendConfirmView, sendRequest, termRawStatus } from './term-panel.mjs'
import { hueOf, initial } from '../chat/text.mjs'
import { screenStatusOf } from '../partner/partner-status.mjs'
import { isProcessEntry } from '../roster/roster.mjs'

export const TERM_ID_PREFIX = 'term:'
export const termFriendId = id => `${TERM_ID_PREFIX}${id}`
export const isTermFriend = f => typeof f?.id === 'string' && f.id.startsWith(TERM_ID_PREFIX)
export const termIdOf = fid => (typeof fid === 'string' && fid.startsWith(TERM_ID_PREFIX) ? fid.slice(TERM_ID_PREFIX.length) : '')

const sameSpot = (f, row, selfNode) => f?.node === selfNode && f.engine === row.profile && Boolean(row.folder) && f.folder === row.folder && f.status !== 'offline' && !isProcessEntry(f)

export function rosterStatusOf(row, friends, selfNode) {
  const said = new Set((Array.isArray(friends) ? friends : []).filter(f => sameSpot(f, row, selfNode)).map(f => f.status))
  return said.size === 1 ? [...said][0] : 'unknown'
}

function rowStatus(row, friends, selfNode) {
  if (row.checked === false) return screenStatusOf('')
  const seen = screenStatusOf(termRawStatus(row.state))
  return seen === 'unknown' ? rosterStatusOf(row, friends, selfNode) : seen
}

export function termFriends(rows, { selfNode = '', device = '', friends = [] } = {}) {
  return (Array.isArray(rows) ? rows : []).filter(r => r && typeof r.id === 'string' && r.id).map(r => {
    const id = termFriendId(r.id)
    const nick = r.folder ? `${r.profile || '終端'}・${r.folder}` : r.title || `終端 #${r.id}`
    return {
      id, termId: r.id, node: selfNode, device, agent: '', nick, psm: r.folder ?? '',
      engine: r.profile || null, entryKind: 'term', onRoster: true, archived: false,
      status: rowStatus(r, friends, selfNode), termState: r.state, termBadge: r.state === 'waiting_user' ? '等你回答' : r.adopted ? '已接手' : '終端',
      adopted: r.adopted === true, hue: hueOf(id), dp: initial(nick),
    }
  })
}

export function composerView(row) {
  if (!row) return { mode: 'blocked', reason: '找不到這個終端（可能已經關掉）', unlock: '' }
  if (row.adopted === true && row.sendUnlocked !== true) return { mode: 'locked', reason: '這位夥伴還沒允許 ASN 代送文字', unlock: 'send' }
  if (row.state === 'waiting_user') return { mode: 'blocked', reason: '終端正在等你回答，請先處理上面的提示', unlock: '' }
  if (row.state === 'busy') return { mode: 'blocked', reason: '終端忙碌中，等它停下來再送', unlock: '' }
  if (!row.cwd) return { mode: 'blocked', reason: '這個終端沒有工作資料夾紀錄，不能代送', unlock: '' }
  return { mode: 'ready', reason: '', unlock: '' }
}

// ---- 確認列狀態機 ----
// phase：idle（沒有確認列）／confirm（確認列出現，等使用者在電腦按）／phone（已傳到手機，等手機或電腦先確認）／sending（已按確認送出，等結果）
// 每個動作回 { state, effects }；effects 只會是下面幾種，接線照順序呼叫：
//   { type: 'offer', req }    → 叫 term_remote_offer_send（參數 { req }）
//   { type: 'withdraw', id }  → 叫 term_remote_withdraw（參數 { id }）
//   { type: 'send', req }     → term_send（只有 confirm 動作會產生）
export const IDLE = Object.freeze({ phase: 'idle', termId: '', text: '', enter: true, error: '' })

const withdrawIf = s => (s.phase === 'phone' ? [{ type: 'withdraw', id: s.termId }] : [])

/** row：目前的終端列（rowsOf 輸出）；action.type：ask／phone／confirm／cancel／edit／leave／done／failed */
export function confirmReduce(state, action, row) {
  const s = state && typeof state === 'object' ? state : IDLE
  const a = action ?? {}
  switch (a.type) {
    case 'ask': {   // 輸入框按「送出」：只跳確認列，不送、不傳手機
      if (s.phase !== 'idle') return { state: s, effects: [] }
      const text = String(a.text ?? '')
      const enter = a.enter !== false
      if (composerView(row).mode !== 'ready' || !sendDraftView(row, text).ok) return { state: { ...IDLE, error: composerView(row).reason || sendDraftView(row, text).reason }, effects: [] }
      return { state: { phase: 'confirm', termId: row.id, text, enter, error: '' }, effects: [] }
    }
    case 'phone': {   // 確認列按「改用手機確認」：這時才傳到手機
      if (s.phase !== 'confirm' || !row || row.id !== s.termId) return { state: s, effects: [] }
      const req = sendRequest(row, s.text, s.enter)
      if (!req) return { state: { ...IDLE, error: sendDraftView(row, s.text).reason }, effects: [] }
      return { state: { ...s, phase: 'phone' }, effects: [{ type: 'offer', req }] }
    }
    case 'confirm': {   // 確認列按「確認送出」（電腦本機）：唯一會產生 send 的地方；有手機請求時後端 local_confirm_send 會一併作廢
      if ((s.phase !== 'confirm' && s.phase !== 'phone') || !row || row.id !== s.termId) return { state: s, effects: [] }
      if (composerView(row).mode !== 'ready') return { state: { ...IDLE, error: composerView(row).reason }, effects: withdrawIf(s) }
      const req = sendRequest(row, s.text, s.enter)
      if (!req) return { state: { ...IDLE, error: sendDraftView(row, s.text).reason }, effects: withdrawIf(s) }
      return { state: { ...s, phase: 'sending' }, effects: [{ type: 'send', req }] }
    }
    case 'cancel':   // 確認列按「取消」
    case 'edit':     // 確認列出現時又改了輸入框的字：舊的作廢，要重新按送出
    case 'leave':    // 換到別的對話、關掉視窗、終端從清單消失
      if (s.phase === 'idle' || s.phase === 'sending') return { state: s, effects: [] }
      return { state: { ...IDLE }, effects: withdrawIf(s) }
    case 'done':     // 送出成功（本機或手機確認後回報）
      return { state: { ...IDLE }, effects: [] }
    case 'failed':   // 送出失敗、手機拒絕或過期
      return { state: { ...IDLE, error: String(a.error ?? '沒有送出') }, effects: [] }
    default:
      return { state: s, effects: [] }
  }
}

/** 確認列要顯示的內容（沿用終端面板的確認框文字）；phase 是 idle／sending 時回 null */
export function confirmBarView(state, row) {
  if (!state || (state.phase !== 'confirm' && state.phase !== 'phone') || !row || row.id !== state.termId) return null
  const v = sendConfirmView(row, state.text, state.enter)
  if (!v) return null
  return { ...v, preview: state.text.length > 60 ? `${state.text.slice(0, 60)}…` : state.text, waitingPhone: state.phase === 'phone', phoneNote: state.phase === 'phone' ? '已傳到手機，2 分鐘內在手機按確認或拒絕；也可以直接在這裡按確認送出' : '' }
}

// ---- 送字時間軸（只記在本機記憶體，ASN 重開就清掉）----
export const TIMELINE_MAX = 50
const ENTRY_LABEL = { confirm: '等你確認', phone: '等手機確認', sending: '送出中', sent: '已送出', rejected: '手機已拒絕', withdrawn: '已撤回', expired: '已過期', handled: '手機已處理', failed: '沒有送出' }
export const entryLabel = st => ENTRY_LABEL[st] ?? ENTRY_LABEL.failed

/** 加一筆（最新的在最後，超過上限丟最舊的）。key 由呼叫端給（例如時間戳＋序號），同 key 不重複加 */
export function timelineAdd(list, { key, at, text, status }) {
  const arr = Array.isArray(list) ? list : []
  if (!key || arr.some(e => e.key === key)) return arr
  const next = [...arr, { key, at: Number(at) || 0, text: String(text ?? '').slice(0, 2000), status: Object.hasOwn(ENTRY_LABEL, status) ? status : 'failed', detail: '' }]
  return next.length > TIMELINE_MAX ? next.slice(next.length - TIMELINE_MAX) : next
}
/** 更新一筆的狀態；找不到 key 就原樣回傳 */
export function timelineSet(list, key, status, detail = '') {
  const arr = Array.isArray(list) ? list : []
  if (!arr.some(e => e.key === key)) return arr
  return arr.map(e => (e.key === key ? { ...e, status: Object.hasOwn(ENTRY_LABEL, status) ? status : 'failed', detail: String(detail ?? '').slice(0, 200) } : e))
}
/** 後台 term_requests.status → 時間軸狀態（migration 20261026400000 的八種；不認得的當 failed） */
const REMOTE_TO_ENTRY = { pending: 'phone', approved: 'sending', taken: 'sending', done: 'sent', denied: 'rejected', cancelled: 'withdrawn', expired: 'expired', failed: 'failed' }
export const remoteStatusToEntry = s => (Object.hasOwn(REMOTE_TO_ENTRY, s) ? REMOTE_TO_ENTRY[s] : 'failed')

// ---- 終端畫面文字（#331 決定 B：只在本機顯示、唯讀；不轉寄、不上傳、不進信件）----
export const SCREEN_LINES = 40
export const SCREEN_MAX = 4000
/** term_read 的原文 → 顯示用純文字：去掉 ANSI 跳脫序列與控制字元（保留換行與 tab）、只留最後 SCREEN_LINES 行、限制字數。畫面用 {{ }} 顯示，不准 v-html */
export function screenText(raw) {
  const t = String(raw ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')          // CSI（顏色、游標）
    .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '')   // OSC（標題、超連結）
    .replace(/\u001b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
  const lines = t.split('\n')
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const tail = lines.slice(-SCREEN_LINES).join('\n')
  return tail.length > SCREEN_MAX ? tail.slice(tail.length - SCREEN_MAX) : tail
}

export const TERM_BAR_WHY = Object.freeze({
  call: 'ASN 直接開的終端夥伴還不支援通話',
  window: '這裡本身就是終端畫面',
  model: '直接開的終端還不能在這裡切換模型',
  subs: '直接開的終端還看不到子代理',
  tasks: '直接開的終端還看不到工作項目',
  manage: '直接開的終端還沒有管理項目',
})

export const TERM_CLOSE_KEY = 'term:close'
export const TERM_RELEASE_KEY = 'term:release'
export const TERM_RELEASE_LABEL = '解除接手'
export const TERM_ADOPTED_MANAGE_WHY = `接手來的窗格請用「${TERM_RELEASE_LABEL}」`
export function termBarBlocked() {
  const { manage: _m, ...rest } = TERM_BAR_WHY
  return Object.freeze(rest)
}
export const termManageItems = row => (!row ? [] : row.adopted === true ? [{ key: TERM_RELEASE_KEY, label: TERM_RELEASE_LABEL }] : [{ key: TERM_CLOSE_KEY, label: '關閉終端' }])
export const termCloseTitle = row => `要關閉『${row?.title || '這個終端'}』嗎？`
export const TERM_CLOSE_NOTE = '夥伴會結束，畫面也會關掉。'
export async function closeTermRun(termApi, row) {
  if (!row?.id || row.adopted === true) return { ok: false, error: row?.adopted === true ? TERM_ADOPTED_MANAGE_WHY : '找不到這個終端（可能已經關掉）' }
  if (typeof termApi?.termStop !== 'function') return { ok: false, error: '這台裝置沒有本機終端，不能關閉終端' }
  try { await termApi.termStop({ id: row.id }); return { ok: true, error: '' } } catch (e) {
    console.info('[終端] 關閉失敗：', e)
    return { ok: false, error: '沒能關閉這個終端，請稍後再試' }
  }
}
export async function releaseTermRun(termApi, row) {
  if (!row?.id || row.adopted !== true) return { ok: false, error: '找不到這個接手來的窗格（可能已經關掉）' }
  try { await termApi.termStop({ id: row.id }); return { ok: true, error: '' } } catch (e) {
    console.info('[終端] 解除接手失敗：', e)
    return { ok: false, error: '沒能解除接手，請稍後再試' }
  }
}
