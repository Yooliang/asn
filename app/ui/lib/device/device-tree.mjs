import { deviceNameOf, unnamedLabelOf } from './device-known.mjs'
// 設定「設備與帳號」分類：設備 → 廠商 → 帳號 三層（廠商的 accounts 是帳號清單，畫面一個帳號一列）（純邏輯，node 與瀏覽器都能跑）。
// 設備一律用設備名稱，不顯示節點代號與夥伴 ID；沒回報的顯示「未回報」。
// 資料來源都是現有的：名單（有哪些視窗、各用哪家引擎、在線狀態）、啟動器回報（那台裝了哪些 CLI）、
// Claude 帳號遠端回報（acct_remote_list）、本機的 Claude 帳號庫與 Codex 目前登入。沒有新增任何後台回報。
import { launchDeviceRows } from '../partner/partner-launch-ui.mjs'
import { partnerEngine } from '../partner/partner-ops.mjs'
import { deviceFriends, isDeviceHidden, isDeviceOnline, isDeviceRemoved } from './device-order.mjs'
import { MODEL_CATALOG, isTermProfile } from '../launch/model-catalog.mjs'
import { engineKey, engineRank } from '../roster/tabs.mjs'
import { agoText } from '../account/cloud-invite.mjs'
import { accountLine, loginIncomplete, loginFailed, usableAtText } from '../account/claude-accounts.mjs'
import { deviceIdentity } from './device-identity.mjs'
import { isPhoneNode } from './node-platform.mjs'
import { activeVersionFloor, deviceAsn, isCloudAgentDevice } from './presence.mjs'
import { ROSTER_TEXT, nodeLabelOf, rosterAccountsOn, rosterLookup, rosterQuota, selfClaudeQuota } from '../account/account-roster.mjs'
import { modelVendorKey } from '../roster/vendor-icons.mjs'
import { CORE_VENDORS, STATE, STATE_TEXT, deviceKindLabel, REPORT_TEXT, deviceReportStatus, deviceStateLine, engineEvidence, installAction, isCloudNode, loginAction, localReloginAction, authorizeAction, rememberCloud, reportFreshness, reportNote, vendorState } from './device-state.mjs'

export const NOT_REPORTED = '未回報'
// 引擎名稱 → 廠商鍵（gpt 與 codex 是同一家）；asn 視窗與其他不算廠商
const VENDOR_OF = { gpt: 'codex' }
const SKIP = new Set(['asn', 'other', ''])
export const VENDOR_LABEL = { claude: 'Claude', codex: 'OpenAI（Codex）', gemini: 'Gemini', grok: 'Grok', pi: 'Pi', acp: 'ACP 工作者', deepseek: 'DeepSeek', minimax: 'MiniMax', aegis: 'Aegis' }
const vendorLabel = k => VENDOR_LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1)
// pi 只是執行殼：它背後實際用的模型廠商（名單 model 欄「提供者/模型」對得到的）。modelVendorKey 回的鍵 → 給人看的名字
const PI_VIA_LABEL = { claude: 'Claude', gpt: 'OpenAI', gemini: 'Gemini', grok: 'Grok', deepseek: 'DeepSeek', minimax: 'MiniMax' }
export function piBackends(friends) {
  const keys = []
  for (const f of friends ?? []) {
    if (String(f?.engine ?? '').trim().toLowerCase() !== 'pi') continue
    const k = modelVendorKey(f?.model)
    if (k && PI_VIA_LABEL[k] && !keys.includes(k)) keys.push(k)
  }
  return keys
}
const vendorKey = e => { const k = String(e ?? '').trim().toLowerCase(); return VENDOR_OF[k] ?? k }
// 一台的啟動器 profiles：電腦版放 { profiles }，手機版放整筆電腦設定 { launcher: { profiles } }；沒開放（沒有）回 null
export const profilesOf = l => (Array.isArray(l?.profiles) ? l.profiles : Array.isArray(l?.launcher?.profiles) ? l.launcher.profiles : null)
// 算「這台有哪些 AI／裝了哪些」用的 profiles：去掉 asn終端（mode: 'term'，gemini-term／grok-term）。那兩個是遠端開進 asn終端用的虛擬項目，
// 用的是 Gemini／Grok 本身的登入，不是另外的 CLI，不能在登入狀態列成「Gemini-term 已安裝未登入」
export const vendorProfilesOf = l => (profilesOf(l) ?? []).filter(p => !isTermProfile(p))

