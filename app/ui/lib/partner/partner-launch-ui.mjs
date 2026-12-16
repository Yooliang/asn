// 開新夥伴：設備選單、能否在此設備開啟、顯示方式（前台／背景）。
import { MODEL_CATALOG, isTermProfile } from '../launch/model-catalog.mjs'
import { isAsnWindow, isDeviceLiveStatus } from '../roster/roster.mjs'
import { applyDeviceOrder, isDeviceOnline, isDeviceRemoved, launchDeviceEntries, normalizeKeys } from '../device/device-order.mjs'
import { deviceNameOf } from '../device/device-known.mjs'
import { isCloudAgentDevice } from '../device/presence.mjs'

export const DISPLAY_MODES = [
  { key: 'foreground', label: '前台顯示' },
  { key: 'background', label: '背景運行' },
]

// 0.2 H2：沒開放時依那台回報的內容說明。Linux 的機器橋沒有設定畫面，要改設定檔；那台自己寫了不開放的原因就照它寫的（純文字，畫面只用文字插值顯示）
export const LINUX_CLOSED = '這台是 Linux 設備，沒有設定畫面。要開放的話，請在那台的 ~/.asn/launcher.json 寫好 profiles 和 cwd_allow（工作資料夾白名單），或設環境變數 ASN_LAUNCH_AUTO=1 讓它自動偵測，再重啟 ASN 機器橋。沒有桌面時會用 tmux 開（需要 tmux 3.2 以上）'
export const closedByDevice = reason => `這台設備不開放開新夥伴：${reason}`
export const CLOUD_CLOSED = '雲端代理不能從這裡開夥伴'
export const CLOUD_OFFLINE = '雲端代理目前離線'
/** 沒開放的原因：那台寫的原因 → Linux 的設定方法 → 呼叫端給的一般說法（舊的機器橋沒回報平台就是這個） */
export function closedReasonOf(machine, fallback) {
  const r = typeof machine?.launch_closed_reason === 'string' ? machine.launch_closed_reason.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 120) : ''
  if (r) return closedByDevice(r)
  if (machine?.platform === 'linux') return LINUX_CLOSED
  return fallback
}
export const OFFLINE_REASON = '這台設備目前離線，開機並打開 ASN 後才能在上面開夥伴'
// friends／asn：跟設定「設備」頁籤同一份在線判斷（isDeviceOnline）；沒傳 friends 的舊呼叫端不做在線檢查
export function launchDisableReason(nodeKey, { selfNode, partnerModels, remoteLaunchers, remoteMachines = {}, friends, asn = {}, cloudOnline = [], hosts = true }) {
  if (nodeKey === selfNode) {
    if (hosts !== true) return '手機不能開夥伴'
    if (!partnerModels.some(m => m.installed)) return '這台電腦尚未偵測到可開視窗的 AI 指令'
    return ''
  }
  // 那台最後一次回報的啟動設定關機後還留著，不能當作設備在線
  if (Array.isArray(friends) && !isDeviceOnline(nodeKey, friends, { selfNode, asn, cloudOnline })) return isCloudAgentDevice(nodeKey, friends, cloudOnline) ? CLOUD_OFFLINE : OFFLINE_REASON
  const remote = remoteLaunchers[nodeKey]
  if (!remote) return isCloudAgentDevice(nodeKey, friends, cloudOnline) ? CLOUD_CLOSED : closedReasonOf(remoteMachines[nodeKey], '這台設備尚未回報啟動設定')
  if (!remote.profiles?.length) return '這台設備尚未回報啟動設定'
  return ''
}

/**
 * 別台設備在開新夥伴對話框裡的模型列：用那台回報的 profile（id、標籤），不是本機偵測到的 CLI。
 * 那台是 ASN 內建收發室橋或舊版收發室橋都一樣；回報裡沒有指令，只有 id 與標籤。
 */
