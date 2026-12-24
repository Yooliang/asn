// 帳號卡設備列「切換」的結果：原位顯示、切換後畫面同步（#2111 ③、#2110）。電腦（claude-accounts／settings-panel）與手機（m.js）共用這一份。
// 純邏輯：不碰 DOM、不碰 Tauri。按下去 → 那一列「切換中…」→ 結果出來 → 重讀帳號列表直到那一列真的變成「使用中」→ 那一列下方顯示一句話。
// 成功＝綠色（約 6 秒後自己消失）；失敗＝紅色（留著到再按一次）；不跳框。原文（錯誤代碼、回應內容）只進 log。

import { CATALOG } from '../i18n/catalog.mjs'
import { DEFAULT_LANG } from '../i18n/lang.mjs'
import { t } from '../i18n/t.mjs'
import { errorSentence, hasCjk, isOffline, uncodedText } from '../notice/plain-errors.mjs'

export const SWITCH_RESULT_OK_MS = 6000    // 成功那一句停留多久
export const SWITCH_SYNC_MS = 30000         // 成功後等列表更新最多多久，期間那一列維持「切換中…」
export const SWITCH_SYNC_POLL_MS = 3000     // 等列表更新時每隔多久重讀一次
export const SWITCH_NOT_TAKEN_MS = 30000    // 送出這麼久那台還沒取走指令，就告訴使用者最多還要等多久（asn#2723）

// 兩句裡的時間是後台的作廢期限（acct_expire）：沒人取走 3 分鐘、取走了沒回報 10 分鐘
export const SWITCH_NOT_TAKEN_TEXT = CATALOG['accounts.switch.not_taken'][DEFAULT_LANG]
export const SWITCH_BUSY_TEXT = CATALOG['err.acct.busy'][DEFAULT_LANG]
/** 查到的狀態還是沒被取走、又已經等了夠久 → 要講的那句；其他回空字串 */
export const notTakenText = (st, waitedMs) => (st?.status === 'pending' && waitedMs >= SWITCH_NOT_TAKEN_MS ? t('accounts.switch.not_taken') : '')

export const SWITCH_CANCELLED_DETAIL = '發起端取消了這次切換'
export const SWITCH_CANCEL_TEXT = Object.freeze({
  get button() { return t('accounts.switch_cancel.button') },
  get aria() { return t('accounts.switch_cancel.label') },
  get busy() { return t('accounts.switch_cancel.busy') },
  get done() { return t('accounts.switch_cancel.done') },
  get taken() { return t('accounts.switch_cancel.taken') },
  get over() { return t('accounts.switch_cancel.over') },
  get unsupported() { return t('accounts.switch_cancel.unsupported') },
  fail: why => t('accounts.switch_cancel.failed', { why }),
})

// 那台回 denied 有兩種：使用者按了不同意；那台沒打開「允許別台設備替這台切換帳號」（原因欄是 Rust 的 NOT_ALLOWED 那一句，守門測試比對兩邊一致）
export const SWITCH_NOT_ALLOWED_DETAIL = '這台沒有允許切換帳號'
export const SWITCH_NOT_ALLOWED_TEXT = CATALOG['accounts.switch.not_allowed'][DEFAULT_LANG]
/** 那台沒打開設定時要講的那句；其他回空字串 */
export const notAllowedText = st => (st?.status === 'denied' && st.detail === SWITCH_NOT_ALLOWED_DETAIL ? t('accounts.switch.not_allowed') : '')

export const SWITCH_RESULT_TEXT = Object.freeze({
  ok: device => (device ? t('accounts.switch.done', { device }) : t('accounts.switch.done_there')),
  fail: why => t('accounts.switch.failed', { why }),
  get waiting() { return t('accounts.switch.waiting') },
})

const DOMAINS = ['acctswitch', 'acct']
const say = (name, params) => errorSentence(DOMAINS, name, params)
const errRaw = e => (typeof e === 'string' ? e : e?.message || '')
const failRaw = f => (f?.error ? errRaw(f.error) : f ? JSON.stringify(f) : '')

/**
 * 失敗原因的白話。f＝{ error?（例外或字串）, status?（'denied'｜'failed'）, detail?, code?（'timeout'｜'missing'｜'no_id'） }
 * 回一句以句號結尾的話；錯誤代碼、狀態碼、英文原文一律不放進去（呼叫端把原文寫進 log）。
 */
export function switchFailReason(f) {
  const x = f ?? {}
  if (x.code === 'timeout') return say('timeout')
  if (x.code === 'missing') return say('missing')
  if (x.code === 'no_id') return say('not_received')
  if (x.status === 'denied') return notAllowedText(x) || say('denied')
  if (x.status === 'failed') {
    const d = String(x.detail ?? '').trim().replace(/[。.]+$/, '')
    return hasCjk(d) ? uncodedText(say('not_finished_because', { detail: d }), say('not_finished')) : say('not_finished')
  }
  const raw = errRaw(x.error).trim()
  if (!raw) return say('failed')
  const m = /HTTP (\d{3})\s*([a-z_]*)/.exec(raw)
  if (m) {
    const said = say(m[2])
    if (said) return said
    if (m[1] === '404') return say('not_supported')
    if (m[1] === '401') return say('unauthorized')
    return say('no_answer')
  }
  if (isOffline(raw)) return t('common.offline_sentence')
  return hasCjk(raw) ? uncodedText(/[。！？]$/.test(raw) ? raw : `${raw}。`, say('failed')) : say('failed')
}

