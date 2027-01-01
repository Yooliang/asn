import { PI_VIA_READY } from '../../lib/core/flags.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { launchSetupApi, modelsApi, piLocalApi } from './ops-transport.mjs'
import { cliLoginApi, linkApi } from '../../lib/core/tauri.mjs'
import { cliInstalled, defaultPartnerName, modelUiRow } from '../../lib/partner/partner.mjs'
import { cwdChoices, hasCwd, localCwds, mergeCwdLists, withPickedCwd } from '../../lib/launch/launch-prefs.mjs'
import { platformOf } from '../../lib/device/node-platform.mjs'
import {
  launchDeviceRows, launchInTermService, localProfileEngine, launchDisableReason,
  remoteModelRows, foregroundOnlyProfile
} from '../../lib/partner/partner-launch-ui.mjs'
import {
  LAUNCH_MODEL_RULES, launchModelView, ownProgramOf, pickKeptWhenShown, pickedModel, remoteLaunchModelChoice
} from '../../lib/launch/remote-launch-models.mjs'
import { launchModelChoices, rowsOffered, vendorRows } from '../../lib/launch/model-catalog.mjs'
import { createModelLoader, viewsSetter } from '../../lib/launch/local-models.mjs'
import { PI_ONLY_VENDORS, cleanPiModels, piChoiceFor, piStandIn, piVendorState, providerAuth, providerStates } from '../../lib/launch/pi-models.mjs'
import { PI_ONLY_CHANNELS, launchPiChoice, launchVendorCards, remoteAutoRun } from '../../lib/mobile/mobile-launch.mjs'
import { OWN_PROGRAM_VENDORS, autoRunFor, eitherRow, noVendorNote, ownToolId, signedInByCli, vendorCards } from '../../lib/launch/auto-run.mjs'
import { PENDING_TEXT } from '../../lib/launch/remote-models.mjs'
import { VENDOR_INSTALL_TEXT, VENDOR_LOGIN_TEXT, createVendorLogin } from '../../lib/launch/vendor-login.mjs'
import { deviceNameOf } from '../../lib/device/device-known.mjs'
import { GUIDE_VENDORS, guideSiteOf } from '../../lib/device/new-computer-guide.mjs'
import { isCloudWithoutLaunchItems } from '../../lib/device/presence.mjs'
import { launchChips, launchStage } from '../../lib/launch/launch-stage.mjs'
import { caps } from '../../shells/current-shell.mjs'
import { closeUnlessBusy } from '../../lib/core/dialog.mjs'
import { leaveMenu, menuKeydown } from '../../lib/core/menu-keys.mjs'
import { computed, nextTick, reactive, ref, watch } from './boot.mjs'
import { bridge, devPrefs, info } from './startup-prefs.mjs'
import { asnMap, cloudOnline, friends, nodeNames, nodeOrder } from './core-roster.mjs'
import { sinceMs } from '../../lib/core/paced-query.mjs'
import {
  cliStatus, cliTools, cwdReason, defaultCwdAllowFromCli, launchPrefs, loadLaunchPrefs, refreshCliStatus,
  launchPending, launchersSeen, refreshCliTools, refreshLaunchers, remoteLaunchers, remoteMachines, stateLog
} from './launch-state.mjs'

