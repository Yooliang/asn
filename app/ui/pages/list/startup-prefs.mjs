import { applySkin, normalizeSkin } from '../../lib/settings/skin.mjs'
import { createReleasesLoader, rereadReleases } from '../../lib/update/releases.mjs'
import { createUpdateFeed } from '../../lib/update/update-feed.mjs'
import { notify } from '../../lib/notice/notify.mjs'
import { normalizeNowPlaying } from '../../lib/roster/now-playing.mjs'
import { myStatusOf } from '../../lib/partner/partner-status.mjs'
import { normalizeClose, normalizeFrame, notifyFromSaved } from '../../lib/settings/prefs.mjs'
import { createBrowserNotify } from '../../lib/notice/browser-notify.mjs'
import {
  authApi, autostartApi, bridgeApi, emit, onUiScale, settingsApi, updateApi, shellApi, store
} from '../../lib/core/tauri.mjs'
import { caps, initShellFrame as initFrame, isWeb } from '../../shells/current-shell.mjs'
import { createSaveHealth } from '../../lib/settings/save-health.mjs'
import { normalizeUiScale } from '../../lib/settings/ui-scale.mjs'
import { rememberSaved } from '../../lib/settings/settings-changed.mjs'
import { clampCompactN, clampCompactQuota } from '../../lib/settings/compact-handoff.mjs'
import { ONBOARD_STORE, markOnboarded, planOnboarding } from '../../lib/onboard/onboard.mjs'
import { isPinned as chatIsPinned, normalizePins, togglePin } from '../../lib/chat/chat-pins.mjs'
import { normalizeProjects, projectView } from '../../lib/roster/projects.mjs'
import { createProjectsSync } from '../../lib/roster/projects-sync.mjs'
import { createPinsSync } from '../../lib/chat/pins-sync.mjs'
import { createListPace } from '../../lib/core/paced-query.mjs'
import { SYNC_SLOW_MS } from '../../lib/core/sync-loop.mjs'
import { loadMovedMe } from '../../lib/mobile/legacy-phone-prefs.mjs'
import { accountMark, chatsOfAccount, ownedByOther } from '../../lib/account/account-switch.mjs'
import { createDeviceSync } from '../../lib/device/device-sync.mjs'
import { deviceFieldsFromSaved } from '../../lib/device/device-order.mjs'
import {
  CHECK_MS, autoCheckFromSaved, createCheckRetry, initialUpdateState, manualResultText, updateFailText, withAvailable, withFailure,
  withHidden, withInstalling
} from '../../lib/update/update.mjs'
import { reloadOnly } from '../../parts/update-panel.mjs'
import { siteApi } from './ops-transport.mjs'
import { mountWebLogin } from './web-login-mount.mjs'
import { mountWebOther } from './web-other-mount.mjs'
import { mountWebName } from './web-name-mount.mjs'
import { oneAtATime } from '../../lib/notice/one-sound.mjs'
import { listScreen, listVisible } from './list-screen.mjs'
import { trimmed, uniqueStrings } from '../../lib/core/value.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'

export const CONN_LABEL = { connecting: '連線中…', on: '已連線', off: '連線中斷，重試中' }

// ---------- 音效（WebAudio 合成） ----------
let audioCtx = null
function actx() {
  if (!audioCtx) { try { audioCtx = new AudioContext() } catch { return null } }
  if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {})
  return audioCtx
}
function tone(freq, start, dur, type = 'sine', gain = 0.16) {
  const a = actx(); if (!a || (isWeb && a.state !== 'running')) return
  const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + start
  o.type = type; o.frequency.value = freq
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(gain, t + 0.01)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g).connect(a.destination)
  o.start(t); o.stop(t + dur + 0.05)
}
export const wakeSounds = () => { actx() }
export const SOUNDS = oneAtATime({
  login: () => { tone(659, 0, 0.35); tone(988, 0.14, 0.7) },
  msg: () => { tone(1175, 0, 0.18, 'triangle', 0.14); tone(880, 0.1, 0.32, 'triangle', 0.14) },
  file: () => { tone(784, 0, 0.14); tone(1047, 0.12, 0.14); tone(1319, 0.24, 0.4) },
  nudge: () => { for (let i = 0; i < 7; i++) tone(95 + (i % 2) * 35, i * 0.07, 0.09, 'square', 0.05) },
})

