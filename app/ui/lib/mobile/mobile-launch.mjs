// 手機版「幫電腦開新夥伴」（遠端開視窗）的純邏輯：哪些電腦能開、為什麼不能、表單檢查、請求內容、進度文字、錯誤翻成中文。
// 視窗開在那台電腦上，手機只是下指令（後台 relay 的 launch／launchers，要本人簽章）。node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。
import { t } from '../i18n/t.mjs'
import { CLOUD_CLOSED, CLOUD_OFFLINE, closedReasonOf, remoteModelRows, remoteTermProfile } from '../partner/partner-launch-ui.mjs'
import { isCloudAgentDevice } from '../device/presence.mjs'
import { deviceFriends, isDeviceOnline, launchDeviceEntries } from '../device/device-order.mjs'
import { unnamedLabelOf } from '../device/device-known.mjs'
import { MODEL_CATALOG, vendorRows } from '../launch/model-catalog.mjs'
import { PI_ONLY_VENDORS, cleanPiModels, piChoiceFor, piLaunchArgs, piOnlyVendorRows, piVendorState } from '../launch/pi-models.mjs'
import { vendorCards } from '../launch/auto-run.mjs'
import { isValidModelId } from '../launch/model-id.mjs'
import { stuckFromRow, stuckTextOf } from '../launch/stuck-where.mjs'
import { remoteLaunchModelChoice } from '../launch/remote-launch-models.mjs'
import { PARTNER_NAME_MAX } from '../partner/partner-name.mjs'
import { resolveTyped } from '../partner-id.mjs'
import { BAD_REQUEST_TEXT, OFFLINE_TEXT, hasCjk, isOffline, isSignedOut, msgOf } from '../notice/plain-errors.mjs'

export const REASON = {
  get needLogin() { return t('remote_launch.reason_need_login') },
  get unknown() { return t('remote_launch.reason_unknown') },
  get offline() { return t('remote_launch.reason_offline') },
  get closed() { return t('remote_launch.reason_closed') },
  get noModel() { return t('remote_launch.reason_no_model') },
  get noCwd() { return t('remote_launch.reason_no_cwd') },
}
export const LAUNCH_POLL_MS = 3000
export const LAUNCH_GIVE_UP_MS = 3 * 60 * 1000   // 後台 2 分鐘內沒被取走就會自己標失敗；這裡多留一分鐘

// launchers 的回應 → 節點 → 那台的啟動設定
export const machinesByNode = body => Object.fromEntries((Array.isArray(body?.machines) ? body.machines : []).filter(m => m && typeof m.node === 'string').map(m => [m.node, m]))

// 這台電腦現在能不能開新夥伴；不能就回中文原因。ctx：{ machines（節點→設定）, loaded（查過了）, signedIn, friends }
export function launchEligibility(node, { machines = {}, loaded = false, signedIn = true, friends = [], authError = '', cloudOnline = [] } = {}) {
  // null＝登入狀態還沒查到（或查詢失敗）：不能說成「要先登入」
  if (signedIn === null) return { ok: false, reason: authError ? t('remote_launch.auth_unknown', { reason: authError }) : t('common.checking_now') }
  if (!signedIn) return { ok: false, reason: REASON.needLogin }
  if (!loaded) return { ok: false, reason: REASON.unknown }
  const m = machines[node]
  // 跟設備頁同一份在線判斷（#1830）；通知對話不算。在線的雲端代理後台的電腦設定列會說不在線（它沒有電腦版回報），以名單為準（#3147）
  const online = cloudOnline.includes(node) || (m ? m.online === true : isDeviceOnline(node, deviceFriends(friends)))
  if (!online) return { ok: false, reason: isCloudAgentDevice(node, friends, cloudOnline) ? CLOUD_OFFLINE : REASON.offline }
  const l = m?.launcher
  if (!l) return { ok: false, reason: isCloudAgentDevice(node, friends, cloudOnline) ? CLOUD_CLOSED : closedReasonOf(m, REASON.closed) }
  if (!remoteModelRows(l).length) return { ok: false, reason: REASON.noModel }
  if (!cwdList(l).length) return { ok: false, reason: REASON.noCwd }
  return { ok: true, reason: '' }
}

export const cwdList = launcher => (Array.isArray(launcher?.cwd_allow) ? launcher.cwd_allow.filter(c => typeof c === 'string' && c) : [])

// 能選的電腦：名單上的各台設備，不含這支手機與「永久移除」的設備；本機以外照名單順序。每列 { key, label, ok, reason }
export function launchDevices(allFriends, { selfNode = '', nodeNames = null, nodeOrder = [], removed = [], ...ctx } = {}) {
  const { friends, labels: label } = launchDeviceEntries(allFriends, { selfNode, nodeNames, removed, skip: f => !f.node || f.node === selfNode, emptyLabel: (f, all) => unnamedLabelOf(f.node, { friends: all }) })
  const order = [...nodeOrder.filter(n => label.has(n)), ...[...label.keys()].filter(n => !nodeOrder.includes(n))]
  return order.map(key => ({ key, label: label.get(key), ...launchEligibility(key, { ...ctx, friends }) }))
}

