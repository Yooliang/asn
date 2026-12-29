import { NAME_RE, NAME_RULE_ERR } from '../mobile/mobile-launch.mjs'
import { isProcessEntry, isRelayRoom } from '../roster/roster.mjs'
import { HEADLESS_ON_HINT, closedReasonOf, modernPageNames } from './partner-launch-ui.mjs'
import { TERM_STATE_TEXT } from '../term/term-entry.mjs'
import { DETAIL_TEXT } from './partner-status.mjs'
import { sameAsCurrentName } from '../partner-id.mjs'
import { BAD_REQUEST_TEXT, OFFLINE_TEXT, hasCjk, isOffline, isSignedOut, msgOf } from '../notice/plain-errors.mjs'
import { isSuspended } from '../notice/suspended.mjs'
import { formatCount } from '../i18n/format.mjs'
import { USAGE_TEXT } from '../usage/usage-model.mjs'
import { engineLabel } from '../roster/tabs.mjs'
import { vendorOfEngine } from './partner-vendor.mjs'
import { displayDeviceName } from '../device/device-known.mjs'
import { isValidModelId } from '../launch/model-id.mjs'
import { t } from '../i18n/t.mjs'
import { compareVersion, deviceAsn } from '../device/presence.mjs'
import { slashCommandOf } from '../chat/slash.mjs'
import { codexManageOn } from '../core/flags.mjs'

export const INTERRUPT_OP = 'interrupt'
export const NEW_CHAT_OP = 'new_chat'
export const OPS = ['info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove', 'interrupt', 'new_chat']
export const ONLINE_OPS = ['info', 'rename', 'model', 'close', 'handover']
export const ACP_OPS = ['info', 'rename', 'model', 'close', 'restart', 'handover', 'interrupt', 'new_chat']
export const ACP_STOPPED_OPS = ['info', 'restart']
export const OP_LABEL = { info: '詳情', rename: '改名', model: '切換模型', close: '關閉視窗', handover: '換班接手', resume: '喚醒', restart: '重開', get [INTERRUPT_OP]() { return t('partner.interrupt') }, get [NEW_CHAT_OP]() { return t('partner.new_chat') } }
export const NOTE_MAX = 1000
export const OP_TEXT = Object.freeze({ unknownOp: '不認得這個操作', noteTooLong: `補充的話最多 ${NOTE_MAX} 字` })
export const OP_PROGRESS_TEXT = Object.freeze({
  retry: '重試',
  dismiss: '關閉',
  close: '關閉',
  launchNew: '開新夥伴',})
export const OP_DONE_HIDE_MS = 4000
export const OP_UNCONFIRMED_HIDE_MS = 15000
export const MODEL_RE = /^[A-Za-z0-9._[\]-]{1,60}$/
export const OP_POLL_MS = 3000
export const OP_GIVE_UP_MS = 3 * 60 * 1000
export const QUEUE_GIVE_UP_MS = 15 * 60 * 1000
export const HANDOVER_GIVE_UP_MS = 3 * 60 * 60 * 1000 + 10 * 60 * 1000

export const CLOSED_REASONS = Object.freeze({
  noConsent: '到那台的 設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」',
  noProfile: '那台還找不到 Claude，裝好後約一分鐘會自動更新',
  noCwd: '到那台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上資料夾',
  headlessNoConsent: HEADLESS_ON_HINT,
  headlessNoCwd: '到那台進要用的資料夾執行一次 claude 並按信任，約一分鐘後會自動更新',
  inboxMode: '收件匣模式不提供遠端管理，請改用 asn-bridge run',
  respondMode: '自動回信模式不提供遠端管理，請改用 asn-bridge run',
})

export const REASON = {
  needLogin: '要先登入，才能管理夥伴視窗',
  unknown: '還沒查到這台電腦的設定，請稍後再試',
  checking: '查詢中，請稍候…',
  offline: '這台電腦或這個視窗不在線',
  closed: '這台電腦沒有開放遠端管理（要到電腦的 設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」）',
  deviceOffline: '電腦現在不在線，叫不醒（要讓電腦的 ASN 開著）',
  notClaude: '這位夥伴用的引擎還不能喚醒',
  unsupported: '電腦端或 ASN 服務還不支援，請先更新',
  cloud: '這是雲端代理，在雲端執行，沒有電腦上的視窗可以管理',
  otherEngine: '這位夥伴用的引擎尚未實機驗證，暫不開放從這裡管理視窗',
  alreadyOnline: '這個視窗在線上，不需要喚醒',
  restartOnlyAcp: '「重開」只用在 ASN 內建通道的工作者；一般視窗請用「換班接手」',
  get notWorking() { return t('partner.interrupt_idle') },
  get claudeInterrupt() { return t('partner.interrupt_claude') },
  get newChatWho() { return t('partner.new_chat_who') },
  webRename: '網頁不能改視窗的名字，請在手機或電腦上改',
}
const ACP_WHY = {
  resume: '這個夥伴由 ASN 內建通道執行，不需要喚醒；要重新啟動請用「重開」',
}
export const PI_OPS = ['info', 'rename', 'model', 'handover', 'close', 'interrupt', 'new_chat']
const lostArgsText = r => (r.dropped_args?.length ? t('partner.args_lost', { n: r.dropped_args.length }) : r.dropped_args === null && r.kept_terminal === true ? t('partner.args_unread') : '')
const PI_WHY = { restart: REASON.restartOnlyAcp }
export const CODEX_OPS = ['info', 'rename', 'close', 'handover', 'interrupt', 'new_chat']
const CODEX_WHY = {
  get model() { return t('ops.codex_no_model') },
  restart: REASON.restartOnlyAcp,
}
const PI_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/
const isPiModel = s => isValidModelId(s) && !/[[\]]/.test(s)
export function parsePiModel(input) {
  const spec = String(input ?? '').trim(), cut = spec.indexOf('/')
  if (cut < 0) return isPiModel(spec) ? { provider: '', model: spec } : null
  const provider = spec.slice(0, cut), model = spec.slice(cut + 1)
  return PI_PROVIDER_RE.test(provider) && isPiModel(model) ? { provider, model } : null
}
export function piModelWire(input) {
  const m = parsePiModel(input)
  if (!m) return ''
  const w = m.provider ? `${m.provider}[${m.model}]` : m.model
  return w.length <= 100 ? w : ''
}
export const ACP_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/
export const ACP_MODEL_HINT = '請輸入模型代號，例如 grok-4.6 或 gemini-3.8-flash-high（只能用英數與 . _ -，最多 60 字）'
export function piModelChoices(models, current = '') {
  const groups = []
  for (const m of Array.isArray(models) ? models : []) {
    const value = `${m?.provider ?? ''}/${m?.model ?? ''}`
    if (!piModelWire(value)) continue
    let g = groups.find(x => x.provider === m.provider)
    if (!g) groups.push((g = { provider: m.provider, options: [] }))
    if (!g.options.some(o => o.value === value)) g.options.push({ value, label: m.model })
  }
  const all = groups.flatMap(g => g.options.map(o => o.value))
  const cur = String(current ?? '').trim()
  return { groups, selected: all.includes(cur) ? cur : all[0] ?? '' }
}
export const PI_MODEL_PICK_ERR = '請從清單選一個模型'
export const PI_MODEL_REMOTE_NOTE = '查不到這台的模型清單（要在這台的設定打開「允許我的其他設備替你的電腦開新夥伴」才會有），請照 pi 裡的名稱輸入'
export const PI_MODEL_HINT = '請輸入模型，例如 claude-sonnet-5 或 anthropic/claude-sonnet-5（只能用英數與 . _ : / @ + -，合起來最多 99 字）'
export const STALE_TEXT = 'ASN 版本可能太舊，或沒有在跑'
export const LOST_TEXT = '沒有查到結果，請查看名單確認'

