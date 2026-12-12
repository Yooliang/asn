// list.js 的「音效、啟動資訊、偏好設定、更新檢查」（#2479 清債，只搬不改）：原本在 list.js 第 138～282 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { applySkin, normalizeSkin } from '../../lib/settings/skin.mjs'
import { createReleasesLoader, loadReleases } from '../../lib/update/releases.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import { normalizeNowPlaying } from '../../lib/roster/now-playing.mjs'
import { normalizeClose, normalizeFrame, notifyFromSaved } from '../../lib/settings/prefs.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import {
  authApi, autostartApi, bridgeApi, emit, settingsApi, updateApi, shellApi, store
} from '../../lib/core/tauri.mjs'
import { caps, initShellFrame as initFrame } from '../../shells/current-shell.mjs'
import { clampCompactN } from '../../lib/settings/compact-handoff.mjs'
import { ONBOARD_STORE, planOnboarding } from '../../lib/onboard/onboard.mjs'
import { isPinned as chatIsPinned, normalizePins, togglePin } from '../../lib/chat/chat-pins.mjs'
import { createPinsSync } from '../../lib/chat/pins-sync.mjs'
import { createDeviceSync } from '../../lib/device/device-sync.mjs'
import { deviceFieldsFromSaved } from '../../lib/device/device-order.mjs'
import {
  CHECK_MS, autoCheckFromSaved, initialUpdateState, manualResultText, withAvailable, withFailure,
  withInstalling
} from '../../lib/update/update.mjs'
import { siteApi } from './ops-transport.mjs'
import { listScreen, listVisible } from './list-screen.mjs'
import { reactive, ref, watch } from './boot.mjs'

export const CONN_LABEL = { connecting: '連線中…', on: '已連線', off: '連線中斷，重試中' }

// ---------- 音效（WebAudio 合成） ----------
let audioCtx = null
function actx() {
  if (!audioCtx) { try { audioCtx = new AudioContext() } catch { return null } }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
  return audioCtx
}
function tone(freq, start, dur, type = 'sine', gain = 0.16) {
  const a = actx(); if (!a) return
  const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + start
  o.type = type; o.frequency.value = freq
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(gain, t + 0.01)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g).connect(a.destination)
  o.start(t); o.stop(t + dur + 0.05)
}
export const SOUNDS = {
  login: () => { tone(659, 0, 0.35); tone(988, 0.14, 0.7) },
  msg: () => { tone(1175, 0, 0.18, 'triangle', 0.14); tone(880, 0.1, 0.32, 'triangle', 0.14) },
  file: () => { tone(784, 0, 0.14); tone(1047, 0.12, 0.14); tone(1319, 0.24, 0.4) },
  nudge: () => { for (let i = 0; i < 7; i++) tone(95 + (i % 2) * 35, i * 0.07, 0.09, 'square', 0.05) },
}

