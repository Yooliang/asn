// list.js 的「夥伴啟動通知、已知設備、啟動偏好、CLI 狀態」（#2479 清債，只搬不改）：原本在 list.js 第 499～705 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { createToolInstall } from '../../lib/launch/tool-install.mjs'
import { hueOf, initial } from '../../lib/chat/text.mjs'
import { errorText as knownError, normalizeView as knownView } from '../../lib/device/known-peers.mjs'
import { asSettingsView, errorText as phoneKnownError, knownPeers } from '../../lib/mobile/mobile-known-peers.mjs'
import { launchNoticeLogPath } from '../../lib/launch/auto-resume.mjs'
import { plainMessage, rawMessage } from '../../lib/notice/plain-errors.mjs'
import {
  authApi, deviceReplaceApi, invoke, knownDeviceApi, logViewApi, termRemoteApi, store,
  transport
} from '../../lib/core/tauri.mjs'
import { createStateLog } from '../../lib/core/state-log.mjs'
import { launchApi, launchSetupApi, piLocalApi } from './ops-transport.mjs'
import { piSetupError } from '../../lib/launch/pi-setup.mjs'
import { LAUNCH_PREFS_UNREAD, cwdChoices, hasCwd, launchPrefsToSave, localCwds, normalizeLaunchPrefs } from '../../lib/launch/launch-prefs.mjs'
import {
  LAUNCHERS_HIDDEN_POLL_MS, LAUNCHERS_LIST_POLL_MS, LAUNCHERS_TICK_MS, isAuthDenied, nextLaunchersDelay, shouldRefreshOnBell
} from '../../lib/launch/launcher-poll.mjs'
import { createPacedQuery } from '../../lib/core/paced-query.mjs'
import { latestCall } from '../../lib/core/latest-call.mjs'
import { bindPanelWins, listScreen } from './list-screen.mjs'
import { notifyLaunchOk } from '../../lib/notice/toast-notify.mjs'
import { registerSink } from '../../lib/notice/notify.mjs'
import { toastSink } from '../../lib/notice/notify-sinks.mjs'
import { usedModelLabel } from '../../lib/launch/remote-launch-models.mjs'
import { ONBOARD_STORE } from '../../lib/onboard/onboard.mjs'
import { resolveTyped } from '../../lib/partner-id.mjs'
import { noticeStillFor, waitingChatId } from '../../lib/partner/partner-notice.mjs'
import { singleFlight } from '../../lib/device/new-computer-guide.mjs'
import { splitMachines } from '../../lib/device/remote-machines.mjs'
import { platformOf, setNodePlatforms } from '../../lib/device/node-platform.mjs'
import { caps, isPhone, windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { createReplaceFlow, newReplaceState, syncAfterReplace } from '../../lib/device/device-replace.mjs'
import { followSelfRename, renameDeviceFromPage } from '../../lib/device/device-rename.mjs'
import { reactive, ref, watch } from './boot.mjs'
import { pageResult } from '../../lib/notice/notify.mjs'
import { devPrefs, devSync, info, listPace, me, notifyPrefs, reloadReleases } from './startup-prefs.mjs'
import { core, sess, setPiModelsNow } from './core-roster.mjs'
import { piModelsOf } from '../../lib/chat/split-chat.mjs'
import { t } from '../../lib/i18n/t.mjs'

bindPanelWins(() => sess.panelWins.length > 0)
export const listSeen = () => listScreen.visible() || sess.panelWins.length > 0
const listShown = async () => { await listScreen.refresh(); return listSeen() }

export const cliTools = ref({})
export const remoteLaunchers = ref({})
export const launchersSeen = ref('loading')
export function remotePiModelsFor(node) {
  const pm = remoteLaunchers.value[node]?.pi_models
  return Array.isArray(pm) && pm.length ? async () => pm : null
}
setPiModelsNow(() => piModelsOf(remoteLaunchers.value))
export const remoteMachines = ref({})
watch(remoteMachines, m => setNodePlatforms(m, { node: info.node, phone: isPhone, platform: info.platform }), { immediate: true })
export const launchPending = ref([])
export const launchTrack = ref([])
export const launchNotice = reactive({ open: false, title: '', body: '', logPath: '', goId: '' })
const launchLogPaths = reactive({ bridgeLog: '', machineDir: '' })
if (caps.bridge) void logViewApi.relayLogPaths().then(p => { if (p) Object.assign(launchLogPaths, p) }).catch(e => console.warn('[ASN] 讀不到記錄路徑', String(e?.message ?? e)))
export function showLaunchNotice(notice) {
  Object.assign(launchNotice, { open: true, logPath: launchNoticeLogPath(notice, launchLogPaths.bridgeLog), title: notice.title, body: notice.body, goId: '' })
}
export function showPartnerWaiting(notice) {
  showLaunchNotice(notice)
  launchNotice.goId = waitingChatId(notice.pid, info.node, core.friends)
}
export function fillPartnerWaiting(item) {
  if (launchNotice.open && noticeStillFor(item, launchNotice.body)) launchNotice.goId = waitingChatId(item.partner_id, info.node, core.friends)
}
export function closeLaunchNotice() { launchNotice.open = false }
registerSink('F', toastSink(windowApi, { isOn: () => caps.desktopToast && notifyPrefs.value.toast !== false }))
export function showLaunchOkToast(ok) {
  const label = usedModelLabel(remoteLaunchers.value[ok.node], ok.modelUsed)
  const f = resolveTyped([...core.friends.values()], ok.node, ok.name)
  const cid = f?.id ?? ''
  notifyLaunchOk(ok.name, label, { cid, status: f?.status ?? 'online', hue: hueOf(cid || ok.name), dp: initial(ok.name), av: null })
}
export const stopBeingViewed = id => termRemoteApi.viewedStop(id).catch(e => console.info('[ASN] 結束觀看失敗', String(e?.message ?? e)))
export const known = reactive({ peers: [], forgotten: [], busy: false, error: '', listError: '', loginFail: null, forgetFail: null, renameError: '', shown: false, ownFp: '' })
async function loadOwnFp() {
  try { known.ownFp = String(await knownDeviceApi.ownFingerprint() ?? '').slice(0, 16) } catch (e) { console.info('[ASN] 這台的指紋讀不到', String(e?.message ?? e)) }
}
async function refreshPhoneKnown() {
  try {
    let forgotten = []
    const peers = await knownPeers.list(f => { forgotten = f })
    Object.assign(known, asSettingsView(peers, forgotten), { shown: true, listError: '', error: known.error === known.listError ? '' : known.error })
  } catch (e) { console.info('[ASN] 認得的電腦讀不到', String(e?.message ?? e)); known.error = known.listError = phoneKnownError(e); known.shown = true }
}
export async function refreshKnown() {
  if (isPhone) return refreshPhoneKnown()
  if (!caps.knownPeers) return
  void loadOwnFp()
  try {
    const view = knownView(await knownDeviceApi.list())
    Object.assign(known, { forgotten: [] }, view, { shown: true, listError: '', error: known.error === known.listError ? '' : known.error })
  } catch (e) { console.info('[ASN] 認得的電腦讀不到', String(e?.message ?? e)); known.error = known.listError = knownError(e); known.shown = true }
}
export async function setKnownLoginOk(node, on) {
  known.busy = true
  known.loginFail = null
  try { await knownDeviceApi.setLoginOk(node, on); known.error = ''; await refreshKnown() } catch (e) { console.info('[ASN] 允許替這台登入沒改成', String(e?.message ?? e)); known.loginFail = { id: node, text: knownError(e) } } finally { known.busy = false }
}
export const replaceSt = reactive(newReplaceState())
export const replaceFlow = createReplaceFlow({
  state: replaceSt, api: deviceReplaceApi, removed: () => devPrefs.deviceRemoved, log: (...a) => console.info(...a),
  beforeReplace: () => devSync.flush(),
  afterReplace: () => syncAfterReplace({ getPrefs: authApi.getDevicePrefs, devSync, refreshRoster: () => core.refreshRoster(), log: (...a) => console.info(...a) }),
})
export const replacePace = createPacedQuery({ run: () => replaceFlow.load(), shown: listShown, shownMs: () => (listPace.resuming() ? 30 * 60_000 : 10 * 60_000), hiddenMs: 30 * 60_000 })
listPace.onTurn(() => void replacePace.wake(true))
listPace.onChanged('replace', () => void replacePace.wake(true))
export async function renameDevice(node, name) {
  known.busy = true
  let r
  try {
    r = await renameDeviceFromPage(invoke, store(ONBOARD_STORE), { node, name, phone: isPhone })
    known.renameError = ''
    if (node === info.node) followSelfRename({ info, core, me }, r, pageResult)
  } catch (e) {
    console.info('[ASN] 改名沒成功', String(e?.message ?? e ?? ''))
    known.renameError = String(e?.message ?? e ?? '') || '改名沒有成功，請稍後再試。'
    known.busy = false
    return null
  }
  known.busy = false
  // 只有改名本身失敗才算失敗；之後重讀名單失敗只記 log（下一輪名單會帶到新名字）
  try { await core.refreshRoster(); await refreshKnown() } catch (e) { console.info('[ASN] 改名後重讀名單沒成功', String(e?.message ?? e ?? '')) }
  return r
}
export async function forgetKnown(node) {
  known.busy = true; known.forgetFail = null
  try { if (isPhone) await knownPeers.forget(node); else await knownDeviceApi.forget(node); known.error = ''; await refreshKnown() } catch (e) { console.info('[ASN] 忘記這台失敗', String(e?.message ?? e)); known.error = (isPhone ? phoneKnownError : knownError)(e); known.forgetFail = { node, why: known.error } } finally { known.busy = false }
}
export async function restoreKnown(node) {
  known.busy = true
  try { if (isPhone) await knownPeers.restore(node); else await knownDeviceApi.restore(node); known.error = ''; await refreshKnown() } catch (e) { console.info('[ASN] 重新記住沒成功', String(e?.message ?? e)); known.error = (isPhone ? phoneKnownError : knownError)(e) } finally { known.busy = false }
}
export async function openLaunchLogFolder() {
  try { await logViewApi.openMachineLogDir() } catch (e) { console.info('[ASN] 開啟記錄資料夾', e.message) }
}
// 設定頁「檢視記錄」：開 ui.log，開不了就退回開記錄資料夾；說明顯示在設定頁（#339）
export const uiLogMsg = ref('')
export const launchPrefs = reactive(normalizeLaunchPrefs(null))
// 狀態變動記錄（#2104 B）：第一次記初始、之後只在值變了才記，寫進 ui.log
export const stateLog = createStateLog(text => console.info('[ASN]', text))
export const launchCwdMsg = ref('')   // 加入／移除資料夾失敗的白話原因，顯示在清單下面（原文進 log）
// 同一時間只偵測一份（連按「重新檢查」、開對話框同時要求，都共用正在跑的那一份）
export const refreshCliTools = singleFlight(async () => {
  if (!launchSetupApi) return
  try {
    const r = await launchSetupApi.cliDetect()
    const map = {}
    for (const t of r?.tools ?? []) map[t.id] = t
    cliTools.value = map
    stateLog.aiCliDetect(r?.tools)
  } catch (e) { console.info('[ASN] cli detect failed', e.message) }
})
let launchersDelay = LAUNCHERS_LIST_POLL_MS
let launchersDenied = false
export const launchersPace = createPacedQuery({ run: () => refreshLaunchers(), shown: listShown, shownMs: () => listPace.ms(launchersDelay), hiddenMs: () => listPace.floor(LAUNCHERS_HIDDEN_POLL_MS) })
listPace.onTurn(() => void launchersPace.wake(true))
listPace.onChanged('launchers', () => void launchersPace.wake(true))
function noteLaunchers(err) {
  const denied = !!err && isAuthDenied(err)
  if (denied !== launchersDenied) console.info('[ASN] 查各電腦啟動設定', denied ? `被後台擋下，改成較長間隔重查：${err.message}` : '恢復正常')
  launchersDenied = denied
  launchersDelay = nextLaunchersDelay(launchersDelay, err)
}
const loadLaunchers = latestCall({
  fetch: () => launchApi.launchers(),
  apply: body => {
    const { launchers: map, machines: mach } = splitMachines(body)
    remoteLaunchers.value = map
    remoteMachines.value = mach
    launchersSeen.value = 'ok'
    noteLaunchers(null)
  },
  fail: err => {
    if (launchersSeen.value !== 'ok') launchersSeen.value = 'failed'
    noteLaunchers(err)
  },
})
export async function refreshLaunchers() {
  launchersPace.mark()
  await loadLaunchers()
}
let launchersBellAt = 0
export function refreshLaunchersOnBell() {
  const now = Date.now()
  if (!shouldRefreshOnBell(launchersBellAt, now)) return
  launchersBellAt = now
  void refreshLaunchers()
}
export async function launchersLoop() {
  await launchersPace.tick()
  setTimeout(() => void launchersLoop(), LAUNCHERS_TICK_MS)
}
export const piSetup = reactive({ raw: null, busy: false, confirm: false, msg: '', failed: false })
export function sayPiSetup(msg, failed = false) { piSetup.msg = msg; piSetup.failed = failed }
export async function loadPiSetup() {
  if (!piLocalApi) return
  try { piSetup.raw = await piLocalApi.piSetupStatus() } catch { piSetup.raw = null }
}
export async function runPiSetup(call, doneText) {
  if (piSetup.busy) return
  piSetup.busy = true; piSetup.confirm = false; sayPiSetup('')
  try { piSetup.raw = await call(); sayPiSetup(doneText) } catch (e) { sayPiSetup(piSetupError(e), true) } finally { piSetup.busy = false }
}
if (!info.shot) void reloadReleases()
let launchPrefsRead = false
export const launchPrefsUnread = ref(false)
export async function loadLaunchPrefs(still = () => true) {
  if (!launchSetupApi) return false
  try {
    const read = normalizeLaunchPrefs(await launchSetupApi.launchPrefsGet())
    if (still()) Object.assign(launchPrefs, read)
    launchPrefsRead = true
  } catch (e) {
    console.info('[ASN] 讀不到啟動設定', String(e?.message ?? e))
    launchPrefsRead = e?.code === 'settings:corrupt'
  }
  launchPrefsUnread.value = !launchPrefsRead
  return launchPrefsRead
}
export const ensureLaunchPrefs = async () => launchPrefsRead || await loadLaunchPrefs()
export function defaultCwdAllowFromCli() {
  return cwdChoices({ allow: [], recent: localCwds(launchPrefs.recentCwd, platformOf(info.node)) })
}
export const launchMsg = ref('')
export async function saveLaunchPrefs(change) {
  if (!launchSetupApi) return
  if (!(await ensureLaunchPrefs())) { launchMsg.value = LAUNCH_PREFS_UNREAD; return }
  const next = change(launchPrefs)
  const before = Object.fromEntries(Object.keys(next).map(k => [k, launchPrefs[k]]))
  Object.assign(launchPrefs, next)
  try { await launchSetupApi.launchPrefsSet(launchPrefsToSave(launchPrefs)); launchMsg.value = '' } catch (e) {
    console.info('[ASN] launch prefs', e.message)
    Object.assign(launchPrefs, before)
    launchMsg.value = t('settings.security_not_saved', { why: plainMessage(e) })
    return
  }
  await loadLaunchPrefs()
}
export const remoteControlMsg = ref('')
export async function setRemoteControl(on) {
  if (!launchSetupApi) return
  try { await authApi.setAccountSecurity('remote_control', on === true); launchPrefs.claudeRemoteControl = on === true; remoteControlMsg.value = '' } catch (e) { console.info('[ASN] remote control', e.message); remoteControlMsg.value = t('settings.security_not_saved', { why: plainMessage(e) }) }
}
export const cwdReason = rawMessage
export async function addLaunchCwd() {
  launchCwdMsg.value = ''
  const before = [...launchPrefs.cwdAllow]
  try {
    const p = await launchSetupApi.launchCwdBrowse()
    if (!p) return
    await loadLaunchPrefs()
    if (hasCwd(before, p)) launchCwdMsg.value = '這個資料夾已經在清單裡'
    else stateLog.cwdAdded(p)
  } catch (e) { console.info('[ASN] 加入工作資料夾', cwdReason(e)); stateLog.cwdRejected('加入', cwdReason(e)); launchCwdMsg.value = `加入資料夾沒有成功：${cwdReason(e)}` }
}
export async function addSuggestedCwd(p) {
  launchCwdMsg.value = ''
  if (!(await ensureLaunchPrefs())) { launchCwdMsg.value = LAUNCH_PREFS_UNREAD; return }
  try { await launchSetupApi.launchCwdAdd(p); stateLog.cwdAdded(p); await loadLaunchPrefs() } catch (e) {
    console.info('[ASN] 加入建議資料夾', cwdReason(e))
    stateLog.cwdRejected('加入', cwdReason(e))
    launchCwdMsg.value = `加入資料夾沒有成功：${cwdReason(e)}`
  }
}
export async function removeLaunchCwd(p) {
  launchCwdMsg.value = ''
  try { launchPrefs.cwdAllow = await launchSetupApi.launchCwdRemove(p); stateLog.cwdRemoved(p); await loadLaunchPrefs() } catch (e) {
    console.info('[ASN] 移除工作資料夾', cwdReason(e))
    stateLog.cwdRejected('移除', cwdReason(e))
    launchCwdMsg.value = `移除沒有成功：${cwdReason(e)}`
    await loadLaunchPrefs()
  }
}
// 設定頁「已安裝的工具」的版本與登入狀態（#1548 ④）：打開啟動設定時查一次，「重新檢查」略過快取
export const cliStatus = ref({})
export const cliStatusBusy = ref(false)
let cliStatusAgain = false   // 查的途中又按了「重新檢查」：這一輪查完再用「略過快取」補查一次，不吞掉那一下
export const refreshCliStatus = async (force = false) => {
  if (!launchSetupApi) return
  if (cliStatusBusy.value) { if (force) cliStatusAgain = true; return }
  cliStatusBusy.value = true
  try {
    const r = await launchSetupApi.cliStatus(force)
    const map = {}
    for (const t of r?.tools ?? []) map[t.id] = t
    cliStatus.value = map
    stateLog.aiCliStatus(r?.tools)
  } catch (e) { console.info('[ASN] cli status failed', e?.message ?? e); cliStatus.value = {} }   // 查不到：畫面顯示「暫時查不到」，原因只進記錄
  finally { cliStatusBusy.value = false }
  if (cliStatusAgain) { cliStatusAgain = false; await refreshCliStatus(true) }
}
// Claude 那一列的「進行安裝／進行更新」（#1548 ⑤）：旗標與冒煙掛勾 __smokeLaunchInstallBtn 都在 lib/core/flags.mjs 的 launchInstallOn
export const toolInstall = createToolInstall({
  reactive,
  install: id => launchSetupApi.cliInstall(id),
  refresh: () => Promise.all([refreshCliTools(), refreshCliStatus(true)]),   // 完成（成功或失敗）後自動重跑狀態檢查
  log: (m, raw) => console.info('[ASN]', m, raw),   // 原文只進記錄，畫面只顯示白話
})
