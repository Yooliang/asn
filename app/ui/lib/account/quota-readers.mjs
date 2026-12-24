// 這台讀額度與查詢代碼（todo-next-193；#2111 ④ 起在「設備 → 這台」）。設定頁的狀態與動作；純邏輯，node 測試可直接載入。
// MiniMax key 只經過這裡交給 Rust 存進憑證管理員，不留在狀態裡，也不進設定頁快照。
// 查詢代碼只在開的當下回一次：放在狀態裡顯示，使用者關掉或換一筆就清掉，之後讀不回來。

import { t } from '../i18n/t.mjs'
import { plainMessage, quotaShareErrorText } from '../notice/plain-errors.mjs'
import { makeQuotaReadersApi } from '../core/tauri.mjs'

export const QUOTA_TEXT = {
  get title() { return t('read_quota.title') },
  get grok() { return t('read_quota.grok') },
  get grokNote() { return t('read_quota.grok_note') },
  get agy() { return t('read_quota.agy') },
  get extra() { return t('read_quota.extra') },
  get extraShort() { return t('read_quota.extra_short') },
  extraDirs: n => t('read_quota.extra_dirs', { count: n }),
  get refreshOn() { return t('read_quota.refresh_on') },
  get refreshConfirm() { return t('read_quota.refresh_confirm') },
  get refreshOff() { return t('read_quota.refresh_off') },
  get refreshActive() { return t('read_quota.refresh_active') },
  get refreshNote() { return t('read_quota.refresh_note') },
  get refreshWarn() { return t('read_quota.refresh_warn') },
  get refreshRisk() { return t('read_quota.refresh_risk') },
  get refreshStopped() { return t('read_quota.refresh_stopped') },
  minimax: 'MiniMax',
  get minimaxNote() { return t('read_quota.minimax_note') },
  get minimaxUnsupported() { return t('read_quota.minimax_unsupported') },
  get minimaxOpen() { return t('read_quota.minimax_open') },
  minimaxCount: n => t('read_quota.minimax_count', { count: n }),
  get minimaxEmail() { return t('read_quota.minimax_email') },
  minimaxKey: 'key',
  get minimaxAdd() { return t('common.add') },
  get minimaxRemove() { return t('common.remove') },
  get minimaxConfirmRemove() { return t('read_quota.minimax_confirm_remove') },
  get minimaxNoKey() { return t('read_quota.minimax_no_key') },
  // 長說明收進可展開的「說明」
  get more() { return t('common.help') },
  get share() { return t('read_quota.share') },
  get shareAgain() { return t('read_quota.share_again') },
  get shareConfirmAgain() { return t('read_quota.share_again') },
  get shareCancel() { return t('common.cancel') },
  get shareRevoke() { return t('read_quota.share_revoke') },
  get shareConfirmRevoke() { return t('read_quota.share_revoke') },
  get shareAgainWarn() { return t('read_quota.share_again_warn') },
  get shareRevokeWarn() { return t('read_quota.share_revoke_warn') },
  get codeTitle() { return t('read_quota.code_title') },
  get codeOnce() { return t('read_quota.code_once') },
  get copy() { return t('common.copy') },
  get copied() { return t('common.copied') },
  get copyFail() { return t('common.copy_failed') },
  get close() { return t('read_quota.close') },
  get added() { return t('read_quota.added') },
  get removed() { return t('read_quota.removed') },
  get failGeneric() { return t('common.not_done') },
  get failInput() { return t('read_quota.fail_input') },
  get failFull() { return t('read_quota.fail_full') },
  get failShare() { return t('read_quota.fail_share') },
  get failLogin() { return t('read_quota.fail_login') },
  get revoked() { return t('read_quota.revoked') },
}

const EMPTY = { grok: false, grokInstalled: false, agy: false, minimax: [], minimaxSupported: false, status: { grok: '', agy: '' }, extra: false, extraRefresh: false, extraDirs: [] }

