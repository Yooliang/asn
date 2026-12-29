import { isChatKey } from '../partner-id.mjs'
import { noticeFailMs } from '../notice/notify.mjs'
import { INTERRUPT_OP, OP_DONE_HIDE_MS, OP_UNCONFIRMED_HIDE_MS, mayBeWorking, opNeverWorks, partnerEngine } from '../partner/partner-ops.mjs'
import { isMergedAway } from '../notice/notice.mjs'

export const EMPTY_CHAT_TEXT = '從夥伴分頁點一位開始對話'
export const LOADING_CHAT_TEXT = '載入中…'
export const normalizeLastChat = raw => (isChatKey(raw) ? raw : '')
export function chatPageState(friends, lastId) {
  const id = normalizeLastChat(lastId)
  if (!id) return { kind: 'empty', friend: null, text: EMPTY_CHAT_TEXT }
  const f = (friends ?? []).find(x => x?.id === id)
  // 已併進「通知」的舊收發室列（#848／#895）：升級前最後開著它，對話頁也不再開它（它的信在「通知」分頁）
  if (f && isMergedAway(f)) return { kind: 'empty', friend: null, text: EMPTY_CHAT_TEXT }
  if (f) return { kind: 'friend', friend: f, text: '' }
  if (!(friends ?? []).length) return { kind: 'loading', friend: null, text: LOADING_CHAT_TEXT }
  return { kind: 'empty', friend: null, text: EMPTY_CHAT_TEXT }
}

export const OP_STEP = { rename: 'form', model: 'pick', close: 'confirm', handover: 'confirm', restart: 'confirm', remove: 'confirm', info: 'run', resume: 'run', [INTERRUPT_OP]: 'confirm' }
export const opStep = op => OP_STEP[op] ?? ''
export const showsInSheet = op => op === 'info'

export const MODEL_NOTE = '這幾個是 Claude 的別名，會自動指向最新版；那台電腦不支援的會回報失敗。'

const runKey = id => (typeof id === 'string' && id.length > 0 ? id : '')
export const runFor = (runs, id) => (runKey(id) && runs && Object.prototype.hasOwnProperty.call(runs, id) ? runs[id] : null)
export function setRun(runs, id, run) {
  if (!runKey(id)) return runs ?? {}
  return { ...(runs ?? {}), [id]: run }
}
export function clearRun(runs, id) {
  if (!runFor(runs, id)) return runs ?? {}
  const { [id]: _gone, ...rest } = runs
  return rest
}
// 改名完成後對話跳到新位址：進度跟著搬過去，舊位址清掉不殘留；from／to 相同或沒有進度就不動
export function moveRun(runs, from, to) {
  const run = runFor(runs, from)
  if (!run || !runKey(to) || from === to) return runs ?? {}
  return setRun(clearRun(runs, from), to, run)
}

// 夥伴操作的狀態列（#1907）：run＝{ op, name, view }；回 null＝不顯示。只有一行字（text），不放步驟、不放補充、不放任何按鈕。
// 擁有者 12-13（#3827）：狀態列不放按鈕；失敗依字數 6～12 秒後退回額度列（滑鼠／手指按住暫停），對話尾端留記錄
const FAIL_NEXT_STEP = '，再按一次就會重試'
const bannerText = v => (v?.phase === 'failed' && !v.noRetry ? `${String(v.text ?? '').trim().replace(/[。.]$/, '')}${FAIL_NEXT_STEP}` : v?.text)
export function runBanner(run) {
  const v = run?.view
  if (!v) return null
  // 失敗後面接一句能做的事（沒有按鈕可按，要說清楚下一步；再按也沒用的失敗，例如找不到對話紀錄，view.noRetry 就不接）
  const text = bannerText(v)
  return { phase: v.phase, done: v.done === true, text, hideMs: hideAfterMs(v) }
}
// 要在對話尾端留記錄的夥伴操作：失敗一律留；成功只有「換班接手」留（交接結果之後還要查）。其他操作成功、進行中、還沒確認都不留。
// 記錄的字就是狀態列的字：#1907 的規矩，交接檔位置等細節不放畫面（view.log 只進 ui.log），所以這裡也不會有路徑
export const OP_RECORD_ON_DONE = ['rename', 'model', 'close', 'handover', 'resume', 'restart']
export const opWantsRecord = (op, phase) => phase === 'failed' || (phase === 'done' && OP_RECORD_ON_DONE.includes(op))

// 對話最下面那條狀態列要顯示的夥伴操作進度或結果（#2177）：電腦與手機共用；跟原本的狀態列一樣「夥伴名：句子」。沒有進度回 null（那一行就回到額度列）。
// record：要不要在對話尾端留一行記錄；seq：這是第幾次送出（同一次只留一次記錄，換對話再回來不重寫）
export function opLineNote(run) {
  const b = runBanner(run)
  if (!b) return null
  const name = String(run?.name ?? '').trim()
  return { phase: b.phase, done: b.done, text: name ? `${name}：${b.text}` : b.text, record: opWantsRecord(run?.op, b.phase) && run.view.noted !== true, seq: Number(run?.seq) || 0, ...(run.view.noteRid ? { rid: run.view.noteRid } : {}), ...(run.view.recText ? { recText: name ? { ...run.view.recText, head: `${name}：${run.view.recText.head}` } : run.view.recText } : {}) }
}
export const hideAfterMs = v => (v?.phase === 'done' && !(v.rows ?? []).length ? OP_DONE_HIDE_MS : v?.phase === 'unconfirmed' ? OP_UNCONFIRMED_HIDE_MS : v?.phase === 'failed' ? noticeFailMs(bannerText(v)) : 0)

export const viewUpdater = (st, token, currentToken) => v => { if (token === currentToken()) st.view = v }

export const PHONE_HIDDEN_OPS = ['console']
export const ACP_ONLY_OPS = ['restart']
export const WHEN_FITS_OPS = [INTERRUPT_OP, 'resume', ...ACP_ONLY_OPS]
export function phoneOpApplies(key, friend, ctx = {}) {
  if (PHONE_HIDDEN_OPS.includes(key)) return false
  if (!friend) return true
  const engine = partnerEngine(friend)
  if (opNeverWorks(key, friend, ctx)) return false
  if (key === INTERRUPT_OP) return mayBeWorking(friend)
  if (key === 'resume') return friend.status === 'offline' && engine !== 'acp'
  if (ACP_ONLY_OPS.includes(key)) return engine === 'acp'
  return true
}
export function phoneOpsRows(items, friend = null, ctx = {}) {
  return (items ?? []).filter(i => i && phoneOpApplies(i.key, friend, ctx))
}
