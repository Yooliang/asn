import { switchRounds, switchStillText } from './switch-wait.mjs'
import { fetchRoster, normalizeQuotaState, rosterOk, unreportedLogins } from './account-roster.mjs'
import { loadRosterCache, saveRosterCache } from './roster-cache.mjs'
import { REPORT_RETRY_MS } from '../device/device-state.mjs'
import { sendAcctSwitch } from '../core/client-id.mjs'
import { nextReport, reportsDue } from '../core/report-reload.mjs'
import { acctErrorText } from './acct-error.mjs'
import { accountsErrorText as errText } from '../notice/plain-errors.mjs'
import { makeAccountsApi } from '../core/tauri.mjs'
import { latestCall } from '../core/latest-call.mjs'
import { t } from '../i18n/t.mjs'
import { canSwitchVendor, switchNotice, switchVendorOf } from './switch-vendors.mjs'
import { minimaxView } from './minimax-accounts.mjs'
import { createSwitchTracker, notAllowedText, notTakenText, switchRowKey } from './switch-result.mjs'

export const CURRENT_UNREADABLE = '讀不到目前登入的帳號'

export const INCOMPLETE_LABEL = '登入不完整'
export const INCOMPLETE_REASON = '這個帳號存的登入不完整，請重新登入一次再加入'
export const loginIncomplete = a => a?.login_incomplete === true || a?.incomplete === true
export const loginFailed = a => a?.login_failed === true
export const CURRENT_LABEL = '使用中'

export const USABLE_AT_LABEL = '上次確認可用'
export function usableAtText(a, tz) {
  const ms = a?.usable_at_ms != null ? Number(a.usable_at_ms) : typeof a?.usable_at === 'string' ? Date.parse(a.usable_at) : NaN
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const p = new Intl.DateTimeFormat('zh-TW', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)
  const g = t => p.find(x => x.type === t)?.value ?? ''
  return `${USABLE_AT_LABEL}：${g('year')}/${g('month')}/${g('day')} ${g('hour')}:${g('minute')}`
}

export function accountLine(a) {
  return [a.email, a.plan].filter(Boolean).join(' · ')
}

// 其他廠商先留位置（Gemini 之外的也可以之後加進來）
export const OTHER_VENDORS = [{ key: 'gemini', title: 'Gemini' }, { key: 'other', title: '其他' }]
export const VENDOR_UNSUPPORTED = '尚未支援'

// Codex 目前登入的一行說明
export function codexLine(c, err = '') {
  if (err) return err
  if (!c) return '這台電腦目前沒有登入 Codex。'
  if (c.mode === 'api_key') return '目前用 API 金鑰登入（沒有帳號 email）。'
  return accountLine({ email: c.email || '（讀不到 email）', plan: c.plan })
}

export const codexHere = (c, err = '', cli = null) => ({ loggedIn: Boolean(c), noLogin: cli?.login === 'not_needed', text: codexLine(c, err) })

export function remoteStatusText(st, email = '', waitedMs = 0) {
  switch (st?.status) {
    case 'pending': return notTakenText(st, waitedMs) || '已送出，等對方電腦取走指令…'
    case 'taken': return '對方電腦正在等使用者按確認…'
    case 'ok': return `對方已切換到 ${email}。對方開著的 Claude 視窗不用重開。`
    case 'denied': return notAllowedText(st) || '對方電腦上的使用者沒有同意。'
    case 'failed': return `切換失敗：${st.detail || '原因不明'}`
    default: return ''
  }
}
export const isFinalStatus = s => s === 'ok' || s === 'failed' || s === 'denied'