// 一個廠商底下的帳號 → 顯示用的字
function accountView(rows, { loggedOut = false } = {}) {
  const cur = rows.find(a => a.current)
  const others = rows.filter(a => a !== cur)
  if (!rows.length) return { text: loggedOut ? '目前沒有登入' : NOT_REPORTED, reported: loggedOut, extra: '' }
  if (!cur) return { text: '尚未選用帳號', reported: true, extra: `${rows.length} 個帳號：${rows.map(accountLine).join('、')}` }
  return { text: accountLine(cur), reported: true, extra: others.length ? `另有 ${others.length} 個帳號：${others.map(accountLine).join('、')}` : '' }
}

/**
 * friends：名單（node、device、engine、kind、status）；nodeOrder：節點順序；selfNode：本機節點
 * asn：節點 → 在線的 ASN 視窗列；launchers：節點 → 啟動器回報。電腦版放啟動器本身 { profiles }，手機版放整筆電腦設定 { launcher: { profiles } }（兩種都認）；
 *   本機那筆可多帶 detected: false＝本機偵測還沒跑完（這時不能說「未安裝」）
 * cloudNodes：本機記住的「上次判成雲端」節點（cloud-memory.mjs）；每一台多帶 cloudStore＝下次要不要記住
 * 每一台多帶 cloud：true／false／null（雲端夥伴，見 device-state.mjs 的 isCloudNode；null＝資料還不夠）
 * machines：節點 → { platform }（後台回報的平台，#652）。電腦版是 remoteMachines、手機版是 machinesByNode
 * reports：節點 → { error, asnOnline, reportedAt, accounts:[{vendor,email,plan,current}] }（acct_remote_list 的結果）
 * self：{ claude:[{email,plan,current}], codex:{ loggedIn, text } }（本機的帳號庫與 Codex 登入）
 * roster：後台的帳號列表（account-roster.mjs，#374）。別台設備的帳號額度只看列表（用廠牌＋帳號對）；列表沒有這個帳號、或後台讀不到（null）就寫「額度讀不到」（#1883，不再看各台自己回報的舊四欄）。
 *   本機這台目前登入的帳號額度看 claudeState（claude_quota_state，本機剛查到的／查不到的原因），其他帳號看列表。
 */