// asn終端的虛擬項目（mode: term，例如 gemini-term／grok-term）不另外列成模型：它們是同一家（Gemini、Grok）的「運行：asn終端（原生 cli）」，
// 選那一家、運行選 asn終端時才用到（remoteTermProfile）。列出來會跟 Gemini、Grok 重複，選了 acp 那行還會寫「這個設定不支援」（#931 PR-2）
export function remoteModelRows(launcher) {
  const list = Array.isArray(launcher?.profiles) ? launcher.profiles : []
  return list.filter(p => p && typeof p.id === 'string' && p.id && !isTermProfile(p)).map(p => {
    const cat = MODEL_CATALOG.find(m => m.profileId === p.id)
    // 目錄上沒有的項目（自訂設定）：看那台回報的 mode（舊版回報沒有這欄＝視窗）
    const bg = !cat && p.mode === 'background'
    return {
      id: cat?.id ?? p.id, toolId: cat?.toolId ?? p.id, profileId: p.id, channels: cat?.channels, channelOnly: cat?.channelOnly,
      label: (typeof p.label === 'string' && p.label.trim()) || cat?.label || p.id,
      mode: cat?.mode ?? (bg ? 'background' : 'window'), modeLabel: cat?.modeLabel ?? (bg ? '用 acp通道，沒有畫面' : '開在 ASN 終端'),
      installed: true, installHint: '', version: '',
    }
  })
}

/** 那台摘要裡這一家的 asn終端 profile id（<目錄 id>-term 且 mode: term）；沒有回空字串（舊版、沒開終端服務、沒裝那家 CLI） */
export function remoteTermProfile(launcher, row) {
  const id = row?.id ? `${row.id}-term` : ''
  const list = Array.isArray(launcher?.profiles) ? launcher.profiles : []
  return id && list.some(p => p?.id === id && isTermProfile(p)) ? id : ''
}

export function canLaunchOnNode(nodeKey, ctx) {
  return !launchDisableReason(nodeKey, ctx)
}

/** 設備列：本機優先，其餘照名單順序 */
// removed＝使用者「永久移除」的設備（設定 → 設備與帳號）：跟設備頁籤一樣不列出來（本機不會被移除）
// withMembers＝名單成員（nodeOrder）裡沒有夥伴視窗的設備也各給一列（設備頁用；手機沒有夥伴視窗，不給列就會從清單消失，#1860）。開新夥伴的設備選單不帶，維持只列有夥伴視窗的
export function launchDeviceRows(allFriends, { selfNode, nodeNames = null, nodeOrder = [], deviceOrder = [], removed = [], withMembers = false, cloudOnline = [], hosts = true }) {
  const { friends, labels } = launchDeviceEntries(allFriends, { selfNode, nodeNames, removed, emptyLabel: f => f.device || f.node })
  const byNode = new Map([...labels].map(([key, label]) => [key, { key, label }]))
  if (withMembers) for (const n of normalizeKeys(nodeOrder)) if (!byNode.has(n) && !isDeviceRemoved(n, removed, { selfNode })) byNode.set(n, { key: n, label: deviceNameOf(n, { nodeNames }) || n })
  if (!byNode.has(selfNode)) byNode.set(selfNode, { key: selfNode, label: deviceNameOf(selfNode, { nodeNames }) || selfNode })
  const order = [selfNode, ...nodeOrder.filter(n => n !== selfNode)]
  const seen = new Set()
  const out = []
  for (const k of order) {
    if (seen.has(k) || !byNode.has(k)) continue
    seen.add(k)
    out.push(byNode.get(k))
  }
  for (const [k, row] of byNode) if (!seen.has(k)) out.push(row)
  // 排序：本機第一；其餘「有人在線」的設備在前、整台都離線的排後面（各組內維持原順序）。左邊頁籤、設定的設備頁籤、手機的設備順序共用這一份
  const online = new Set([...cloudOnline, ...friends.filter(f => isDeviceLiveStatus(f.status) && !isAsnWindow(f)).map(f => f.node)])
  const rank = r => (r.key === selfNode ? 0 : online.has(r.key) ? 1 : 2)
  const auto = out.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map(x => x.r)
  const ordered = applyDeviceOrder(auto, { selfNode, deviceOrder })   // 手動順序（設定檔 deviceOrder）蓋過自動規則
  return hosts === true ? ordered : ordered.filter(r => r.key !== selfNode)
}

export function profileModeFor(profileId) {
  return MODEL_CATALOG.find(m => m.profileId === profileId)?.mode ?? 'window'
}