/** Rust 回的設定 → 畫面資料。形狀不對就當全關，不會顯示成已開。 */
export function normalizeReaders(v) {
  if (!v || typeof v !== 'object') return { ...EMPTY }
  const failures = v.status && typeof v.status === 'object' ? v.status : {}
  const text = x => (typeof x === 'string' && x ? plainMessage(x) : '')
  const failOf = email => (failures.minimax && typeof failures.minimax === 'object' ? text(failures.minimax[email]) : '')
  return {
    grok: v.grok === true,
    grokInstalled: v.grok_installed === true,
    agy: v.agy === true,
    minimaxSupported: v.minimax_supported === true,
    minimax: (Array.isArray(v.minimax) ? v.minimax : [])
      .filter(m => m && typeof m.email === 'string')
      .map(m => ({ email: m.email, hasKey: m.has_key === true, status: failOf(m.email) })),
    status: { grok: text(failures.grok), agy: text(failures.agy) },
    extra: v.extra_claude === true,
    extraRefresh: v.extra_claude === true && v.extra_claude_refresh === true,
    extraDirs: (Array.isArray(v.extra_claude_dirs) ? v.extra_claude_dirs : []).filter(d => d && typeof d.name === 'string').map(d => ({ name: d.name, status: text(d.status) })),
  }
}

export const shareKey = (vendor, account) => `${vendor}\n${account}`

/** 帳號卡「⋯」選單的項目（電腦；手機沒有查詢代碼功能所以不放）：沒有代碼＝產生；已有代碼＝重新產生＋撤銷（撤銷用危險色）。刪除帳號走另一頁的既有流程，不放在這裡 */
export const accountMenuItems = shared => (shared === true
  ? [{ key: 'share', label: QUOTA_TEXT.shareAgain }, { key: 'unshare', label: QUOTA_TEXT.shareRevoke, danger: true }]
  : [{ key: 'share', label: QUOTA_TEXT.share }])

/** 這張卡正在等原位確認的是哪一個動作（重新產生／撤銷）：null＝沒有；yes 鈕與警語都從這裡來 */
export function shareConfirmOf(confirm, key) {
  if (confirm === `again\n${key}`) return { op: 'quota-share', text: QUOTA_TEXT.shareAgainWarn, yes: QUOTA_TEXT.shareConfirmAgain, danger: false }
  if (confirm === `revoke\n${key}`) return { op: 'quota-unshare', text: QUOTA_TEXT.shareRevokeWarn, yes: QUOTA_TEXT.shareConfirmRevoke, danger: true }
  return null
}