export function createAccountsUi({ invoke, api = makeAccountsApi(invoke), switchVendors = null, transport = null,reactive, devices = () => [], nodeLabel = n => n, sleep = ms => new Promise(r => setTimeout(r, ms)), pollMs = 3000, pollMax = 80, now = () => Date.now(), retryMs = REPORT_RETRY_MS, log = (...a) => console.info(...a), local = true, rosterOn = true, remoteRun = null, selfNode = () => '', ledger = null, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), notify = () => {} }) {
  const remoteErr = e => {
    log('[帳號切換] 錯誤原文：', errText(e))
    return acctErrorText(e)
  }
  const s = reactive({
    list: [], loginFailed: false, grok: [], current: null, currentErr: '', codex: null, codexErr: '', codexSaved: [], minimax: minimaxView(), msg: '', msgKind: '', busy: false, confirmDel: '',
    allowSwitch: true,
    remote: { node: '', vendor: 'claude', list: [], reportedAt: '', asnOnline: false, loading: false, busy: false, msg: '' },
    incoming: [],
    done: [],
    reports: {},
    savedSeq: 0,
    autoNote: '',
    mod: null,
    modFresh: false,
    quotaState: normalizeQuotaState(null),
    rowSwitch: {},
    roster: ledger ? null : loadRosterCache(),
    rosterLive: false,
    rosterReads: 0,
    switchVendors,
  })
  const say = (text, kind) => { s.msg = text; s.msgKind = text ? kind : '' }
  const keepCopy = ledger ? () => {} : saveRosterCache
  const stored = ledger && rosterOn ? ledger.load().then(r => { if (!s.roster) s.roster = r }) : null
  let rosterLive = false
  const loadRoster = latestCall({
    fetch: async () => {
      if (stored) await stored
      let live = false
      const next = await fetchRoster(async () => { const v = await api.roster(); live = rosterOk(v); return v }, undefined, s.roster)
      return { next, live }
    },
    apply: ({ next, live }) => {
      rosterLive = live
      if (live) { keepCopy(next); s.rosterLive = true }
      s.roster = next
      if (live) s.rosterReads++
    },
    fail: e => { rosterLive = false; log('[ASN] roster load failed', errText(e)) },
  })
  const refreshRoster = async () => {
    if (!rosterOn) return false
    await loadRoster()
    return rosterLive
  }
  const refreshMod = async () => {
    if (!local || s.mod?.state === 'installing') return
    s.modFresh = false
    try { s.mod = (await api.modReport()) ?? null } catch { console.warn('[ASN]', '讀外掛狀態沒成功') }
  }
  const installMod = async () => {
    if (!local || s.mod?.state === 'installing') return
    s.modFresh = false
    s.mod = { state: 'installing' }
    try { s.mod = (await api.modInstall()) ?? null } catch { s.mod = { state: 'failed' }; console.warn('[ASN]', '裝 Claude 外掛沒成功') }
    s.modFresh = s.mod?.state === 'installed'
  }
  const refresh = async () => {
    if (!local) return
    try { s.list = await api.list() } catch (e) { say(errText(e), 'fail') }
    try { s.current = (await api.current()) ?? null; s.currentErr = '' } catch (e) { s.current = null; s.currentErr = errText(e) || CURRENT_UNREADABLE }
    try { s.grok = (await api.grokList()) ?? [] } catch { s.grok = [] }
    try { s.codex = (await api.codexCurrent()) ?? null; s.codexErr = '' } catch (e) { s.codex = null; s.codexErr = errText(e) }
    try { s.codexSaved = (canSwitchVendor('codex') && await api.codexList()) || [] } catch { s.codexSaved = []; console.warn('[ASN]', 'codex_accounts_list failed') }
    await refreshMinimax()
    await refreshMod()
    await refreshLogin()
    await refreshQuota()
  }
  const refreshMinimax = async (note = {}) => {
    if (!canSwitchVendor('minimax')) return
    try { s.minimax = { ...minimaxView(await api.minimaxList()), ...note } } catch { s.minimax = { ...minimaxView(), ...note }; console.warn('[ASN]', 'minimax_accounts_list failed') }
  }
  const minimaxName = async email => {
    if (s.busy) return
    s.busy = true
    let note
    try { note = { msg: t('minimax_account.kept', { email: await api.minimaxName(email) }), failed: false } } catch (e) { note = { msg: errText(e), failed: true } }
    s.busy = false
    await refreshMinimax(note)
    void report()
  }
  const refreshLogin = async () => {
    if (!local) return
    try { s.loginFailed = (await api.loginFailed()) === true } catch { s.loginFailed = false }
  }
  const refreshQuota = async () => {
    if (!local) return
    try { s.quotaState = normalizeQuotaState(await api.quotaState()) } catch { console.warn('[ASN]', '讀額度查詢狀態沒成功') }
  }
  const report = async () => { if (!local) return false; try { await api.remoteReport(); return true } catch { console.warn('[ASN]', '回報帳號清單沒成功'); return false } }
  let told = []
  const openPage = async () => {
    const [live] = await Promise.all([refreshRoster(), refresh()])
    if (!live) return
    const missing = unreportedLogins(s.roster, selfNode(), s)
    const fresh = missing.some(k => !told.includes(k))
    told = missing
    if (!fresh) return
    if (await report()) await refreshRoster()
    else told = []
  }
  const run = async fn => {
    if (s.busy) return
    s.busy = true
    try { say(await fn(), 'ok') } catch (e) { say(errText(e), 'fail') }
    s.busy = false
    s.confirmDel = ''
    await refresh()
    void report()
  }
  const remoteNodes = () => devices().map(d => ({ key: d.key, label: d.label }))
  const running = new Map()
  const remoteKey = () => `${s.remote.vendor}|${s.remote.node}`
  let loadSeq = 0
  const remoteLoad = async () => {
    const r = s.remote, { node, vendor } = r, seq = ++loadSeq
    if (!node) { Object.assign(r, { list: [], msg: '', loading: false }); return }
    r.loading = true; r.msg = ''
    try {
      const v = await api.remoteList(node)
      s.reports[node] = nextReport(s.reports[node], { value: v }, now())
      if (seq !== loadSeq) return
      r.list = (v?.accounts ?? []).filter(a => a.vendor === vendor)
      r.asnOnline = v?.asn_online === true
      r.reportedAt = v?.reported_at ?? ''
      if (!r.asnOnline) r.msg = '對方電腦的 ASN 目前沒有在線，無法切換。'
      else if (!r.list.length) r.msg = '對方電腦還沒有帳號（請對方電腦開著 ASN，一分鐘內會自動加入目前登入的帳號）。'
    } catch (e) {
      if (seq !== loadSeq) return
      r.list = []; r.msg = remoteErr(e)
    }
    r.loading = false
  }
  const reading = new Map()
  const reportCalls = new Map()
  const reportCall = node => {
    if (!reportCalls.has(node)) reportCalls.set(node, latestCall({
      fetch: () => api.remoteList(node),
      apply: value => { s.reports[node] = nextReport(s.reports[node], { value }, now()) },
      fail: e => {
        log('[帳號回報] 讀取失敗：', node, String(e?.message ?? e))
        s.reports[node] = nextReport(s.reports[node], { error: remoteErr(e) }, now())
      },
    }))
    return reportCalls.get(node)
  }
  const loadReports = async (nodes, { again = false } = {}) => {
    await Promise.all([...new Set(nodes)].filter(n => n && (again || !reading.get(n))).map(async node => {
      reading.set(node, (reading.get(node) ?? 0) + 1)
      try { await reportCall(node)() } finally { reading.set(node, reading.get(node) - 1) }
    }))
  }
  const askReport = async node => {
    try {
      const v = await api.remoteAsk(node)
      if (v) s.reports[node] = nextReport(s.reports[node], { value: v }, now())
      return v
    } catch (e) {
      log('[帳號回報] 當場問登入狀態沒成功：', node, String(e?.message ?? e))
      return null
    }
  }
  const retryReports = async (nodes, { force = false, isOnline } = {}) => {
    const due = reportsDue({ nodes, reports: s.reports, now: now(), retryMs, force, ...(isOnline ? { isOnline } : {}) })
    if (due.length) await loadReports(due)
    return due.length
  }
  const remoteSelect = async (node, vendor = 'claude') => {
    const r = s.remote, was = remoteKey()
    r.node = node || ''; r.vendor = switchVendorOf(vendor)
    if (remoteKey() !== was) Object.assign(r, { list: [], reportedAt: '', asnOnline: false })
    const run = running.get(remoteKey())
    r.busy = Boolean(run)
    await remoteLoad()
    if (run && running.get(remoteKey()) === run) r.msg = run.msg
  }
  const switchRemoteCore = async (node, email, vendor, onMsg = () => {}, onNote = () => {}) => {
    try {
      const sent = await sendAcctSwitch({ node, email, vendor }, b => api.remoteRequest(node, email, vendor, b.client_id))
      onMsg(remoteStatusText({ status: 'pending' }))
      for await (const { st, waited, last, tell, trouble, why } of switchRounds({ id: sent.id, read: () => api.remoteStatus([sent.id]), sleep, pollMs, pollMax })) {
        if (!st) { onMsg('查不到這個指令的結果。'); return { ok: false, fail: { code: 'missing' } } }
        onMsg(tell(remoteStatusText(st, email, waited)))
        onNote(trouble || notTakenText(st, waited))
        if (isFinalStatus(st.status)) return st.status === 'ok' ? { ok: true } : { ok: false, fail: { status: st.status, detail: st.detail } }
        if (last) { onMsg(switchStillText(st.status)); return { ok: false, fail: { code: 'timeout', status: st.status, detail: why } } }
      }
    } catch (e) { return { ok: false, fail: { error: e } } }
  }
  const remoteSwitch = async email => {
    const r = s.remote
    if (r.busy || !r.node) return
    const { node, vendor } = r, key = remoteKey(), run = { msg: '' }
    const tell = m => { run.msg = m; if (remoteKey() === key) r.msg = m }
    running.set(key, run)
    r.busy = true; tell('送出中…')
    const out = await switchRemoteCore(node, email, vendor, tell)
    if (out.fail?.error) tell(remoteErr(out.fail.error))
    running.delete(key)
    if (remoteKey() !== key) { await loadReports([node]); return }
    r.busy = false
    await remoteLoad()
    if (remoteKey() === key && !r.msg) r.msg = run.msg
  }
  const incomingRow = row => ({ id: row.id, email: row.email, from: row.requested_by, get fromLabel() { return nodeLabel(row.requested_by) }, vendor: switchVendorOf(row.vendor) })
  let expiry = null
  const dropExpired = (box, held) => {
    if (!Array.isArray(box?.ask)) return
    for (const it of s.incoming.filter(x => held.includes(x.id) && !box.ask.some(row => row.id === x.id))) {
      s.incoming = s.incoming.filter(x => x.id !== it.id)
      const text = t('accounts.incoming_expired', { from: it.fromLabel, email: it.email })
      say(text, 'fail')
      notify(text, 'fail')
    }
    if (expiry !== null) clearTimer(expiry)
    expiry = box.ask_left_ms > 0 ? setTimer(() => { expiry = null; void readIncoming() }, box.ask_left_ms + 500) : null
  }
  const readIncoming = async () => {
    if (!local) return 0
    const held = s.incoming.map(x => x.id)
    let box
    try { box = await api.remotePending() } catch { return 0 }
    dropExpired(box, held)
    const ask = (box?.ask ?? []).filter(row => !s.incoming.some(x => x.id === row.id))
    for (const row of ask) s.incoming.push(incomingRow(row))
    const done = box?.done ?? []
    for (const row of done) {
      if (row.error) { say(errText(row.error), 'fail'); continue }
      say(`${nodeLabel(row.requested_by)} 要求切換，已切到 ${row.email}。${switchNotice(row.vendor)}`, 'ok')
      s.done.push(incomingRow(row))
    }
    if (done.length) { await refresh(); void report() }
    return ask.length + done.length
  }
  const approve = async id => {
    const it = s.incoming.find(x => x.id === id)
    s.incoming = s.incoming.filter(x => x.id !== id)
    if (!it) return
    try { await api.remoteApply(id, true); say(`已依 ${it.fromLabel} 的要求切換到 ${it.email}。${switchNotice(it.vendor)}`, 'ok') } catch (e) { say(errText(e), 'fail') }
    await refresh(); void report()
  }
  const fileSwitch = send => async email => {
    if (s.busy) return
    s.busy = true
    try { const o = await send(email); say(String(o?.notice ?? '已切換'), 'ok') } catch (e) { say(errText(e), 'fail') }
    s.busy = false
    await refresh(); void report()
  }
  const grokSwitch = fileSwitch(email => api.grokSwitch(email))
  const codexSwitch = fileSwitch(email => api.codexSwitch(email))
  const switchLocalCore = async (vendor, email) => {
    if (vendor === 'claude' && (s.list ?? []).some(a => a.email === email && loginIncomplete(a))) return { ok: false, fail: { error: INCOMPLETE_REASON } }
    if (typeof transport?.accountSwitch !== 'function') return { ok: false, fail: { error: '這台裝置沒有本機帳號，不能在這裡切換' } }
    s.busy = true
    try {
      await transport.accountSwitch(vendor, email)
      return { ok: true }
    } catch (e) { return { ok: false, fail: { error: e } } } finally { s.busy = false }
  }
  const tracker = createSwitchTracker({ state: s.rowSwitch, log, sleep, now, pollMs })
  const switchRow = ({ vendor, email, node, label, self = false, synced }) => tracker.press({
    key: switchRowKey(vendor, email, node), label,
    run: note => (self ? switchLocalCore(vendor, email) : remoteRun ? remoteRun(node, email, note, { vendor, sleep, pollMs, pollMax }) : switchRemoteCore(node, email, vendor, undefined, note)),
    reload: async () => {
      if (self) { await refresh(); void report() } else await loadReports([node], { again: true })
      await refreshRoster()
    },
    synced,
  })
  const dismissDone = id => { s.done = s.done.filter(x => x.id !== id) }
  const undo = async id => {
    dismissDone(id)
    try { say(String((await api.undo()) ?? ''), 'ok') } catch (e) { say(errText(e), 'fail') }
    await refresh(); void report()
  }
  const decline = async id => {
    s.incoming = s.incoming.filter(x => x.id !== id)
    try { await api.remoteDecline(id) } catch { /* 略過 */ }
  }
  // Rust 背景工作（每分鐘）自動加入／回存後的通知：只有 kind 與 email，沒有權杖
  const onAuto = async ev => {
    if (ev?.kind === 'added' && ev.email) s.autoNote = `已自動加入 ${ev.email}`
    if (ev?.kind === 'external' && ev.email) s.autoNote = `登入檔被其他程式換過，現在是 ${ev.email}`
    await refresh()
    void report()
  }
  const loadTrust = async (still = () => true) => {
    if (!local) return
    try {
      const on = (await api.allowGet()) !== false
      if (still()) s.allowSwitch = on
    } catch (e) { log('[ASN] allow-switch unreadable, keeping what is shown', String(e?.message ?? e)) }
  }
  const setAllowSwitch = async on => {
    try { await api.allowSet(on); s.allowSwitch = on === true } catch (e) { say(errText(e), 'fail') }
  }
  return {
    state: s,
    refresh, refreshLogin, refreshMod, installMod, refreshQuota, refreshRoster, report, openPage, onAuto, loadReports, askReport, retryReports, remoteNodes, remoteSelect, remoteLoad, remoteSwitch, switchRow, settleRows: tracker.settle, grokSwitch, codexSwitch, minimaxName, readIncoming, approve, decline, dismissDone, undo, loadTrust, setAllowSwitch,
    addCurrent: () => run(async () => { const a = await api.save(); s.savedSeq++; return `已加入 ${a.email}。` }),
    switchTo: async email => {
      if ((s.list ?? []).some(a => a.email === email && loginIncomplete(a))) { say(INCOMPLETE_REASON, 'fail'); return }
      return run(async () => { const r = await api.switchTo(email); return `已切換到 ${r.email}。${switchNotice('claude')}` })
    },
    cancelRemove: () => { s.confirmDel = ''; say('') },
    remove: (email, confirmed = false) => {
      if (!confirmed && s.confirmDel !== email) { s.confirmDel = email; say(''); return }
      return run(async () => { await api.remove(email); return `已刪除 ${email}。` })
    },
  }
}