const NON_AI_KINDS = new Set(['owner', 'person', 'human', 'phone', 'mobile', 'android', 'room', 'group'])
const CLOUD_ENGINES = new Set(['cloud', 'cloud-agent'])
const ACP_ENGINES = new Set(['gemini', 'agy', 'antigravity', 'minimax', 'deepseek', 'acp'])

export const initialOpsCtx = () => ({ machines: {}, loaded: false, signedIn: null, checking: true, authError: '', loadError: '' })

export function loginBlock(ctx = {}) {
  if (ctx.signedIn === false) return REASON.needLogin
  if (ctx.signedIn === null) return ctx.authError ? `查不到登入狀態：${ctx.authError}` : REASON.checking
  return ''
}
// 電腦設定還沒查到的說明：失敗說原因、查詢中說查詢中、其餘用舊說法
export function loadBlock(ctx = {}) {
  if (ctx.loaded) return ''
  if (ctx.loadError) return `查不到這台電腦的設定：${ctx.loadError}`
  return ctx.checking ? REASON.checking : REASON.unknown
}

// 本機程序掃描出來的條目（名單 kind＝process，例如「pi #30784（前景）」）：不分是誰開的，ASN 只能顯示
export { isProcessEntry } from '../roster/roster.mjs'
export const PROCESS_WHY = '只能顯示，不能管理'

