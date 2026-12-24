// 工作管理員（0.2.21，電腦版）：「設定 → 設備 → 這台電腦 → 工作管理員」的純邏輯。
// 清單由電腦端（Rust 的 task_manager_list）只讀整理出來，這裡負責：合併名單上的內建工作者、判斷「重複」、
// 決定每一列的「停止」走哪一條既有的路、格式化記憶體與時長、提示文字，以及頁面開著時每 5 秒更新的控制器。
// 「停止」絕不另開殺程序的路，也不按程序編號直接殺：
//   一般視窗／pi／內建工作者 → 夥伴管理的 close（和名單右鍵「關閉視窗」同一條，要登入、要開放遠端管理）
//   同名重複的視窗 → 以本人身分寄 /asn-close-dup <pid> 給同一個視窗（和對話頁的「關掉第 N 個」同一條）
//   終端面板 → 既有的 term_stop
//   卡在接回中的夥伴視窗（ASN 開的、已沒有對話紀錄檔可對）→ 同樣走 term_stop，多帶對話編號，電腦端會把條件再驗一次
//   視窗開著、卡在第一次確認畫面還沒進到對話的夥伴（awaiting，#1635）→ 同樣走 term_stop，多帶夥伴名，電腦端會把條件再驗一次；另有「看畫面」打開它的對話頁（那裡有終端）
//   自己開的前景程式、終端服務、ASN 本體 → 只能看
// node 與瀏覽器都能跑；畫面文字純繁體中文，除了程序編號（本頁的欄位）不顯示任何內部識別碼。
import { t } from '../i18n/t.mjs'
import { menuItems, partnerEngine, isProcessEntry } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'
import { dupCloseText } from '../partner/dup-windows.mjs'
import { treeView, ROOT_KEY, TREE_TEXT } from './task-tree.mjs'

export const REFRESH_MS = 5000
// 重啟之後最多等多久（登記在 docs/設定值清單.md 的 tm-restart-confirm 那一列）：
// 終端服務：新服務起好後接回要幾十秒，底下代理一直標「斷線中」，接回完成或超過這個時間就放掉；
// ASN：按下後本頁應該隨後斷線；超過這個時間頁面還在、ASN 沒回來，就回報「沒有完成」並恢復按鈕
export const RESUME_WAIT_MS = 90_000
export const ASN_RESTART_WAIT_MS = 60_000
export const DASH = '—'

export const TEXT = {
  get title() { return t('task_manager.title') },
  get entry() { return t('task_manager.title') },
  get refreshing() { return t('task_manager.refreshing') },
  get loadFail() { return t('task_manager.load_fail') },
  get empty() { return t('task_manager.empty') },
  get dupTag() { return t('task_manager.dup_tag') },
  get dupRisk() { return t('task_manager.dup_risk') },
  get stop() { return t('task_manager.stop') },
  get cancel() { return t('common.cancel') },
  get stopWindow() { return t('task_manager.stop_window') },
  get stopping() { return t('task_manager.stopping') },
  get noStop() { return t('task_manager.no_stop') },
  get wake() { return t('task_manager.wake') },
  get noPlace() { return t('task_manager.no_place') },
  get noManage() { return t('task_manager.no_manage') },
  get noCode() { return t('task_manager.no_code') },
  get noCodeWake() { return t('task_manager.no_code_wake') },
  get wakeFail() { return t('task_manager.wake_fail') },
  get stopFail() { return t('task_manager.stop_fail') },
  get view() { return t('stuck.view_action') },
  get viewTip() { return t('task_manager.view_tip') },
  get adopt() { return t('task_manager.adopt') },
  get adoptTip() { return t('task_manager.adopt_tip') },
  get noCodeTakeover() { return t('task_manager.no_code_takeover') },
  get handover() { return t('task_manager.handover') },
  get handoverTip() { return t('task_manager.handover_tip') },
  get handoverAsked() { return t('task_manager.handover_asked') },
  get handoverBusy() { return t('task_manager.handover_busy') },
  get handoverFail() { return t('task_manager.handover_fail') },
  get handing() { return t('task_manager.handing') },
  get remind() { return t('task_manager.remind') },
  get handingWhy() { return t('task_manager.handing_why') },
}

export const COLUMNS = Object.freeze({
  get name() { return t('task_manager.col_name') },
  get engine() { return t('task_manager.col_engine') },
  get pid() { return t('task_manager.col_pid') },
  get memory() { return t('task_manager.col_memory') },
  get uptime() { return t('task_manager.col_uptime') },
  get status() { return t('task_manager.col_status') },
  get compact() { return t('task_manager.col_compact') },
  get where() { return t('task_manager.col_where') },
  get actions() { return t('task_manager.col_actions') },
})