// 那台電腦的模型與資料夾選項（模型用那台回報的啟動設定，不是手機的）
export const launchChoices = machine => ({ models: remoteModelRows(machine?.launcher), cwds: cwdList(machine?.launcher) })

export const NAME_RE = new RegExp(`^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿-]{0,${PARTNER_NAME_MAX - 1}}$`)
export const NAME_RULE_ERR = `名字只能用英數、連字號、中文，1～${PARTNER_NAME_MAX} 字，不能以連字號開頭`
export const FIRST_MAX = 4000

export const launchInProgress = l => l?.phase === 'progress' && !l.stopped && l.vphase !== 'done' && l.vphase !== 'failed' && l.vphase !== 'cancelled'
export const initialLaunch = () => ({ open: false, phase: 'form', node: '', deviceLabel: '', profile: '', vendor: '', piModel: '', model: '', cwd: '', name: '', first: '', error: '', busy: false, id: '', text: '', friendId: '', since: 0, stopped: false, reached: 4, canCancel: false, cancelling: false })

export const MODEL_PICK_ERR = '請重新選一次型號'
export function launchPickError(f, elig, { run = 'term', piOk = true, why = '', modelOk = true } = {}) {
  if (!f.node) return t('remote_launch.pick_device')
  if (!elig?.ok) return elig?.reason || REASON.unknown
  if (!f.profile) return t('remote_launch.pick_model')
  if (!run) return why || t('remote_launch.no_way')
  if (run === 'pi' && !piOk) return t('remote_launch.pick_pi_model')
  if (!modelOk) return MODEL_PICK_ERR
  return ''
}
export function launchFormError(f, elig, opts = {}) {
  const pick = launchPickError(f, elig, opts)
  if (pick) return pick
  if (!f.cwd) return t('remote_launch.pick_folder')
  if (!NAME_RE.test(f.name.trim())) return NAME_RULE_ERR
  if (f.first.trim().length > FIRST_MAX) return t('remote_launch.first_too_long', { max: FIRST_MAX })
  return ''
}

export const piRemoteNoList = () => t('remote_launch.pi_no_list')
export const piRemoteNoPi = () => t('remote_launch.pi_missing')
export const PI_REMOTE_VERSION_NOTE = '那台的 ASN 版本較舊時，會改用 pi 的預設模型開；開好後會寫出實際用的模型'
export const PI_ONLY_CHANNELS = {
  acp: { status: 'no', get why() { return t('remote_launch.not_supported') } },
  pi: { status: 'ok', get why() { return t('remote_launch.pi_only') } },
  term: { status: 'no', get why() { return t('remote_launch.pi_only') } },
}

export function remotePi(launcher) {
  const installed = remoteModelRows(launcher).some(r => r.profileId === 'pi')
  return { installed, models: installed ? cleanPiModels(launcher?.pi_models) : [] }
}

// 廠牌清單：那台的啟動設定（pi 是通道不是廠牌，不列）＋只能經 pi 的廠牌（那台 pi 列得到它的模型才出現）
export function launchVendors(launcher) {
  const pi = remotePi(launcher)
  const own = vendorRows(remoteModelRows(launcher))
  const piOnly = pi.models.length ? piOnlyVendorRows(pi.models).map(v => ({ ...v, profileId: 'pi', toolId: 'pi', label: v.label, mode: 'window', modeLabel: t('remote_launch.pi_mode'), channels: PI_ONLY_CHANNELS })) : []
  return [...own, ...piOnly]
}

// 經 pi 的狀態：那台沒有 pi、沒回報清單（沒開放遠端管理）、或這家在那台 pi 沒有模型，都寫原因
export function launchPiChoice(row, launcher) {
  const pi = remotePi(launcher)
  if (!pi.installed) return { provider: '', ok: false, why: piRemoteNoPi(), models: [], defaultModel: '' }
  if (!pi.models.length) return { provider: '', ok: false, why: piRemoteNoList(), models: [], defaultModel: '' }
  return piChoiceFor(row?.id, pi.models)
}

/**
 * 開新夥伴第 2 步的廠牌卡（別台電腦，手機與電腦版共用，#2354）：目錄上的每個廠牌都列，那台沒有的標「尚未安裝」（反灰、不能選）；
 * 只能經 pi 的廠牌（DeepSeek、MiniMax）永遠列出：那台沒有 pi＝尚未安裝，有 pi 但沒登入這家（清單裡沒有它的模型）＝尚未登入。
 * Codex 不在別台開放的範圍（後端擋下），遠端一律不列。目錄外的自訂設定照那台回報的列，不加標示。
 * loggedOut：{ 廠牌 id: true }，由帳號回報判斷的「確定沒登入」（沒有新鮮回報就不要傳，不亂標）。
 * 回 [{ ...廠牌列, installed, badge: { text, disabled }, disabled }]。
 */