export const launchToolRows = computed(() => rowsOffered(m => Object.hasOwn(cliTools.value, m.toolId ?? m.id)).map(m => modelUiRow(m, cliTools.value[m.toolId ?? m.id])))
export const partnerModels = computed(() => launchToolRows.value)
export const dlgModels = computed(() => (partnerDlg.node && partnerDlg.node !== info.node ? remoteModelRows(remoteLaunchers.value[partnerDlg.node]) : partnerModels.value))
export const partnerDlg = reactive({ open: false, node: '', deviceLabel: '', profile: 'claude', name: '', cwd: '', firstMessage: '', busy: false, error: '', modeLabel: '', step: 1, piModel: '', vendor: '', model: '', progress: null, friendId: '', named: false, round: 0 })
export const partnerActions = computed(() => (partnerDlg.progress ? launchStage({ progress: partnerDlg.progress, canView: true }).actions : []))
export const partnerFgOnly = computed(() => partnerDlg.node === info.node && foregroundOnlyProfile(partnerDlg.profile))
export const dlgRow = computed(() => (partnerDlg.vendor && dlgVendors.value.find(m => m.id === partnerDlg.vendor)) || dlgModels.value.find(m => m.profileId === partnerDlg.profile))
export const piInfo = reactive({ models: [], providers: {}, auth: {}, at: 0, done: false })
async function loadPiInfo(force = false) {
  if (!force && sinceMs(piInfo.at, Date.now()) < 60_000) return
  piInfo.at = Date.now()
  try { piInfo.models = cleanPiModels(await piLocalApi.piModels(force)) } catch (e) { console.info('[ASN] pi 模型清單', e?.message ?? e); piInfo.models = [] }
  try {
    const rows = await piLocalApi.piProviders(force)
    Object.assign(piInfo, { providers: providerStates(rows), auth: providerAuth(rows) })
  } catch (e) { console.info('[ASN] pi 登入狀態', e?.message ?? e); Object.assign(piInfo, { providers: {}, auth: {} }) }
  piInfo.done = true
}
export const dlgLoginOut = ref({})
export const dlgRemote = computed(() => !!partnerDlg.node && partnerDlg.node !== info.node)
export const dlgRemoteLauncher = computed(() => (dlgRemote.value ? remoteLaunchers.value[partnerDlg.node] ?? null : null))
export const piChoice = computed(() => (dlgRemote.value ? launchPiChoice(dlgRow.value, dlgRemoteLauncher.value) : piChoiceFor(dlgRow.value?.id, piInfo.models, piInfo.providers, piInfo.auth)))
const piOnlyRows = computed(() => (PI_VIA_READY && partnerDlg.node === info.node
  ? PI_ONLY_VENDORS.map(v => {
    const piHere = cliInstalled(cliTools.value, 'pi')
    const s = piVendorState(v.id, piInfo.models, piInfo.providers, { known: piInfo.done && piHere })
    return eitherRow({ ...v, viaPiOnly: true, profileId: 'pi', toolId: 'pi', mode: 'window', modeLabel: '', installed: piHere && !s.missing, channels: PI_ONLY_CHANNELS, piLoggedOut: s.loggedOut, piLacks: s.missing },
      { piInstalled: piHere, piLoggedIn: !s.loggedOut && !s.missing, ownInstalled: cliInstalled(cliTools.value, ownToolId(v.id)), ownLogin: cliStatus.value?.[ownToolId(v.id)]?.login })
  })
  : []))