const ENGINE_TEXT = { claude: 'Claude', pi: 'pi', codex: 'Codex', gemini: 'Gemini', agy: 'agy', grok: 'Grok', asn: 'ASN', get acp() { return t('task_manager.worker') } }
export const engineText = e => {
  const k = String(e ?? '').trim().toLowerCase()
  return ENGINE_TEXT[k] ?? (k || DASH)
}

const STATUS_TEXT = {
  get idle() { return t('tasks.idle') },
  get online() { return t('tasks.idle') },
  get busy() { return t('task_manager.status_busy') },
  get working() { return t('task_manager.status_busy') },
  get thinking() { return t('task_manager.status_busy') },
  get running() { return t('task_manager.status_running') },
  get waiting() { return t('task_manager.status_waiting') },
  get away() { return t('task_manager.status_waiting') },
  get blocked() { return t('task_manager.status_waiting') },
  get paused() { return t('task_manager.status_paused') },
  get stopped() { return t('voice_screen.stopped') },
  get offline() { return t('group_head.offline_tag') },
  get resuming() { return t('task_manager.status_resuming') },
  get stuck() { return t('task_manager.status_stuck') },
  get awaiting() { return t('task_manager.status_awaiting') },
}
export const statusText = s => STATUS_TEXT[String(s ?? '').trim().toLowerCase()] ?? DASH

// ---------- 格式化 ----------

/** 記憶體：拿不到（null、undefined、非數字、負數）一律顯示「—」，不報錯 */
export function formatMemory(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return DASH
  const mb = bytes / (1024 * 1024)
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (mb < 1024) return `${Math.round(mb)} MB`
  return `${(mb / 1024).toFixed(1)} GB`
}

/** 開了多久：「3 小時 12 分」；不知道開始時間顯示「—」 */
export function formatUptime(startedMs, nowMs) {
  if (typeof startedMs !== 'number' || !Number.isFinite(startedMs) || startedMs <= 0 || !Number.isFinite(nowMs)) return DASH
  const min = Math.floor(Math.max(0, nowMs - startedMs) / 60000)
  if (min < 1) return t('task_manager.under_minute')
  if (min < 60) return t('task_manager.minutes', { n: min })
  if (min < 1440) return t('task_manager.hours_minutes', { hours: Math.floor(min / 60), minutes: min % 60 })
  return t('task_manager.days_hours', { days: Math.floor(min / 1440), hours: Math.floor((min % 1440) / 60) })
}

/** 確認框裡的「41 分鐘前開的」 */
export const openedAgo = (startedMs, nowMs) => {
  const time = formatUptime(startedMs, nowMs)
  return time === DASH ? '' : nowMs - startedMs < 60000 ? t('task_manager.just_opened') : t('task_manager.opened_ago', { time })
}

// ---------- 重複 ----------

/**
 * 重複：同一台電腦、同名、Claude，兩個以上都活著（而且是原本那個程序）。
 * 殘留的工作階段檔（live:false）不算；不同引擎同名不算。回新的清單（每列加 dup），不改原本的。
 */
export function markDuplicates(rows) {
  const list = Array.isArray(rows) ? rows : []
  const count = new Map()
  for (const r of list) if (r?.kind === 'claude' && r.live !== false) count.set(r.name, (count.get(r.name) ?? 0) + 1)
  return list.map(r => ({ ...r, dup: r?.kind === 'claude' && r.live !== false && (count.get(r.name) ?? 0) >= 2 }))
}

/** 重複的名字與各有幾個視窗（頂部提示用） */
export function dupGroups(rows) {
  const out = new Map()
  for (const r of rows) if (r.dup) out.set(r.name, (out.get(r.name) ?? 0) + 1)
  return [...out].map(([name, n]) => ({ name, n }))
}

export const dupBanner = groups => {
  if (!groups.length) return ''
  const names = groups.map(g => t('task_manager.dup_group', { name: g.name, n: g.n })).join(t('common.list_separator'))
  return t('task_manager.dup_banner', { names, risk: TEXT.dupRisk, tag: TEXT.dupTag })
}

// ---------- 合併 ----------

const isSelf = (f, selfNode) => f && f.node === selfNode

/**
 * 把電腦端回的清單（snapshot.rows）和名單上這台電腦的內建工作者（Gemini、agy、Grok）合成一份。
 * 內建工作者在電腦端沒有程序編號可讀，所以只列名字、引擎、狀態，其餘顯示「—」。
 */