export function launchVendorCards(launcher, { loggedOut = {} } = {}) {
  const pi = remotePi(launcher)
  const present = launchVendors(launcher)
  const byId = new Map(present.map(v => [v.id, v]))
  const listed = vendorRows(MODEL_CATALOG).filter(m => m.id !== 'codex').map(m => byId.get(m.id) ?? { ...m, installed: false })
  const custom = present.filter(v => !v.viaPiOnly && !MODEL_CATALOG.some(m => m.id === v.id))
  const piOut = {}
  const piOnly = PI_ONLY_VENDORS.map(v => {
    const row = byId.get(v.id)
    if (row) return { ...row, installed: true }
    const s = piVendorState(v.id, pi.models, {}, { known: pi.models.length > 0 })   // 那台沒回報模型清單＝不知道有沒有登入，不標
    piOut[v.id] = s.loggedOut
    return { ...v, viaPiOnly: true, profileId: 'pi', toolId: 'pi', label: v.label, mode: 'window', modeLabel: '', channels: PI_ONLY_CHANNELS, installed: pi.installed && !s.missing }
  })
  return vendorCards([...listed, ...custom, ...piOnly], { loggedOut: { ...loggedOut, ...piOut } })
}

// 送給 Rust 的內容（Rust、後台、那台電腦還會各檢查一次；指令內容一律不帶）。
// 經 pi：profile 一律是 pi，帶這次查到清單裡的提供者與模型；不在清單裡就回 null（不送）
export function buildLaunchRequest(f, { run = '', row = null, launcher = null, model = '' } = {}) {
  const base = { node: f.node, name: f.name.trim(), cwd: f.cwd, first_message: f.first.trim() || null }
  // asn終端（原生 cli）且那台摘要有這一家的 <id>-term：送 <id>-term（那台開進 asn終端）；Claude、Codex 等開窗點的照舊送原本的 profile
  // 型號（#2355 P4）：asn終端與經 pi 都不帶（那台會拒絕；pi 用自己的提供者與模型欄位）；不指定就不送這個鍵（不送 null，舊後台的欄位判斷不被攪亂）
  const termId = run === 'term' ? remoteTermProfile(launcher, row) : ''
  if (termId) return { ...base, profile: termId }
  if (run !== 'pi') {
    // 呼叫端已先用 pickedModel 擋過；這裡自己再擋一次（呼叫端漏了也不會送出）：這一家這個開法在那台不能指定型號（Codex、沒寫 engine 的自訂設定、那台沒有 launch_model）就一律不帶，原因寫進 console
    const want = typeof model === 'string' && model !== ''
    const ok = want && isValidModelId(model) && remoteLaunchModelChoice(launcher, row, run).show
    if (want && !ok) console.info('[ASN] 這個開法不能指定型號（或格式不合），這次不帶型號', { vendor: row?.id ?? '', run })
    return { ...base, profile: f.profile, ...(ok ? { model } : {}) }
  }
  const pc = launchPiChoice(row, launcher)
  const pi = pc.ok ? piLaunchArgs(row?.id, f.piModel || pc.defaultModel, pc.models) : null
  return pi ? { ...base, profile: 'pi', pi_provider: pi.provider, pi_model: pi.model } : null
}

// Rust／後台的錯誤字串（例如「launch HTTP 409 name_taken」）→ 給人看的中文
// bad_model、model_unsupported 兩句跟後台 launch.ts 的 ERROR_TEXT 逐字相同（test/ui/remote-launch-models-2355p4.test.mjs 讀原始碼比對；supabase 的 deno 測試 launch_chain_1752_test.ts 再比一次）
export const CODE_TEXT = {
  get forbidden() { return t('remote_launch.code_forbidden') },
  get not_found() { return t('remote_launch.code_not_found') },
  get no_launcher() { return REASON.closed },
  bad_name: NAME_RULE_ERR,
  get bad_profile() { return t('remote_launch.code_bad_profile') },
  get bad_cwd() { return t('remote_launch.code_bad_cwd') },
  get bad_first_message() { return t('remote_launch.first_too_long', { max: FIRST_MAX }) },
  get bad_pi_model() { return t('remote_launch.code_bad_pi_model') },
  get bad_model() { return t('remote_launch.code_bad_model') },
  get model_unsupported() { return t('remote_launch.code_model_unsupported') },
  get name_taken() { return t('remote_launch.code_name_taken') },
  get rate_limited() { return t('remote_launch.code_rate_limited') },
  bad_request: BAD_REQUEST_TEXT,
  get internal() { return t('remote_launch.code_internal') },
}
function codeErrorText(msg, words, fallback) {
  const m = msgOf(msg)
  if (isSignedOut(msg)) return REASON.needLogin
  if (isOffline(m)) return OFFLINE_TEXT
  const code = /HTTP \d+ (\w+)/.exec(m)?.[1]
  if (code && words[code]) return words[code]
  if (hasCjk(m) && !/HTTP/.test(m)) return m
  return fallback
}
export const launchErrorText = msg => codeErrorText(msg, CODE_TEXT, t('remote_launch.send_failed'))