/** 互動式、無法無人值守的模型（pi）：只能前台，不給背景選項 */
export function foregroundOnlyProfile(profileId) {
  return MODEL_CATALOG.find(m => m.profileId === profileId)?.foregroundOnly === true
}

export function showDisplayModeChoice(profileId) {
  return profileModeFor(profileId) === 'window' && !foregroundOnlyProfile(profileId)
}

export const DISPLAY_MODE_SERVICE_NOTE = '夥伴開在終端服務裡，前台／背景沒有差別。要看畫面，從名單打開它的終端。'

export function displayChoiceDisabled(termServerActive) {
  return termServerActive === true
}

export function submitDisplayMode({ showChoice, choiceDisabled, chosen }) {
  return showChoice && !choiceDisabled && chosen === 'background' ? 'background' : 'foreground'
}

export function launchInTermService({ local, run, termServerActive }) {
  return local === true && (run === 'term' || run === 'pi') && termServerActive === true
}

export function engineForProfile(profileId) {
  const row = MODEL_CATALOG.find(m => m.profileId === profileId)
  if (!row) return 'claude'
  if (row.profileId === 'codex') return 'codex'
  if (row.profileId === 'gemini') return 'gemini'
  if (row.profileId === 'grok') return 'grok'
  if (row.profileId === 'pi') return 'pi'
  return 'claude'
}

/**
 * 這台電腦某個 profile 的 engine（開新夥伴選型號用，要跟後端 launch_model_plan 同一個判斷）：
 * 這台有回報啟動設定（launcher 摘要）就用回報裡的 engine（沒有這欄＝沒寫，回空字串）；沒回報（沒開放遠端管理）就用內建設定（launch/profiles.rs）的 engine；
 * 目錄外的自訂 profile 又沒回報＝不知道，當成沒寫。注意：不能用 engineForProfile，它對不認得的一律當 Claude。
 */
export const BUILTIN_PROFILE_ENGINE = { claude: 'claude', codex: 'codex', gemini: 'acp', grok: 'acp', pi: 'pi' }
export function localProfileEngine(profileId, selfLauncher) {
  const list = Array.isArray(selfLauncher?.profiles) ? selfLauncher.profiles : null
  if (list) {
    const p = list.find(x => x?.id === profileId)
    if (p) return typeof p.engine === 'string' ? p.engine : ''
  }
  return Object.hasOwn(BUILTIN_PROFILE_ENGINE, profileId) ? BUILTIN_PROFILE_ENGINE[profileId] : ''
}

export function consoleToggleLabel(visible) {
  return visible ? '切到背景' : '叫回前台'
}

/** 查詢／切換主控台的請求：認人用名單帶的夥伴代號（partner_id），名字只拿來顯示；
 *  另帶引擎、條目種類（名單的 kind，例如 process＝本機掃到的程式）、選填 pid；不從顯示名字串硬解析 */
export function consoleReq(friend, engine) {
  const req = { engine, name: friend?.agent || friend?.nick || '' }
  if (friend?.partnerId) req.partner_id = friend.partnerId
  if (friend?.entryKind) req.kind = String(friend.entryKind)
  const pid = Number(friend?.pid)
  if (Number.isInteger(pid) && pid > 0) req.pid = pid
  return req
}

/** 名單右鍵選單查主控台狀態最多等多久；超過就當查不到，不擋選單 */
export const CONSOLE_QUERY_TIMEOUT_MS = 1500

/** 右鍵選單的「背景／前台切換」項目：文字固定、不隨狀態改字；能切換才可按，檢查中或切不了就反灰 */
export const BUDDY_CONSOLE_LABEL = '背景／前台切換'
export function buddyConsoleItem(state, reason = '') {
  const disabled = state !== 'toggle'
  const tip = state === 'checking' ? '檢查中…' : disabled ? (reason || '找不到這個夥伴的主控台視窗') : ''
  return { label: BUDDY_CONSOLE_LABEL, disabled, tip }
}

/** 等 promise 最多 ms 毫秒；逾時或失敗一律回 null（右鍵選單不能被慢的查詢卡住） */
export function withTimeout(promise, ms) {
  return new Promise(resolve => {
    const t = setTimeout(() => resolve(null), ms)
    Promise.resolve(promise).then(v => { clearTimeout(t); resolve(v) }, () => { clearTimeout(t); resolve(null) })
  })
}
