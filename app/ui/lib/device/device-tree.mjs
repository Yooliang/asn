import { deviceNameOf, displayDeviceName, isWebNode, unnamedLabelOf } from './device-known.mjs'
import { launchDeviceRows } from '../partner/partner-launch-ui.mjs'
import { partnerEngine } from '../partner/partner-ops.mjs'
import { onTaskAwayText } from '../partner/partner-status.mjs'
import { DEVICE_DETAIL_TEXT, deviceFriends, isDeviceHidden, isDeviceOnline, isDeviceRemoved } from './device-order.mjs'
import { MODEL_CATALOG, isTermProfile } from '../launch/model-catalog.mjs'
import { ownProgramOf } from '../launch/remote-launch-models.mjs'
import { engineKey, engineRank } from '../roster/tabs.mjs'
import { MUSE_CODE_ENGINE, SERVICE_ENGINE } from '../partner/partner-vendor.mjs'
import { agoText } from '../account/cloud-invite.mjs'
import { accountLine, loginIncomplete, loginFailed, usableAtText } from '../account/claude-accounts.mjs'
import { deviceIdentity } from './device-identity.mjs'
import { isPhoneNode } from './node-platform.mjs'
import { deviceAsn, isCloudAgentDevice } from './presence.mjs'
import { ROSTER_TEXT, nodeLabelOf, rosterAccountsOn, rosterLookup, rosterOk, rosterQuota, rosterUseOn, selfClaudeQuota } from '../account/account-roster.mjs'
import { canSwitchVendor } from '../account/switch-vendors.mjs'
import { modelVendorKey } from '../roster/vendor-icons.mjs'
import { CORE_VENDORS, STATE, STATE_TEXT, deviceKindLabel, REPORT_TEXT, UNSORTED_TEXT, deviceReportStatus, deviceStateLine, engineEvidence, installAction, isCloudNode, loginAction, localReloginAction, authorizeAction, rememberCloud, reportFreshness, reportNote, vendorState } from './device-state.mjs'

export const NOT_REPORTED = '未回報'
const VENDOR_OF = { gpt: 'codex', [MUSE_CODE_ENGINE]: 'muse' }
const SKIP = new Set(['asn', 'other', '', SERVICE_ENGINE])
export const VENDOR_LABEL = { claude: 'Claude', codex: 'OpenAI（Codex）', gemini: 'Gemini', grok: 'Grok', pi: 'Pi', acp: '背景夥伴', deepseek: 'DeepSeek', minimax: 'MiniMax', aegis: 'Aegis' }
const vendorLabel = k => VENDOR_LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1)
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
export const profilesOf = l => (Array.isArray(l?.profiles) ? l.profiles : Array.isArray(l?.launcher?.profiles) ? l.launcher.profiles : null)
export const vendorProfilesOf = l => (profilesOf(l) ?? []).filter(p => !isTermProfile(p))

function accountView(rows, { loggedOut = false, noLogin = false } = {}) {
  const cur = rows.find(a => a.current)
  const others = rows.filter(a => a !== cur)
  if (!rows.length && noLogin) return { text: STATE_TEXT[STATE.NOT_NEEDED], reported: true, extra: '' }
  if (!rows.length) return { text: loggedOut ? '目前沒有登入' : NOT_REPORTED, reported: loggedOut, extra: '' }
  if (!cur) return { text: '尚未選用帳號', reported: true, extra: `${rows.length} 個帳號：${rows.map(accountLine).join('、')}` }
  return { text: accountLine(cur), reported: true, extra: others.length ? `另有 ${others.length} 個帳號：${others.map(accountLine).join('、')}` : '' }
}

function codexAccounts(text, saved) {
  const cur = saved.find(a => a.current === true)
  const now = cur ? { email: cur.email, plan: cur.plan, current: true } : { email: text, plan: '', current: true }
  return [now, ...saved.filter(a => a !== cur).map(a => ({ email: a.email, plan: a.plan, current: false }))]
}