export function cancelFailText(e) {
  const code = /HTTP \d{3}\s*([a-z_]*)/.exec(errRaw(e))?.[1] ?? ''
  if (code === 'taken') return SWITCH_CANCEL_TEXT.taken
  if (code === 'done') return SWITCH_CANCEL_TEXT.over
  if (code === 'not_found') return SWITCH_CANCEL_TEXT.fail(SWITCH_CANCEL_TEXT.unsupported)
  return SWITCH_CANCEL_TEXT.fail(switchFailReason({ error: e }))
}

/** 一列的識別：廠商｜帳號（不分大小寫）｜設備 */
export const switchRowKey = (vendor, account, node) => `${vendor}|${String(account ?? '').trim().toLowerCase()}|${node}`

/**
 * 切換結果的狀態與流程。state＝一個物件（電腦、手機都傳 reactive({})），key → { phase: 'busy'|'ok'|'fail'|'waiting', text, seq }。
 * press({ key, label, run, reload, synced })：
 *   run(note) → { ok: true } 或 { ok: false, fail }（fail 給 switchFailReason；拋例外也算失敗）；note(字) 在切換中那一列下方寫一句，空字串＝收掉
 *   reload() → 重讀帳號列表（成功後呼叫；失敗只寫 log）；synced() → 那一列現在是不是真的「使用中」了
 * 同一列正在切換時再按不理它；每次按的 seq 不同，舊的計時器不會洗掉新的結果。
 */
export function createSwitchTracker({ state, log = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), okMs = SWITCH_RESULT_OK_MS, syncMs = SWITCH_SYNC_MS, pollMs = SWITCH_SYNC_POLL_MS }) {
  let counter = 0
  const put = (key, v) => { state[key] = v }
  const clearLater = (key, seq) => setTimer(() => { if (state[key]?.seq === seq) delete state[key] }, okMs)
  async function press({ key, label, run, reload = async () => {}, synced = () => true }) {
    if (!key || state[key]?.phase === 'busy') return state[key] ?? null
    const seq = ++counter
    put(key, { phase: 'busy', text: '', seq })
    const note = (text, cancel = null) => {
      const cur = state[key]
      if (cur?.seq === seq && cur.phase === 'busy' && (cur.text !== text || (cur.cancel ?? null) !== cancel)) put(key, { phase: 'busy', text, seq, ...(cancel ? { cancel } : {}) })
    }
    let r
    try { r = await run(note) } catch (e) { r = { ok: false, fail: { error: e } } }
    if (r?.fail?.code === 'cancelled') {
      log('[帳號切換] 已取消：', key)
      put(key, { phase: 'cancelled', text: SWITCH_CANCEL_TEXT.done, seq })
      clearLater(key, seq)
      return state[key]
    }
    if (!r?.ok) {
      log('[帳號切換] 沒有切換成功：', key, failRaw(r?.fail))
      put(key, { phase: 'fail', text: SWITCH_RESULT_TEXT.fail(switchFailReason(r?.fail)), seq })
      return state[key]
    }
    const deadline = now() + syncMs
    let ok = false
    for (;;) {
      try { await reload() } catch (e) { log('[帳號切換] 切換後重讀列表失敗：', key, errRaw(e)) }
      if (state[key]?.seq !== seq) return state[key] ?? null   // 期間又按了別的（理論上被擋掉），不蓋掉新的
      let now1 = false
      try { now1 = synced() === true } catch (e) { log('[帳號切換] 判斷列表有沒有更新失敗：', key, errRaw(e)) }
      if (now1) { ok = true; break }
      if (now() >= deadline) break
      await sleep(pollMs)
    }
    if (ok) put(key, { phase: 'ok', text: SWITCH_RESULT_TEXT.ok(label), seq })
    else { log('[帳號切換] 已送出但列表等不到更新：', key); put(key, { phase: 'waiting', text: SWITCH_RESULT_TEXT.waiting, seq }) }
    clearLater(key, seq)
    return state[key]
  }
  return { press, state }
}

export const SWITCH_RESULT_KINDS = Object.freeze({ ok: 'ok', fail: 'fail', waiting: 'empty' })
export const switchResultKind = phase => SWITCH_RESULT_KINDS[phase] ?? 'empty'
export const switchResultOf = (state, key) => {
  const r = state?.[key]
  if (!r || !r.text) return null
  const phase = r.phase === 'busy' || r.phase === 'cancelled' ? 'waiting' : r.phase
  const out = { phase, kind: switchResultKind(phase), text: r.text }
  return r.phase === 'busy' && r.cancel ? { ...out, cancel: r.cancel } : out
}
export const switchBusyNode = (state, vendor, account, nodes) => nodes.find(n => state?.[switchRowKey(vendor, account, n)]?.phase === 'busy') ?? ''