export function mergeRows(snapshot, friends, selfNode) {
  const local = Array.isArray(snapshot?.rows) ? snapshot.rows : []
  const acp = (Array.isArray(friends) ? friends : [])
    .filter(f => isSelf(f, selfNode) && f.agent && !isProcessEntry(f) && partnerEngine(f) === 'acp' && f.status !== 'offline')
    .map(f => ({ kind: 'acp', name: String(f.agent), partner_id: f.partnerId ?? '', engine: String(f.engine || 'acp'), pid: 0, memory_bytes: null, started_ms: null, status: f.status ?? null, detail: null, by_asn: true, cwd: '', live: true }))
  return markDuplicates([...local, ...acp])
}

// ---------- 停止走哪條路 ----------

export const PATH = { close: 'close', dup: 'dup', term: 'term', none: '' }

const VIEW_ONLY_WHY = {
  get own() { return t('task_manager.why_own') },
  get process() { return t('task_manager.why_process') },
  get mux() { return t('task_manager.why_mux') },
  get asn() { return t('task_manager.why_asn') },
}

// 清單這一列是名單上的哪一位：只認夥伴代號（Rust 端依對話編號問目錄補在列上；內建工作者由名單合成時帶上）。
// 列上沒有代號就找不到人，不改用名字去猜（畫面上寫的是 TEXT.noCode：舊版開的）
export const findFriend = (friends, selfNode, row) => {
  const pid = typeof row?.partner_id === 'string' ? row.partner_id : ''
  return pid ? (Array.isArray(friends) ? friends : []).find(f => f && f.node === selfNode && f.partnerId === pid) ?? null : null
}

/**
 * 這一列的「停止」：{ path, ok, reason }。path 是既有的哪條路（close／dup／term）；ok=false 時 reason 寫為什麼不能按。
 * 一般視窗走「關閉視窗」那條，那條要什麼（登入、電腦開放遠端管理）就照著要，不放寬。
 */
export function stopPlan(row, ctx = {}) {
  const k = row?.kind
  if (k === 'process' && row.by_asn === true) return { path: PATH.none, ok: false, reason: t('task_manager.why_program') }
  if (VIEW_ONLY_WHY[k]) return { path: PATH.none, ok: false, reason: VIEW_ONLY_WHY[k] }
  if (k === 'terminal') {
    return row.by_asn === false ? { path: PATH.none, ok: false, reason: t('task_manager.why_pane') } : { path: PATH.term, ok: Boolean(row.term_id), reason: row.term_id ? '' : t('task_manager.no_terminal') }
  }
  if (k === 'resuming') {
    const ok = Boolean(row.term_id && row.session_id)
    return { path: PATH.term, ok, reason: ok ? '' : t('task_manager.no_terminal') }
  }
  if (k === 'awaiting') {
    const ok = Boolean(row.term_id && row.name)
    return { path: PATH.term, ok, reason: ok ? '' : t('task_manager.no_terminal') }
  }
  if ((k === 'claude' || k === 'pi') && row.by_asn === false) return { path: PATH.none, ok: false, reason: VIEW_ONLY_WHY.own }
  // 交接中的視窗不能停止（#1852）：舊視窗會被交接流程關掉，中途停掉會讓新視窗接不到交接檔
  if (k === 'claude' && row.compact?.state === 'handing') return { path: PATH.close, ok: false, reason: TEXT.handingWhy }
  if (k === 'claude' || k === 'pi' || k === 'acp') {
    const path = k === 'claude' && row.dup ? PATH.dup : PATH.close
    const friend = findFriend(ctx.friends, ctx.selfNode, row)
    if (!friend) return { path, ok: false, reason: row.partner_id ? TEXT.noPlace : TEXT.noCode }
    const item = menuItems(friend, { ...(ctx.ops ?? {}), friends: ctx.friends, asn: ctx.asn }).find(i => i.key === 'close')
    if (!item) return { path, ok: false, reason: TEXT.noManage }
    return { path, ok: item.ok, reason: item.ok ? '' : item.reason }
  }
  return { path: PATH.none, ok: false, reason: TEXT.noStop }
}