export const info = reactive(await shellApi.startupInfo())
export const tabTitleBase = `Agent Sync Network Messenger (${info.version})`
document.title = tabTitleBase
if (info.shot) {
  const logFe = (level, msg) => shellApi.shotFrontendLog(level, msg).catch(() => {})
  window.onerror = (msg, src, line, col, err) => { logFe('error', `${msg} @ ${src}:${line}:${col} ${err?.stack ?? ''}`) }
  window.onunhandledrejection = e => logFe('error', e.reason?.stack ?? e.reason ?? 'unhandled rejection')
}
if (info.needs_login) {
  if (isWeb) await mountWebLogin()
  else location.replace('../login/login.html')
  await new Promise(() => {})
}
const mark = isWeb && !info.error && !info.shot ? await accountMark(authApi.status) : ''
export const chatsStore = chatsOfAccount(store('chats'), mark)
if (await ownedByOther(store('chats'), mark)) {
  mountWebOther()
  await new Promise(() => {})
}
if (!info.needs_login && !info.error && !info.shot) {
  const plan = await planOnboarding({ store: store(ONBOARD_STORE), status: authApi.status, accountInfo: authApi.accountInfo, startup: info, device: !isWeb })
  if (isWeb && plan.unknown && (await authApi.status().catch(e => { console.info('[ASN] 網頁啟動讀名字後確認登入狀態失敗', String(e?.message ?? e)); return null }))?.signed_in !== true) {
    await mountWebLogin()
    await new Promise(() => {})
  }
  if (plan.steps.length && isWeb) {
    const signedIn = await mountWebName({ auth: authApi, finish: () => markOnboarded(store(ONBOARD_STORE)) })
    if (!signedIn) {
      await mountWebLogin()
      await new Promise(() => {})
    }
  } else if (plan.steps.length) {
    location.replace('../onboard/onboard.html')
    await new Promise(() => {})
  }
}
if (info.error) {
  document.body.textContent = `ASN 無法啟動：${info.error}`
  throw new Error(info.error)
}
export const saveHealth = createSaveHealth({ reactive })
export const meStore = saveHealth.watchStore('me', store('me'))
export const savedMe = await loadMovedMe(meStore)
rememberSaved(meStore, savedMe)
export const devPrefs = reactive(deviceFieldsFromSaved(savedMe))
export const chatPins = ref(normalizePins(savedMe.chatPins))
export const chatPinsOwner = ref(trimmed(savedMe.chatPinsOwner))
export const isChatPinned = id => chatIsPinned(chatPins.value, id)
export function togglePinChat(id, gone = null) {
  const r = togglePin(chatPins.value, id, Date.now(), gone)
  if (r.ok) chatPins.value = r.state
  else notify('page_failed', { text: r.text })
}
export const projects = ref(normalizeProjects(savedMe.projects))
export const projectsOwner = ref(trimmed(savedMe.projectsOwner))
export const projectOrder = ref(uniqueStrings(savedMe.projectOrder))
export const setProjectOrder = list => { projectOrder.value = uniqueStrings(list) }
export const projectsShown = computed(() => projectView(projects.value, projectOrder.value))
export const listPace = createListPace({ restHidden: caps.push === true })
const syncPace = ms => listPace.ms(ms, SYNC_SLOW_MS)
const signedIn = async () => (await authApi.status().catch(() => null))?.signed_in === true
export const devSync = createDeviceSync({ prefs: devPrefs, api: { get: authApi.getDevicePrefs, set: authApi.setDevicePrefs }, canSync: signedIn, paceMs: syncPace, shown: listVisible, onVisible: listScreen.onVisibility })
watch(devPrefs, () => devSync.noteLocal(), { deep: true })
if (!info.shot) devSync.start()
const pinsSync = createPinsSync({ getPins: () => chatPins.value, setPins: s => { chatPins.value = s }, getOwner: () => chatPinsOwner.value, setOwner: id => { chatPinsOwner.value = id }, api: { get: authApi.getChatPins, set: authApi.setChatPins }, canSync: signedIn, paceMs: syncPace, shown: listVisible, onVisible: listScreen.onVisibility })
watch(chatPins, () => pinsSync.noteLocal(), { deep: true })
if (!info.shot) pinsSync.start()
const projectsSync = createProjectsSync({ getProjects: () => projects.value, setProjects: s => { projects.value = s }, getOwner: () => projectsOwner.value, setOwner: id => { projectsOwner.value = id }, api: { get: authApi.getProjects, set: authApi.setProjects }, canSync: signedIn, paceMs: syncPace, onText: text => notify('page_failed', { text }), shown: listVisible, onVisible: listScreen.onVisibility })
watch(projects, () => projectsSync.noteLocal(), { deep: true })
if (!info.shot) projectsSync.start()
listPace.onTurn(() => { devSync.wake(); pinsSync.wake(); projectsSync.wake() })
listPace.onChanged('device_prefs', () => devSync.wake())
listPace.onChanged('chat_pins', () => pinsSync.wake())
listPace.onChanged('projects', () => projectsSync.wake())
export const me = reactive({ psm: '', status: 'online', ...savedMe.me, nick: info.window_name })
me.status = myStatusOf(me.status)
export const notifyPrefs = ref(notifyFromSaved(savedMe))
export const browserNotify = createBrowserNotify({ reactive })
export const skin = ref(applySkin(savedMe.skin))
watch(skin, v => { applySkin(v); void emit('asn:skin', normalizeSkin(v)) })
export const frame = ref(normalizeFrame(savedMe.frame))
export const uiScale = ref(normalizeUiScale(savedMe.uiScale))
onUiScale(v => { uiScale.value = normalizeUiScale(v) })
await initFrame()
export const closeTo = ref(normalizeClose(savedMe.closeTo))
export const trayOk = ref(true)
export const showNowPlaying = ref(normalizeNowPlaying(savedMe.showNowPlaying))
export const nowPlaying = ref('')
export const autoAddClaude = ref(true)
export const autostart = reactive({ supported: false, on: false, busy: false, blocked: '', note: '' })
export const guard = reactive({ supported: false, on: false, busy: false, paused: '', blocked: '' })
export const applyGuard = v => { if (v) Object.assign(guard, { supported: v.supported === true, on: v.on === true, paused: String(v.paused ?? ''), blocked: String(v.blocked ?? '') }) }
try {
  if (caps.tray) {
    await settingsApi.setCloseToTray(closeTo.value === 'tray')
    trayOk.value = await settingsApi.trayAvailable()
  }
  autostart.supported = caps.autostart && await autostartApi.supported()
  if (autostart.supported) {
    autostart.on = await autostartApi.get()
    autostart.blocked = (await autostartApi.blocked().catch(() => null)) || ''
    autostart.note = (await autostartApi.note().catch(() => null)) || ''
  }
} catch (e) { console.warn('[ASN] 系統匣或自動啟動的現況讀不到', e) }
if (caps.guard) settingsApi.guardGet().then(applyGuard).catch(e => console.warn('[ASN] 自動重開的現況讀不到', e))
export const bridge = reactive({ enabled: false, running: false, legacy: false, takeoverAllowed: false, remoteLaunch: false, autoResume: true, compactHandoff: true, compactN: 3, compactQuotaPct: 98, screenWatch: true, statusNudge: true, permPhone: true, mobileView: true, termServer: true, termServerSupported: false, termServerMissing: false, termServerFixed: false, termFetch: '', termFetchKind: '', termFetchDetail: '', keyProtection: '', termServerActive: true, termServerWhy: '', envNotice: '', termServerLocked: false, termServerBackground: 0, unaddressedTo: '', unaddressedMissing: false, error: '', failAt: '', busy: false, confirm: false, shown: false })
export const applyBridgeStatus = (s, failed = '') => {
  Object.assign(bridge, { enabled: s.enabled === true, running: s.running === true, legacy: s.legacy === true, takeoverAllowed: s.takeover_allowed === true, remoteLaunch: s.remote_launch === true, autoResume: s.auto_resume !== false, compactHandoff: s.compact_handoff !== false, compactN: clampCompactN(s.compact_handoff_n, 3), compactQuotaPct: clampCompactQuota(s.compact_handoff_quota_pct, 98), screenWatch: s.screen_watch !== false, statusNudge: s.status_nudge !== false, permPhone: s.perm_phone !== false, mobileView: s.mobile_view !== false, termServer: s.term_server !== false, termServerSupported: s.term_server_supported === true, termServerMissing: s.term_server_missing === true, termServerFixed: s.term_server_fixed === true, termFetch: typeof s.term_fetch === 'string' ? s.term_fetch : '', termFetchKind: typeof s.term_fetch_kind === 'string' ? s.term_fetch_kind : '', termFetchDetail: typeof s.term_fetch_detail === 'string' ? s.term_fetch_detail : '', keyProtection: typeof s.key_protection === 'string' ? s.key_protection : '', termServerActive: s.term_server_active !== false, termServerWhy: typeof s.term_server_why === 'string' ? s.term_server_why : '', termServerLocked: s.term_server_locked === true, termServerBackground: Number.isInteger(s.term_server_background) ? s.term_server_background : 0, unaddressedTo: typeof s.unaddressed_to === 'string' ? s.unaddressed_to : '', unaddressedMissing: s.unaddressed_missing === true, error: failed || s.error || '', shown: true })
}
try { if (caps.bridge) applyBridgeStatus(await bridgeApi.status()) } catch (e) { console.warn('[ASN] 收發信的現況讀不到', e) }
export const autoCheck = ref(autoCheckFromSaved(savedMe.autoUpdate))
export const upd = reactive({ ...initialUpdateState(), checking: false, manual: '', lastCheck: 0, checkErr: '' })
export const { releases, reload: reloadReleases } = createReleasesLoader(f => siteApi.siteReleases(f), () => info.shot)
export const updateFeed = createUpdateFeed(() => siteApi.updateFeed(), releases, () => info.shot)
export const setUpd = next => Object.assign(upd, next)
const checkRetry = createCheckRetry({ run: () => { if (autoCheck.value) void checkUpdate() } })
export const checkUpdate = async (manual = false) => {
  if (!caps.shellSelfUpdate && !reloadOnly(caps)) return
  if (info.shot || upd.checking || upd.phase === 'installing') return
  upd.checking = true
  if (manual) upd.manual = '檢查中…'
  try {
    const found = await updateApi.check()
    setUpd(withAvailable(upd, found, manual))
    upd.lastCheck = Date.now(); upd.checkErr = ''
    checkRetry.ok()
    if (manual) upd.manual = manualResultText(found, info.version)
  } catch (e) {
    upd.checkErr = updateFailText(e)
    if (manual) upd.manual = upd.checkErr
    else checkRetry.failed()
  } finally { upd.checking = false }
}
export const installUpdate = async () => {
  if (upd.phase === 'installing') return
  if (reloadOnly(caps)) return void await updateApi.install()
  setUpd(withInstalling(upd))
  try { await updateApi.install() } catch (e) { setUpd(withFailure(upd, updateFailText(e))) }
}
export const hideUpdateBar = () => setUpd(withHidden(upd))
export const refreshReleases = () => rereadReleases(releases, f => siteApi.siteReleases(f))
if (!info.shot) {
  setInterval(() => { void refreshReleases(); if (autoCheck.value) void checkUpdate() }, CHECK_MS)
  if (autoCheck.value) void checkUpdate()
}
