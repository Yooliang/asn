// 用量列「重新起算」（#2731）：就地確認的狀態機，與送出、結果判斷。電腦與手機共用；純邏輯，不碰畫面、不碰 Tauri，計時器可注入所以能單測。
// 起算點存在後台（夥伴代號為單位，電腦與手機同一份），這裡只管：按一下→就地確認（3 秒沒再按就恢復）→再按一次才送出→起算中→結果。
// 狀態（對某一位夥伴）：idle＝閒著、confirming＝等再按一次、busy＝起算中。確認狀態一次只記一位夥伴：換夥伴就歸零，不能把對上一位的確認帶給下一位。
// 結果三種：成功（回傳 ok === true）、失敗（ok:false、後台舊版 404、其他錯誤）、連不上（傳輸層丟出連線例外）。畫面只說白話，原文寫進記錄。
import { USAGE_SINCE_TEXT as TEXT } from '../notice/plain-errors.mjs'
import { clockText } from './usage-format.mjs'

export const SINCE_CONFIRM_MS = 3000 // 再按一次確認的等待時間；說明文字裡的「3 秒」要跟這個一致
export const SINCE_MIN_GAP_MS = 400  // 進入確認後這麼短的時間內的再按忽略：連點兩下（雙擊）不能一路衝過確認直接送出

/** 送給後台的內容：節點與夥伴代號來自名單（認人只送代號，不送名字） */
export const buildSinceBody = friend => ({ node: friend?.node, partner_id: friend?.partnerId })

const CONNECT_FAILED = /連線失敗/    // 傳輸層（Rust）只有真的連不上才用這個字（"<動作> 連線失敗：…"）；其餘一律當失敗——後台有回話（含 404、409）、格式被擋下、尚未登入，重試也不會變
const NOT_SIGNED_IN = /尚未登入/      // 本人簽章要先登入：失敗，但白話要說「請先登入」
/** 傳輸層丟出的錯誤原文 → 'offline'（連不上）或 'fail'（失敗）。正向比對「連線失敗」，不用排除法：沒看過的錯誤不會被誤判成連不上而讓鈕灰掉 */
export const sinceErrorKind = raw => (CONNECT_FAILED.test(String(raw ?? '')) ? 'offline' : 'fail')

const atOf = v => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) && t > 0 ? t : null }
const jsonOf = v => { try { return JSON.stringify(v) } catch { return String(v) } }
const fail = (kind, text) => ({ ok: false, kind, text })

/**
 * 送出一次重新起算。回 { ok: true, sinceAt（毫秒）, text } 或 { ok: false, kind: 'fail' | 'offline', text }；不丟錯。
 * api 要有 partnerUsageSince（lib/core/tauri.mjs 的 transport）；沒有（舊的傳輸層）就說要先更新。
 */
export async function runSince({ api, friend, now = Date.now, log = (...a) => console.info('[ASN]', ...a) } = {}) {
  if (!friend?.partnerId || !friend?.node) { log('[用量] 重新起算：夥伴沒有代號或節點'); return fail('fail', TEXT.failNoPartner) }
  if (typeof api?.partnerUsageSince !== 'function') { log('[用量] 重新起算：這個畫面還沒有接上命令'); return fail('fail', TEXT.failNoApi) }
  try {
    const r = await api.partnerUsageSince(buildSinceBody(friend))
    if (r && r.ok === true) { const at = atOf(r.since_at) ?? now(); return { ok: true, sinceAt: at, text: TEXT.done(clockText(at)) } }
    log('[用量] 重新起算失敗：', jsonOf(r))
    return fail('fail', TEXT.fail)
  } catch (e) {
    const raw = typeof e === 'string' ? e : e?.message ?? String(e)   // Tauri 丟的可能是字串
    log('[用量] 重新起算失敗：', raw)
    const kind = sinceErrorKind(raw)
    return fail(kind, kind === 'offline' ? TEXT.offline : NOT_SIGNED_IN.test(raw) ? TEXT.failNoLogin : TEXT.fail)
  }
}

const timers = { set: (fn, ms) => globalThis.setTimeout(fn, ms), clear: t => globalThis.clearTimeout(t) }

/**
 * 就地確認的狀態機。
 *   press(key, send)：第一次按（閒著）→ 進入確認並開始計時，回 null；確認中再按同一位（超過 minGapMs 才算，連點兩下的第二下忽略）→ 停計時、標成起算中、呼叫 send()，回 send 的結果；起算中再按 → 不重送，回 null。
 *   stateFor(key)：'idle' | 'confirming' | 'busy'。確認狀態只屬於一位夥伴；起算中是各位各自的（換看別位不影響送出中的那一筆）。
 *   resetConfirm()：換夥伴、關抽屜時叫；dispose()：元件銷毀時叫，清計時器，之後的結果不再通知畫面。
 * onChange 每次狀態變了就叫一次（畫面用它重畫）。setTimer／clearTimer 可注入（測試用假計時器）。
 */
export function createSinceFlow({ confirmMs = SINCE_CONFIRM_MS, minGapMs = SINCE_MIN_GAP_MS, now = () => Date.now(), setTimer = timers.set, clearTimer = timers.clear, onChange = () => {} } = {}) {
  let confirmKey = '', confirmAt = 0, timer = null, dead = false
  const busy = new Set()
  const notify = () => { if (!dead) onChange() }
  const stopTimer = () => { if (timer !== null) { clearTimer(timer); timer = null } }
  const stateFor = key => (key && busy.has(key) ? 'busy' : key && key === confirmKey ? 'confirming' : 'idle')
  function resetConfirm() { stopTimer(); if (confirmKey) { confirmKey = ''; notify() } }
  function beginConfirm(key) {
    stopTimer(); confirmKey = key; confirmAt = now()
    timer = setTimer(() => { timer = null; if (confirmKey === key) { confirmKey = ''; notify() } }, confirmMs)
    notify()
  }
  async function press(key, send) {
    if (dead || !key || typeof send !== 'function') return null
    const st = stateFor(key)
    if (st === 'busy') return null
    if (st === 'idle') { beginConfirm(key); return null }
    if (now() - confirmAt < minGapMs) return null   // 連點兩下：第二下當沒按，仍在確認中、計時不重來
    stopTimer(); confirmKey = ''; busy.add(key); notify()
    try { return await send() } catch (e) { console.warn('[ASN]', '[用量] 重新起算送出時出錯：', typeof e === 'string' ? e : e?.message ?? String(e)); return fail('fail', TEXT.fail) } finally { busy.delete(key); notify() }
  }
  function dispose() { dead = true; stopTimer(); confirmKey = ''; busy.clear() }
  return { press, stateFor, resetConfirm, dispose }
}