/** 按下「停止」要寄出的內容：只給既有那三條路用，不含任何殺程序的指令 */
export function stopRequest(row, ctx = {}) {
  const plan = stopPlan(row, ctx)
  if (!plan.ok) return null
  if (plan.path === PATH.dup) return { path: PATH.dup, friendId: findFriend(ctx.friends, ctx.selfNode, row)?.id ?? '', text: dupCloseText(row.pid) }
  if (plan.path === PATH.term) return { path: PATH.term, req: row.kind === 'resuming' ? { id: row.term_id, resuming_sid: row.session_id } : row.kind === 'awaiting' ? { id: row.term_id, awaiting_name: row.name } : { id: row.term_id } }
  return { path: PATH.close, friend: findFriend(ctx.friends, ctx.selfNode, row), op: 'close' }
}

// ---------- 畫面用的列與確認框 ----------

// 「運行位置」欄（#1909）：夥伴視窗照後台給的 term 顯示；缺欄位或沒看過的值一律「不明」，不猜
const TERM_TEXT = {
  get mux() { return t('task_manager.where_service') },
  get native() { return t('task_manager.where_console') },
  get unknown() { return t('task_manager.where_unknown') },
}
const selfOpened = () => t('task_manager.where_own')
const termText = r => TERM_TEXT[r.term] ?? TERM_TEXT.unknown

const ASN_PROGRAM = new Set(['ASN'])
const sourceText = r => {
  switch (r.kind) {
    case 'claude': case 'pi': return r.by_asn ? termText(r) : selfOpened()
    case 'acp': return t('task_manager.where_built_in')
    case 'resuming': case 'awaiting': return termText(r)
    case 'terminal': return r.by_asn === false ? t('task_manager.where_taken_over') : t('task_manager.where_asn_terminal')
    case 'process': return r.by_asn === true ? termText(r) : selfOpened()
    case 'mux': return t('task_manager.where_asn_service')
    case 'asn': return ASN_PROGRAM.has(r.name) ? t('task_manager.where_asn') : t('task_manager.where_asn_window')
    default: return DASH
  }
}

// 還沒被管理的終端（#1557）：自己開的 Claude／pi 視窗、自己開的前景程式。已接手的終端（terminal、by_asn:false）已經在管，不給
export const canAdopt = r => (r?.kind === 'process' ? r.by_asn !== true : (r?.kind === 'claude' || r?.kind === 'pi') && r.by_asn === false)

const nameText = r => (r.kind === 'terminal' ? t('task_manager.terminal_name', { engine: engineText(r.engine) }) : r.name)

/** 「壓縮次數」欄：{ text: '3 次', tag: '交接中'|'請交接'|'', state }；不是 Claude 視窗、還沒數過一律「—」 */
export function compactCell(r) {
  const c = r?.compact
  if (r?.kind !== 'claude' || !c || !Number.isInteger(c.count) || c.count < 0) return { text: DASH, tag: '', state: '' }
  const tag = c.state === 'handing' ? TEXT.handing : c.state === 'remind' ? TEXT.remind : ''
  return { text: t('task_manager.times', { n: c.count }), tag, state: c.state === 'handing' || c.state === 'remind' ? c.state : '' }
}

export function viewRow(r, now, ctx) {
  const plan = stopPlan(r, ctx)
  const cmp = compactCell(r)
  return {
    key: `${r.kind}:${r.pid}:${r.name}:${r.term_id ?? ''}`,
    kind: r.kind,
    name: nameText(r),
    engine: r.kind === 'mux' ? t('task_manager.shared_terminal') : engineText(r.engine),
    pid: r.pid > 0 ? String(r.pid) : DASH,
    memory: formatMemory(r.memory_bytes),
    uptime: formatUptime(r.started_ms, now),
    status: r.kind === 'mux' && typeof r.inside === 'number' ? t('task_manager.windows', { count: r.inside }) : statusText(r.status),
    source: sourceText(r),
    native: sourceText(r) === TERM_TEXT.native,   // 只有「運行位置」那一欄用黃標籤標出來
    cmpText: cmp.text,
    cmpTag: cmp.tag,
    cmpState: cmp.state,
    partnerId: r.partner_id ?? '',   // 這一列是哪一位夥伴（Rust 端問目錄補上）；「交接」鈕送這個，不送名字
    canHandover: cmp.state === 'remind' && Boolean(r.partner_id),   // 「請交接」的列才有「交接」鈕（沒有夥伴代號的列不能按）
    handing: cmp.state === 'handing',
    dup: Boolean(r.dup),
    canStop: plan.ok,
    viewOnly: plan.path === PATH.none,
    why: plan.ok ? '' : plan.reason,
    dupNote: r.dup ? TEXT.dupRisk : '',
    canAdopt: canAdopt(r),
    canView: r.kind === 'awaiting' && Boolean(r.name),   // 看畫面：打開對話頁（那裡有終端）
  }
}