const localAutoRun = row => {
  const pi = piChoiceFor(row?.id, piInfo.models, piInfo.providers)
  return autoRunFor(row, { local: partnerDlg.node === info.node, piInstalled: cliInstalled(cliTools.value, 'pi'), piReady: PI_VIA_READY && pi.ok, piWhy: PI_VIA_READY ? pi.why : '' })
}
const piPending = row => row?.viaPiOnly === true && !dlgRemote.value && !piInfo.done
export const dlgVendors = computed(() => {
  if (dlgRemote.value) return launchVendorCards(dlgRemoteLauncher.value, { loggedOut: dlgLoginOut.value })
  const runOf = row => (piPending(row) ? null : localAutoRun(row))
  const own = vendorRows(dlgModels.value)
  if (!PI_VIA_READY) return vendorCards(own, { loggedOut: dlgLoginOut.value, runOf })
  const piOut = Object.fromEntries(piOnlyRows.value.filter(r => r.piLoggedOut).map(r => [r.id, true]))
  const pi = { installed: cliInstalled(cliTools.value, 'pi'), models: piInfo.models, providers: piInfo.providers, channels: PI_ONLY_CHANNELS }
  return vendorCards([...own.map(r => piStandIn(r, pi)), ...piOnlyRows.value], { loggedOut: { ...dlgLoginOut.value, ...piOut }, runOf })
})
watch(dlgVendors, rows => {
  if (!partnerDlg.open || !partnerDlg.node) return
  const cur = rows.find(m => m.id === partnerDlg.vendor)
  if (cur?.disabled) { const f = rows.find(m => !m.disabled); if (f) pickPartnerModel(f) }
})
export const dlgAuto = computed(() => (dlgRemote.value ? remoteAutoRun(dlgRow.value, dlgRemoteLauncher.value) : localAutoRun(dlgRow.value)))
export const dlgVendorNote = computed(() => {
  if (!dlgRemote.value && !Object.keys(cliTools.value).length) return ''
  return noVendorNote(dlgVendors.value) || (piPending(dlgRow.value) ? PENDING_TEXT : '')
})
const launchModelViews = ref({})
const remoteModelViews = ref({})
const modelLoader = createModelLoader({ fetch: a => modelsApi.agentModels(a), ...LAUNCH_MODEL_RULES, onChange: viewsSetter(launchModelViews) })
const remoteModelLoader = createModelLoader({
  where: 'remote', ...LAUNCH_MODEL_RULES,
  fetch: async ({ force, retry }) => { if (force || retry) await refreshLaunchers(); return remoteLaunchers.value[partnerDlg.node] ?? null },
  onChange: viewsSetter(remoteModelViews),
})
const launchModelOnThisPc = computed(() => partnerDlg.node === info.node)
const launchModelChoice = computed(() => (launchModelOnThisPc.value
  ? launchModelChoices(dlgRow.value?.id, dlgAuto.value.run, { engine: localProfileEngine(partnerDlg.profile, remoteLaunchers.value[info.node]) })
  : remoteLaunchModelChoice(dlgRemoteLauncher.value, dlgRow.value, dlgAuto.value.run)))