export const ADOPT_LABEL = '接手'
export const ADOPT_ACK = '我已了解：會先關掉原本的 grok（終端機留著）；ASN 看不到它忙不忙，正在做的事會被中斷；放寬的權限不會帶過來'
const scannedText = f => String(f?.agent ?? f?.nick ?? '')
const scannedEngine = f => (String(f?.engine ?? '').trim() || scannedText(f)).toLowerCase().match(/^[a-z]+\b/)?.[0] ?? ''
const adoptableAs = (f, vendor) => isProcessEntry(f) && scannedEngine(f) === vendor && /#\d+(（前景）)?\s*$/.test(scannedText(f))
export const isGrokAdoptable = f => adoptableAs(f, 'grok')
export const isPiAdoptable = f => adoptableAs(f, 'pi')
export const SELF_PULL_LABEL = '接進收發室'
export const isSelfPullable = f => isProcessEntry(f) && /^gemini\b/i.test(String(f?.engine ?? '').trim() || String(f?.agent ?? f?.nick ?? '')) && /（前景）\s*$/.test(String(f?.agent ?? f?.nick ?? ''))
export const selfPullPid = f => Number(/#(\d+)（前景）\s*$/.exec(String(f?.agent ?? f?.nick ?? ''))?.[1] ?? 0) || 0
export const isAdoptable = f => isGrokAdoptable(f) || isPiAdoptable(f) || isSelfPullable(f)
export const PI_ADOPT_ACK = '我已了解：會先關掉原本的 pi（終端機留著）；ASN 看不到它忙不忙，正在做的事會被中斷；只有型號與供應商會帶過來'
export const dialogEngine = f => (isSelfPullable(f) ? 'self_pull' : isGrokAdoptable(f) ? 'adopt' : isPiAdoptable(f) ? 'pi_adopt' : partnerEngine(f))

export const GROK_ADOPT_SINCE = '0.5.0'
function oldComputerReason(friend, ctx) {
  if (!isGrokAdoptable(friend) || friend.node === ctx.selfNode) return ''
  const version = deviceAsn(ctx.asn?.[friend.node])?.version ?? ctx.asnLast?.[friend.node]?.version
  return version && compareVersion(version, GROK_ADOPT_SINCE) < 0 ? t('partner.grok_adopt_old') : ''
}

export function sharedWhy(items) {
  const list = Array.isArray(items) ? items : []
  const count = new Map()
  for (const i of list) if (i && i.ok === false && i.reason) count.set(i.reason, (count.get(i.reason) ?? 0) + 1)
  const notes = [...count].filter(([, n]) => n >= 2).map(([r]) => r)
  const rows = list.map(i => ({ ...i, why: i && i.ok === false && i.reason && !notes.includes(i.reason) ? i.reason : '' }))
  return { notes, rows }
}

export const WAKE_ENGINES = Object.freeze(['claude', 'pi', ...(codexManageOn() ? ['codex'] : [])])

export function partnerEngine(friend) {
  const engine = String(friend?.engine ?? '').trim().toLowerCase()
  const kind = String(friend?.kind ?? '').trim().toLowerCase()
  if (CLOUD_ENGINES.has(engine) || CLOUD_ENGINES.has(kind) || kind === 'grok') return 'cloud'
  // 邀請建的雲端代理：名單成員的種類寫 cloud（machine「雲端代理」備援），roster 轉成 cloudNode:true（#2869、#3408）；它的視窗引擎是 claude 或 agent，不能再當一般視窗看（#2871）
  if (friend?.cloudNode === true) return 'cloud'
  if (!engine || engine === 'claude') return 'claude'
  if (ACP_ENGINES.has(engine) || engine === 'grok') return 'acp'
  if (engine === 'pi') return 'pi'
  if (engine === 'codex' && codexManageOn()) return 'codex'
  return 'other'
}

/**
 * 背景夥伴（#2354）：用內建通道（acp）在後台跑的 Gemini、Grok，沒有終端畫面。看畫面入口與打字列不給它們（按了只會「這次觀看結束了」）。
 * 跟 consoleBlock（actionbar.mjs）同一個判斷來源：名單回報的引擎。名單沒寫引擎的當 Claude，不誤傷舊資料。
 * 已知取捨：舊的終端版 Grok（引擎也回報 grok）也會被當成背景夥伴，拿掉看畫面入口。
 */
export const isBackgroundPartner = friend => partnerEngine(friend) === 'acp'

export function cloudSlashRefusal(friend, text) {
  const command = partnerEngine(friend) === 'cloud' ? slashCommandOf(text) : ''
  return command ? t('partner.cloud_no_slash', { command }) : ''
}

// 是不是 AI 夥伴（任何引擎都算，雲端代理也算；封存對它們都可用）。ctx.asn＝節點→在線的 ASN 視窗（名單帶的）；ctx.nonWindowNodes＝已知是手機的節點（選填）
export function isAiPartner(friend, ctx = {}) {
  const f = friend ?? {}
  if (!f.node || !f.agent) return false
  if (f.room || f.group || f.isRoom || f.person || f.isPerson) return false
  if (f.kind && NON_AI_KINDS.has(String(f.kind).toLowerCase())) return false
  if ((ctx.nonWindowNodes ?? []).includes(f.node)) return false
  if (f.engine === 'asn' || isRelayRoom(f.agent)) return false   // ASN 自己的視窗名單回報 engine＝asn
  return true
}

export const CLOUD_OPS = Object.freeze(['info', 'rename'])
export const cloudTakesOps = (friend, ctx = {}) => Number(ctx.machines?.[friend?.node]?.caps?.partner_ops) >= 1

export function isManageable(friend, ctx = {}) {
  if (!isAiPartner(friend, ctx)) return false
  const e = partnerEngine(friend)
  return e === 'claude' || e === 'acp' || e === 'pi' || e === 'codex' || (e === 'cloud' && cloudTakesOps(friend, ctx))
}

export const MENU_GROUPS = Object.freeze([[INTERRUPT_OP, 'resume', 'restart'], ['model', 'info', 'rename', 'handover', NEW_CHAT_OP], ['close']])
export const MENU_KEYS = MENU_GROUPS.flat()
export const opNeverWorks = (key, friend, ctx = {}) => MENU_KEYS.includes(key) && !isProcessEntry(friend) && isAiPartner(friend)
  && (!isManageable(friend, ctx) || (partnerEngine(friend) === 'cloud' && !CLOUD_OPS.includes(key)))
const MAYBE_WORKING = ['busy', 'away', 'unknown']
export const mayBeWorking = friend => friend?.pending !== true && MAYBE_WORKING.includes(friend?.status)
export function menuItems(friend, ctx = {}) {
  if (!isAiPartner(friend, ctx)) return []
  const engine = partnerEngine(friend)
  const offline = friend.status === 'offline'
  return MENU_KEYS.map(key => {
    const reason = itemReason(key, friend, engine, offline, ctx)
    const adopt = key === 'handover' && isAdoptable(friend)
    const label = adopt ? (isSelfPullable(friend) ? SELF_PULL_LABEL : ADOPT_LABEL) : OP_LABEL[key]
    return { key, label, ok: !reason, reason }
  })
}

function itemReason(key, friend, engine, offline, ctx) {
  if (key === 'handover' && isAdoptable(friend)) return gateReason(key, friend, ctx) || oldComputerReason(friend, ctx)
  if (isProcessEntry(friend)) return PROCESS_WHY
  if (engine === 'cloud') return cloudReason(key, friend, offline, ctx)
  if (engine === 'other') return REASON.otherEngine
  const label = OP_LABEL[key]
  if (engine === 'pi') {
    if (key === 'resume') return offline ? resumeReason(friend, ctx) : REASON.alreadyOnline
    if (!PI_OPS.includes(key)) return PI_WHY[key]
    if (offline) return `這個 pi 視窗已離線，現在不能「${label}」`
    return gateReason(key, friend, ctx) || unpairedReason(key, friend, ctx) || (key === INTERRUPT_OP && !mayBeWorking(friend) ? REASON.notWorking : '')
  }
  if (engine === 'codex') {
    if (key === 'resume') return offline ? resumeReason(friend, ctx) : REASON.alreadyOnline
    if (!CODEX_OPS.includes(key)) return CODEX_WHY[key]
    if (offline) return t('ops.codex_offline', { action: label })
    return gateReason(key, friend, ctx) || unpairedReason(key, friend, ctx) || (key === INTERRUPT_OP && !mayBeWorking(friend) ? REASON.notWorking : '')
  }
  if (engine === 'acp') {
    if (!ACP_OPS.includes(key)) return ACP_WHY[key]
    if (offline) return `這個內建通道的工作者已離線，現在不能「${label}」`
    if (friend.status === 'stopped' && !ACP_STOPPED_OPS.includes(key)) return `已停止，先按「重開」才能「${label}」`
    return gateReason(key, friend, ctx) || (key === INTERRUPT_OP && !mayBeWorking(friend) ? REASON.notWorking : '')
  }
  if (key === 'resume') return offline ? resumeReason(friend, ctx) : REASON.alreadyOnline
  if (key === 'restart') return REASON.restartOnlyAcp
  if (key === NEW_CHAT_OP) return REASON.newChatWho
  if (offline) return `這個視窗已離線，要先喚醒才能「${label}」`
  if (key === INTERRUPT_OP) return mayBeWorking(friend) ? REASON.claudeInterrupt : REASON.notWorking
  return gateReason(key, friend, ctx) || unpairedReason(key, friend, ctx)
}

function unpairedReason(key, friend, ctx) {
  return [...ONLINE_OPS, INTERRUPT_OP, NEW_CHAT_OP].includes(key) && !friend.partnerId ? notPairedYetText(ctx) : ''
}

function cloudReason(key, friend, offline, ctx) {
  if (!CLOUD_OPS.includes(key) || !cloudTakesOps(friend, ctx)) return REASON.cloud
  if (offline) return t('partner.cloud_offline')
  if (key === 'rename' && ctx.webShell === true) return REASON.webRename
  return loginBlock(ctx) || (ctx.supported === false ? REASON.unsupported : '') || unpairedReason(key, friend, ctx)
}

function gateReason(key, friend, ctx) {
  if (key === 'rename' && ctx.webShell === true) return REASON.webRename
  if (loginBlock(ctx)) return loginBlock(ctx)
  if (ctx.supported === false) return REASON.unsupported
  const machine = ctx.machines?.[friend.node]
  if (machine && machine.online === false) return REASON.offline
  if (isNoManageMode(machine)) return closedWhy(machine)
  if (key !== 'info') {
    if (!ctx.loaded) return loadBlock(ctx)
    if (!machine?.launcher) return closedWhy(machine)
  }
  return ''
}

const NO_MANAGE_MODES = [CLOSED_REASONS.inboxMode, CLOSED_REASONS.respondMode]
export const isNoManageMode = machine => typeof machine?.launch_closed_reason === 'string' && NO_MANAGE_MODES.includes(machine.launch_closed_reason.trim())

export function closedWhy(machine) {
  const r = typeof machine?.launch_closed_reason === 'string' ? modernPageNames(machine.launch_closed_reason.trim()) : ''
  if (!r) return REASON.closed
  if (Object.values(CLOSED_REASONS).includes(r)) return r
  return closedReasonOf(machine, REASON.closed)
}

// 離線 Claude 視窗的「喚醒」：要有登入、電腦在線且開放遠端管理
function resumeReason(friend, ctx) {
  const machine = ctx.machines?.[friend.node]
  if (loginBlock(ctx)) return loginBlock(ctx)
  if (ctx.supported === false) return REASON.unsupported
  if (!ctx.loaded) return loadBlock(ctx)
  if (!machine || machine.online !== true) return REASON.deviceOffline
  if (!machine.launcher) return closedWhy(machine)
  return ''
}


export function opFormError(friend, op, input = {}, item = null) {
  if (!OPS.includes(op)) return OP_TEXT.unknownOp
  if (item && !item.ok) return item.reason || REASON.unknown
  if (op === 'rename') {
    const n = String(input.newName ?? '').trim()
    if (!NAME_RE.test(n)) return NAME_RULE_ERR
    if (sameAsCurrentName(friend, n)) return '新名字和現在一樣'
  }
  if (op === 'model' && partnerEngine(friend) === 'pi') { if (!piModelWire(input.model)) return PI_MODEL_HINT }
  else if (op === 'model' && partnerEngine(friend) === 'acp') { if (!ACP_MODEL_RE.test(String(input.model ?? '').trim())) return ACP_MODEL_HINT }
  else if (op === 'model' && !MODEL_RE.test(String(input.model ?? '').trim())) return '請選一個模型（只能用英數與 . _ [ ] -）'
  if (op === 'handover' && isGrokAdoptable(friend) && input.ack !== true) return t('partner.grok_adopt_unticked')
  if (op === 'handover' && isPiAdoptable(friend) && input.ack !== true) return '請先勾選確認：會先關掉原本的 pi'
  if (op === 'handover' && String(input.note ?? '').trim().length > NOTE_MAX) return OP_TEXT.noteTooLong
  return ''
}

// 送給 Rust 的內容（Rust 與後台還會各檢查一次）。只放該動作用得到的欄位；節點與夥伴代號來自名單，不讓畫面自己填。
// 認人只送夥伴代號；本機程式掃描出來的條目（使用者自己在終端機開的，本來就沒有代號）才送條目名，電腦端照名字裡的程序編號做
export function buildOpRequest(friend, op, input = {}) {
  const req = { node: friend.node, op, ...(friend.partnerId ? { partner_id: friend.partnerId } : { name: friend.agent }) }
  if (op === 'rename') req.new_name = String(input.newName ?? '').trim()
  if (op === 'model') req.model = partnerEngine(friend) === 'pi' ? piModelWire(input.model) : String(input.model ?? '').trim()
  if (op === 'handover') {
    const note = String(input.note ?? '').trim()
    if (note) req.note = note
    if (partnerEngine(friend) === 'acp' && !isAdoptable(friend)) req.with_handoff = true
  }
  return req
}

export function opAsk(friend, op, input) {
  const { new_name: newName, model, note } = buildOpRequest(friend, op, input)
  const text = newName || model || note || ''
  let mark = 0x811c9dc5
  for (let i = 0; i < text.length; i++) mark = Math.imul(mark ^ text.charCodeAt(i), 0x01000193) >>> 0
  return text && `${text.length}.${mark.toString(36)}`
}
export const sameAsk = (doing, wanted) => !wanted || doing === wanted

const NOT_SENT_TEXT = {
  rename: () => t('partner.op_rename_not_sent'),
  model: () => t('partner.op_model_not_sent'),
  handover: () => t('partner.op_note_not_sent'),
}
export const opNotSentView = op => ({ phase: 'failed', done: true, text: NOT_SENT_TEXT[op](), noRetry: true })

const QUEUED_TEXT = {
  rename: told => told ? t('partner.op_rename_queued_told') : t('partner.op_rename_queued'),
  model: told => told ? t('partner.op_model_queued_told') : t('partner.op_model_queued'),
}

export const SESSION_OWNED_TEXT = '這位夥伴的對話在這台電腦上屬於另一位夥伴，不能接回，請改開一位新夥伴'
export function isSessionOwned(detail) {
  return String(detail ?? '').replace(/\s+/g, ' ').trim() === SESSION_OWNED_TEXT
}

// 喚醒時這台電腦的夥伴名單存檔是較新版本寫的（#2706）：電腦端回報的原句（與 src-tauri/src/bridge/partner_ops/addressed.rs 的 DIRECTORY_TOO_NEW 逐字相同，測試會對照）。
// 這次啟動不會再讀，再按多少次都一樣，和對話屬於另一位一樣不接重試句；要先把那台電腦的 ASN 更新。「還在整理名單、請稍後再試」那句相反：會好，照一般失敗接重試句
export const DIRECTORY_TOO_NEW_TEXT = '這台電腦的 ASN 版本比較舊，請先更新再喚醒'
export function isDirectoryTooNew(detail) {
  return String(detail ?? '').replace(/\s+/g, ' ').trim() === DIRECTORY_TOO_NEW_TEXT
}

// 視窗剛開不久、這台電腦還沒和後台對上號（#2727）：名單上有這個視窗卻沒有夥伴代號時，手機端不送出、直接把這句當反灰原因寫在「⋯」選單最上方；
// 電腦端收到認不得的代號、而且這台電腦上有剛開還認不出是哪一位的視窗時，回報的也是這一句（與 src-tauri/src/bridge/partner_ops/addressed.rs 的 NOT_PAIRED_YET 逐字相同，測試會對照）。
// 死路句：等到視窗對上號之後才會好，再按、稍後再試都沒用，所以後面不接重試句
export const NOT_PAIRED_YET_TEXT = '這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理'
// 電腦版看到的同一件事（#2735，隊伍決定的字句）：使用者本來就在電腦上，不提手機、不叫人去電腦處理；一樣是死路句，不叫人稍後再試。
// 只是電腦版選單的反灰原因；Rust 退回的原句（上面那句）不變，所以退回句仍照上面那句辨認
export const NOT_PAIRED_YET_DESKTOP_TEXT = '這個視窗剛開不久，還沒和後台對上號，暫時不能操作'
/** 剛開不久那句依平台取字：ctx.phone === true（手機的選單設定）＝手機句，其餘（電腦版）＝電腦句。同一份判斷，不另抄 */
export const notPairedYetText = ctx => (ctx?.phone === true ? NOT_PAIRED_YET_TEXT : NOT_PAIRED_YET_DESKTOP_TEXT)
/** 是不是剛開不久那句（手機句或電腦句；選單縮短規則放行用） */
export const isNotPairedYetText = s => s === NOT_PAIRED_YET_TEXT || s === NOT_PAIRED_YET_DESKTOP_TEXT

const CODE_TEXT = {
  unauthorized: REASON.needLogin,
  forbidden: '只有本人能管理夥伴視窗，請確認已登入同一個帳號',
  not_found: '找不到這個視窗（可能剛關掉，或電腦不在線）',
  no_launcher: REASON.closed,
  bad_name: NAME_RULE_ERR,
  bad_model: '模型名稱只能用英數與 . _ : / @ + [ ] -，開頭要是英數，1～100 字',
  bad_note: OP_TEXT.noteTooLong,
  name_taken: '電腦上已經有同名的視窗，換個名字',
  busy: '這個視窗還有一個操作在進行中，等它完成再試；如果是換班卡住了，可以改按「關閉視窗」',
  rate_limited: '這台電腦這個小時管理太多次了，稍後再試',
  protected: 'ASN 通知與 ASN 自己的視窗不能這樣操作',
  already_online: '這位夥伴已經在線上，不需要喚醒',
  no_session: '這位夥伴沒有可接回的對話紀錄，只能開新的夥伴',
  not_claude: REASON.notClaude,
  device_offline: REASON.deviceOffline,
  bad_request: BAD_REQUEST_TEXT,
  internal: 'ASN 暫時有問題，稍後再試',
}
const BUSY_WAIT_TEXT = CODE_TEXT.busy.split('；')[0]
export function opErrorText(msg, { handing = false } = {}) {
  const m = msgOf(msg)
  if (isUnknownPartner(m)) return UNKNOWN_PARTNER_PLAIN
  if (isSignedOut(msg)) return REASON.needLogin
  if (isOffline(m)) return OFFLINE_TEXT
  const code = /HTTP (\d+) ?(\w*)/.exec(m)
  if (code?.[2] === 'busy' && handing) return BUSY_WAIT_TEXT
  if (code && CODE_TEXT[code[2]]) return CODE_TEXT[code[2]]
  if (code && code[1] === '404') return REASON.unsupported
  if (!/HTTP/.test(m) && hasCjk(m) && m.length <= 80) return m
  return '送出失敗，請稍後再試'
}

const DONE_TEXT = {
  info: '詳情已取得。',
  rename: '已改名。',
  model: '已切換模型。',
  close: '視窗已關閉，對話記錄還在。',
  handover: '已換班，新視窗接手了',
  resume: '已喚醒，視窗開好了。',
  restart: '已重開，對話保留。',
  get [INTERRUPT_OP]() { return t('partner.interrupt_done') },
  get [NEW_CHAT_OP]() { return t('partner.new_chat_done') },
}
export const HANDOVER_STEPS = [
  { key: 'handoff', text: '請前任寫交接' },
  { key: 'closing', text: '關閉前任視窗' },
  { key: 'opening', text: '開新視窗' },
]
const stageOf = detail => /^stage:([a-z]+)(?::\d{1,3})?$/.exec(String(detail ?? ''))?.[1] ?? ''
// 階段代號後面帶的件數（stage:agents:3 → 3）；沒帶或不是 1 以上的整數就是 null（#1908：拿不到件數不猜）
const stageCount = detail => {
  const n = Number(/^stage:[a-z]+:(\d{1,3})$/.exec(String(detail ?? ''))?.[1])
  return Number.isInteger(n) && n >= 1 ? n : null
}
// 換班接手等前任把子代理做完：寫得出件數就寫「等 N 個子代理做完」，寫不出就「等它把手上的工作做完」
// waitedMs：已經等了多久（毫秒）。滿 1 分鐘才寫「已等多久」；超過 AGENTS_HINT_MS 同一行再加「可以到工作管理員按『關閉視窗』放行」（只放文字，不放按鈕）
export const AGENTS_HINT_MS = 15 * 60 * 1000
export function waitedText(ms) {
  const m = Math.floor((Number(ms) || 0) / 60000)
  if (m < 1) return ''
  return m < 60 ? `${m} 分鐘` : `${Math.floor(m / 60)} 小時${m % 60 ? ` ${m % 60} 分鐘` : ''}`
}
export function agentsWaitText(n, waitedMs = 0) {
  const w = waitedText(waitedMs)
  const step = `第 1／${HANDOVER_STEPS.length} 步${w ? `，已等 ${w}` : ''}`
  const hint = waitedMs >= AGENTS_HINT_MS ? '；可以到工作管理員按『關閉視窗』放行' : ''
  return `${n ? `等 ${n} 個子代理做完` : '等它把手上的工作做完'}…（${step}）${hint}`
}
// 喚醒找不到對話紀錄：電腦端回報的原句（與 src-tauri/src/bridge/partner_ops.rs 的 NO_RECORD 逐字相同，測試會對照）與後台的代號
export const NO_RECORD_TEXT = '找不到原本的對話紀錄，只能開新的夥伴'
export const NO_RECORD_CODE = 'no_session'
export const LAUNCH_NEW_ACTION = 'launch-new'
export const UNKNOWN_PARTNER_HEAD = '這台電腦找不到這位夥伴'
const UNKNOWN_PARTNER_HEAD_OLD = '這台電腦認不得這位夥伴'
export const UNKNOWN_PARTNER_PLAIN = 'ASN 找不到這位夥伴，可能已經關閉了。如果它還在，稍後再操作一次。'
export const isUnknownPartner = detail => { const d = String(detail ?? ''); return d.includes(UNKNOWN_PARTNER_HEAD) || d.includes(UNKNOWN_PARTNER_HEAD_OLD) }
export const NO_PARTNER_WINDOW_HEAD = '找不到這位夥伴的視窗'
export const NO_PARTNER_ID_HEAD = '找不到這個操作要對哪一位夥伴做'
export const OUTSIDE_CONFIG_HEAD = '這位是另外設定的'
export const REMOVE_HALF_HEAD = '這位已經停掉了'
export const KEY_SHARED_HEAD = '有兩位工作者的設定重複了'
export const NOT_OPENED_TWICE_HEAD = '新視窗兩次開啟失敗'
const NO_RETRY_HEADS = [NOT_OPENED_TWICE_HEAD, NO_PARTNER_WINDOW_HEAD, NO_PARTNER_ID_HEAD, OUTSIDE_CONFIG_HEAD, REMOVE_HALF_HEAD, KEY_SHARED_HEAD, NOT_PAIRED_YET_TEXT, NOT_PAIRED_YET_DESKTOP_TEXT]
export const isNoPartnerTarget = detail => { const d = String(detail ?? ''); return NO_RETRY_HEADS.some(h => d.includes(h)) }
export function isNoRecord(detail) {
  const d = String(detail ?? '').replace(/\s+/g, ' ').trim()
  return d === NO_RECORD_TEXT || d === NO_RECORD_CODE
}
const REASON_PASSES = /稍後再試|請重新操作|暫時讀不到/
const REASON_ENOUGH = /請|可選：|換個|不能|只能|無法|不支援|不合|沒有開|找不到這個|不存在了|已經在線上|的一樣|不用停/
function reasonText(detail) {
  const d = modernPageNames(String(detail ?? '').replace(/\s+/g, ' ').trim())
  if (d.includes(`「${INTERRUPT_OP}」`)) return t('partner.interrupt_old')
  if (d.includes(`「${NEW_CHAT_OP}」`)) return t('partner.new_chat_old')
  if (!d) return '沒有說明原因'
  if (d === 'expired') return STALE_TEXT
  return hasCjk(d) ? d.slice(0, 200) : '電腦端回報失敗'
}

// 進度：partner_ops 回的那一筆（status：pending／taken／ok／failed／unconfirmed）。
// opts：{ op, sentAt（送出時間，毫秒）, now（毫秒）}；等太久還沒結果就當逾時
// 換班接手的結果細節：交接檔位置、新視窗用的模型、前任沒寫完。#1907：狀態列只放一行字，這些不放畫面，改回 view.log，由呼叫端寫進 ui.log
function handoverLog(result) {
  const r = result && typeof result === 'object' && !Array.isArray(result) ? result : {}
  const lines = []
  if (typeof r.handoff_path === 'string' && r.handoff_path) lines.push(`交接檔：${short(r.handoff_path, 300)}`)
  if (typeof r.model === 'string' && r.model.trim()) lines.push(`新視窗用的模型：${short(r.model.trim(), 80)}${r.model_basis === 'launch' ? '（讀不到前任現在用的，沿用它啟動時的設定）' : '（和前任一樣）'}`)
  if (r.handoff_done === false && r.kind !== 'acp') lines.push('前任沒有寫完交接，新夥伴會以前任的對話紀錄為主。')
  return lines
}

export function opProgressView(row, opts) {
  const v = progressOf(row, opts)
  if (v.done && row?.result?.noted === true) v.noted = true
  if (v.done && typeof row?.result?.note_rid === 'string') v.noteRid = row.result.note_rid
  const where = typeof row?.result?.handoff_path === 'string' ? row.result.handoff_path.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
  if (v.noteRid && where && v.phase === 'done' && opts?.op === 'handover') v.recText = { head: `${v.text}。交接檔位置：`, path: where, tail: displayDeviceName(opts.device) ? `（在 ${short(displayDeviceName(opts.device), 60)}）` : '' }
  return v
}
const droppedArgs = r => (Array.isArray(r.dropped_args) ? r.dropped_args.filter(x => typeof x === 'string') : [])

function progressOf(row, { op = row?.op, sentAt = 0, now = Date.now() } = {}) {
  const waited = sentAt ? now - sentAt : 0
  const limit = row?.status !== 'taken' ? OP_GIVE_UP_MS : op === 'handover' ? HANDOVER_GIVE_UP_MS : op === 'rename' || op === 'model' ? QUEUE_GIVE_UP_MS : OP_GIVE_UP_MS
  switch (row?.status) {
    case 'ok': {
      const queued = row.result?.queued === true && QUEUED_TEXT[op]
      const v = { phase: 'done', done: true, text: queued ? queued(row.result.tells_failure === true) : DONE_TEXT[op] ?? '完成。' }
      if (op === 'handover' && row.result?.kind === 'pi_adopt') {
        const who = typeof row.result.name === 'string' ? short(row.result.name, 60) : ''
        const lost = droppedArgs(row.result)
        v.text = `已接手，用同一段對話開了新的 pi${who ? `「${who}」` : ''}${lost.length ? `，有 ${lost.length} 個啟動參數沒帶過來` : ''}`
        v.log = [`接手 pi：原本的 pi 已關閉${row.result.kept_terminal === false ? '' : '（終端機留著）'}，用同一段對話開了由 ASN 管理的 pi${who ? `「${who}」` : ''}${lost.length ? `；沒帶過來的參數：${lost.join(' ')}` : ''}`]
        return v
      }
      if (op === 'handover' && row.result?.kind === 'grok_term') {
        const who = typeof row.result.name === 'string' ? short(row.result.name, 60) : ''
        const lost = droppedArgs(row.result)
        v.text = `已接手，在 ASN 終端${who ? `「${who}」` : ''}接回同一段對話，原本的 grok 已關閉${row.result.args_read === false ? '，讀不到原本的啟動參數，用預設開' : lost.length ? `，有 ${lost.length} 個啟動參數沒帶過來` : ''}`
        if (lost.length) v.log = [`接手 grok：沒帶過來的參數：${lost.join(' ')}`]
        return v
      }
      if (op === 'handover' && row.result?.kind === 'adopt') {
        const who = typeof row.result.name === 'string' ? short(row.result.name, 60) : ''
        v.text = `${row.result.already === true ? `已經接手過了${who ? `（專屬工作者「${who}」）` : ''}` : `已接手，專屬工作者${who ? `「${who}」` : ''}載入了同一段對話`}${row.result.closed === true ? '，原本的 grok 已關閉' : '。那台電腦的 ASN 是舊版，請自己關掉終端機那個 grok'}`
        return v
      }
      if (op === 'close' && row.result?.kind === 'acp') { v.text = '已關閉，名單上顯示「已停止」，按「重開」可恢復'; v.log = ['關閉內建通道工作者：只結束這次執行的程序，設定檔沒改；按「重開」或重啟 ASN 後會恢復'] }
      if (op === INTERRUPT_OP && row.result?.kind !== 'acp' && hasCjk(row.detail)) v.text = short(row.detail, 200)
      if (op === 'handover' && row.result?.kind === 'acp') v.text = row.result.handoff_done === true ? t('partner.handover_bg_done') : t('partner.handover_bg_old')
      if (op === 'resume' && row.result?.fresh === true) v.text = '已喚醒。之前沒有對話紀錄，從頭開始。'
      if (op === 'model' && row.result?.saved === false) v.text = '已切換模型，但重開 ASN 後會回到原本的模型。'
      if (op === 'handover') { const l = handoverLog(row.result); if (l.length) v.log = l }
      if (op === 'handover' && row.result?.engine === 'pi') v.text += lostArgsText(row.result)
      return v
    }
    case 'failed':
      if (isUnknownPartner(row.detail)) return { phase: 'failed', done: true, text: `沒有成功：${UNKNOWN_PARTNER_PLAIN}`, noRetry: true }
      if (isNoPartnerTarget(row.detail)) return { phase: 'failed', done: true, text: `沒有成功：${reasonText(row.detail)}`, noRetry: true }
      if (op === 'resume' && isNoRecord(row.detail)) return { phase: 'failed', done: true, text: `沒有成功：${NO_RECORD_TEXT}`, noRetry: true }
      if (op === 'resume' && isSessionOwned(row.detail)) return { phase: 'failed', done: true, text: `沒有成功：${SESSION_OWNED_TEXT}`, noRetry: true }
      if (op === 'resume' && isDirectoryTooNew(row.detail)) return { phase: 'failed', done: true, text: `沒有成功：${DIRECTORY_TOO_NEW_TEXT}`, noRetry: true }
      return { phase: 'failed', done: true, text: `沒有成功：${reasonText(row.detail)}`, ...(REASON_ENOUGH.test(row.detail ?? '') && !REASON_PASSES.test(row.detail) ? { noRetry: true } : {}) }
    case 'unconfirmed': {
      const v = { phase: 'unconfirmed', done: true, text: '已經送出，但還沒確認結果；稍後看看名單。' }
      if (op === 'handover') { const l = handoverLog(row.result); if (l.length) v.log = l }
      return v
    }
    case 'taken':
      if (waited > limit) return { phase: 'failed', done: true, text: `沒有成功：${STALE_TEXT}` }
      if (op === 'handover') {
        const stage = stageOf(row.detail)
        if (stage === 'agents') return { phase: 'working', done: false, text: agentsWaitText(stageCount(row.detail), waited) }
        const at = HANDOVER_STEPS.findIndex(s => s.key === stage)
        return { phase: 'working', done: false, text: at >= 0 ? `${HANDOVER_STEPS[at].text}中…（第 ${at + 1}／${HANDOVER_STEPS.length} 步）` : '正在處理…' }
      }
      if (stageOf(row.detail) === 'queued') return { phase: 'working', done: false, text: '排隊中，等它忙完…' }
      return { phase: 'working', done: false, text: '正在處理…' }
    default:
      if (waited > OP_GIVE_UP_MS) return { phase: 'failed', done: true, text: `沒有成功：${STALE_TEXT}` }
      return { phase: 'sent', done: false, text: '正在發送指令…' }
  }
}

// ---------- 詳情 ----------

const engineText = e => engineLabel(e === 'agent' || e === 'cloud' ? 'other' : vendorOfEngine(e) || short(e, 40))
const STATUS_TEXT = DETAIL_TEXT   // 狀態字來自 partner-status.mjs 的唯一對照表
const pad = n => String(n).padStart(2, '0')
function timeText(v) {
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v)
  if (!v || Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function contextText(c) {
  if (c == null) return ''
  if (typeof c === 'number') return Number.isFinite(c) ? `${Math.round(c)}%` : ''
  if (typeof c !== 'object') return ''
  const used = Number(c.used ?? c.tokens), limit = Number(c.limit ?? c.max)
  let pct = Number(c.percent ?? c.pct)
  if (!Number.isFinite(pct) && Number.isFinite(used) && Number.isFinite(limit) && limit > 0) pct = (used / limit) * 100
  const head = Number.isFinite(pct) ? `已用 ${Math.round(pct)}%` : ''
  const tail = Number.isFinite(used) && Number.isFinite(limit) && limit > 0 ? `${formatCount(used)} / ${formatCount(limit)}` : ''
  if (!head && !tail && used > 0) return USAGE_TEXT.ctxUsedOnly(formatCount(used))
  return head && tail ? `${head}（${tail}）` : head || tail
}
const CONTEXT_MISSING_TEXT = '這台沒有回報'
const PERM_LABEL = { read: '讀取', write: '寫入', execute: '執行', network: '上網' }
const VERDICT_TEXT = { allow: '允許', ask: '詢問', deny: '拒絕' }
const pick = (o, ...keys) => { for (const k of keys) if (o[k] != null && o[k] !== '') return o[k] }
const short = (v, n = 200) => String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n)

const CLAUDE_SAID = /[：（][^：（\u4e00-\u9fff]*[A-Za-z]{3}.*$/

export function claudeModText(mod, loaded = null) {
  if (!mod || typeof mod !== 'object') return ''
  const said = String(mod.reason ?? '').replace(CLAUDE_SAID, '')
  const why = hasCjk(said) ? short(said, 60) : ''
  const ver = mod.version ? ` ${short(mod.version, 32)}` : ''
  switch (mod.state) {
    case 'installed':
      return loaded === true ? `已安裝${ver}，這個視窗已載入`
        : loaded === false ? `已安裝${ver}，但這個視窗是安裝前開的，重開後才會載入`
        : `已安裝${ver}`
    case 'removed': return '已被使用者移除，不會自動重裝'
    case 'no_claude': return '這台電腦找不到 Claude'
    case 'failed': return why ? `安裝失敗：${why}` : '安裝失敗'
    case 'update_failed': return why ? `更新失敗：${why}` : '更新失敗'
    case 'checking': return '檢查中'
    default: return ''
  }
}

function subagentText(list) {
  const rows = Array.isArray(list) ? list.filter(a => a && typeof a === 'object').map(a => short(String(a.description || a.kind || '').trim(), 60)) : []
  return rows.length ? t('partner.subagents_running', { count: rows.length, list: rows.map(x => x || t('partner.subagent_unnamed')).join('、') }) : ''
}

// 詳情結果 → 中文標籤列 [{ label, value }]；沒有的欄位不列。外殼只列程式名稱，不列命令列參數
// friend＝名單上的這位（帶 deviceMod 與 modLoaded；舊後台沒有就維持原本的「ASN 外掛」一列）
export function infoRows(result, friend = null) {
  const r = result && typeof result === 'object' && !Array.isArray(result) ? result : {}
  const rows = []
  const add = (label, value) => { if (value !== '' && value != null) rows.push({ label, value: String(value) }) }
  const pid = Number(pick(r, 'pid'))
  add('PID', Number.isInteger(pid) && pid > 0 ? pid : '')
  const model = pick(r, 'model')
  add('模型', model != null ? short(model, 80) : '')
  const effort = pick(r, 'effort')
  add(t('info.effort'), effort != null ? short(effort, 20) : '')
  const engine = pick(r, 'engine')
  add('引擎', engine != null ? engineText(String(engine).trim().toLowerCase()) : '')
  const cwd = pick(r, 'cwd', 'workdir', 'work_dir')
  const unread = partnerEngine(friend) === 'cloud' ? t('partner.cloud_unread') : ''
  add('工作資料夾', cwd != null ? short(cwd, 260) : unread)
  add('開啟時間', timeText(pick(r, 'started_at', 'opened_at', 'start_time')) || unread)
  const st = pick(r, 'status', 'state')
  add('狀態', st != null ? (STATUS_TEXT[String(st).toLowerCase()] ?? (hasCjk(String(st)) ? short(st, 40) : '')) : '')
  const by = pick(r, 'opened_by', 'origin', 'launched_by')
  add(t('partner.subagents'), subagentText(r.subagents))
  const byAsn = typeof r.by_asn === 'boolean' ? r.by_asn : by != null ? /^asn$/i.test(String(by)) : null
  if (byAsn != null) add('開啟方式', byAsn ? 'ASN 開的' : '自己開的')
  // 終端狀態：和聊天頁上排第 2 格同一份（已接上／暫時接不回／確定不在），不會一邊說 ASN 開的、一邊叫人重開
  const ts = pick(r, 'term_state')
  if (typeof ts === 'string' && Object.hasOwn(TERM_STATE_TEXT, ts)) add('終端', TERM_STATE_TEXT[ts])
  const chain = pick(r, 'shell_chain', 'shell', 'ancestors')
  const names = (Array.isArray(chain) ? chain : typeof chain === 'string' ? chain.split(/\s*(?:→|>)\s*/) : [])
    .filter(x => typeof x === 'string' && x.trim()).slice(0, 8)
    .map(x => short(x.trim().split(/\s+-/)[0].split(/[\\/]/).pop().replace(/\.exe$/i, ''), 30)).filter(Boolean)
  add('外殼', names.join(' → '))
  const mod = pick(r, 'mod', 'mod_installed', 'asn_mod')
  const modOn = typeof mod === 'boolean' ? mod : mod && typeof mod === 'object' ? mod.installed !== false : null
  const devMod = String(engine ?? '').toLowerCase() !== 'pi' && friend && typeof friend === 'object' ? friend.deviceMod : null
  if (devMod) {
    const loaded = modOn != null ? modOn : typeof friend.modLoaded === 'boolean' ? friend.modLoaded : null
    add('Claude 外掛', claudeModText(devMod, loaded))
  } else if (modOn != null) add('ASN 外掛', modOn ? '已安裝' : '沒有安裝')
  const noLimit = friend && friend.contextPct == null && friend.contextLimit == null ? { used: friend.contextUsed } : null
  add('上下文用量', contextText(pick(r, 'context', 'context_usage')) || contextText(noLimit) || (String(engine ?? '').toLowerCase() === 'claude' ? CONTEXT_MISSING_TEXT : ''))
  const perm = r.permissions && typeof r.permissions === 'object' && !Array.isArray(r.permissions) ? r.permissions : null
  if (perm) {
    const text = ['read', 'write', 'execute', 'network'].filter(k => VERDICT_TEXT[perm[k]]).map(k => `${PERM_LABEL[k]}${VERDICT_TEXT[perm[k]]}`).join('、')
    add('權限', text)
  }
  if (typeof r.process_running === 'boolean') add('程序', r.process_running ? '執行中' : '沒有在跑')
  if (typeof r.has_session === 'boolean') {
    add('對話接續', !r.has_session ? '還沒有對話紀錄' : r.load_session === true ? '重開後接續上次的對話' : r.load_session === false ? '重開後會開新的對話' : '')
  }
  return rows
}

const OTHER_STEP_CODES = ['unauthorized', 'forbidden', 'no_launcher', 'bad_name', 'bad_model', 'bad_note', 'bad_request', 'name_taken', 'busy', 'rate_limited', 'protected', 'already_online', 'not_claude']
export function isRetryUseless(e) {
  const m = msgOf(e)
  return isUnknownPartner(m) || isNoPartnerTarget(m) || isSignedOut(e) || isSuspended(e) || m.includes(NO_RECORD_CODE) || OTHER_STEP_CODES.includes(/HTTP \d+\s*(\w*)/.exec(m)?.[1])
}
