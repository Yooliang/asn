// list.js 的「開新夥伴對話框的資料與動作」（#2479 清債，只搬不改）：原本在 list.js 第 706～903 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { PI_VIA_READY } from '../../lib/core/flags.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { launchSetupApi, modelsApi, piLocalApi } from './ops-transport.mjs'
import { MODEL_CATALOG, cliInstalled, defaultPartnerName, modelUiRow } from '../../lib/partner/partner.mjs'
import { cwdChoices, hasCwd, localCwds, mergeCwdLists, withPickedCwd } from '../../lib/launch/launch-prefs.mjs'
import { platformOf } from '../../lib/device/node-platform.mjs'
import {
  DISPLAY_MODE_SERVICE_NOTE, displayChoiceDisabled, launchDeviceRows, launchInTermService, localProfileEngine, launchDisableReason,
  remoteModelRows, showDisplayModeChoice, foregroundOnlyProfile
} from '../../lib/partner/partner-launch-ui.mjs'
import {
  launchModelView, pickKeptWhenShown, pickedModel, remoteLaunchModelChoice
} from '../../lib/launch/remote-launch-models.mjs'
import { launchModelChoices, vendorRows } from '../../lib/launch/model-catalog.mjs'
import { createModelLoader, viewsSetter } from '../../lib/launch/local-models.mjs'
import { PI_ONLY_VENDORS, cleanPiModels, piChoiceFor, piVendorState, providerStates } from '../../lib/launch/pi-models.mjs'
import { PI_ONLY_CHANNELS, launchPiChoice, launchVendorCards, remotePi } from '../../lib/mobile/mobile-launch.mjs'
import { autoRunFor, vendorCards } from '../../lib/launch/auto-run.mjs'
import { deviceNameOf } from '../../lib/device/device-known.mjs'
import { launchChips, launchStage } from '../../lib/launch/launch-stage.mjs'
import { caps } from '../../shells/current-shell.mjs'
import { closeUnlessBusy } from '../../lib/core/dialog.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'
import { bridge, devPrefs, info } from './startup-prefs.mjs'
import { asnMap, cloudOnline, friends, nodeNames, nodeOrder } from './core-roster.mjs'
import {
  cliTools, cwdReason, defaultCwdAllowFromCli, launchPrefs, loadLaunchPrefs, refreshCliStatus,
  refreshCliTools, refreshLaunchers, remoteLaunchers, remoteMachines, stateLog
} from './launch-state.mjs'

export const launchToolRows = computed(() => MODEL_CATALOG.map(m => modelUiRow(m, cliTools.value[m.toolId ?? m.id])))
export const partnerModels = computed(() => launchToolRows.value)
export const dlgModels = computed(() => (partnerDlg.node && partnerDlg.node !== info.node ? remoteModelRows(remoteLaunchers.value[partnerDlg.node]) : partnerModels.value))
export const partnerDlg = reactive({ open: false, node: '', deviceLabel: '', profile: 'claude', name: '', cwd: '', firstMessage: '', busy: false, error: '', modeLabel: '', display: 'foreground', step: 1, piModel: '', vendor: '', model: '', progress: null, friendId: '' })
export const partnerActions = computed(() => (partnerDlg.progress ? launchStage({ progress: partnerDlg.progress, canView: true }).actions : []))
export const partnerFgOnly = computed(() => partnerDlg.node === info.node && foregroundOnlyProfile(partnerDlg.profile))
export const dlgRow = computed(() => (partnerDlg.vendor && dlgVendors.value.find(m => m.id === partnerDlg.vendor)) || dlgModels.value.find(m => m.profileId === partnerDlg.profile))
export const piInfo = reactive({ models: [], providers: {}, at: 0, done: false })
async function loadPiInfo() {
  if (Date.now() - piInfo.at < 60_000) return
  piInfo.at = Date.now()
  try { piInfo.models = cleanPiModels(await piLocalApi.piModels()) } catch (e) { console.info('[ASN] pi 模型清單', e?.message ?? e); piInfo.models = [] }
  try { piInfo.providers = providerStates(await piLocalApi.piProviders()) } catch (e) { console.info('[ASN] pi 登入狀態', e?.message ?? e); piInfo.providers = {} }
  piInfo.done = true
}
// 這台（或選的那台）確定沒登入的廠牌：{ 廠牌 id: true }；由 setup 裡的 watch 依本機偵測、帳號回報更新（只在拿到新鮮資料時才標）
export const dlgLoginOut = ref({})
// 別台設備（D2 #422）：用那台回報的 pi 模型清單（要開放遠端管理），跟手機同一套
export const dlgRemote = computed(() => !!partnerDlg.node && partnerDlg.node !== info.node)
export const dlgRemoteLauncher = computed(() => (dlgRemote.value ? remoteLaunchers.value[partnerDlg.node] ?? null : null))
export const piChoice = computed(() => (dlgRemote.value ? launchPiChoice(dlgRow.value, dlgRemoteLauncher.value) : piChoiceFor(dlgRow.value?.id, piInfo.models, piInfo.providers)))
// 「經 pi」是否就緒的旗標 PI_VIA_READY 在 lib/core/flags.mjs（含原本的說明）
// 只能經 pi 的廠牌（#351）：永遠列出（#2354），沒有 pi＝尚未安裝、pi 沒登入這家＝尚未登入；遠端開 pi 帶模型還沒做，所以只在選這台時加
const piOnlyRows = computed(() => (PI_VIA_READY && partnerDlg.node === info.node
  ? PI_ONLY_VENDORS.map(v => {
    const s = piVendorState(v.id, piInfo.models, piInfo.providers, { known: piInfo.done && cliInstalled(cliTools.value, 'pi') })
    return { ...v, viaPiOnly: true, profileId: 'pi', toolId: 'pi', mode: 'window', modeLabel: '', installed: cliInstalled(cliTools.value, 'pi') && !s.missing, channels: PI_ONLY_CHANNELS, piLoggedOut: s.loggedOut }
  })
  : []))