export const cancelSendingText = () => t('remote_launch.cancelling')
export const launchCancelledText = () => t('remote_launch.cancelled')
export const cancelGoneText = () => t('remote_launch.cancel_gone')
export const cancelRefusedText = () => t('remote_launch.cancel_refused')
export const cancelLostText = () => t('remote_launch.cancel_lost')
const CANCEL_CODE_TEXT = {
  get forbidden() { return t('remote_launch.cancel_forbidden') },
  get not_found() { return t('remote_launch.cancel_not_found') },
  get rate_limited() { return t('remote_launch.cancel_rate_limited') },
  bad_request: BAD_REQUEST_TEXT,
  get internal() { return t('remote_launch.code_internal') },
}
export const launchCancelErrorText = msg => codeErrorText(msg, CANCEL_CODE_TEXT, t('remote_launch.cancel_not_sent'))

export const modelUsedOf = (row, used = '') => {
  for (const v of [row?.model_used, used]) if (typeof v === 'string' && isValidModelId(v.trim())) return v.trim()
  return ''
}
export const FAIL_PREFIX = '沒有啟動成功：'
export function launchProgressView(row, appeared, name = '', model = '', opts = {}) {
  const cs = row?.cancel_status
  if (cs === 'pending' || cs === 'taken') return { phase: 'cancelling', text: cancelSendingText(), cancelState: 'pending' }
  if (cs === 'done' && (row.cancel_outcome === 'closed' || row.cancel_outcome === 'gone')) {
    return { phase: 'cancelled', text: row.cancel_outcome === 'gone' ? cancelGoneText() : launchCancelledText(), cancelState: 'done' }
  }
  const v = launchProgressBase(row, appeared, name, model, opts)
  if (cs !== 'done') return v
  const detail = String(row.cancel_detail ?? '').trim().slice(0, 200)
  if (appeared === true || v.phase === 'failed' || v.phase === 'done') return { ...v, cancelState: 'done' }
  return { ...v, text: detail || cancelRefusedText(), cancelState: 'done' }
}
function launchProgressBase(row, appeared, name = '', model = '', { used = '', picked = '', label = '' } = {}) {
  const m = String(model ?? '').trim()
  const actual = modelUsedOf(row, used)
  const shown = actual ? (String(label ?? '').trim() || actual) : ''
  if (appeared === true) {
    if (actual) return { phase: 'done', text: t('remote_launch.ready_model', { name, model: shown }) }
    if (m) return { phase: 'done', text: t('remote_launch.ready_model', { name, model: m }) }
    // 有選型號、那台卻沒說實際用了哪個：照實講，不寫成已套用
    if (picked) return { phase: 'done', text: t('remote_launch.ready_no_model', { name }) }
    return { phase: 'done', text: t('remote_launch.ready', { name }) }
  }
  switch (row?.status) {
    case 'failed': return { phase: 'failed', text: `${FAIL_PREFIX}${friendlyDetail(row.detail)}` }
    case 'ok': return { phase: 'waiting', text: actual ? t('remote_launch.started_model', { model: shown }) : t('remote_launch.started') }
    case 'unconfirmed': {
      const stuck = stuckFromRow(row)
      if (stuck) return { phase: 'waiting', text: stuckTextOf(stuck, name), stuck: stuck.code || 'unknown' }
      return { phase: 'waiting', text: t('remote_launch.no_report') }
    }
    case 'taken': return { phase: 'opening', text: t('remote_launch.starting') }
    default: return { phase: 'sending', text: t('remote_launch.sending') }
  }
}
const friendlyDetail = d => String(d ?? '').trim().slice(0, 200) || t('remote_launch.no_reason')

// 新視窗在名單上回報的模型（還沒出現或沒回報＝空字串）
// 剛開的新夥伴是使用者打的名字：經 partner-id.mjs 換成名單上那一位（打字入口）
export const appearedModel = (friends, node, name) => resolveTyped(friends, node, name, { live: true })?.model ?? ''

// 新視窗出現在名單上了沒（線上的才算）
export const appearedIn = (friends, node, name) => resolveTyped(friends, node, name, { live: true }) !== null