/**
 * 停止確認框的內容（照設計稿：誰、哪一個、不受影響的是誰、會留下什麼）。
 * prefix：標題最前面加的主詞（看別台設備時寫那一台的名字，例如「某台電腦」的）；這台自己不用給
 */
export function confirmView(r, rows, now, prefix = '') {
  const c = confirmBody(r, rows, now)
  return prefix ? { ...c, title: `${prefix}${c.title}` } : c
}

function confirmBody(r, rows, now) {
  const base = { key: '', title: '', lines: [], notes: [], ok: TEXT.stopWindow }
  const name = r.name
  const facts = [r.pid > 0 ? t('task_manager.fact_pid', { pid: r.pid }) : '', openedAgo(r.started_ms, now), statusText(r.status) === DASH ? '' : statusText(r.status)].filter(Boolean).join(' · ')
  const lines = [facts, r.cwd ? t('task_manager.fact_folder', { path: r.cwd }) : ''].filter(Boolean)
  if (r.kind === 'terminal') return { ...base, title: t('task_manager.ask_terminal', { engine: engineText(r.engine) }), lines, notes: [t('task_manager.note_terminal')], ok: t('task_manager.close_terminal') }
  if (r.kind === 'resuming') return { ...base, title: t('task_manager.ask_resuming', { name }), lines, notes: [t('task_manager.note_resuming')], ok: TEXT.stop }
  if (r.kind === 'awaiting') return { ...base, title: t('task_manager.ask_awaiting', { name }), lines, notes: [t('task_manager.note_awaiting')], ok: TEXT.stop }
  if (r.kind === 'acp') return { ...base, title: t('task_manager.ask_worker', { name }), lines, notes: [t('task_manager.note_worker')], ok: TEXT.stop }
  if (r.dup) {
    const other = rows.filter(x => x.kind === 'claude' && x.name === name && x.pid !== r.pid)
    for (const o of other) lines.push(t('task_manager.other_safe', { name, pid: o.pid }))
  }
  const notes = [t('task_manager.note_window')]
  return { ...base, title: t('task_manager.ask_window', { name }), lines, notes }
}

export const initialState = () => ({ open: false, loading: false, error: '', snapshot: null, confirm: null, busy: false, note: '', wakeNote: '', restartAsk: null, restart: null, restartFrozen: null, restartWant: null, restartError: null, restartUntil: null, restartNeed: null, takeover: null })