export function buildDeviceTree({ friends: allFriends = [], nodeOrder = [], deviceOrder = [], shown = [], removed = [], selfNode = '', asn = {}, launchers = {}, machines = {}, reports = {}, self = {}, codexSaved = [], minimaxSaved = [], roster = null, claudeState = null, selfIsPhone = false, selfIsWeb = false, now = Date.now(), cloudNodes = [], nodeNames = null, realNames = null, nodeFacts = null, nodeKinds = null, version = '', cloudOnline = [], asnLast = {}, cloudState = {} } = {}) {
  const friends = deviceFriends(allFriends)
  const rows = launchDeviceRows(friends, { selfNode, nodeNames, nodeOrder, deviceOrder, withMembers: true, cloudOnline }).filter(d => !isWebNode(d.key, nodeKinds) && !(selfIsWeb && d.key === selfNode))
  const look = rosterLookup(roster)
  const sorted = rosterOk(roster) ? new Set(roster.accounts.flatMap(e => (Array.isArray(e?.nodes) ? e.nodes : []).map(n => n?.node))) : null
  const nodeLabel = nodeLabelOf(friends, { nodeNames })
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
    const cloudAgent = isCloudAgentDevice(node, mine, cloudOnline)
    const onTaskText = isOn ? '' : mine.map(onTaskAwayText).find(Boolean) ?? ''
    const engines = cloudAgent ? ['cloud'] : mine.map(f => (partnerEngine(f) === 'cloud' ? 'cloud' : engineKey(f)))
    const judged = isCloudNode({ phone, self: isSelf, asnOnline, rep: reports[node], engines, cloudAgent })
    const { cloud, store: cloudStore } = rememberCloud((cloudNodes ?? []).includes(node), judged, engineEvidence(engines))

    const keys = new Set()
    for (const f of mine) { const k = vendorKey(engineKey(f)); if (!SKIP.has(k)) keys.add(k) }
    for (const p of vendorProfilesOf(launchers[node])) {
      const cat = MODEL_CATALOG.find(m => m.profileId === p?.id)
      const k = vendorKey(cat?.id ?? p?.id)
      if (!SKIP.has(k)) keys.add(k)
    }
    const codexNoLogin = isSelf ? self.codex?.noLogin === true : Number(machines[node]?.caps?.codex_no_login) >= 1
    const installedKeys = new Set()
    if (codexNoLogin && !isSelf) { keys.add('codex'); installedKeys.add('codex') }
    for (const f of mine) { const k = vendorKey(engineKey(f)); if (!SKIP.has(k)) installedKeys.add(k) }
    for (const p of vendorProfilesOf(launchers[node])) {
      const cat = MODEL_CATALOG.find(m => m.profileId === p?.id)
      const k = vendorKey(cat?.id ?? p?.id)
      if (!SKIP.has(k)) installedKeys.add(k)
    }
    const installedKnown = profilesOf(launchers[node]) !== null && launchers[node]?.detected !== false
    const installedOf = k => (installedKeys.has(k) ? true : (installedKnown ? false : null))
    const accts = {}
    if (isSelf) {
      accts.claude = (self.claude ?? []).map(a => ({ email: a.email, plan: a.plan, current: a.current === true, incomplete: loginIncomplete(a), ...(loginFailed(a) ? { loginFailed: true } : {}), quota: selfClaudeQuota(claudeState, a.email, { current: a.current === true, roster, nodeLabel, now }) }))
      if (accts.claude.length) keys.add('claude')
      accts.grok = (self.grok ?? []).map(a => ({ email: a.email, plan: '', current: a.current === true }))
      if (accts.grok.length) keys.add('grok')
      if (self.codex?.loggedIn) { keys.add('codex'); accts.codex = codexAccounts(self.codex.text, codexSaved) }
      if (minimaxSaved.length) { keys.add('minimax'); accts.minimax = minimaxSaved.map(a => ({ email: a.email, plan: '', current: a.current === true })) }
    } else if (rep && !rep.error) {
      const usedNow = rosterUseOn(roster, node)
      for (const a of rep.accounts ?? []) {
        const k = vendorKey(a?.vendor)
        if (SKIP.has(k) || !a?.email) continue
        keys.add(k)
        ;(accts[k] ??= []).push({ email: a.email, plan: a.plan, ...usedNow(k, a.email, { current: a.current === true, reportedAt: rep.reportedAt }), incomplete: k === 'claude' && loginIncomplete(a), ...(k === 'claude' && loginFailed(a) ? { loginFailed: true } : {}), ...(k === 'claude' && a.auth_state ? { authState: a.auth_state } : {}), ...(k === 'claude' && usableAtText(a) ? { usableAt: usableAtText(a) } : {}), ...remoteQuota(k, a) })
      }
    }
    if (!accts.gemini?.length) {
      const g = rosterAccountsOn(roster, 'gemini', node, { nodeLabel, now })
      if (g.length) { accts.gemini = g; keys.add('gemini') }
    }
    const ago = !isSelf && rep && !rep.error ? agoText(rep.reportedAt, now) : ''
    const vendors = [...keys].sort((a, b) => engineRank(a) - engineRank(b) || a.localeCompare(b)).map(k => {
      const list = accts[k] ?? []
      const noLogin = k === 'codex' && codexNoLogin
      const v = accountView(list, { loggedOut: isSelf && (k === 'claude' || k === 'codex'), noLogin })
      const canPick = canSwitchVendor(k) && !isSelf && list.length >= 2
      const switchable = canPick && rep?.asnOnline === true
      const via = k === 'pi' ? piBackends(mine) : []
      const note = k === 'gemini' && !list.length ? { note: ROSTER_TEXT.geminiOff } : {}
      const st = vendorState({ isSelf, rep, accounts: list, installed: installedOf(k), noLogin, now })
      const action = installAction({ vendor: k, isSelf, phone, online: isOn, asnOnline: rep?.asnOnline, state: st.state })
      const login = loginAction({ vendor: k, isSelf, phone, online: isOn, asnOnline: rep?.asnOnline, state: st.state, caps: machines[node]?.caps ?? null, own: ownProgramOf({ profiles: profilesOf(launchers[node]) }, k).login })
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
    const reportStatus = deviceReportStatus({ rep, online: isOn, self: isSelf, phone, cloud, now })
    const unsorted = cloud === true && sorted !== null && !sorted.has(node) && !vendors.some(v => v.accounts.length)
    const asnVersion = deviceAsn(asn[node])?.version || (isSelf ? version : '') || asnLast[node]?.version || ''
    return {
      key: node, label, realLabel: displayDeviceName(realNames?.[node]) || named, named: Boolean(named), identity: deviceIdentity({ node, label, named: Boolean(named), platform, phone, online: isOn, createdMs: nodeFacts?.[node]?.createdMs ?? 0, seenMs: nodeFacts?.[node]?.seenMs ?? 0, version: asnVersion, now }), self: isSelf, platform, phone, cloud, missing, cloudStore, stateLine: deviceStateLine({ vendors, missing, phone, online: isOn, self: isSelf, cloud }), reportStatus, reportTag: unsorted ? UNSORTED_TEXT.tag : reportStatus === 'failed' ? REPORT_TEXT.failedTag : '', reportNote: unsorted ? { text: UNSORTED_TEXT.note, kind: 'empty' } : reportNote(reportStatus), hidden: mine.length > 0 && isDeviceHidden(node, friends, { selfNode, shown, cloudOnline }), removed: isDeviceRemoved(node, removed, { selfNode }), kind: phone ? '手機' : '電腦', kindLabel: deviceKindLabel({ kind: phone ? '手機' : '電腦', cloud }), online: isOn, onlineText: isOn ? '在線' : onTaskText || '離線中', onTaskText, ...(Number.isFinite(nodeFacts?.[node]?.seenMs) && nodeFacts[node].seenMs > 0 ? { seenMs: nodeFacts[node].seenMs } : {}),
      reportedText: ago ? `帳號最後回報：${ago}` : (!isSelf && rep?.error ? '帳號回報讀取失敗' : ''),
      asnOnline: isSelf || rep?.asnOnline === true, ...(rep?.authState ? { authState: rep.authState } : {}), asnVersion, cloudKind: cloud ? DEVICE_DETAIL_TEXT.cloudKinds[cloudState[node]?.kind] ?? '' : '', updateState: cloud ? cloudState[node]?.updateState ?? '' : '', asnLastAt: asnLast[node]?.updatedAt || '', caps: machines[node]?.caps ?? null, vendors, empty: vendors.length ? '' : '這台設備還沒有回報任何廠商', ...(!vendors.length && mine.some(f => engineKey(f) === SERVICE_ENGINE) ? { serviceOnly: true } : {}),
    }
  })
}

// 設備分類在分類列表上的一行摘要
export function deviceSummary(devices) {
  const list = Array.isArray(devices) ? devices : []
  if (!list.length) return '還沒有設備'
  const on = list.filter(d => d.online).length
  return `${list.length} 台設備，${on} 台在線`
}