export const launchModel = computed(() => {
  const c = launchModelChoice.value
  return launchModelView(c, (launchModelOnThisPc.value ? launchModelViews : remoteModelViews).value[c.vendor])
})
watch(() => [partnerDlg.open, partnerDlg.node], () => { modelLoader.reset(); remoteModelLoader.reset(); launchModelViews.value = {}; remoteModelViews.value = {} })
watch(() => [partnerDlg.open, partnerDlg.step, partnerDlg.node, launchModelChoice.value.kind === 'list' ? launchModelChoice.value.vendor : ''], ([open, step, , vendor]) => { if (open && step === 2 && vendor) (launchModelOnThisPc.value ? modelLoader : remoteModelLoader).ensure(vendor) })
export function reloadLaunchModels() { const c = launchModelChoice.value; if (c.kind === 'list') void (launchModelOnThisPc.value ? modelLoader : remoteModelLoader).load(c.vendor, { force: true }) }
export const launchModelPick = computed(() => pickedModel(launchModel.value, partnerDlg.model))
// 下拉不顯示了（那台的旗標沒了、換了廠牌或開法）：選擇一起清掉。留著的話，送出會一直被「請重新選一次型號」擋下，畫面上卻沒有地方可以重選
watch(() => launchModel.value.show, () => { const kept = pickKeptWhenShown(launchModel.value, partnerDlg.model); if (kept !== partnerDlg.model) partnerDlg.model = kept })
export const dlgPiPick = computed(() => dlgAuto.value.run === 'pi' && piChoice.value.ok)
export const partnerChips = computed(() => launchChips({ device: partnerDlg.deviceLabel, vendor: dlgRow.value?.label, model: dlgPiPick.value ? partnerDlg.piModel : launchModel.value.models?.find(m => m.id === partnerDlg.model)?.label, name: partnerDlg.name }))
const isDlgVendor = m => (partnerDlg.vendor ? m.id === partnerDlg.vendor : m.profileId === partnerDlg.profile)
const dlgPicked = computed(() => dlgVendors.value.find(isDlgVendor))
export const vendorPicked = m => m.disabled !== true && isDlgVendor(m)
export const vendorModelShown = m => vendorPicked(m) && (dlgPiPick.value || launchModel.value.show || Boolean(launchModel.value.note))
export const vendorModelLabel = m => t('launch.provider_models', { label: m.label })
export const partnerCanRun = computed(() => dlgAuto.value.ok && dlgPicked.value?.disabled !== true && !vendorLogin.state.id)
const vendorOf = id => dlgVendors.value.find(m => m.id === id)
const vendorHere = t => (t.viaPi && t.local && cliInstalled(cliTools.value, 'pi')) || vendorOf(t.id)?.installed === true
export const vendorLoginPorts = { account: async () => {}, accountIn: () => false }
const ownProgram = t => !t.viaPi && OWN_PROGRAM_VENDORS.includes(t.id)
export const vendorLogin = createVendorLogin({
  reactive,
  open: tool => cliLoginApi.login(tool),
  check: async t => {
    if (t.install) {
      await (t.local ? refreshCliTools() : refreshLaunchers())
      if (!vendorHere(t)) return
    }
    if (t.viaPi) { if (t.local) await loadPiInfo(true); else if (!t.install) await refreshLaunchers() }
    else if (ownProgram(t) && !t.local) await refreshLaunchers()
    else await (t.local && t.id !== 'grok' ? refreshCliStatus(false) : vendorLoginPorts.account(t))
  },
  isIn: t => (t.install ? vendorHere(t) : t.viaPi
    ? (t.local ? piChoiceFor(t.id, piInfo.models, piInfo.providers) : launchPiChoice({ id: t.id }, remoteLaunchers.value[t.node])).ok
    : ownProgram(t) && !t.local ? ownProgramOf(remoteLaunchers.value[t.node], t.id).login === 'in'
    : t.local && t.id !== 'grok' ? signedInByCli(cliStatus.value[ownToolId(t.id)]) : vendorLoginPorts.accountIn(t)),
  onDone: async t => {
    await nextTick()
    if (!partnerDlg.open || partnerDlg.node !== t.node) return
    const m = vendorOf(t.id)
    if (m) pickPartnerModel(m)
  },
  errorText: plainMessage,
  log: (m, e) => console.info('[ASN]', m, String(e?.message ?? e)),
})
const GO_TEXT = Object.freeze({ loggedOut: VENDOR_LOGIN_TEXT.go, missing: VENDOR_INSTALL_TEXT.go })
const looked = m => dlgRemote.value || Boolean(cliTools.value[m.viaPiOnly ? 'pi' : m.toolId ?? m.id])
export const vendorLoginGo = m => (m.piLacks || (m.badge.kind === 'missing' && !looked(m)) ? '' : GO_TEXT[m.badge.kind]?.(m.label) ?? '')
const installHintOf = m => (m.viaPiOnly ? modelUiRow({ toolId: 'pi' }, cliTools.value.pi).installHint : m.installHint)
export function startVendorLogin(m) {
  if (!vendorLoginGo(m)) return
  const local = partnerDlg.node === info.node
  const install = m.badge.kind === 'missing'
  void vendorLogin.start(m, { node: partnerDlg.node, local, device: partnerDlg.deviceLabel, install, hint: install ? installHintOf(m) : '', site: install ? guideSiteOf(m.id, platformOf(info.node)) : null })
}
export function openGuideSite(site) {
  if (!GUIDE_VENDORS.some(v => v.url === site?.url)) return
  linkApi.openLink(site.url).catch(e => console.info('[ASN] open site failed', String(e?.message ?? e)))
}
watch(() => [partnerDlg.open, partnerDlg.node, partnerDlg.step], () => vendorLogin.back())
export const partnerInTermService = computed(() => launchInTermService({ local: partnerDlg.node === info.node, run: dlgAuto.value.run, termServerActive: bridge.termServerActive }))
const launchCtx = computed(() => ({ hosts: caps.hostAgents, selfNode: info.node, partnerModels: partnerModels.value, remoteLaunchers: remoteLaunchers.value, remoteMachines: remoteMachines.value, friends: friends.value, asn: asnMap.value, cloudOnline: cloudOnline.value, launchersSeen: launchersSeen.value }))
export const launchDeviceRowsList = computed(() => launchDeviceRows(friends.value, { hosts: caps.hostAgents, selfNode: info.node, nodeNames: nodeNames.value, nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, removed: devPrefs.deviceRemoved, cloudOnline: cloudOnline.value }))
export const partnerDeviceRows = computed(() => launchDeviceRowsList.value.filter(d => !isCloudWithoutLaunchItems(d.key, friends.value, cloudOnline.value, remoteLaunchers.value[d.key])))
export function launchDisableReasonFor(nodeKey) { return launchDisableReason(nodeKey, launchCtx.value) }
const localCwdList = ref([])
export async function refreshCwdCandidates() {
  try {
    const r = await launchSetupApi.launchCwdCandidates()
    localCwdList.value = Array.isArray(r) ? mergeCwdLists([r]) : []
  } catch (e) { console.info('[ASN] 工作資料夾候選', e.message) }
}
export const partnerCwdChoices = computed(() => {
  if (partnerDlg.node === info.node) {
    const fallback = cwdChoices({ allow: launchPrefs.cwdAllow.length ? launchPrefs.cwdAllow : defaultCwdAllowFromCli(), recent: localCwds(launchPrefs.recentCwd, platformOf(info.node)) })
    return mergeCwdLists([localCwdList.value, fallback])
  }
  const allow = remoteLaunchers.value[partnerDlg.node]?.cwd_allow ?? []
  return mergeCwdLists([cwdChoices({ allow, recent: launchPrefs.recentCwd.filter(p => hasCwd(allow, p)) })])
})
// 「瀏覽…」：Rust 端開選擇資料夾對話框，選好的已寫進本機白名單；這裡加進候選並選取
export async function browsePartnerCwd() {
  partnerDlg.error = ''
  try {
    const p = await launchSetupApi.launchCwdBrowse()
    if (!p) return
    localCwdList.value = withPickedCwd(localCwdList.value, p)
    partnerDlg.cwd = p
    await loadLaunchPrefs()
    stateLog.cwdAdded(p)
  } catch (e) { partnerDlg.error = plainMessage(e); stateLog.cwdRejected('加入', cwdReason(e)) }
}
export function pickPartnerModel(m) {
  if (m.disabled) return
  partnerDlg.vendor = m.id
  partnerDlg.profile = m.profileId
  partnerDlg.model = ''
  partnerDlg.piModel = ''
  partnerDlg.modeLabel = m.modeLabel
  if (!partnerDlg.named || !partnerDlg.name.trim()) partnerDlg.name = defaultPartnerName([...friends.value, ...launchPending.value], m.viaPiOnly ? m.id : m.profileId)
}
export function openPartnerDlg(nodeKey = '') {
  closeLaunchPicker()
  if (!nodeKey || nodeKey === info.node) { void refreshCliTools(); void refreshCliStatus(false) }
  if (launchersSeen.value !== 'ok') void refreshLaunchers()
  partnerDlg.open = true
  partnerDlg.round += 1
  partnerDlg.name = ''
  partnerDlg.named = false
  partnerDlg.node = ''
  partnerDlg.deviceLabel = ''
  partnerDlg.error = ''
  partnerDlg.busy = false
  partnerDlg.progress = null
  partnerDlg.friendId = ''
  partnerDlg.step = 1
  partnerDlg.firstMessage = ''
  const pre = [nodeKey, info.node].find(k => k && !launchDisableReasonFor(k))
  if (pre) pickPartnerDevice(pre)
  if (!partnerDlg.node || partnerDlg.node === info.node) void refreshLaunchers()
}
export function pickPartnerDevice(nodeKey) {
  if (launchDisableReasonFor(nodeKey) || nodeKey === partnerDlg.node) return
  partnerDlg.node = nodeKey
  partnerDlg.deviceLabel = deviceNameOf(nodeKey, { nodeNames: nodeNames.value, friends: friends.value }) || nodeKey
  partnerDlg.error = ''
  partnerDlg.piModel = ''
  if (nodeKey === info.node && PI_VIA_READY) void loadPiInfo()
  const first = dlgVendors.value.find(m => !m.disabled)
  if (first) pickPartnerModel(first)
  partnerDlg.cwd = partnerCwdChoices.value[0] ?? ''
  if (nodeKey !== info.node) {
    // 別台設備：開對話框時重抓一次它回報的 profile 與資料夾（剛啟用內建橋或剛改設定時才不會看到舊的）
    void refreshLaunchers().then(() => {
      if (!partnerDlg.open || partnerDlg.node !== nodeKey) return
      const cur = dlgVendors.value.find(m => !m.disabled && m.id === partnerDlg.vendor)
      if (!cur) { const f = dlgVendors.value.find(m => !m.disabled); if (f) pickPartnerModel(f) }
      if (!partnerDlg.cwd || !partnerCwdChoices.value.includes(partnerDlg.cwd)) partnerDlg.cwd = partnerCwdChoices.value[0] ?? ''
    })
  }
  if (nodeKey === info.node) {
    void refreshCwdCandidates().then(() => {
      if (partnerDlg.open && !partnerDlg.cwd) partnerDlg.cwd = partnerCwdChoices.value[0] ?? ''
    })
  }
}
export function closePartnerDlg() { partnerDlg.open = false; partnerDlg.error = '' }
export function dismissPartnerDlg() { closeUnlessBusy(partnerDlg) }
// 對話框打開時本機的 CLI 可能還沒查完（本機暫時不能開、沒被預先選起來）：查完後還停在第 1 頁、還沒選設備，就補選本機
watch(launchCtx, () => {
  if (partnerDlg.open && partnerDlg.step === 1 && !partnerDlg.node && !launchDisableReasonFor(info.node)) pickPartnerDevice(info.node)
})
// 第 1 頁設備清單的方向鍵：上下（左右）移到前／後一台能開的設備，焦點跟著走
export function partnerDevKey(e) {
  const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
  if (!dir) return
  e.preventDefault()
  const keys = launchDeviceRowsList.value.map(d => d.key).filter(k => !launchDisableReasonFor(k))
  if (!keys.length) return
  const i = keys.indexOf(partnerDlg.node)
  const next = keys[i < 0 ? 0 : (i + dir + keys.length) % keys.length]
  pickPartnerDevice(next)
  e.currentTarget?.querySelector?.(`[data-node="${CSS.escape(next)}"]`)?.focus?.()
}
export const partnerCanNext = computed(() => (partnerDlg.step === 1 ? !!partnerDlg.node && !launchDisableReasonFor(partnerDlg.node) : partnerCanRun.value))
export function partnerBack() { if (vendorLogin.state.id) vendorLogin.back(); else partnerDlg.step -= 1 }
export function partnerNext() { if (partnerCanNext.value && partnerDlg.step < 3) partnerDlg.step += 1 }
export function openPartnerDlgOn({ node, vendor }) {
  openPartnerDlg(node)
  const m = dlgVendors.value.find(v => v.id === vendor && !v.disabled)
  if (m) pickPartnerModel(m)
}
export const searchInput = ref(null)
export function focusSearch() { searchInput.value?.focus?.() }
export const launchPicker = ref(false)
export const launchPickerPos = reactive({ x: 0, y: 0 })
export const launchPickerEl = ref(null)
export const termOpSlotEl = ref(null)
export const launchPickerFrom = { el: null }
export function closeLaunchPicker() {
  leaveMenu(launchPickerEl.value, launchPickerFrom.el)
  launchPicker.value = false
}
export function launchPickerKey(e) {
  if (!launchPicker.value) return
  if (e.key === 'Escape') launchPickerFrom.el?.focus?.()
  menuKeydown(e, { menu: launchPickerEl.value, opener: launchPickerFrom.el, shut: closeLaunchPicker })
}