export const info = reactive(await shellApi.startupInfo())   // 響應式：改設備名後就地更新，不重載頁面
document.title = `Agent Sync Network Messenger (${info.version})`
if (info.shot) {
  const logFe = (level, msg) => shellApi.shotFrontendLog(level, msg).catch(() => {})
  window.onerror = (msg, src, line, col, err) => { logFe('error', `${msg} @ ${src}:${line}:${col} ${err?.stack ?? ''}`) }
  window.onunhandledrejection = e => logFe('error', e.reason?.stack ?? e.reason ?? 'unhandled rejection')
}
if (info.needs_login) {
  // 沒有節點金鑰（新電腦）：轉到登入畫面，登入後自動建立節點並重新啟動
  location.replace('../login/login.html')
  await new Promise(() => {})
}
// 登入後第一次進來：先走首次登入引導（帳號名稱＋設備名稱）；旗標已設、帳號與設備都有名字、沒登入、取不到帳號資料都直接往下
if (!info.needs_login && !info.error && !info.shot) {
  const plan = await planOnboarding({ store: store(ONBOARD_STORE), status: authApi.status, accountInfo: authApi.accountInfo, startup: info })
  if (plan.steps.length) {
    location.replace('../onboard/onboard.html')
    await new Promise(() => {})
  }
}
if (info.error) {
  document.body.textContent = `ASN 無法啟動：${info.error}`
  throw new Error(info.error)
}
export const meStore = store('me')
export const savedMe = (await meStore.load()) ?? {}
// 設備頁籤的手動順序與手動顯示的隱藏設備（asn-me.json 的 deviceOrder／deviceShown；舊存檔沒有＝維持自動規則）。目前只存本機，手機各自存自己的
export const devPrefs = reactive(deviceFieldsFromSaved(savedMe))
// 對話釘選（#1479）：目前只存本機（asn-me.json 的 chatPins），格式就是之後帳號層同步要用的那一份 { pins, unpinned, rev }
export const chatPins = ref(normalizePins(savedMe.chatPins))
export const isChatPinned = id => chatIsPinned(chatPins.value, id)
export function togglePinChat(id) {
  const r = togglePin(chatPins.value, id)
  if (r.ok) chatPins.value = r.state
  else showResult('fail', r.text, { at: 'list' })   // 滿 50 個：名單區下緣的結果提示說明，不動原本的釘選
}
// 設備順序同步到帳號層（lib/device/device-sync.mjs）：有登入才同步，整份以 rev 較新的為準；沒登入或後台還沒部署就只用本機檔。--shot 截圖模式不動
export const devSync = createDeviceSync({ prefs: devPrefs, api: { get: authApi.getDevicePrefs, set: authApi.setDevicePrefs }, canSync: async () => (await authApi.status().catch(() => null))?.signed_in === true, shown: listVisible, onVisible: listScreen.onVisibility })
watch(devPrefs, () => devSync.noteLocal(), { deep: true })
if (!info.shot) devSync.start()
// 對話釘選同步到帳號層（lib/chat/pins-sync.mjs）：有登入才同步，後台 rev 是遞增版本號（寫入要＝現有＋1），衝突時在這裡合併重送；沒登入或後台還沒部署就只用本機檔。--shot 截圖模式不動
const pinsSync = createPinsSync({ getPins: () => chatPins.value, setPins: s => { chatPins.value = s }, api: { get: authApi.getChatPins, set: authApi.setChatPins }, canSync: async () => (await authApi.status().catch(() => null))?.signed_in === true, shown: listVisible, onVisible: listScreen.onVisibility })
watch(chatPins, () => pinsSync.noteLocal(), { deep: true })
if (!info.shot) pinsSync.start()
// 暱稱＝視窗名＝對外名字；以 Rust 端現用名為準，不再從存檔讀
export const me = reactive({ psm: '', status: 'online', ...savedMe.me, nick: info.window_name })
// 設備名改名失敗、啟動對齊後的說明：走共用結果提示（kind 由 device-rename 給 ok／fail），手機版 notifyResult 同一寫法
export const nickNotice = (text, kind = 'ok') => showResult(kind, text, { at: 'list' })
export const notifyPrefs = ref(notifyFromSaved(savedMe))   // 通知四開關（舊存檔的 sound 在這裡轉過來）
export const skin = ref(applySkin(savedMe.skin))   // 外觀（lib/settings/skin.mjs）：復古 Aero／現代，存在 me 存檔；套用時也記到本機偏好，其他視窗跟著換
watch(skin, v => { applySkin(v); void emit('asn:skin', normalizeSkin(v)) })   // 其他視窗：storage 事件之外再送一次 Tauri 事件（skin-boot.js 兩條都聽）
export const frame = ref(normalizeFrame(savedMe.frame))   // 視窗外框：自訂（預設，含舊存檔）／Windows 原生；Rust 端開視窗時讀同一份存檔
await initFrame()
// 關閉視窗時：縮到系統匣（預設，含舊存檔）／結束程式；登入時自動啟動以系統上的真實設定為準（不存檔）。程式在 tray.rs
export const closeTo = ref(normalizeClose(savedMe.closeTo))
export const trayOk = ref(true)
export const showNowPlaying = ref(normalizeNowPlaying(savedMe.showNowPlaying))   // 顯示正在聽的歌（預設關；開了 Rust 端才去讀系統媒體、才送出）
export const nowPlaying = ref('')   // 目前正在聽的「歌名 - 歌手」（Rust 端輪詢後推來；沒在聽＝空）
export const autoAddClaude = ref(true)   // Claude 帳號自動加入／回存：固定開啟（Rust 背景工作每分鐘執行，不再有開關）
export const autostart = reactive({ supported: false, on: false, busy: false, blocked: '', note: '' })
// ASN 意外關閉時自動重開（todo-next-191 B1；預設關，以系統上的工作排程為準，不另存）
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
    autostart.note = (await autostartApi.note().catch(() => null)) || ''   // 舊版後端沒有這個指令就沒有提示
  }
} catch { /* 沒有這些指令（舊版後端）就不顯示 */ }
if (caps.guard) settingsApi.guardGet().then(applyGuard).catch(() => { /* 舊版後端沒有這個指令：不顯示 */ })
// 內建收發室橋（預設關）：狀態以 Rust 端為準，不存檔。程式在 bridge/
export const bridge = reactive({ enabled: false, running: false, legacy: false, takeoverAllowed: false, remoteLaunch: false, autoResume: true, compactHandoff: true, compactN: 3, screenWatch: true, permPhone: true, mobileView: true, remoteInput: true, termServer: true, termServerSupported: false, termServerMissing: false, termFetch: '', termFetchKind: '', termFetchDetail: '', keyProtection: '', termServerActive: true, termServerWhy: '', envNotice: '', termServerLocked: false, termServerBackground: 0, unaddressedTo: '', error: '', busy: false, confirm: false, shown: false })
export const applyBridgeStatus = s => {
  Object.assign(bridge, { enabled: s.enabled === true, running: s.running === true, legacy: s.legacy === true, takeoverAllowed: s.takeover_allowed === true, remoteLaunch: s.remote_launch === true, autoResume: s.auto_resume !== false, compactHandoff: s.compact_handoff !== false, compactN: clampCompactN(s.compact_handoff_n, 3), screenWatch: s.screen_watch !== false, permPhone: s.perm_phone !== false, mobileView: s.mobile_view !== false, remoteInput: s.remote_input !== false, termServer: s.term_server !== false, termServerSupported: s.term_server_supported === true, termServerMissing: s.term_server_missing === true, termFetch: typeof s.term_fetch === 'string' ? s.term_fetch : '', termFetchKind: typeof s.term_fetch_kind === 'string' ? s.term_fetch_kind : '', termFetchDetail: typeof s.term_fetch_detail === 'string' ? s.term_fetch_detail : '', keyProtection: typeof s.key_protection === 'string' ? s.key_protection : '', termServerActive: s.term_server_active !== false, termServerWhy: typeof s.term_server_why === 'string' ? s.term_server_why : '', termServerLocked: s.term_server_locked === true, termServerBackground: Number.isInteger(s.term_server_background) ? s.term_server_background : 0, unaddressedTo: typeof s.unaddressed_to === 'string' ? s.unaddressed_to : '', error: s.error || '', shown: true })
}
try { if (caps.bridge) applyBridgeStatus(await bridgeApi.status()) } catch { /* 舊版後端沒有這個指令就不顯示 */ }
// 密碼小幫手（asn-askpass）：git／ssh 要密碼時請 ASN 跳窗收。設定頁「啟動設定」的進階裡顯示設定指令，可複製路徑；ASN 不會自動改環境變數。程式在 askpass/
export const askpassInfo = reactive({ shown: false, path: '', example: '', copied: false })
try {
  const a = caps.hostAgents ? await settingsApi.askpassHelperInfo() : null
  if (a?.path) Object.assign(askpassInfo, { shown: true, path: String(a.path), example: String(a.example || '') })
} catch { /* 舊版後端沒有這個指令就不顯示 */ }
export async function copyAskpassPath() {
  try { await navigator.clipboard.writeText(askpassInfo.path); askpassInfo.copied = true; setTimeout(() => { askpassInfo.copied = false }, 2500) } catch (e) { console.info('[ASN] 複製失敗', e.message) }
}
// 自動更新：啟動與每 6 小時檢查；有新版只在名單上方顯示一條通知，使用者按「更新」才下載安裝（--shot 模式不檢查）。程式在 updater.rs
export const autoCheck = ref(autoCheckFromSaved(savedMe.autoUpdate))
export const upd = reactive({ ...initialUpdateState(), checking: false, manual: '', lastCheck: 0, checkErr: '' })
// 版本更新記錄：從後台公開的 asn_site_releases 讀（Rust 的 site_releases 指令；讀成功的在記憶體留 10 分鐘），讀不到照實說（#462）
export const { releases, reload: reloadReleases } = createReleasesLoader(f => siteApi.siteReleases(f), () => info.shot)
export const setUpd = next => Object.assign(upd, next)
export const checkUpdate = async (manual = false) => {
  if (!caps.shellSelfUpdate) return
  if (info.shot || upd.checking || upd.phase === 'installing') return
  upd.checking = true
  if (manual) upd.manual = '檢查中…'
  try {
    const found = await updateApi.check()
    setUpd(withAvailable(upd, found))
    upd.lastCheck = Date.now(); upd.checkErr = ''
    if (manual) upd.manual = manualResultText(found, info.version)
  } catch (e) {
    upd.checkErr = plainMessage(e)
    if (manual) upd.manual = upd.checkErr
  } finally { upd.checking = false }
}
export const installUpdate = async () => {
  if (upd.phase === 'installing') return
  setUpd(withInstalling(upd))
  try { await updateApi.install() } catch (e) { setUpd(withFailure(upd, plainMessage(e))) }
}
// 背景重讀版本紀錄（別台的「更新」鈕靠它知道最新版號）：不閃「讀取中」，讀不到就留著上一次的
const refreshReleases = async () => {
  if (releases.phase === 'loading') return
  const next = await loadReleases(f => siteApi.siteReleases(f))
  if (next.phase === 'ok') Object.assign(releases, next)
}
if (!info.shot) {
  setInterval(() => { void refreshReleases(); if (autoCheck.value) void checkUpdate() }, CHECK_MS)
  if (autoCheck.value) void checkUpdate()
}