export const dlgVendors = computed(() => {
  if (dlgRemote.value) return launchVendorCards(dlgRemoteLauncher.value, { loggedOut: dlgLoginOut.value })
  const own = vendorRows(dlgModels.value)
  if (!PI_VIA_READY) return vendorCards(own, { loggedOut: dlgLoginOut.value })
  const piOut = Object.fromEntries(piOnlyRows.value.filter(r => r.piLoggedOut).map(r => [r.id, true]))
  return vendorCards([...own, ...piOnlyRows.value], { loggedOut: { ...dlgLoginOut.value, ...piOut } })
})
// 這個廠牌自動用的開法（手機同一份 autoRunFor）；經 pi 不能用時，原因用 pi 自己回答的（沒登入、這版 pi 沒有、沒列出模型）
export const dlgAuto = computed(() => autoRunFor(dlgRow.value, {
  local: partnerDlg.node === info.node,
  piInstalled: dlgRemote.value ? remotePi(dlgRemoteLauncher.value).installed : cliInstalled(cliTools.value, 'pi'),
  piReady: PI_VIA_READY && piChoice.value.ok,
  piWhy: PI_VIA_READY && !piChoice.value.ok ? piChoice.value.why : '',
}))
// 第 2 頁「型號」（#539 之四）：這家有清單、開在這台才出現；預設＝不指定（照原本的開法）。清單跟「切換模型」同一份（switchModelsFor）
// 只能經 pi 的廠牌（DeepSeek、MiniMax）同一格改成 pi 的模型清單（dlgPiPick）
// #2355 P3：清單向本機讀（agent_models）。Claude 讀不到清單，放別名；別台電腦的下拉是 P4，這裡不出。讀取狀態與 pending 自動再問都在 local-models.mjs
// #2355 P4：替別台開也有下拉。清單來自那台回報的摘要（remoteLaunchers[node].models），那台沒有回報 launch_model 就不出下拉、寫一句說明（remote-launch-models.mjs）；
// 「再查一次」只是重新向後台問一次（那台會自己定期更新，沒辦法從這裡叫它重讀）
const launchModelViews = ref({})
const remoteModelViews = ref({})
// Codex 的型號代號走統一規則（後端 launch_model_plan 對 Codex 也只驗統一規則），不套切換模型的窄規則（narrow）
const modelLoader = createModelLoader({ fetch: a => modelsApi.agentModels(a), vendorLabel: v => (v === 'gemini' ? 'Gemini' : v === 'codex' ? 'Codex' : v), narrow: v => v !== 'codex', onChange: viewsSetter(launchModelViews) })
const remoteModelLoader = createModelLoader({
  where: 'remote', vendorLabel: v => (v === 'gemini' ? 'Gemini' : v),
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
export const partnerCanRun = computed(() => dlgAuto.value.ok)
export const partnerShowDisplay = computed(() => partnerDlg.node === info.node && showDisplayModeChoice(partnerDlg.profile))
export const partnerDisplayDisabled = computed(() => partnerShowDisplay.value && displayChoiceDisabled(bridge.termServerActive))
export const partnerDisplayNote = computed(() => (partnerDisplayDisabled.value ? DISPLAY_MODE_SERVICE_NOTE : ''))
export const partnerInTermService = computed(() => launchInTermService({ local: partnerDlg.node === info.node, run: dlgAuto.value.run, termServerActive: bridge.termServerActive }))
const launchCtx = computed(() => ({ hosts: caps.hostAgents, selfNode: info.node, partnerModels: partnerModels.value, remoteLaunchers: remoteLaunchers.value, remoteMachines: remoteMachines.value, friends: friends.value, asn: asnMap.value, cloudOnline: cloudOnline.value }))
export const launchDeviceRowsList = computed(() => launchDeviceRows(friends.value, { hosts: caps.hostAgents, selfNode: info.node, nodeNames: nodeNames.value, nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, removed: devPrefs.deviceRemoved, cloudOnline: cloudOnline.value }))
export function launchDisableReasonFor(nodeKey) { return launchDisableReason(nodeKey, launchCtx.value) }
// 本機的候選由 Rust 端合併（白名單＋開著的 Claude 視窗＋信任過的資料夾＋最近用過，去重、略過不存在的、最多 15 筆）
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
  if (m.disabled) return   // 尚未安裝、尚未登入的不能選
  partnerDlg.vendor = m.id
  partnerDlg.profile = m.profileId
  partnerDlg.model = ''
  partnerDlg.piModel = ''
  partnerDlg.modeLabel = m.modeLabel
  partnerDlg.name = defaultPartnerName(friends.value, m.viaPiOnly ? m.id : m.profileId)
  // pi 是互動式，只能前台；換回其他模型時還原成使用者上次的選擇
  partnerDlg.display = foregroundOnlyProfile(m.profileId) ? 'foreground' : (launchPrefs.launchDisplay === 'background' ? 'background' : 'foreground')
}
// #351 三頁精靈（#2354 改名）：1. 設備 2. 廠牌（加型號）3. 設定（名字、工作資料夾、第一句話，本機視窗廠牌另有顯示方式）。「＋」進來預先選這台（不能開就不選）；
// 帶 nodeKey 進來（某台設備的入口）預先選那台，但一樣從第 1 頁開始
export function openPartnerDlg(nodeKey = '') {
  closeLaunchPicker()
  if (!nodeKey || nodeKey === info.node) { void refreshCliTools(); void refreshCliStatus(false) }   // 開這台：順便重新偵測（剛裝好 AI 不用重開 ASN）、再查一次登入（卡片的「尚未登入」）；不等它，結果回來對話框自己更新
  partnerDlg.open = true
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
}
// 第 1 頁選設備：第 2 頁的廠牌、運行與第 3 頁的資料夾都跟著這台重算
export function pickPartnerDevice(nodeKey) {
  if (launchDisableReasonFor(nodeKey) || nodeKey === partnerDlg.node) return   // 再點同一台：保留第 2、3 頁已選的
  partnerDlg.node = nodeKey
  partnerDlg.deviceLabel = deviceNameOf(nodeKey, { nodeNames: nodeNames.value, friends: friends.value }) || nodeKey   // 裝置名稱是空字串也退回節點代號
  partnerDlg.error = ''
  partnerDlg.piModel = ''
  if (nodeKey === info.node && PI_VIA_READY) void loadPiInfo()   // 經 pi 只能在這台開（遠端開 pi 帶模型還沒做）
  partnerDlg.display = launchPrefs.launchDisplay === 'background' ? 'background' : 'foreground'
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
export function openPartnerDlgOn({ node, vendor }) {
  openPartnerDlg(node)
  const m = dlgVendors.value.find(v => v.id === vendor && !v.disabled)
  if (m) pickPartnerModel(m)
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
export function partnerNext() { if (partnerCanNext.value && partnerDlg.step < 3) partnerDlg.step += 1 }
export const searchInput = ref(null)
export function focusSearch() { searchInput.value?.focus?.() }
export const launchPicker = ref(false)
export const launchPickerPos = reactive({ x: 0, y: 0 })
export const launchPickerEl = ref(null)
export const termOpSlotEl = ref(null)   // 終端分頁最下面放夥伴操作狀態列的一格（#1907）
export function closeLaunchPicker() { launchPicker.value = false }