export function createQuotaReaders({ invoke, reactive = x => x, onShareChanged = () => {}, clipboard = t => globalThis.navigator.clipboard.writeText(t), log = (...a) => console.info(...a) }) {
  const api = makeQuotaReadersApi(invoke)   // 指令名與參數形狀都在 lib/core/tauri.mjs 的出口（#2106 ⑬）
  // msg＝讀額度設定（MiniMax、自動換新）的訊息，只在「設備 → 這台 → 這台讀額度」顯示；
  // shareMsg＝查詢代碼（產生、撤銷、複製）的訊息 { key, text }，顯示在帳號頁那張帳號卡上。兩邊各寫各的，不共用一個欄位
  const s = reactive({ ...EMPTY, busy: false, msg: '', shareMsg: null, code: null, copied: false, confirm: '' })
  const apply = v => { Object.assign(s, normalizeReaders(v)) }
  const fail = (text, e) => { s.msg = text; log('[額度來源]', typeof e === 'string' ? e : e?.message ?? String(e)) }
  // 查詢代碼的失敗：白話寫在那張帳號卡上（shareMsg），原文進 log
  const shareFailed = (key, text, e) => { s.shareMsg = { key, text }; log('[額度來源]', typeof e === 'string' ? e : e?.message ?? String(e)) }
  const run = async (failText, work) => {
    if (s.busy) return false
    s.busy = true; s.msg = ''
    try { await work(); return true } catch (e) { fail(failText, e); return false } finally { s.busy = false }
  }
  const load = async () => { try { apply(await api.get()) } catch (e) { log('[額度來源]', e) } }
  const setSource = (source, on) => run(QUOTA_TEXT.failGeneric, async () => apply(await api.set(source, on === true)))
  const addMinimax = async ({ email, key } = {}) => {
    const mail = String(email ?? '').trim()
    const k = String(key ?? '').trim()
    if (!mail || !k) { s.msg = QUOTA_TEXT.failInput; return false }
    if (s.minimax.length >= 2 && !s.minimax.some(m => m.email === mail.toLowerCase())) { s.msg = QUOTA_TEXT.failFull; return false }
    const ok = await run(QUOTA_TEXT.failGeneric, async () => apply(await api.minimaxAdd(mail, k)))
    if (ok) s.msg = QUOTA_TEXT.added
    return ok
  }
  // 按兩次才生效的動作（移除、重新產生、撤銷）：第一次只把按鈕變成確認
  const confirmed = id => { if (s.confirm === id) { s.confirm = ''; return true } s.confirm = id; s.msg = ''; s.shareMsg = null; return false }
  const removeMinimax = async email => {
    if (!confirmed(`minimax\n${email}`)) return false
    const ok = await run(QUOTA_TEXT.failGeneric, async () => apply(await api.minimaxRemove(email)))
    if (ok) s.msg = QUOTA_TEXT.removed
    return ok
  }
  // 打開自動換新要按兩次；關閉不用
  const setRefresh = async on => {
    if (on === true && !confirmed('refresh')) return false
    s.confirm = ''
    return setSource('extra_claude_refresh', on === true)
  }
  const shareFail = e => quotaShareErrorText(e, QUOTA_TEXT)
  const share = async ({ vendor, account, shared } = {}) => {
    if (shared && !confirmed(`again\n${shareKey(vendor, account)}`)) return false
    s.code = null; s.copied = false
    if (s.busy) return false
    const key = shareKey(vendor, account)
    s.busy = true; s.msg = ''; s.shareMsg = null
    try {
      const r = await api.shareCreate(vendor, account)
      if (typeof r?.code !== 'string' || !r.code) throw new Error('沒有回傳代碼')
      s.code = { key: shareKey(vendor, account), value: r.code }
      onShareChanged()
      return true
    } catch (e) { shareFailed(key, shareFail(e), e); return false } finally { s.busy = false }
  }
  const unshare = async ({ vendor, account } = {}) => {
    if (!confirmed(`revoke\n${shareKey(vendor, account)}`)) return false
    if (s.busy) return false
    const key = shareKey(vendor, account)
    s.busy = true; s.msg = ''; s.shareMsg = null
    try {
      await api.shareRevoke(vendor, account)
      if (s.code?.key === key) s.code = null
      s.shareMsg = { key, text: QUOTA_TEXT.revoked, ok: true }
      onShareChanged()
      return true
    } catch (e) { shareFailed(key, shareFail(e), e); return false } finally { s.busy = false }
  }
  const copyCode = async () => {
    if (!s.code) return
    try { await clipboard(s.code.value); s.copied = true } catch (e) { shareFailed(s.code.key, QUOTA_TEXT.copyFail, e) }
  }
  const cancelConfirm = () => { s.confirm = '' }
  const closeCode = () => { s.code = null; s.copied = false }
  return { state: s, load, setRefresh, addMinimax, removeMinimax, share, unshare, copyCode, closeCode, cancelConfirm }
}

/** 設定頁快照：沒有 key，只有帳號與有沒有存。 */
export function quotaReadersView(s) {
  return {
    grok: s.grok, grokInstalled: s.grokInstalled, agy: s.agy, minimax: s.minimax, minimaxSupported: s.minimaxSupported, status: s.status,
    extra: s.extra, extraRefresh: s.extraRefresh, extraDirs: s.extraDirs,
    busy: s.busy, msg: s.msg, shareMsg: s.shareMsg, code: s.code, copied: s.copied, confirm: s.confirm,
  }
}