export function createTaskManager(deps) {
  const { api, getFriends, getSelfNode, getOpsCtx, refreshOps = async () => {}, openChat = () => {}, confirmPrefix = () => '', sendMail, now = Date.now, setTimer = (f, ms) => setInterval(f, ms), clearTimer = t => clearInterval(t), runOp = runPartnerOp, state = initialState(), log = m => console.info('[ASN]', m) } = deps
  let timer = null
  let inflight = false
  let restartBaseId = null
  let lateWatch = null
  const ctx = () => ({ friends: getFriends(), selfNode: getSelfNode(), ops: getOpsCtx(), asn: getOpsCtx()?.asn })

  async function refresh() {
    if (inflight || !state.open) return
    inflight = true
    state.loading = true
    try {
      state.snapshot = await api.taskManagerList()
      state.error = ''
    } catch (e) {
      log(`[工作管理員] 讀程式清單失敗：${e?.message ?? e}`)
      state.error = TEXT.loadFail
    } finally {
      state.loading = false
      inflight = false
      settleRestart()
    }
  }

  function open() {
    if (state.open) return
    state.open = true
    state.takeover = null
    state.note = ''
    state.wakeNote = ''
    void refreshOps()
    void refresh()
    timer = setTimer(() => { void refresh() }, REFRESH_MS)
  }

  function close() {
    state.open = false
    state.confirm = null
    state.restartAsk = null
    if (timer !== null) { clearTimer(timer); timer = null }
  }

  const rowsNow = () => mergeRows(state.snapshot, getFriends(), getSelfNode())
  const findRow = key => rowsNow().map(r => ({ r, k: viewRow(r, now(), ctx()).key })).find(x => x.k === key)?.r ?? null

  function ask(key) {
    const r = findRow(key)
    if (!r || !stopPlan(r, ctx()).ok) return
    state.note = ''
    state.restartAsk = null
    state.confirm = { ...confirmView(r, rowsNow(), now(), confirmPrefix()), key, busy: false, result: '' }
  }

  function cancel() {
    if (state.takeover) { state.takeover = null; void refresh() }
    else if (!state.busy) state.confirm = null
  }

  function takeover(key) {
    const r = findRow(key)
    if (r?.kind !== 'claude') return false
    state.note = r.partner_id ? '' : TEXT.noCodeTakeover
    state.takeover = r.partner_id ? { partnerId: r.partner_id, name: r.name } : null
    return true
  }

  const takeoverView = () => (state.takeover ? { ...state.takeover } : null)

  async function confirm() {
    const c = state.confirm
    if (!c || state.busy) return
    const r = findRow(c.key)
    const req = r ? stopRequest(r, ctx()) : null
    if (!req) { state.confirm = null; state.note = t('task_manager.gone'); return }
    state.busy = true
    c.busy = true
    try {
      if (req.path === PATH.close) {
        const v = await runOp(api, req.friend, req.op, {}, { onUpdate: x => { c.result = x.text } })
        c.result = v?.text ?? c.result
        if (v?.phase === 'done') { state.confirm = null; state.note = v.text }
      } else if (req.path === PATH.dup) {
        const res = await sendMail(req.friendId, req.text)
        if (res?.ok === false) c.result = t('task_manager.not_sent', { reason: res.error || t('task_manager.later') })
        else { state.confirm = null; state.note = t('task_manager.close_asked') }
      } else if (req.path === PATH.term) {
        await api.termStop(req.req)
        state.confirm = null
        state.note = t('task_manager.terminal_closed')
      }
    } catch (e) {
      log(`[工作管理員] 停止失敗：${e?.message ?? e}`)
      c.result = TEXT.stopFail
    } finally {
      state.busy = false
      c.busy = false
    }
    setTimeout(() => { void refresh() }, 2500)
    void refresh()
  }

  // ---------- 重啟（ASN、終端服務）：原位確認，按下後那一列顯示「正在重啟…」 ----------

  const treeUi = () => ({
    ask: state.restartAsk,
    askText: state.restartNeed && state.restartNeed.key === state.restartAsk ? state.restartNeed.text : '',
    // 沒有本頁自己記的（例如頁面重新載入）就看電腦端回報：不知道是哪一個，所有終端服務都當作在重啟
    restarting: state.restart ?? (state.snapshot?.mux_restarting === true ? 'mux:*' : null),
    frozen: state.restartFrozen,
    prefix: confirmPrefix(),
    error: state.restartError,
    pending: Math.max(0, Number(state.snapshot?.restart_pending) || 0),
    muxExpected: state.snapshot?.mux_expected === true,
  })
  const liveTree = () => { const n = now(), c = ctx(); return treeView(rowsNow(), r => viewRow(r, n, c), treeUi()) }

  function askRestart(key) {
    if (state.restart || state.busy) return
    state.confirm = null
    state.restartError = null
    state.restartNeed = null
    state.restartAsk = String(key ?? '') || null
  }

  function cancelRestart() { state.restartAsk = null; state.restartNeed = null }

  async function confirmRestart() {
    const key = state.restartAsk
    if (!key || state.restart) return
    const isAsn = key === ROOT_KEY
    // 上一次電腦端回「終端服務沒有回應」、確認框換成第二段問話，這次按的就是本人的確認：帶 true 再呼叫
    const confirmed = !isAsn && state.restartNeed?.key === key
    state.restartAsk = null
    state.restartNeed = null
    state.restartError = null
    state.restartUntil = null
    state.restart = key
    // 按下當時電腦端已有的接回結果是上一次的：記下它的識別，之後只認不同識別的
    restartBaseId = state.snapshot?.restart_result?.id ?? null
    lateWatch = null
    state.restartFrozen = isAsn ? null : liveTree().groups.find(g => g.key === key) ?? null
    // 佔位組（服務沒在跑）底下沒有代理可記：等接回的名字用電腦端回報的存下名單（舊版電腦端沒給就空，settleRestart 至少等到真的服務列出現）
    state.restartWant = state.restartFrozen?.placeholder ? (Array.isArray(state.snapshot?.restart_pending_names) ? state.snapshot.restart_pending_names.map(String) : []) : null
    let needText = ''
    try {
      if (isAsn) await api.taskManagerRestartAsn()
      else {
        const res = await api.taskManagerRestartMux(confirmed)
        // 電腦端什麼都沒動、回一句話＝終端服務沒有回應，要本人再確認一次
        if (typeof res === 'string' && res) needText = res
      }
    } catch (e) {
      // 電腦端回的是白話字串（原文已寫進它的 log）；其他錯誤用統一的白話字，原文寫 console
      log(`[工作管理員] 重啟失敗（${key}）：${e?.message ?? e}`)
      state.restartError = { key, text: typeof e === 'string' && e ? e : TREE_TEXT.restartFail }
      state.restart = null
      state.restartFrozen = null
      state.restartWant = null
      state.restartUntil = null
      // 失敗後馬上重讀清單：服務可能已經停了、名單變了；錯誤掛在一定存在的 ASN 列（見 task-tree 的 errorFor）
      await refresh()
      return
    }
    if (needText) {
      log(`[工作管理員] 重啟終端服務（${key}）：終端服務沒有回應，等本人再確認`)
      state.restart = null
      state.restartFrozen = null
      state.restartWant = null
      state.restartUntil = null
      state.restartNeed = { key, text: needText }
      state.restartAsk = key
      return
    }
    // 重啟 ASN 成功：本頁隨後會斷線，ASN 回來後重新載入，這裡維持「正在重啟…」；
    // 逾時（頁面還在、ASN 沒回來）由 settleRestart 回報並恢復按鈕
    if (isAsn) { state.restartUntil = now() + ASN_RESTART_WAIT_MS; return }
    // 終端服務：新的已起來，但接回要幾十秒。底下代理維持「斷線中」（'mux:*'＝所有終端服務），直到名單回齊或逾時
    state.restart = 'mux:*'
    state.restartUntil = now() + RESUME_WAIT_MS
    await refresh()
    settleRestart()
    setTimeout(() => { void refresh() }, 2500)
  }

  /** 接回做完了：沒接回的、以及重啟前在那一組卻不在接回名單的視窗（例如開窗失敗留下、沒寫進對照表的），都在畫面與 log 講出名字 */
  function reportResume(res, agents) {
    const failed = res.failed.filter(f => f && typeof f.name === 'string' && f.name)
    // 已知名單：接回的、沒接回的、沒有重開的（已經開著、別條路正在開、本人封存）；這些都在 ASN 的記錄裡，不能當孤兒
    const skipped = Array.isArray(res.skipped) ? res.skipped.filter(s => s && typeof s.name === 'string') : []
    const known = new Set([...(Array.isArray(res.resumed) ? res.resumed : []), ...failed.map(f => f.name), ...skipped.map(s => s.name)].map(String))
    const orphans = (agents ?? []).filter(a => a.kind !== 'process' && a.kind !== 'terminal' && !known.has(a.name)).map(a => a.name)
    const lines = [...failed.map(f => TREE_TEXT.resumeFailed(f.name, f.reason)), ...[...new Set(orphans)].map(TREE_TEXT.resumeOrphan)]
    if (!lines.length) return
    log(`[工作管理員] 重啟終端服務：${lines.join('；')}`)
    state.restartError = { key: ROOT_KEY, text: `${lines.join('；')}。` }
  }

  /** 重啟的收尾判斷（每次重讀清單後呼叫）：ASN 逾時＝回報沒完成並恢復；終端服務＝代理回齊或逾時就放掉「斷線中」 */
  function settleRestart() {
    // 畫面逾時放掉之後，這次接回才做完（開了卻沒上線的夥伴，接回流程要等滿 90 秒才寫完）：照樣把結果講出來
    if (lateWatch && !state.restart) {
      const late = state.snapshot?.restart_result
      if (late && typeof late === 'object' && late.id === lateWatch.id && late.state === 'done' && Array.isArray(late.failed)) {
        const agents = lateWatch.agents
        lateWatch = null
        reportResume(late, agents)
      }
    }
    if (!state.restart || state.restartUntil === null) return
    const t = now()
    const expired = t >= state.restartUntil
    if (state.restart === ROOT_KEY) {
      if (!expired) return
      log('[工作管理員] 重啟 ASN：逾時，頁面還在，ASN 沒有回來重新載入')
      state.restartError = { key: ROOT_KEY, text: TREE_TEXT.restartAsnTimeout }
    } else {
      // 電腦端有給這一次的接回結果就以它為準（和通知頁同一份）；沒有（舊版電腦端）才用下面自己算的
      const res = state.snapshot?.restart_result
      if (res && typeof res === 'object' && res.id !== restartBaseId && Array.isArray(res.failed)) {
        if (res.state !== 'done') {
          if (!expired) return
          log('[工作管理員] 重啟終端服務：逾時，接回還沒做完')
          // 放掉「斷線中」之後還是盯著這次的結果，做完了要講沒接回的是誰（按下一次重啟時清掉）
          lateWatch = { id: res.id, agents: state.restartFrozen?.agents ?? [] }
        } else reportResume(res, state.restartFrozen?.agents)
      } else {
        const rows = rowsNow()
        const have = new Set(rows.map(r => viewRow(r, t, ctx()).name))
        const want = state.restartWant ?? (state.restartFrozen?.agents ?? []).filter(a => a.kind !== 'process').map(a => a.name)
        const back = rows.some(r => r.kind === 'mux') && want.every(n => have.has(n))
        if (!back && !expired) return
        if (!back) log('[工作管理員] 重啟終端服務：逾時，部分代理還沒接回')
      }
    }
    state.restart = null
    state.restartFrozen = null
    state.restartWant = null
    state.restartUntil = null
  }

  /** 「看畫面」：打開這位夥伴的對話頁（名單上那一筆「等你在那台電腦按確認」），終端在那裡看；名單上還沒有就請稍後再試 */
  function openScreen(name) {
    const f = (Array.isArray(getFriends()) ? getFriends() : []).find(x => x && x.node === getSelfNode() && x.awaiting === true && x.awaitName === name)
    if (!f) { state.wakeNote = TEXT.noPlace; return false }
    state.wakeNote = ''
    openChat(f.id)
    return true
  }

  /** 「交接」鈕：只把夥伴代號交給內建收發室，它會驗證後照現有的換班接手流程做（不查額度） */
  async function handover(partnerId) {
    if (state.busy || !partnerId) return
    state.busy = true
    state.note = TEXT.handoverAsked
    try {
      // 電腦端等到真的輪到（或輪不到）才回：true＝那位正在處理另一個操作，這次沒交接
      if (await api.compactHandoffRequest(partnerId) === true) state.note = TEXT.handoverBusy
    } catch (e) {
      log(`[工作管理員] 交接失敗：${e?.message ?? e}`)
      state.note = TEXT.handoverFail
    } finally { state.busy = false }
    setTimeout(() => { void refresh() }, 2500)
  }

  // 叫醒一位：只認夥伴代號（畫面傳來的是清單那一列的代號）；沒有代號就說是舊版開的，不用名字找
  async function wake(partnerId) {
    if (state.busy) return
    const f = findFriend(getFriends(), getSelfNode(), { partner_id: partnerId })
    if (!f) { state.wakeNote = partnerId ? TEXT.noPlace : TEXT.noCodeWake; return }
    const it = menuItems(f, { ...getOpsCtx(), friends: getFriends() }).find(i => i.key === 'resume')
    if (!it?.ok) { state.wakeNote = it ? it.reason || TEXT.noPlace : TEXT.noManage; return }
    state.busy = true
    try {
      const v = await runOp(api, f, 'resume', {}, {})
      state.wakeNote = v?.text ?? ''
    } catch (e) {
      log(`[工作管理員] 叫醒失敗：${e?.message ?? e}`)
      state.wakeNote = TEXT.wakeFail
    } finally { state.busy = false }
    void refresh()
  }

  function view() {
    const c = ctx()
    const n = now()
    const merged = rowsNow()
    const rows = merged.map(r => viewRow(r, n, c))
    const groups = dupGroups(merged)
    const running = new Set(merged.map(r => r.name))
    const known = (Array.isArray(state.snapshot?.known) ? state.snapshot.known : []).filter(k => !running.has(k.name)).map(k => {
      const f = findFriend(c.friends, c.selfNode, k)   // 電腦端回的「曾經開過」沒帶代號時（舊版）找不到人：不能叫醒，畫面講白話
      const it = f ? menuItems(f, { ...(c.ops ?? {}), friends: c.friends, asn: c.asn }).find(i => i.key === 'resume') : null
      const noItem = f ? TEXT.noManage : k.partner_id ? TEXT.noPlace : TEXT.noCodeWake
      return { name: k.name, partnerId: k.partner_id ?? '', engine: engineText(k.engine), canWake: Boolean(it?.ok), why: it ? (it.ok ? '' : it.reason) : noItem }
    })
    return {
      open: state.open, loading: state.loading, error: state.error, loaded: state.snapshot !== null,
      rows, tree: treeView(merged, r => viewRow(r, n, c), treeUi()), empty: state.snapshot !== null && !rows.length,
      dupBanner: dupBanner(groups),
      known, note: state.note, wakeNote: state.wakeNote, busy: state.busy,
      takeover: takeoverView(),
      confirm: state.confirm ? { ...state.confirm } : null,    }
  }

  return { state, open, close, refresh, ask, cancel, confirm, takeover, wake, handover, openScreen, askRestart, cancelRestart, confirmRestart, view }
}