export function buildDeviceTree({ friends: allFriends = [], nodeOrder = [], deviceOrder = [], shown = [], removed = [], selfNode = '', asn = {}, launchers = {}, machines = {}, reports = {}, self = {}, roster = null, claudeState = null, selfIsPhone = false, now = Date.now(), cloudNodes = [], nodeNames = null, nodeFacts = null, version = '', cloudOnline = [] } = {}) {
  const friends = deviceFriends(allFriends)   // 通知對話不是設備（#1830）
  const rows = launchDeviceRows(friends, { selfNode, nodeNames, nodeOrder, deviceOrder, withMembers: true, cloudOnline })   // 名單成員（手機等沒有夥伴視窗的設備）也要有一列（#1860）
  const look = rosterLookup(roster)
  const nodeLabel = nodeLabelOf(friends, { nodeNames })
  // 別台設備一個帳號的額度：只看列表（Claude 沒有就寫「額度讀不到」；其他廠牌沒有就不帶）
  const remoteQuota = (k, a) => {
    const e = look(k, a.email)
    if (e) return { quota: rosterQuota(e, { nodeLabel, now }) }
    return k === 'claude' ? { quota: rosterQuota(null, { now }) } : {}
  }
  return rows.map(d => {
    const node = d.key
    const isSelf = node === selfNode
    const mine = friends.filter(f => f.node === node)
    const named = deviceNameOf(node, { nodeNames, friends: mine })
    // 手機：後台回報的平台優先（launchers[node].platform，#652），沒有再看名單的種類
    const platform = String(machines[node]?.platform ?? launchers[node]?.platform ?? '').toLowerCase()
    // 手機版（selfIsPhone）的本機一定是手機：不等後台回報的平台（還沒讀到、或舊版沒回報時，不能先顯示成電腦）
    const phone = (isSelf && selfIsPhone) || isPhoneNode(node, { platform, friends: mine })
    const label = named || unnamedLabelOf(node, { friends: mine, platform, phone })   // 本機沒名字也寫辨認線索；「這台」「這支手機」只當旁邊的小標籤（#1803）
    const isOn = isDeviceOnline(node, friends, { selfNode, asn, cloudOnline })
    const rep = reports[node] ?? null
    const asnOnline = Array.isArray(asn[node]) && asn[node].length > 0
    // 雲端夥伴（#930、#2867）：只標「大廠自己的雲端代理」，自己的機器（含無視窗的主機、虛擬機、Aegis）一律是電腦；只標記，不改這裡的分組與顯示
    // 是不是雲端代理：節點是邀請建的雲端代理（名單成員的種類＝cloud（machine＝「雲端代理」備援），roster.mjs 轉成夥伴的 cloudNode）最準，這是節點的事實：
    // 只要這台有一位夥伴帶 cloudNode，整台都當雲端代理（存檔還原的離線列沒有這個鍵，不能讓它把這台拉成「混著別的引擎」）。
    // 沒帶 machine 的舊資料退回夥伴選單的判斷（partnerEngine：引擎 cloud／cloud-agent，或節點種類 grok 的名單列，文件範例的寫法）。其餘照 engineKey
    // 在線的雲端代理（cloudOnline，#3147）同樣是這個事實：沒有夥伴列也要認得出來，否則「在線」會讓它寫著「電腦」並一直等帳號回報
    const engines = isCloudAgentDevice(node, mine, cloudOnline) ? ['cloud'] : mine.map(f => (partnerEngine(f) === 'cloud' ? 'cloud' : engineKey(f)))
    const judged = isCloudNode({ phone, self: isSelf, asnOnline, rep: reports[node], engines })
    // 判不出來（null）就沿用本機記住的「上次判成雲端」，但名單上已經有別的引擎就不沿用（舊規則記下的自己的機器）；cloudStore＝下次要不要繼續記住（呼叫端存回本機）
    const { cloud, store: cloudStore } = rememberCloud((cloudNodes ?? []).includes(node), judged, engineEvidence(engines))

    // 這台有哪些廠商：視窗用的引擎、啟動器回報的 CLI、帳號回報裡的廠商、本機登入的帳號
    const keys = new Set()
    for (const f of mine) { const k = vendorKey(engineKey(f)); if (!SKIP.has(k)) keys.add(k) }
    for (const p of vendorProfilesOf(launchers[node])) {
      const cat = MODEL_CATALOG.find(m => m.profileId === p?.id)
      const k = vendorKey(cat?.id ?? p?.id)
      if (!SKIP.has(k)) keys.add(k)
    }
    // 這台裝了哪些 AI：視窗在用的引擎、啟動器回報的 CLI；啟動器沒開放（沒有 profiles）就是「不知道」，不能當成沒裝
    const installedKeys = new Set()
    for (const f of mine) { const k = vendorKey(engineKey(f)); if (!SKIP.has(k)) installedKeys.add(k) }
    for (const p of vendorProfilesOf(launchers[node])) {
      const cat = MODEL_CATALOG.find(m => m.profileId === p?.id)
      const k = vendorKey(cat?.id ?? p?.id)
      if (!SKIP.has(k)) installedKeys.add(k)
    }
    // 沒有啟動器回報、或本機偵測還沒跑完（detected: false）＝不知道，不能說「沒裝」
    const installedKnown = profilesOf(launchers[node]) !== null && launchers[node]?.detected !== false
    const installedOf = k => (installedKeys.has(k) ? true : (installedKnown ? false : null))
    const accts = {}
    if (isSelf) {
      accts.claude = (self.claude ?? []).map(a => ({ email: a.email, plan: a.plan, current: a.current === true, incomplete: loginIncomplete(a), ...(loginFailed(a) ? { loginFailed: true } : {}), quota: selfClaudeQuota(claudeState, a.email, { current: a.current === true, roster, nodeLabel, now }) }))
      if (accts.claude.length) keys.add('claude')
      accts.grok = (self.grok ?? []).map(a => ({ email: a.email, plan: '', current: a.current === true }))
      if (accts.grok.length) keys.add('grok')
      if (self.codex?.loggedIn) { keys.add('codex'); accts.codex = [{ email: self.codex.text, plan: '', current: true }] }
    } else if (rep && !rep.error) {
      for (const a of rep.accounts ?? []) {
        const k = vendorKey(a?.vendor)
        if (SKIP.has(k) || !a?.email) continue
        keys.add(k)
        ;(accts[k] ??= []).push({ email: a.email, plan: a.plan, current: a.current === true, incomplete: k === 'claude' && loginIncomplete(a), ...(k === 'claude' && loginFailed(a) ? { loginFailed: true } : {}), ...(k === 'claude' && usableAtText(a) ? { usableAt: usableAtText(a) } : {}), ...remoteQuota(k, a) })
      }
    }
    // Gemini（#374 之三）：不在各台的帳號回報裡，帳號與額度只在列表；認「哪台讀的」。這台有 Gemini 帳號才算有這個廠商
    if (!accts.gemini?.length) {
      const g = rosterAccountsOn(roster, 'gemini', node, { nodeLabel, now })
      if (g.length) { accts.gemini = g; keys.add('gemini') }
    }
    const ago = !isSelf && rep && !rep.error ? agoText(rep.reportedAt, now) : ''
    const vendors = [...keys].sort((a, b) => engineRank(a) - engineRank(b) || a.localeCompare(b)).map(k => {
      const list = accts[k] ?? []
      const v = accountView(list, { loggedOut: isSelf && (k === 'claude' || k === 'codex') })
      // Claude 與 Grok 的帳號能切換，而且對方電腦的 ASN 要在線、至少有兩個帳號
      const canPick = (k === 'claude' || k === 'grok') && !isSelf && list.length >= 2
      const switchable = canPick && rep?.asnOnline === true
      // pi：列出它背後用的廠商（Claude、DeepSeek…）；只有一家時圖示也換成那一家，對不到就維持 Pi 的圖與名字
      const via = k === 'pi' ? piBackends(mine) : []
      // 有 Gemini 但列表裡沒有它的帳號：還沒讀到額度，提示開 Gemini 視窗
      const note = k === 'gemini' && !list.length ? { note: ROSTER_TEXT.geminiOff } : {}
      // 這一家在這台的狀態（已登入／登入失效／已安裝還沒登入／沒登入／未安裝／還沒收到回報）：給「設備」頁用，帳號頁不看
      const st = vendorState({ isSelf, rep, accounts: list, installed: installedOf(k), now })
      const action = installAction({ vendor: k, isSelf, phone, online: isOn, asnOnline: rep?.asnOnline, state: st.state })
      // 從手機替這台登入（只登入、不安裝）：別台電腦上已裝未登入的 Codex
      const login = loginAction({ vendor: k, isSelf, phone, online: isOn, asnOnline: rep?.asnOnline, state: st.state })
      // 從手機要別台重新登入 Claude（#1512 C）：那台回報登入失效時才有入口
      const relogin = authorizeAction({ vendor: k, isSelf, phone, online: isOn, asnOnline: rep?.asnOnline, state: st.state, caps: machines[node]?.caps ?? null }) ?? localReloginAction({ vendor: k, isSelf, phone, state: st.state })
      return { key: k, label: vendorLabel(k), state: st.state, stateText: st.text, ...(st.reason ? { stateReason: st.reason } : {}), ...(action ? { action } : {}), ...(login ? { login } : {}), ...(relogin ? { relogin } : {}), ...note, ...(via.length ? { via: via.map(x => PI_VIA_LABEL[x]).join('、'), iconKey: via.length === 1 ? via[0] : 'pi' } : {}), account: v.text, reported: v.reported, extra: v.extra, accounts: list, switchable, switchHint: canPick && !switchable ? '對方電腦的 ASN 沒有在線，無法切換' : '' }
    })
    // 主要幾家 AI 這台沒用到的：本機偵測得到就說未安裝；別台看啟動器有沒有回報，沒回報就老實說不確定
    const have = new Set(vendors.map(v => v.key))
    const missing = (phone ? [] : CORE_VENDORS).filter(k => !have.has(k)).map(k => {
      const inst = installedOf(k)
      const fresh = isSelf || reportFreshness(rep, now) === 'fresh'
      const state = !fresh ? STATE.NO_REPORT : inst === false ? STATE.NOT_INSTALLED : STATE.UNKNOWN_INSTALL
      const action = installAction({ vendor: k, isSelf, phone, online: isOn, asnOnline: rep?.asnOnline, state })
      return { key: k, label: vendorLabel(k), state, stateText: STATE_TEXT[state], ...(action ? { action } : {}) }
    })
    const reportStatus = deviceReportStatus({ rep, online: isOn, self: isSelf, phone, cloud, now })   // 別台帳號回報在畫面上的四種狀態之一（#2158）
    return {
      key: node, label, named: Boolean(named), identity: deviceIdentity({ node, label, named: Boolean(named), platform, phone, online: isOn, createdMs: nodeFacts?.[node]?.createdMs ?? 0, seenMs: nodeFacts?.[node]?.seenMs ?? 0, version: isSelf ? version : '', now }), self: isSelf, platform, phone, cloud, missing, cloudStore, stateLine: deviceStateLine({ vendors, missing, phone, online: isOn, self: isSelf, cloud }), reportStatus, reportTag: reportStatus === 'failed' ? REPORT_TEXT.failedTag : '', reportNote: reportNote(reportStatus), hidden: mine.length > 0 && isDeviceHidden(node, friends, { selfNode, shown, cloudOnline }), removed: isDeviceRemoved(node, removed, { selfNode }), kind: phone ? '手機' : '電腦', kindLabel: deviceKindLabel({ kind: phone ? '手機' : '電腦', cloud }), online: isOn, onlineText: isOn ? '在線' : '離線中',
      reportedText: ago ? `帳號最後回報：${ago}` : (!isSelf && rep?.error ? '帳號回報讀取失敗' : ''),
      asnOnline: isSelf || rep?.asnOnline === true, asnVersion: deviceAsn(asn[node])?.version || (isSelf ? version : ''), seenMs: isSelf ? now : (nodeFacts?.[node]?.seenMs ?? 0), caps: machines[node]?.caps ?? null, vendors, empty: vendors.length ? '' : '這台設備還沒有回報任何廠商',
    }
  })
}

// 設備分類在分類列表上的一行摘要
export function deviceSummary(devices, now = Date.now()) {
  const list = Array.isArray(devices) ? devices : []
  if (!list.length) return '還沒有設備'
  const on = list.filter(d => d.online).length
  const floor = activeVersionFloor(list, now)
  const base = `${list.length} 台設備，${on} 台在線`
  if (!floor.version) return base
  return `${base}，活躍最低版本 ${floor.version}${floor.unknown ? `（另有 ${floor.unknown} 台版本不明）` : ''}`
}
