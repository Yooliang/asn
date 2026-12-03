// 好友名單視窗：同時是整個程式的「樞紐」——AsnCore 跑在這裡，對話視窗與提示視窗只顯示、用事件下指令。
// 關掉這扇＝結束程式（Rust 端處理）。
import { LineIcon } from './lib/line-icons.mjs'
import { capsDesktop } from './shells/caps-desktop.mjs'
export const caps = capsDesktop   // 這個入口的平台能力表（#1763 F1）；目前還沒有元件使用
import { ATTRS_DESKTOP, applyPlatformAttrs } from './shells/platform-attrs.mjs'
applyPlatformAttrs(document.documentElement, ATTRS_DESKTOP)   // data-input／data-layout（#1763 F2）；目前沒有樣式用到
import { listTimeText } from './lib/line-chat.mjs'
import { blockContextMenu } from './lib/nomenu.mjs'
import { AsnCore } from './lib/core.mjs'
import { chatListRows, chatRowsUnread, filterChatRows, lastTrafficAt } from './lib/recent.mjs'
import { lastWords } from './lib/mobile.mjs'
import { applySkin, normalizeSkin, effectiveLook } from './lib/skin.mjs'
import { GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB } from './lib/mobile-guides.mjs'
import { isMergedAway } from './lib/notice.mjs'
import { ADS, AD_MS, FIXED_TABS, TOP_TABS, TOP_TABS_LINE, topOf, goAd, groupHeading, groupRows, moreUnread, nextAd, normalizeTab, AD_PAGE_MS, adImageSrc, adPageUrl, openAdWith, pickAds, prevAd, statusNote } from './lib/tabs.mjs'
import { GUIDES } from './lib/guides.mjs'
import { GuideDoc } from './lib/guide-doc.mjs'
import { buildLogView } from './lib/changelog.mjs'
import { initialReleases, loadReleases, releasesNote } from './lib/releases.mjs'
import { SettingsPanel } from './lib/settings-panel.mjs'
import { openUiLog } from './lib/view-log.mjs'
import { isAboutUrl } from './lib/about-info.mjs'
import { PANEL_KINDS, isPanelTab, normalizePanelSize, panelItem, panelTabId, panelTabItem, panelTitle, splitTabs } from './lib/panels.mjs'
import { AsnDialog } from './lib/dialog.mjs'
import { toolStatusView } from './lib/tool-status.mjs'
import { createToolInstall, installRowView } from './lib/tool-install.mjs'
import { PI_VIA_READY, launchInstallOn } from './lib/flags.mjs'
import { SETTING_CATS, catSummary, normalizeCatKey } from './lib/settings-cats.mjs'
import { DIMS, groupOptions, loadDims, pageTabs, withTabDim } from './lib/dims.mjs'
import { activityRound, withActivity } from './lib/activity.mjs'
import { friendMatchesQuery, normalizeSearchQuery, rosterShownGroups } from './lib/search.mjs'
import { deviceAsn } from './lib/presence.mjs'
import { loadCloudNodes, saveCloudNodes, nextCloudNodes, sameNodes } from './lib/cloud-memory.mjs'
import { createReportScheduler } from './lib/report-reload.mjs'
import { mineFromStatus, nextPollMs, remoteUpdateView } from './lib/remote-update.mjs'
import { emo, hueOf, initial, plain } from './lib/text.mjs'
import { ChatPane } from './lib/chatpane.mjs'
import { errorText as knownError, normalizeView as knownView } from './lib/known-peers.mjs'
import { TermView } from './lib/term-view.mjs'
import { ActionBar } from './lib/actionbar.mjs'
import { AsnButton, AsnNote, AsnToast, showResult } from './lib/ui-kit.mjs'
import { AsnAvatar } from './lib/avatar-badge.mjs'
import { GroupSheet } from './lib/group-sheet.mjs'
import { createGroupFlow } from './lib/group-flow.mjs'
import { copyText, createGroupApi, memberFriendId, roomHue, roomInitial } from './lib/groups.mjs'
import { createCardGate, createRoomHub } from './lib/room-hub.mjs'
import { createRoomPollCounter } from './lib/room-poll-counter.mjs'
import { createRoomBellGate } from './lib/bell-rooms.mjs'
import { isRoomChat, roomChatId, roomIdOf, roomPseudoFriend } from './lib/mobile-rooms.mjs'
import { avatarFor, avatarSrc, isAvatarDataUrl, removeAvatarUpload, uploadAvatarFile, selfAvatarSrc } from './lib/avatar.mjs'
import { avatarFromFile } from './lib/avatar-canvas.mjs'
import { BUBBLES, BUBBLE_LABEL, TOOLBARS, TOOLBAR_LABEL, DP_LABEL, DP_MODES, MODES, MODE_LABEL, normalizeBubble, normalizeDpMode, normalizeLook, normalizeMode, normalizeSize, singlePane, autoFoldSide, sideAutoFolded, switchMode, chatShown, toggleCollapsed } from './lib/merge.mjs'
import { normalizeSession, planRestore, sameSession, snapshotSession, trailingThrottle } from './lib/session.mjs'
import { chatTabSameZone, closeAllChatTabs, closeIdleChatTabs, idleTabIds, withCallState, dropInsertBefore, closeChatTab, closeOtherChatTabs, closeRightChatTabs, isPinned, moveChatTab, normalizePinned, openChatTab, orderTabs, toggleChatPin } from './lib/ctabs.mjs'
import { nowPlayingLine, normalizeNowPlaying } from './lib/now-playing.mjs'
import { CLOSE_CHOICES, CLOSE_LABEL, FRAMES, FRAME_LABEL, normalizeClose, normalizeFrame, totalUnread, notifyFromSaved, notifyPlan, notifyWith } from './lib/prefs.mjs'
import { TERM_CLOSE_KEY, TERM_CLOSE_NOTE, closeTermRun, termBarBlocked, termCloseTitle, termManageItems, composerView, entryLabel, screenText, termFriendId, termFriends, termIdOf, termStartChoices, termStartRequest, timelineAdd, timelineSet } from './lib/term-chat.mjs'
import { ruleSegments as ruleSegs } from './lib/perm-ask.mjs'
import { HOLD_TIP, createPartnerNoticePoller, noticeStillFor, permissionView } from './lib/partner-notice.mjs'
import { createHold } from './lib/hold-press.mjs'
import { createAutoResumePoller, launchNoticeLogPath } from './lib/auto-resume.mjs'
import { SEND_MAX, UNLOCK_TEXT, adoptRequest, answerRequest, candidateRows, createTermPoller, promptKey, sendConfirmView, sendDraftView, sendRequest, sentText, trackHeld, unlockRequest, willSendText } from './lib/term-panel.mjs'
import { plainMessage, termRemoteErrorText } from './lib/plain-errors.mjs'
import { patchWithFallback } from './lib/settings-save.mjs'
import { RESIZE_DIRS, authApi, autostartApi, bindRustEvents, deviceReplaceApi, bridgeApi, cliLoginApi, ctl, emit, initFrame, invoke, knownDeviceApi, linkApi, logViewApi, settingsApi, termRemoteApi, trayApi, updateApi, voiceApi, windowApi, photoApi, remoteInputApi, remoteViewApi, resizeFrom, shellApi, shotApi, store, termViewApi, transport } from './lib/tauri.mjs'
import { installUiLog } from './lib/ui-log.mjs'
import { createStateLog } from './lib/state-log.mjs'
import { RosterFailBar, createRosterFailWatch } from './lib/roster-fail-bar.mjs'
import { SysAlertBar, createSysAlertWatch } from './lib/sys-alert-bar.mjs'
import { PartnerSyncBar, createPartnerSyncWatch } from './lib/partner-sync-bar.mjs'
import { KeylessBar, createKeylessWatch } from './lib/keyless-bar.mjs'
import { ReloginBar, LOGIN_NOT_SAVED_TEXT, LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_DISMISS,ROSTER_CONNECTING_TEXT, ROSTER_LOAD_FAIL_TEXT, createReloginWatch, roomsNoteText } from './lib/relogin-bar.mjs'
import { MODEL_CATALOG, cliInstalled, defaultPartnerName, injectPendingGroups, modelUiRow, pendingFriend, resolvePending } from './lib/partner.mjs'
import { PI_SETUP_TEXT, piSetupError, piSetupView } from './lib/pi-setup.mjs'
import { CONNECT_TEXT, PI_DOC_URL } from './lib/connect-tools.mjs'
import { loadEnvNotice } from './lib/env-notice.mjs'
import { clampCompactN } from './lib/compact-handoff.mjs'
import { CWD_EMPTY_HINT, bumpRecentCwd, clampMaxPerHour, cwdChoices, hasCwd, launchPrefsToSave, mergeCwdLists, normalizeLaunchPrefs, suggestCwds, withPickedCwd } from './lib/launch-prefs.mjs'
import { BUDDY_CONSOLE_LABEL, CONSOLE_QUERY_TIMEOUT_MS, DISPLAY_MODES, consoleReq, engineForProfile, launchDeviceRows, localProfileEngine, launchDisableReason, remoteModelRows, showDisplayModeChoice, foregroundOnlyProfile, withTimeout } from './lib/partner-launch-ui.mjs'
import { placeMenu, placeSubmenu, submenuNext } from './lib/menu-place.mjs'
import { PartnerOpDialog, PartnerOpStrip, createOpRunner, loadOpsContext } from './lib/partner-ops-ui.mjs'
import { createTaskManager, initialState as initialTaskState } from './lib/task-manager.mjs'
import { ACCT_INCOMING_POLL_MS, LAUNCHERS_LIST_POLL_MS, LAUNCH_TRACK_POLL_MS, isAuthDenied, nextLaunchersDelay, shouldRefreshOnBell } from './lib/launcher-poll.mjs'
import { initialOpsCtx, sharedWhy } from './lib/partner-ops.mjs'
import { contextLabel } from './lib/context-usage.mjs'
import { elevatedBadge } from './lib/elevated.mjs'
import { NOTICE_CATS, NOTICE_CAT_ALL, NOTICE_CAT_ICON, NOTICE_CAT_LABEL, NOTICE_ID, NOTICE_TAB, filterNoticeRows, isNoticeFriend, noticeRows, noticeTime, noticeUnreadCount, withoutNoticeItems, withoutNoticeTabs } from './lib/notice.mjs'
import { ARCHIVE_GROUP_KEY, activeFriends, archivedFriends, runArchive, setLocalArchiver, withArchivedGroup } from './lib/archive.mjs'
import { backgroundRestoreNoticeText, collectLaunchFailures, collectLaunchModelUsed, existingPartnerNoticeText, findBackgroundTimeouts, launchFailedNoticeText, launchOkToastText, modelNotAppliedNoticeText, shouldRestoreForeground } from './lib/partner-launch-notify.mjs'
import { launchModelView, pickKeptWhenShown, pickedModel, remoteLaunchModelChoice, usedModelLabel } from './lib/remote-launch-models.mjs'
import { ONBOARD_STORE, planOnboarding } from './lib/onboard.mjs'
import { friendId } from './lib/roster.mjs'
import { canOfferModelSwitch, confirmText, createModelSwitcher } from './lib/model-switch.mjs'
import { WINDOW_LABEL, barSlots, consoleBlock, groupMenuItems, modelViaPartnerOp, partnerMenuItems } from './lib/actionbar.mjs'
import { isPinned as chatIsPinned, normalizePins, pinMenuLabel, pinnedTargets, renamedChatId as renamedPinId, sortPinned, togglePin } from './lib/chat-pins.mjs'
import { createPinsSync } from './lib/pins-sync.mjs'
import { PinDot } from './lib/pin-dot.mjs'
import { vendorIconSvg } from './lib/vendor-icons.mjs'
import { launchModelChoices, vendorRows } from './lib/model-catalog.mjs'
import { createModelLoader } from './lib/local-models.mjs'
import { PI_ONLY_VENDORS, cleanPiModels, piChoiceFor, piLaunchArgs, piVendorState, providerStates } from './lib/pi-models.mjs'
import { MODEL_PICK_ERR, PARTNER_NAME_MAX, PI_ONLY_CHANNELS, PI_REMOTE_VERSION_NOTE, buildLaunchRequest as remoteLaunchRequest, launchPiChoice, launchVendorCards, remotePi } from './lib/mobile-launch.mjs'
import { autoRunFor, localLaunchRequest, loggedOutFromCli, loggedOutFromStates, vendorCards, vendorStatesOf } from './lib/auto-run.mjs'
import { createMic } from './lib/mic.mjs'
import { browserAudio } from './lib/tts-player.mjs'
import { createVoiceUi } from './lib/voice-ui.mjs'
import { watchUpdateProgress } from './lib/progress-events.mjs'
import { watchAccountEvents } from './lib/account-events.mjs'
import { watchInvite, watchNowPlaying, watchBeingViewed } from './lib/notice-events.mjs'
import { createCallBeats } from './lib/call-beats.mjs'
import { startCallPoll } from './lib/call-poll.mjs'
import { isCallActive } from './lib/call-session.mjs'
import { accountLine, codexLine, createAccountsUi } from './lib/claude-accounts.mjs'
import { createQuotaReaders, quotaReadersView } from './lib/quota-readers.mjs'
import { createAgentInstall, installView } from './lib/agent-install.mjs'
import { createReloginFlow, reloginSnap } from './lib/relogin-flow.mjs'
import { buildDeviceTree } from './lib/device-tree.mjs'
import { GUIDE_TEXT, GUIDE_VENDORS, guideReshowVisible, guideRows, guideVisible, loadGuideHidden, localVendorStates, saveGuideHidden, singleFlight } from './lib/new-computer-guide.mjs'
import { NewGuideCard } from './lib/new-computer-guide-view.mjs'
import { splitMachines } from './lib/remote-machines.mjs'
import { accountDeviceRows, nodeLabelOf, rosterQuotaFor, rosterView, selfClaudeQuota } from './lib/account-roster.mjs'
import { setNodePlatforms } from './lib/node-platform.mjs'
import { createDeviceSync } from './lib/device-sync.mjs'
import { createReplaceFlow, newReplaceState, syncAfterReplace } from './lib/device-replace.mjs'
import { deviceFieldsFromSaved, deviceFieldsToSave, isDeviceOnline, moveDevice, pruneRemoved, removeDevice, reorderDevice, restoreDevice, showDevice, visibleRows } from './lib/device-order.mjs'
import { dialogTitle as deviceAcctTitle, dialogView as deviceAcctViewOf, CONFIRM_NOTE as DEVICE_CONFIRM_NOTE, CLOSE_NOTE as DEVICE_CLOSE_NOTE } from './lib/device-acct-dialog.mjs'
import { deviceNameError, deviceNameOf } from './lib/device-known.mjs'
import { alignDeviceName, followSelfRename, renameDeviceFromPage, syncPendingDeviceName } from './lib/device-rename.mjs'
import { createUsageUi } from './lib/usage.mjs'
import { CHECK_MS, autoCheckFromSaved, initialUpdateState, manualResultText, progressPct, progressText, updateNoticeText, withAvailable, withFailure, withInstalling, withProgress, updateStatus } from './lib/update.mjs'
import { AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL, normalizeCfg, shouldAutoSpeak, sttStatusText } from './lib/voice-prefs.mjs'
// 主視窗的 [ASN] 記錄另外寫進機器資料夾的 ui.log（#339），越早裝越好，啟動過程的失敗也記得到
installUiLog({ invoke })

const { createApp, reactive, ref, computed, watch, nextTick, onBeforeUnmount } = Vue
import { MY_STATUS_OPTIONS } from './lib/partner-status.mjs'   // 「我的狀態」下拉的字來自唯一的對照表（#2441）
const CONN_LABEL = { connecting: '連線中…', on: '已連線', off: '連線中斷，重試中' }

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
const SOUNDS = {
  login: () => { tone(659, 0, 0.35); tone(988, 0.14, 0.7) },
  msg: () => { tone(1175, 0, 0.18, 'triangle', 0.14); tone(880, 0.1, 0.32, 'triangle', 0.14) },
  file: () => { tone(784, 0, 0.14); tone(1047, 0.12, 0.14); tone(1319, 0.24, 0.4) },
  nudge: () => { for (let i = 0; i < 7; i++) tone(95 + (i % 2) * 35, i * 0.07, 0.09, 'square', 0.05) },
}

const info = reactive(await shellApi.startupInfo())   // 響應式：改設備名後就地更新，不重載頁面
document.title = `Agent Sync Network Messenger (${info.version})`
if (info.shot) {
  const logFe = (level, msg) => shellApi.shotFrontendLog(level, msg).catch(() => {})
  window.onerror = (msg, src, line, col, err) => { logFe('error', `${msg} @ ${src}:${line}:${col} ${err?.stack ?? ''}`) }
  window.onunhandledrejection = e => logFe('error', e.reason?.stack ?? e.reason ?? 'unhandled rejection')
}
if (info.needs_login) {
  // 沒有節點金鑰（新電腦）：轉到登入畫面，登入後自動建立節點並重新啟動
  location.replace('login.html')
  await new Promise(() => {})
}
// 登入後第一次進來：先走首次登入引導（帳號名稱＋設備名稱）；旗標已設、帳號與設備都有名字、沒登入、取不到帳號資料都直接往下
if (!info.needs_login && !info.error && !info.shot) {
  const plan = await planOnboarding({ store: store(ONBOARD_STORE), status: authApi.status, accountInfo: authApi.accountInfo, startup: info })
  if (plan.steps.length) {
    location.replace('onboard.html')
    await new Promise(() => {})
  }
}
if (info.error) {
  document.body.textContent = `ASN 無法啟動：${info.error}`
  throw new Error(info.error)
}
const meStore = store('me')
const savedMe = (await meStore.load()) ?? {}
// 設備頁籤的手動順序與手動顯示的隱藏設備（asn-me.json 的 deviceOrder／deviceShown；舊存檔沒有＝維持自動規則）。目前只存本機，手機各自存自己的
const devPrefs = reactive(deviceFieldsFromSaved(savedMe))
// 對話釘選（#1479）：目前只存本機（asn-me.json 的 chatPins），格式就是之後帳號層同步要用的那一份 { pins, unpinned, rev }
const chatPins = ref(normalizePins(savedMe.chatPins))
const isChatPinned = id => chatIsPinned(chatPins.value, id)
function togglePinChat(id) {
  const r = togglePin(chatPins.value, id)
  if (r.ok) chatPins.value = r.state
  else showResult('fail', r.text, { at: 'list' })   // 滿 50 個：名單區下緣的結果提示說明，不動原本的釘選
}
// 設備順序同步到帳號層（lib/device-sync.mjs）：有登入才同步，整份以 rev 較新的為準；沒登入或後台還沒部署就只用本機檔。--shot 截圖模式不動
const devSync = createDeviceSync({ prefs: devPrefs, api: { get: authApi.getDevicePrefs, set: authApi.setDevicePrefs }, canSync: async () => (await authApi.status().catch(() => null))?.signed_in === true })
watch(devPrefs, () => devSync.noteLocal(), { deep: true })
if (!info.shot) devSync.start()
// 對話釘選同步到帳號層（lib/pins-sync.mjs）：有登入才同步，後台 rev 是遞增版本號（寫入要＝現有＋1），衝突時在這裡合併重送；沒登入或後台還沒部署就只用本機檔。--shot 截圖模式不動
const pinsSync = createPinsSync({ getPins: () => chatPins.value, setPins: s => { chatPins.value = s }, api: { get: authApi.getChatPins, set: authApi.setChatPins }, canSync: async () => (await authApi.status().catch(() => null))?.signed_in === true })
watch(chatPins, () => pinsSync.noteLocal(), { deep: true })
if (!info.shot) pinsSync.start()
// 暱稱＝視窗名＝對外名字；以 Rust 端現用名為準，不再從存檔讀
const me = reactive({ psm: '', status: 'online', ...savedMe.me, nick: info.window_name })
// 設備名改名失敗、啟動對齊後的說明：走共用結果提示（kind 由 device-rename 給 ok／fail），手機版 notifyResult 同一寫法
const nickNotice = (text, kind = 'ok') => showResult(kind, text, { at: 'list' })
const notifyPrefs = ref(notifyFromSaved(savedMe))   // 通知四開關（舊存檔的 sound 在這裡轉過來）
const skin = ref(applySkin(savedMe.skin))   // 外觀（lib/skin.mjs）：復古 Aero／現代，存在 me 存檔；套用時也記到本機偏好，其他視窗跟著換
watch(skin, v => { applySkin(v); void emit('asn:skin', normalizeSkin(v)) })   // 其他視窗：storage 事件之外再送一次 Tauri 事件（skin-boot.js 兩條都聽）
const frame = ref(normalizeFrame(savedMe.frame))   // 視窗外框：自訂（預設，含舊存檔）／Windows 原生；Rust 端開視窗時讀同一份存檔
await initFrame()
// 關閉視窗時：縮到系統匣（預設，含舊存檔）／結束程式；登入時自動啟動以系統上的真實設定為準（不存檔）。程式在 tray.rs
const closeTo = ref(normalizeClose(savedMe.closeTo))
const trayOk = ref(true)
const showNowPlaying = ref(normalizeNowPlaying(savedMe.showNowPlaying))   // 顯示正在聽的歌（預設關；開了 Rust 端才去讀系統媒體、才送出）
const nowPlaying = ref('')   // 目前正在聽的「歌名 - 歌手」（Rust 端輪詢後推來；沒在聽＝空）
const autoAddClaude = ref(true)   // Claude 帳號自動加入／回存：固定開啟（Rust 背景工作每分鐘執行，不再有開關）
const autostart = reactive({ supported: false, on: false, busy: false, blocked: '' })
// ASN 意外關閉時自動重開（todo-next-191 B1；預設關，以系統上的工作排程為準，不另存）
const guard = reactive({ supported: false, on: false, busy: false, paused: '', blocked: '' })
const applyGuard = v => { if (v) Object.assign(guard, { supported: v.supported === true, on: v.on === true, paused: String(v.paused ?? ''), blocked: String(v.blocked ?? '') }) }
try {
  await settingsApi.setCloseToTray(closeTo.value === 'tray')
  trayOk.value = await settingsApi.trayAvailable()
  autostart.supported = await autostartApi.supported()
  if (autostart.supported) { autostart.on = await autostartApi.get(); autostart.blocked = (await autostartApi.blocked().catch(() => null)) || '' }
} catch { /* 沒有這些指令（舊版後端）就不顯示 */ }
settingsApi.guardGet().then(applyGuard).catch(() => { /* 舊版後端沒有這個指令：不顯示 */ })
// 內建收發室橋（預設關）：狀態以 Rust 端為準，不存檔。程式在 bridge/
const bridge = reactive({ enabled: false, running: false, legacy: false, takeoverAllowed: false, remoteLaunch: false, autoResume: true, compactHandoff: true, compactN: 3, screenWatch: true, permPhone: true, mobileView: true, remoteInput: true, termServer: true, termServerSupported: false, termServerMissing: false, termFetch: '', termFetchKind: '', termFetchDetail: '', keyProtection: '', termServerActive: true, termServerWhy: '', envNotice: '', termServerLocked: false, termServerBackground: 0, unaddressedTo: '', error: '', busy: false, confirm: false, shown: false })
const applyBridgeStatus = s => {
  Object.assign(bridge, { enabled: s.enabled === true, running: s.running === true, legacy: s.legacy === true, takeoverAllowed: s.takeover_allowed === true, remoteLaunch: s.remote_launch === true, autoResume: s.auto_resume !== false, compactHandoff: s.compact_handoff !== false, compactN: clampCompactN(s.compact_handoff_n, 3), screenWatch: s.screen_watch !== false, permPhone: s.perm_phone !== false, mobileView: s.mobile_view !== false, remoteInput: s.remote_input !== false, termServer: s.term_server !== false, termServerSupported: s.term_server_supported === true, termServerMissing: s.term_server_missing === true, termFetch: typeof s.term_fetch === 'string' ? s.term_fetch : '', termFetchKind: typeof s.term_fetch_kind === 'string' ? s.term_fetch_kind : '', termFetchDetail: typeof s.term_fetch_detail === 'string' ? s.term_fetch_detail : '', keyProtection: typeof s.key_protection === 'string' ? s.key_protection : '', termServerActive: s.term_server_active !== false, termServerWhy: typeof s.term_server_why === 'string' ? s.term_server_why : '', termServerLocked: s.term_server_locked === true, termServerBackground: Number.isInteger(s.term_server_background) ? s.term_server_background : 0, unaddressedTo: typeof s.unaddressed_to === 'string' ? s.unaddressed_to : '', error: s.error || '', shown: true })
}
try { applyBridgeStatus(await bridgeApi.status()) } catch { /* 舊版後端沒有這個指令就不顯示 */ }
// 密碼小幫手（asn-askpass）：git／ssh 要密碼時請 ASN 跳窗收。設定頁「啟動設定」的進階裡顯示設定指令，可複製路徑；ASN 不會自動改環境變數。程式在 askpass/
const askpassInfo = reactive({ shown: false, path: '', example: '', copied: false })
try {
  const a = await settingsApi.askpassHelperInfo()
  if (a?.path) Object.assign(askpassInfo, { shown: true, path: String(a.path), example: String(a.example || '') })
} catch { /* 舊版後端沒有這個指令就不顯示 */ }
async function copyAskpassPath() {
  try { await navigator.clipboard.writeText(askpassInfo.path); askpassInfo.copied = true; setTimeout(() => { askpassInfo.copied = false }, 2500) } catch (e) { console.info('[ASN] 複製失敗', e.message) }
}
// 自動更新：啟動與每 6 小時檢查；有新版只在名單上方顯示一條通知，使用者按「更新」才下載安裝（--shot 模式不檢查）。程式在 updater.rs
const autoCheck = ref(autoCheckFromSaved(savedMe.autoUpdate))
const upd = reactive({ ...initialUpdateState(), checking: false, manual: '', lastCheck: 0, checkErr: '' })
// 版本更新記錄：從後台公開的 asn_site_releases 讀（Rust 的 site_releases 指令；讀成功的在記憶體留 10 分鐘），讀不到照實說（#462）
const releases = reactive(initialReleases())
const reloadReleases = async (force = false) => {
  if (info.shot || releases.phase === 'loading') return
  releases.phase = 'loading'
  Object.assign(releases, await loadReleases(f => transport.siteReleases(f), { force }))
}
const setUpd = next => Object.assign(upd, next)
const checkUpdate = async (manual = false) => {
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
const installUpdate = async () => {
  if (upd.phase === 'installing') return
  setUpd(withInstalling(upd))
  try { await updateApi.install() } catch (e) { setUpd(withFailure(upd, plainMessage(e))) }
}
if (!info.shot) {
  setInterval(() => { if (autoCheck.value) void checkUpdate() }, CHECK_MS)
  if (autoCheck.value) void checkUpdate()
}
// 沒登入的提醒條：這台已有節點金鑰、收發信照常，但登入掉了（或選了暫時不登入）時，名單上方說一次；按「知道了」就先不再提，
// 登入之後又掉才會再出現。判斷與元件和手機共用（lib/relogin-bar.mjs，#1764）：收到清掉登入的事件、群組列表回報登入失效、後台回 401 時立刻再查，
// 平常每分鐘看一次登入狀態（取不到就不顯示，不吵人）
let onSignedIn = () => {}   // 設備與帳號那段接上
const reloginWatch = createReloginWatch({ status: () => authApi.status(), canSkipLogin: () => info.can_skip_login === true, reactive, onSignedIn: () => onSignedIn() })
const reloginBar = reloginWatch.st
const dismissReloginBar = reloginWatch.dismiss
const dismissNotSaved = reloginWatch.dismissNotSaved
const goLogin = () => location.replace('login.html')
// 名單傳不上去的橫幅（#2504）：橋連續上傳失敗滿 3 分鐘才會讓 bridgeApi.status 的 roster_fail 變真，恢復就變回假。
// 橋沒有主動推事件，所以每分鐘讀一次（跟登入提醒同節奏，各掛一條計時器）；按「重試」才另外短時間追結果（lib/roster-fail-bar.mjs）
const rosterFailWatch = createRosterFailWatch({ status: () => bridgeApi.status(), retry: () => bridgeApi.retryRoster(), reactive })
const rosterFail = rosterFailWatch.st
const retryRoster = () => void rosterFailWatch.retry()
// 自動發佈的告警沒能送到群組的橫幅（#2440）：只有設了群組、而且寄不出去（後台不接受或試了 24 小時放棄）的那台電腦才會看到；做法同上
const sysAlertWatch = createSysAlertWatch({ status: () => bridgeApi.status(), retry: () => bridgeApi.retrySysAlert(), reactive })
const sysAlert = sysAlertWatch.st
const retrySysAlert = () => void sysAlertWatch.retry()
// 夥伴資料同步不上的橫幅（#2559）：橋連續同步失敗滿 30 分鐘才會讓 partner_sync_fail 變真；做法同上，只有電腦版有
const partnerSyncWatch = createPartnerSyncWatch({ status: () => bridgeApi.status(), retry: () => bridgeApi.retryPartnerSync(), reactive })
const partnerSync = partnerSyncWatch.st
const retryPartnerSync = () => void partnerSyncWatch.retry()
// 舊的內建通道夥伴要重新建立的橫幅（#2479）：清單由橋定時讀出、放在 bridgeApi.status 的 keyless；做法同上，只有電腦版有
const keylessWatch = createKeylessWatch({ status: () => bridgeApi.status(), remove: () => bridgeApi.removeKeyless(), reactive })
const keyless = keylessWatch.st
const removeKeyless = () => void keylessWatch.remove()
if (!info.shot) {
  void reloginWatch.start()
  void rosterFailWatch.refresh()
  void sysAlertWatch.refresh()
  void partnerSyncWatch.refresh()
  void keylessWatch.refresh()
  setInterval(() => void reloginWatch.refresh(), 60_000)
  setInterval(() => void rosterFailWatch.refresh(), 60_000)   // 登入提醒那行有守門測試逐字釘住，不能合併，所以名單橫幅另掛同節奏一條
  setInterval(() => void sysAlertWatch.refresh(), 60_000)   // 同上，系統告警橫幅另掛一條
  setInterval(() => void partnerSyncWatch.refresh(), 60_000)   // 同上，夥伴資料同步橫幅另掛一條
  setInterval(() => void keylessWatch.refresh(), 60_000)   // 同上，舊筆橫幅另掛一條
}
// 遠端更新：名單上別台設備顯示「有新版」時，本人（已登入、設備在同一帳號下）可按「更新」，請那台自己更新（後台留請求、
// 對方 ASN 回報在線時取走並用內建更新器安裝，不經 AI）。remoteMine＝本人帳號下的設備與請求狀態；程式在 account.rs
const remoteMine = ref({}), remoteErr = reactive({})
const refreshRemoteUpd = async () => {
  try { remoteMine.value = mineFromStatus(await updateApi.remoteStatus()) } catch { /* 沒登入、後台還沒部署或連不上：保持上一次的狀態 */ }
}
// 看別台畫面（#597）：只有本人帳號底下的設備才有入口（兩台不是同一個本人時後台也會擋）
const mineViewApi = {
  ...remoteViewApi,
  available: async node => {
    if (!Object.keys(remoteMine.value).length) await refreshRemoteUpd()
    return Object.hasOwn(remoteMine.value, node) ? remoteViewApi.available(node) : false
  },
}
const remoteBtn = node => remoteUpdateView(remoteMine.value, node, !!asnBadge(node)?.outdated, remoteErr[node])
const requestRemoteUpdate = async node => {
  if (remoteBtn(node)?.busy) return
  remoteErr[node] = ''
  remoteRequestedAt = Date.now()
  scheduleRemoteUpd()   // 馬上用 15 秒重排（舊 timer 先清掉）
  remoteMine.value = { ...remoteMine.value, [node]: { state: 'pending', detail: '' } }   // 先顯示「已送出」，失敗再還原
  try { await updateApi.remoteRequest(node) } catch (e) {
    remoteMine.value = { ...remoteMine.value, [node]: null }
    remoteErr[node] = plainMessage(e)
  }
  await refreshRemoteUpd()
  scheduleRemoteUpd()
}
// 輪詢（#2161 F1）：setTimeout 迴圈，間隔由 nextPollMs 決定（進行中 15 秒、平時 5 分鐘、隱藏且沒進行中就暫停）；一個 timer 不疊加
let remoteTimer = null, remoteRequestedAt = 0
const scheduleRemoteUpd = () => {
  clearTimeout(remoteTimer)
  remoteTimer = null
  const ms = nextPollMs(remoteMine.value, { hidden: document.visibilityState === 'hidden', requestedAt: remoteRequestedAt })
  if (ms == null) return
  remoteTimer = setTimeout(async () => { await refreshRemoteUpd(); scheduleRemoteUpd() }, ms)
}
if (!info.shot) {
  void refreshRemoteUpd().then(scheduleRemoteUpd)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshRemoteUpd().then(scheduleRemoteUpd)
    else scheduleRemoteUpd()
  })
}
const dims = reactive(loadDims(savedMe))   // 分頁依（設備／廠商／狀態）與分組依；舊存檔的 groupMode 在這裡轉換

// 視窗模式：分開（每位好友一扇對話視窗）／整合（一個視窗，右邊是對話分頁）。tabs／active 只在整合模式用，不存檔
// 視窗模式、頭像模式（左／右／整合）、文字底色（透明／色彩／自動）三個設定彼此獨立，分離與整合視窗都有效
const pinnedChat = normalizePinned(savedMe.pinnedChat)
// panel＝指引、設定兩個聊天窗目前顯示哪一篇／哪一類（整合模式是右邊的分頁、分離模式是獨立視窗；不存檔）
// 窄視窗只顯示一個窗格時（#1192），使用者按了「返回名單」＝true；從名單開對話或設定就回到 false（切到右邊）。不存檔
const pane = reactive({ showList: false })
const ui = reactive({ mode: normalizeMode(savedMe.winMode), ...normalizeLook(savedMe), tabs: [], active: '', pinnedChat, panel: { guide: '', setting: '' } })
// 實際生效的頭像模式與文字底色（LINE 風格固定、其他外觀照使用者的值）。只用來「讀」；存檔與設定頁仍是 ui.dpMode／ui.bubble 自己的值，不會被洗掉
const lookNow = computed(() => effectiveLook(skin.value, { dpMode: ui.dpMode, bubble: ui.bubble }))
const sizes = reactive({ split: normalizeSize(savedMe.splitSize, 'split'), merged: normalizeSize(savedMe.mergedSize, 'merged'), guide: normalizePanelSize(savedMe.guideSize), setting: normalizePanelSize(savedMe.settingSize) })   // guide／setting＝分離模式兩扇視窗的大小
const winSize = () => ({ w: window.innerWidth, h: window.innerHeight })
let switching = false
// 記住開著的分頁與對話視窗（重啟後回到原狀態）：存在 asn-me.json 的 session。還原完成前不寫新的，免得把上次的狀態蓋成空的
const sess = reactive({ saved: normalizeSession(savedMe.session), ready: false, wins: [], panelWins: [] })
const currentSession = () => snapshotSession({ tabs: withoutNoticeTabs(ui.tabs), active: withoutNoticeTabs([ui.active])[0] ?? '', panel: ui.panel, windows: sess.wins, panelWindows: sess.panelWins }, id => core.friends.get(id))
async function pollOpenWindows() {   // 分開模式開著哪些對話視窗，由 Rust 端的視窗清單為準
  if (!sess.ready || ui.mode !== 'split') { if (sess.wins.length || sess.panelWins.length) { sess.wins = []; sess.panelWins = [] } ; return }
  try {
    const [chats, panels] = await windowApi.openWindows()
    if (JSON.stringify(chats) !== JSON.stringify(sess.wins)) sess.wins = chats
    if (JSON.stringify(panels) !== JSON.stringify(sess.panelWins)) sess.panelWins = panels
  } catch { /* 取不到就維持上次 */ }
}

// 整合模式：只有「目前分頁」且主視窗開著沒最小化才算看得到；分開模式：那段對話自己的視窗開著沒最小化（1 對 1 與群組共用）
// 「通知」對話正在看：左邊選著通知頁籤，或整合模式右邊開著通知內容分頁（主視窗要看得到）。這時新來的通知等於當場看到，
// 不算未讀、不跳提示（跟以前通知開成對話分頁時一樣，西川二審）；分離模式照舊看通知對話視窗
let railTabNow = () => ''   // 名單頁籤的 ref 在下面才建立，建立後換成真的
const noticeOnScreen = () => railTabNow() === 'notice' || (ui.mode === 'merged' && ui.active === NOTICE_TAB)
const chatShownId = async id => (id === NOTICE_ID && noticeOnScreen() ? Boolean(await windowApi.mainVisible()) : chatShown(ui, id, { mainVisible: () => windowApi.mainVisible(), chatVisible: cid => windowApi.chatVisible(cid) }))
const core = new AsnCore({
  transport, store: store('chats'), selfNode: info.node, windowName: info.window_name,
  isChatVisible: chatShownId,
  aliases: info.old_names,
  pollMs: info.poll_ms, rosterMs: info.roster_ms,
  log: m => console.info('[ASN]', m),
})
bindRustEvents(core.hub)   // Rust 事件從 core 訂閱（#2038）；橋只在有人訂閱時才向 Tauri 註冊
if (!info.shot) reloginWatch.attach(core.hub)   // 登入被清掉的事件（#2038 PR-3）
if (!info.shot) watchUpdateProgress(core.hub, { getUpd: () => upd, setUpd, withProgress })   // 更新下載進度（#2038 PR-2）

// ---------- 群組（真人好友與群組）：群組在名單的「群組」分頁，點進去在對話分頁（整合）或對話視窗（分開）聊 ----------
// 群組對話用「假夥伴」接上既有的對話窗：id 是 room:<群組代號>。發言、讀取、同意／拒絕都走 Rust 指令並帶本人簽章
const groupApi = createGroupApi(invoke)
const roomPollCounter = createRoomPollCounter()   // 群組輪詢本機計數（#2161 F3）：每分鐘一行 [ASN] 群組輪詢計數 寫進 ui.log
const hub = createRoomHub({ counter: roomPollCounter, invoke, groupApi, selfNode: info.node, windowName: info.window_name, photos: true, reactive, visible: rid => chatShownId(roomChatId(rid)), onRooms: r => reloginWatch.noteRooms(r), onFail: e => reloginWatch.noteError(e) })   // 只有正在看的群組才標已讀（背景分頁、視窗看不到都不標）
const roomRows = computed(() => hub.rows())
const roomsNote = computed(() => roomsNoteText(hub.st))   // 群組清單原位的說明（讀不到、或登入失效只列得出這台的群組）；正常時是空字串
const roomFriends = computed(() => roomRows.value.map(r => ({ ...roomPseudoFriend(r), unread: r.unread })))
const openedRooms = new Set()   // 開過的群組對話（整合模式的分頁、分開模式的視窗）：這些要持續讀新訊息

const friends = ref([])
// 永久移除的設備：之後又有在線視窗或未讀（活過來了）就自動解除，不論設定頁有沒有開著
watch([() => friends.value, () => devPrefs.deviceRemoved], () => { const next = pruneRemoved(devPrefs.deviceRemoved, friends.value, { selfNode: info.node }); if (next.length !== devPrefs.deviceRemoved.length) devPrefs.deviceRemoved = next }, { deep: true })
const nodeOrder = ref([])
const asnBadge = node => deviceAsn(asnMap.value[node], info.version)
const nodeFacts = ref({})   // 節點 → { createdMs, seenMs }（設備詳情辨認區）
const nodeNames = ref({})   // 節點 → 後台記的設備名（名單每個成員的 name，沒有夥伴的設備也有）
const asnMap = ref({})   // 節點 → 在線的 ASN 視窗（版本與狀態），名單設備分組標題旁的小綠點用
const conn = ref('connecting')
const rosterReady = ref(false)   // 名單讀到過了（新手引導卡要等這個，免得名單還沒到就說這台沒有視窗）
const connWhy = ref('')   // conn 為 off 時的簡短原因（core.connReason）
const sync = () => {
  const s = core.snapshot()
  friends.value = s.friends
  nodeOrder.value = s.nodeOrder
  asnMap.value = s.asn ?? {}
  nodeNames.value = s.nodeNames ?? {}
  nodeFacts.value = s.nodeFacts ?? {}
  conn.value = s.conn
  rosterReady.value = core.rosterLoaded === true
  connWhy.value = s.connWhy ?? ''
  emit('asn:state', { ...s, friends: [...s.friends, ...roomFriends.value], me: { ...me }, ui: { dpMode: lookNow.value.dpMode, bubble: lookNow.value.bubble, toolbar: ui.toolbar, collapsed: ui.collapsed } })   // 獨立對話視窗讀這份：已經是依外觀算好的有效值
}
// 名單的活躍度（#347）：名單每次更新、再加每 30 秒（讓 8 小時門檻與離線去抖會自己到期）算一輪；狀態放在普通 Map，畫面靠 activityTick 重算
let activityPrev = new Map()
const activityTick = ref(0)
function refreshActivity() { activityPrev = activityRound(friends.value, { logOf: id => core.viewOf(id) ?? [], prev: activityPrev }); activityTick.value++ }
const friendsAct = computed(() => { void activityTick.value; return withActivity(friends.value, activityPrev) })
watch(friends, refreshActivity)
setInterval(refreshActivity, 30_000)
const logs = reactive({})   // 整合模式的分頁直接讀這份；分開模式的對話視窗走 asn:log 事件
const pushLog = id => {
  const room = isRoomChat(id)
  const l = room ? hub.view(roomIdOf(id)) : core.viewOf(id)
  logs[id] = l; emit('asn:log', { id, log: l })
  if (room) emit('asn:room', { id, cards: hub.st.cards[roomIdOf(id)] ?? [], note: hub.st.note })
}
// 群組訊息編號（#1530）點了、那一則還沒載入：opts.toSeq＝要往前補載到哪一則；補完推一次記錄（分開模式的對話視窗經 asn:log 先收到）
const roomBack = async (id, seq) => { const r = await hub.loadBack(roomIdOf(id), seq); pushLog(id); return r }
const loadOlder = (id, opts) => (isRoomChat(id) ? (Number.isInteger(opts?.toSeq) ? roomBack(id, opts.toSeq) : Promise.resolve({ more: false, added: 0 })) : core.loadOlder(id))
const tabFriend = id => friends.value.find(f => f.id === id) ?? roomFriends.value.find(f => f.id === id)   // 對話往上捲到頂：載入更舊的信（分開模式的對話視窗經事件請樞紐代跑）

// 設備大頭貼：節點 → data URL。好友顯示用哪張由 avatar.mjs 的規則決定（AI 視窗一律自動產生；名單外的寄件人用他那台設備的圖）
const avatars = ref({})
core.on('avatars', () => {
  avatars.value = core.avatarMap(); emit('asn:avatars', avatars.value)
  // 這台自己設定的大頭貼同步給登入畫面的「上次登入」記憶（只在有圖時寫；Rust 端沒登入過就不動）
  const mine = avatars.value[info.node]
  if (isAvatarDataUrl(mine) && mine !== lastSyncedAvatar) { lastSyncedAvatar = mine; void authApi.setLastAvatar(mine).catch(() => {}) }
})
let lastSyncedAvatar = ''
const avOf = f => avatarSrc(f, { avatars: avatars.value })
const meAv = computed(() => selfAvatarSrc({ selfNode: info.node, windowName: info.window_name, avatars: avatars.value }))

core.on('state', sync)
core.on('renamed',({ from, to }) => { chatPins.value = renamedPinId(chatPins.value, from, to) })   // 名單上同一位夥伴換了名字：釘選跟著搬（#2498 H3）
core.on('log', pushLog)
// 重抓群組列表，並更新開著的群組對話的新訊息與待主持人確認的卡片
const cardGate = createCardGate({ counter: roomPollCounter })
// 哪一聲門鈴要重抓群組清單（#2161 B1）：私信跳過、名單節流、其他照舊
const roomBells = createRoomBellGate({ refresh: () => void refreshRooms('bell'), counter: roomPollCounter })
async function refreshRooms(why = 'other') {
  roomPollCounter.hit(`list:refreshRooms:${why}`)
  roomBells.noteRefresh()
  await hub.refresh()
  // 確認卡片只對看得見的與有變動的群組重抓（#2161 F3）：計時器只看可見的；門鈴看可見＋列有變動的；啟動等其他情況全打
  const cardIds = await cardGate(why, [...openedRooms], { rowOf: id => hub.rowOf(roomIdOf(id)), isVisible: id => chatShownId(id) })
  for (const id of openedRooms) {
    const rid = roomIdOf(id)
    if (!hub.raw(rid)) continue
    await hub.read(rid)
    if (cardIds.has(id)) await hub.loadCards(rid, 'refreshRooms')
    pushLog(id)
  }
  sync()
}

// ---------- 開新夥伴 ----------
const cliTools = ref({})
const remoteLaunchers = ref({})   // node → launcher 摘要
// 別台電腦回報的 pi 模型清單（#443／#444）：有就給「切換模型」的下拉選單，沒有回 null（對話框退回輸入框）
function remotePiModelsFor(node) {
  const pm = remoteLaunchers.value[node]?.pi_models
  return Array.isArray(pm) && pm.length ? async () => pm : null
}
const remoteMachines = ref({})   // node → { platform, launch_closed_reason }（0.2 H2：沒開放時說明怎麼開，或那台自己寫的原因）
watch(remoteMachines, m => setNodePlatforms(m, { node: info.node, phone: false }), { immediate: true })   // 手機還是電腦只有 node-platform.mjs 一份判斷（#1829）
const launchPending = ref([])     // 啟動中列
const launchTrack = ref([])       // { id, node, name, profile } 遠端 launch uuid
const launchNotice = reactive({ open: false, title: '', body: '', logPath: '' })
const launchLogPaths = reactive({ bridgeLog: '', machineDir: '' })
void logViewApi.relayLogPaths().then(p => { if (p) Object.assign(launchLogPaths, p) }).catch(e => console.warn('[ASN] 讀不到記錄路徑', String(e?.message ?? e)))
function showLaunchNotice(notice) {
  Object.assign(launchNotice, { open: true, logPath: launchNoticeLogPath(notice, launchLogPaths.bridgeLog), title: notice.title, body: notice.body })
}
function closeLaunchNotice() { launchNotice.open = false }
// 別台開好了、那台回報了實際型號：右下角提示（不蓋住畫面、幾秒後自己消失；點一下開那位的對話）。顯示名用那台摘要裡的清單查，查不到顯示代號（usedModelLabel 已寫 console）。
// 使用者在設定裡關了「右下角通知」就不跳，只寫 console；提示開不起來也只寫 console，不再退回擋畫面的對話框（這則只是告知，不是要使用者處理的事）
function showLaunchOkToast(ok) {
  const label = usedModelLabel(remoteLaunchers.value[ok.node], ok.modelUsed)
  const t = launchOkToastText(ok.name, label)
  if (notifyPrefs.value.toast === false) { console.info('[ASN] 右下角通知已關閉，不顯示開好的提示', t.title, label); return }
  const cid = friendId(ok.node, ok.name)
  const f = core.friends.get(cid)
  void windowApi.showToast({ cid, title: t.title, line: t.line, status: f?.status ?? 'online', hue: hueOf(cid), dp: initial(ok.name), av: null })
    .catch(e => console.info('[ASN] 開好的提示開不起來', String(e?.message ?? e)))
}
// 別台正在看這台（#597）：一定顯示，不能關，只能按結束。Rust 在傳第一幅之前就會通知這裡
const beingViewed = ref([])
const stopBeingViewed = id => termRemoteApi.viewedStop(id).catch(e => console.info('[ASN] 結束觀看失敗', String(e?.message ?? e)))
// 設定頁「認得的電腦」（#597）：判斷都在 Rust，這裡只讀本機紀錄。第一次記住和金鑰換了的通知由 Rust 寄信，不在這裡
const known = reactive({ peers: [], busy: false, error: '', renameError: '', shown: false, ownFp: '' })
// 這台自己的指紋（唯讀）：本人拿去和手機上顯示的比對。QR Code 不在設定頁：手機要核對時這台自動跳出視窗（#1863，panel.js）
async function loadOwnFp() {
  try { known.ownFp = String(await knownDeviceApi.ownFingerprint() ?? '').slice(0, 16) } catch (e) { console.info('[ASN] 這台的指紋讀不到', String(e?.message ?? e)) }
}
async function refreshKnown() {
  void loadOwnFp()
  try { Object.assign(known, knownView(await knownDeviceApi.list()), { shown: true }) } catch (e) { console.info('[ASN] 認得的電腦讀不到', String(e?.message ?? e)); known.error = knownError(e); known.shown = true }
}
// 允許這支手機替這台登入（#933）：只有這台的設定頁能改，存在這台
async function setKnownLoginOk(node, on) {
  known.busy = true
  try { await knownDeviceApi.setLoginOk(node, on); known.error = ''; await refreshKnown() } catch (e) { console.info('[ASN] 允許替這台登入沒改成', String(e?.message ?? e)); known.error = knownError(e) } finally { known.busy = false }
}
// 新設備第一次連上時「是不是取代舊的」卡片（#1860 H；手機同一份流程 lib/device-replace.mjs）。取代後把後台回寫的「已移除」當成拉到的新版併入，不是本機改完再推
const replaceSt = reactive(newReplaceState())
const replaceFlow = createReplaceFlow({
  state: replaceSt, api: deviceReplaceApi, log: (...a) => console.info(...a),
  beforeReplace: () => devSync.flush(),
  afterReplace: () => syncAfterReplace({ getPrefs: authApi.getDevicePrefs, devSync, refreshRoster: () => core.refreshRoster(), log: (...a) => console.info(...a) }),
})
// 替某台設備改名（名字只有一個、存在後台）：規則與送出都在 Rust，成功後重讀設備列表與認得的電腦
async function renameDevice(node, name) {
  known.busy = true
  let r
  try {
    r = await renameDeviceFromPage(invoke, store(ONBOARD_STORE), { node, name })
    known.renameError = ''
    if (node === info.node) followSelfRename({ info, core, me }, r, nickNotice)   // 改的是這台：本機視窗名 Rust 也換了，畫面就地跟上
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
async function forgetKnown(node) {
  known.busy = true
  try { await knownDeviceApi.forget(node); known.error = ''; await refreshKnown() } catch (e) { console.info('[ASN] 忘記這台失敗', String(e?.message ?? e)); known.error = knownError(e) } finally { known.busy = false }
}
async function openLaunchLogFolder() {
  try { await logViewApi.openMachineLogDir() } catch (e) { console.info('[ASN] 開啟記錄資料夾', e.message) }
}
// 設定頁「檢視記錄」：開 ui.log，開不了就退回開記錄資料夾；說明顯示在設定頁（#339）
const uiLogMsg = ref('')
const launchPrefs = reactive(normalizeLaunchPrefs(null))
// 狀態變動記錄（#2104 B）：第一次記初始、之後只在值變了才記，寫進 ui.log
const stateLog = createStateLog(text => console.info('[ASN]', text))
const launchCwdMsg = ref('')   // 加入／移除資料夾失敗的白話原因，顯示在清單下面（原文進 log）
// 同一時間只偵測一份（連按「重新檢查」、開對話框同時要求，都共用正在跑的那一份）
const refreshCliTools = singleFlight(async () => {
  try {
    const r = await transport.cliDetect()
    const map = {}
    for (const t of r?.tools ?? []) map[t.id] = t
    cliTools.value = map
    stateLog.aiCliDetect(r?.tools)
  } catch (e) { console.info('[ASN] cli detect failed', e.message) }
})
// #380：被後台擋（401／403）就拉長下次查詢的間隔（最長 5 分鐘），查到恢復 60 秒；記錄只在狀態改變時寫一次
let launchersDelay = LAUNCHERS_LIST_POLL_MS
let launchersDenied = false
async function refreshLaunchers() {
  let err = null
  try {
    const body = await transport.launchers()
    const { launchers: map, machines: mach } = splitMachines(body)   // 沒開放（launcher 是 null）的不放進 map，照舊算沒開放
    remoteLaunchers.value = map
    remoteMachines.value = mach
  } catch (e) { err = e }
  const denied = !!err && isAuthDenied(err)
  if (denied !== launchersDenied) console.info('[ASN] 查各電腦啟動設定', denied ? `被後台擋下，改成較長間隔重查：${err.message}` : '恢復正常')
  launchersDenied = denied
  launchersDelay = nextLaunchersDelay(launchersDelay, err)
}
let launchersBellAt = 0
function refreshLaunchersOnBell() {   // 門鈴（寄信也會敲）只在距上次刷新 30 秒以上才順便刷新
  const now = Date.now()
  if (!shouldRefreshOnBell(launchersBellAt, now)) return
  launchersBellAt = now
  void refreshLaunchers()
}
async function launchersLoop() {
  await refreshLaunchers()
  setTimeout(() => void launchersLoop(), launchersDelay)
}
// pi 與 ASN 互通（#240 方案 A）：狀態在後端查；安裝與移除一定要使用者在設定頁按同意才會呼叫，沒有任何自動安裝
const piSetup = reactive({ raw: null, busy: false, confirm: false, msg: '' })
async function loadPiSetup() {
  try { piSetup.raw = await transport.piSetupStatus() } catch { piSetup.raw = null }
}
async function runPiSetup(call, doneText) {
  if (piSetup.busy) return
  piSetup.busy = true; piSetup.confirm = false; piSetup.msg = ''
  try { piSetup.raw = await call(); piSetup.msg = doneText } catch (e) { piSetup.msg = piSetupError(e) } finally { piSetup.busy = false }
}
if (!info.shot) void reloadReleases()   // 啟動時先讀一次（讀成功的 Rust 端留 10 分鐘，之後開設定頁不重抓）
async function loadLaunchPrefs() {
  try {
    const p = normalizeLaunchPrefs(await transport.launchPrefsGet())
    Object.assign(launchPrefs, p)
  } catch (e) { console.info('[ASN] 讀不到啟動設定', String(e?.message ?? e)) }
}
function defaultCwdAllowFromCli() {
  return cwdChoices({ allow: [], recent: launchPrefs.recentCwd })
}
// 存的是 launchPrefs.cwdAllow（使用者真的改過的白名單），不是文字框：白名單是空的時候文字框先顯示「建議資料夾」，
// 以前改個上限、或開新夥伴記最近的資料夾，就會把建議資料夾當成白名單存下去（#1548）。存不進去要讓人看得到
const launchMsg = ref('')
async function saveLaunchPrefs() {
  const prefs = launchPrefsToSave(launchPrefs)   // 上限只寫設定頁改過的 maxPerHourSet；開新夥伴、記最近的資料夾都不寫上限
  try { await transport.launchPrefsSet(prefs); launchMsg.value = '' } catch (e) { console.info('[ASN] launch prefs', e.message); launchMsg.value = `啟動設定沒有存成功：${plainMessage(e)}` }
}
// 工作資料夾清單（#1548 ③）：加入、移除都由後端驗證（存在、是資料夾、不重複、不超過上限），這裡只顯示結果；不再提供自由打字
const cwdReason = e => String(e?.message ?? e)
async function addLaunchCwd() {
  launchCwdMsg.value = ''
  const before = [...launchPrefs.cwdAllow]
  try {
    const p = await transport.launchCwdBrowse()
    if (!p) return
    await loadLaunchPrefs()
    if (hasCwd(before, p)) launchCwdMsg.value = '這個資料夾已經在清單裡'
    else stateLog.cwdAdded(p)
  } catch (e) { console.info('[ASN] 加入工作資料夾', cwdReason(e)); stateLog.cwdRejected('加入', cwdReason(e)); launchCwdMsg.value = `加入資料夾沒有成功：${cwdReason(e)}` }
}
async function addSuggestedCwd(p) {
  launchCwdMsg.value = ''
  const prev = [...launchPrefs.cwdAllow]
  launchPrefs.cwdAllow = [...prev, p]
  try { await transport.launchPrefsSet(launchPrefsToSave(launchPrefs)); stateLog.cwdAdded(p) } catch (e) {
    console.info('[ASN] 加入建議資料夾', cwdReason(e))
    stateLog.cwdRejected('加入', cwdReason(e))
    launchPrefs.cwdAllow = prev
    launchCwdMsg.value = `加入資料夾沒有成功：${cwdReason(e)}`
  }
}
async function removeLaunchCwd(p) {
  launchCwdMsg.value = ''
  try { launchPrefs.cwdAllow = await transport.launchCwdRemove(p); stateLog.cwdRemoved(p) } catch (e) {
    console.info('[ASN] 移除工作資料夾', cwdReason(e))
    stateLog.cwdRejected('移除', cwdReason(e))
    launchCwdMsg.value = `移除沒有成功：${cwdReason(e)}`
    await loadLaunchPrefs()
  }
}
// 設定頁「已安裝的工具」的版本與登入狀態（#1548 ④）：打開啟動設定時查一次，「重新檢查」略過快取
const cliStatus = ref({})
const cliStatusBusy = ref(false)
let cliStatusAgain = false   // 查的途中又按了「重新檢查」：這一輪查完再用「略過快取」補查一次，不吞掉那一下
const refreshCliStatus = async (force = false) => {
  if (cliStatusBusy.value) { if (force) cliStatusAgain = true; return }
  cliStatusBusy.value = true
  try {
    const r = await transport.cliStatus(force)
    const map = {}
    for (const t of r?.tools ?? []) map[t.id] = t
    cliStatus.value = map
    stateLog.aiCliStatus(r?.tools)
  } catch (e) { console.info('[ASN] cli status failed', e?.message ?? e); cliStatus.value = {} }   // 查不到：畫面顯示「暫時查不到」，原因只進記錄
  finally { cliStatusBusy.value = false }
  if (cliStatusAgain) { cliStatusAgain = false; await refreshCliStatus(true) }
}
// Claude 那一列的「進行安裝／進行更新」（#1548 ⑤）：旗標與冒煙掛勾 __smokeLaunchInstallBtn 都在 lib/flags.mjs 的 launchInstallOn
const toolInstall = createToolInstall({
  reactive,
  install: id => transport.cliInstall(id),
  refresh: () => Promise.all([refreshCliTools(), refreshCliStatus(true)]),   // 完成（成功或失敗）後自動重跑狀態檢查
  log: (m, raw) => console.info('[ASN]', m, raw),   // 原文只進記錄，畫面只顯示白話
})
const launchToolRows = computed(() => MODEL_CATALOG.map(m => modelUiRow(m, cliTools.value[m.toolId ?? m.id])))
const partnerModels = computed(() => launchToolRows.value)
// 對話框裡的模型列：本機看偵測到的 CLI；別台設備看那台回報的 profile
const dlgModels = computed(() => (partnerDlg.node && partnerDlg.node !== info.node ? remoteModelRows(remoteLaunchers.value[partnerDlg.node]) : partnerModels.value))
const partnerDlg = reactive({ open: false, node: '', deviceLabel: '', profile: 'claude', name: '', cwd: '', firstMessage: '', busy: false, error: '', modeLabel: '', display: 'foreground', step: 1, piModel: '', vendor: '', model: '' })
const partnerFgOnly = computed(() => partnerDlg.node === info.node && foregroundOnlyProfile(partnerDlg.profile))
// 只選廠牌（#2354）：開法由 autoRunFor 自動決定（手機同一份），畫面上沒有「運行」。
// 選到的廠牌列：一般廠牌照 profile 找；只能經 pi 的廠牌（DeepSeek、MiniMax）profile 都是 pi，所以照 vendor（廠牌 id）找
const dlgRow = computed(() => (partnerDlg.vendor && dlgVendors.value.find(m => m.id === partnerDlg.vendor)) || dlgModels.value.find(m => m.profileId === partnerDlg.profile))
// 經 pi（#351）：這台 pi 列得到哪些模型、各提供者有沒有登入。打開對話框時才向後端查，60 秒內不重查；先拿模型清單，登入狀態晚一點回來再補原因
// done＝兩個都查過了（沒查到之前不標「尚未登入」，不亂說）
const piInfo = reactive({ models: [], providers: {}, at: 0, done: false })
async function loadPiInfo() {
  if (Date.now() - piInfo.at < 60_000) return
  piInfo.at = Date.now()
  try { piInfo.models = cleanPiModels(await transport.piModels()) } catch (e) { console.info('[ASN] pi 模型清單', e?.message ?? e); piInfo.models = [] }
  try { piInfo.providers = providerStates(await transport.piProviders()) } catch (e) { console.info('[ASN] pi 登入狀態', e?.message ?? e); piInfo.providers = {} }
  piInfo.done = true
}
// 這台（或選的那台）確定沒登入的廠牌：{ 廠牌 id: true }；由 setup 裡的 watch 依本機偵測、帳號回報更新（只在拿到新鮮資料時才標）
const dlgLoginOut = ref({})
// 別台設備（D2 #422）：用那台回報的 pi 模型清單（要開放遠端管理），跟手機同一套
const dlgRemote = computed(() => !!partnerDlg.node && partnerDlg.node !== info.node)
const dlgRemoteLauncher = computed(() => (dlgRemote.value ? remoteLaunchers.value[partnerDlg.node] ?? null : null))
const piChoice = computed(() => (dlgRemote.value ? launchPiChoice(dlgRow.value, dlgRemoteLauncher.value) : piChoiceFor(dlgRow.value?.id, piInfo.models, piInfo.providers)))
// 「經 pi」是否就緒的旗標 PI_VIA_READY 在 lib/flags.mjs（含原本的說明）
// 只能經 pi 的廠牌（#351）：永遠列出（#2354），沒有 pi＝尚未安裝、pi 沒登入這家＝尚未登入；遠端開 pi 帶模型還沒做，所以只在選這台時加
const piOnlyRows = computed(() => (PI_VIA_READY && partnerDlg.node === info.node
  ? PI_ONLY_VENDORS.map(v => {
    const s = piVendorState(v.id, piInfo.models, piInfo.providers, { known: piInfo.done && cliInstalled(cliTools.value, 'pi') })
    return { ...v, viaPiOnly: true, profileId: 'pi', toolId: 'pi', mode: 'window', modeLabel: '', installed: cliInstalled(cliTools.value, 'pi') && !s.missing, channels: PI_ONLY_CHANNELS, piLoggedOut: s.loggedOut }
  })
  : []))
const dlgVendors = computed(() => {
  if (dlgRemote.value) return launchVendorCards(dlgRemoteLauncher.value, { loggedOut: dlgLoginOut.value })
  const own = vendorRows(dlgModels.value)
  if (!PI_VIA_READY) return vendorCards(own, { loggedOut: dlgLoginOut.value })
  const piOut = Object.fromEntries(piOnlyRows.value.filter(r => r.piLoggedOut).map(r => [r.id, true]))
  return vendorCards([...own, ...piOnlyRows.value], { loggedOut: { ...dlgLoginOut.value, ...piOut } })
})
// 這個廠牌自動用的開法（手機同一份 autoRunFor）；經 pi 不能用時，原因用 pi 自己回答的（沒登入、這版 pi 沒有、沒列出模型）
const dlgAuto = computed(() => autoRunFor(dlgRow.value, {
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
const modelLoader = createModelLoader({ fetch: a => transport.agentModels(a), vendorLabel: v => (v === 'gemini' ? 'Gemini' : v === 'codex' ? 'Codex' : v), narrow: v => v !== 'codex', onChange: (v, view) => { launchModelViews.value = { ...launchModelViews.value, [v]: view } } })
const remoteModelLoader = createModelLoader({
  where: 'remote', vendorLabel: v => (v === 'gemini' ? 'Gemini' : v),
  fetch: async ({ force, retry }) => { if (force || retry) await refreshLaunchers(); return remoteLaunchers.value[partnerDlg.node] ?? null },
  onChange: (v, view) => { remoteModelViews.value = { ...remoteModelViews.value, [v]: view } },
})
const launchModelOnThisPc = computed(() => partnerDlg.node === info.node)
const launchModelChoice = computed(() => (launchModelOnThisPc.value
  ? launchModelChoices(dlgRow.value?.id, dlgAuto.value.run, { engine: localProfileEngine(partnerDlg.profile, remoteLaunchers.value[info.node]) })
  : remoteLaunchModelChoice(dlgRemoteLauncher.value, dlgRow.value, dlgAuto.value.run)))
const launchModel = computed(() => {
  const c = launchModelChoice.value
  return launchModelView(c, (launchModelOnThisPc.value ? launchModelViews : remoteModelViews).value[c.vendor])
})
watch(() => [partnerDlg.open, partnerDlg.node], () => { modelLoader.reset(); remoteModelLoader.reset(); launchModelViews.value = {}; remoteModelViews.value = {} })
watch(() => [partnerDlg.open, partnerDlg.step, partnerDlg.node, launchModelChoice.value.kind === 'list' ? launchModelChoice.value.vendor : ''], ([open, step, , vendor]) => { if (open && step === 2 && vendor) (launchModelOnThisPc.value ? modelLoader : remoteModelLoader).ensure(vendor) })
function reloadLaunchModels() { const c = launchModelChoice.value; if (c.kind === 'list') void (launchModelOnThisPc.value ? modelLoader : remoteModelLoader).load(c.vendor, { force: true }) }
const launchModelPick = computed(() => pickedModel(launchModel.value, partnerDlg.model))
// 下拉不顯示了（那台的旗標沒了、換了廠牌或開法）：選擇一起清掉。留著的話，送出會一直被「請重新選一次型號」擋下，畫面上卻沒有地方可以重選
watch(() => launchModel.value.show, () => { const kept = pickKeptWhenShown(launchModel.value, partnerDlg.model); if (kept !== partnerDlg.model) partnerDlg.model = kept })
const dlgPiPick = computed(() => dlgAuto.value.run === 'pi' && piChoice.value.ok)
const partnerCanRun = computed(() => dlgAuto.value.ok)
const partnerShowDisplay = computed(() => partnerDlg.node === info.node && showDisplayModeChoice(partnerDlg.profile))
const launchCtx = computed(() => ({ selfNode: info.node, partnerModels: partnerModels.value, remoteLaunchers: remoteLaunchers.value, remoteMachines: remoteMachines.value, friends: friends.value, asn: asnMap.value }))
const launchDeviceRowsList = computed(() => launchDeviceRows(friends.value, { selfNode: info.node, nodeNames: nodeNames.value, nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, removed: devPrefs.deviceRemoved }))
function launchDisableReasonFor(nodeKey) { return launchDisableReason(nodeKey, launchCtx.value) }
// 本機的候選由 Rust 端合併（白名單＋開著的 Claude 視窗＋信任過的資料夾＋最近用過，去重、略過不存在的、最多 15 筆）
const localCwdList = ref([])
async function refreshCwdCandidates() {
  try {
    const r = await transport.launchCwdCandidates()
    localCwdList.value = Array.isArray(r) ? mergeCwdLists([r]) : []
  } catch (e) { console.info('[ASN] 工作資料夾候選', e.message) }
}
const partnerCwdChoices = computed(() => {
  if (partnerDlg.node === info.node) {
    const fallback = cwdChoices({ allow: launchPrefs.cwdAllow.length ? launchPrefs.cwdAllow : defaultCwdAllowFromCli(), recent: launchPrefs.recentCwd })
    return mergeCwdLists([localCwdList.value, fallback])
  }
  return mergeCwdLists([cwdChoices({ allow: remoteLaunchers.value[partnerDlg.node]?.cwd_allow ?? [], recent: launchPrefs.recentCwd })])
})
// 「瀏覽…」：Rust 端開選擇資料夾對話框，選好的已寫進本機白名單；這裡加進候選並選取
async function browsePartnerCwd() {
  partnerDlg.error = ''
  try {
    const p = await transport.launchCwdBrowse()
    if (!p) return
    localCwdList.value = withPickedCwd(localCwdList.value, p)
    partnerDlg.cwd = p
    await loadLaunchPrefs()
    stateLog.cwdAdded(p)
  } catch (e) { partnerDlg.error = plainMessage(e); stateLog.cwdRejected('加入', cwdReason(e)) }
}
function pickPartnerModel(m) {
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
function openPartnerDlg(nodeKey = '') {
  closeLaunchPicker()
  if (!nodeKey || nodeKey === info.node) { void refreshCliTools(); void refreshCliStatus(false) }   // 開這台：順便重新偵測（剛裝好 AI 不用重開 ASN）、再查一次登入（卡片的「尚未登入」）；不等它，結果回來對話框自己更新
  partnerDlg.open = true
  partnerDlg.node = ''
  partnerDlg.deviceLabel = ''
  partnerDlg.error = ''
  partnerDlg.busy = false
  partnerDlg.step = 1
  partnerDlg.firstMessage = ''
  const pre = [nodeKey, info.node].find(k => k && !launchDisableReasonFor(k))
  if (pre) pickPartnerDevice(pre)
}
// 第 1 頁選設備：第 2 頁的廠牌、運行與第 3 頁的資料夾都跟著這台重算
function pickPartnerDevice(nodeKey) {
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
function closePartnerDlg() { partnerDlg.open = false; partnerDlg.error = '' }
// 對話框打開時本機的 CLI 可能還沒查完（本機暫時不能開、沒被預先選起來）：查完後還停在第 1 頁、還沒選設備，就補選本機
watch(launchCtx, () => {
  if (partnerDlg.open && partnerDlg.step === 1 && !partnerDlg.node && !launchDisableReasonFor(info.node)) pickPartnerDevice(info.node)
})
// 第 1 頁設備清單的方向鍵：上下（左右）移到前／後一台能開的設備，焦點跟著走
function partnerDevKey(e) {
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
const partnerCanNext = computed(() => (partnerDlg.step === 1 ? !!partnerDlg.node && !launchDisableReasonFor(partnerDlg.node) : partnerCanRun.value))
function partnerNext() { if (partnerCanNext.value && partnerDlg.step < 3) partnerDlg.step += 1 }
const searchInput = ref(null)
function focusSearch() { searchInput.value?.focus?.() }
const launchPicker = ref(false)
const launchPickerPos = reactive({ x: 0, y: 0 })
const launchPickerEl = ref(null)
const termOpSlotEl = ref(null)   // 終端分頁最下面放夥伴操作狀態列的一格（#1907）
async function openLaunchPicker(e) {
  closeBuddyMenu()
  const r = e?.currentTarget?.getBoundingClientRect?.()
  const origin = { x: r ? r.right - 4 : (e?.clientX ?? 0), y: r ? r.bottom + 2 : (e?.clientY ?? 0) }
  Object.assign(launchPickerPos, origin)
  launchPicker.value = true
  // 「＋」靠視窗右緣：右邊放不下就往左展開、夾在視窗內（#1531：建立／加入群組只剩這個入口，選單不能有一半在視窗外）
  await nextTick()
  const m = launchPickerEl.value?.getBoundingClientRect()
  if (m && launchPicker.value) Object.assign(launchPickerPos, placeMenu(origin, { w: m.width, h: m.height }, { w: window.innerWidth, h: window.innerHeight }))
}
function closeLaunchPicker() { launchPicker.value = false }
const buddyMenu = ref('')
const buddyMenuPos = reactive({ x: 0, y: 0 })
const buddyMenuFriend = ref(null)
let buddyMenuOrigin = { x: 0, y: 0 }
const buddyMenuEl = ref(null)   // 主選單、二級選單都放在 overflow 容器外面（position:fixed），位置由 lib/menu-place.mjs 算（翻轉、夾在視窗內）
const buddySubEl = ref(null)
const buddyModelBtn = ref(null)
const buddySubPos = reactive({ x: 0, y: 0, ready: false })
const viewSize = () => ({ w: window.innerWidth, h: window.innerHeight })
async function placeBuddyMenu() {
  await nextTick()
  const r = buddyMenuEl.value?.getBoundingClientRect()
  if (!r) return
  Object.assign(buddyMenuPos, placeMenu(buddyMenuOrigin, { w: r.width, h: r.height }, viewSize()))
}
// 夥伴管理（詳情、改名、關閉視窗、換班接手、喚醒）：項目與判斷全部來自 lib/partner-ops.mjs，和手機同一套
const opsCtx = reactive(initialOpsCtx())
let opsCtxAt = 0
async function refreshOpsCtx() {
  if (Date.now() - opsCtxAt < 15000) return
  opsCtxAt = Date.now()
  const ctx = await loadOpsContext(transport)
  Object.assign(opsCtx, ctx)
  if (ctx.signedIn === null || !ctx.loaded) opsCtxAt = 0   // 查詢失敗不要擋住下一次重查
}
// 右鍵選單和對話上方大按鈕／「管理」用同一份項目與反灰規則（#539 第 7 點）：
// 前台／後台（或 ACP 模式）與切換模型＝barSlots 的第 2、3 格；其餘＝partnerMenuItems（key 去掉 p: 前綴）。
// 右鍵沒有大按鈕列，所以第 2 格不換成喚醒（wake:false），喚醒留在右鍵選單裡；對話頁的「管理」則拿掉喚醒（在第 2 格）
const buddyOpsCtx = computed(() => ({ ...opsCtx, friends: friends.value, asn: asnMap.value }))
// 工作管理員（設定 → 設備 → 這台電腦）：清單只在頁面開著時每 5 秒更新；「停止」走既有的關閉流程（lib/task-manager.mjs）
const taskMgr = createTaskManager({ api: transport, getFriends: () => friends.value, getSelfNode: () => info.node, getOpsCtx: () => buddyOpsCtx.value, refreshOps: refreshOpsCtx, openChat: id => void openChat(id), sendMail: (id, text) => core.send(id, text), state: reactive(initialTaskState()) })
const buddyOpItems = computed(() => partnerMenuItems(buddyMenuFriend.value, buddyOpsCtx.value).map(i => ({ ...i, key: i.key.slice(2) })))
const opDlg = reactive({ open: false, op: '', friend: null, item: null, taken: [] })
function openPartnerOp(it) {
  const f = buddyMenuFriend.value
  if (!f || !it?.ok) return   // 反灰的項目：點了不送出任何動作，選單也不收起（可以接著讀說明）
  closeBuddyMenu()
  if (it.key === 'archive' || it.key === 'unarchive') { void setArchived(f, it.key === 'archive'); return }
  Object.assign(opDlg, { open: true, op: it.key, friend: f, item: it, taken: friends.value.filter(x => x && x.node === f.node && x.agent).map(x => String(x.agent)) })
}
// 封存／取消封存：記在帳號層（後台），立刻重新拉名單；結果用名單上方的一行字說明
// 使用者環境變數裡有看起來像金鑰的變數時的提醒（共用終端服務開著才有；只含變數名字）。查不到、舊版後端沒有這個命令都當沒有
// 顯示在設定頁終端區（settingsState.bridge.envNotice），不再放名單上方（#2425 PR-4）
// 值放在 bridge.envNotice，settingsState 組 bridge 物件時一起交給設定頁（list-bridge-fields 守這條）
void loadEnvNotice(transport).then(t => { bridge.envNotice = t })
setInterval(() => void loadEnvNotice(transport).then(t => { bridge.envNotice = t }), 10 * 60_000)
setLocalArchiver((f, a) => core.setLocalArchived(f, a))
async function setArchived(f, archived) {
  const r = await runArchive(transport, f, archived)
  if (r.ok) await core.refreshRoster()
  showResult(r.ok ? 'ok' : 'fail', r.text, { at: 'list' })
}
function closeOpDlg() { opDlg.open = false }
// 夥伴操作的進度：對話框送出後收起，進度就地顯示在名單上方的提示列（#1800）；改名完成要讓釘選跟著換位址
const opRun = reactive({ runs: {} })
const opRunner = createOpRunner({ api: transport, state: opRun, onDone: d => onPartnerOpDone({ op: d.op, newName: d.input?.newName, friend: d.friend }) })
const onOpRun = e => { void opRunner.start(opDlg.friend, e.op, e.input) }
// 喚醒找不到對話紀錄：關掉操作對話框，改開「新增夥伴」，預選原夥伴所在的電腦
function launchNewFromOp(e) { closeOpDlg(); openPartnerDlg(e?.node || '') }
// 右鍵選單立刻出現（固定有「開啟對話」）；主控台切換項目先顯示「檢查中…」，查到才可按，逾時／查不到就停用
const buddyConsole = reactive({ state: 'none', visible: true, reason: '' })
// 「切換模型 ▸」：只有本機的 Claude 視窗會出現；查詢逾時或查不到就停用並說明原因（共用 lib/model-switch.mjs，功能列 #40 也用它）
const modelSwitcher = createModelSwitcher({ transport, log: m => console.info('[ASN]', m) })
const buddyModel = reactive({ show: false, state: 'none', reason: '', current: '', items: [], open: false, st: null })
function resetBuddyModel() { Object.assign(buddyModel, { show: false, state: 'none', reason: '', current: '', items: [], open: false, st: null }) }
// 第 2、3 格（不是 AI 夥伴就沒有）：Claude 視窗的切換模型帶查詢結果（buddyModel），其他照查詢前的條件
const buddySlots = computed(() => {
  const c = buddyMenuFriend.value
  if (!c || !buddyOpItems.value.length) return null
  const s = barSlots(c, { selfNode: info.node, api: true, wake: false, console: buddyConsole, ops: buddyOpsCtx.value, modelQuery: buddyModel.show ? buddyModel : null })
  // 右鍵的字固定不隨狀態改（「背景／前台切換」）；ACP 工作者和大按鈕一樣寫「ACP 模式」
  return { window: { ...s[1], label: s[1].label === WINDOW_LABEL.acp ? WINDOW_LABEL.acp : BUDDY_CONSOLE_LABEL }, model: s[2] }
})
const buddyModelOp = computed(() => modelViaPartnerOp(buddyMenuFriend.value))   // ACP 工作者、pi 視窗：切換模型開對話框（ACP 輸入代號、pi 向 pi 查清單），不用子選單
const buddySubEnabled = computed(() => Boolean(buddySlots.value?.model.ok) && !buddyModelOp.value && buddyModel.items.length > 0)
let buddySubTimer = null
watch([() => buddyOpItems.value.length, () => buddyConsole.state, () => buddyModel.show], () => { if (buddyMenu.value) void placeBuddyMenu() })
async function placeBuddySub() {
  Object.assign(buddySubPos, { x: 0, y: 0, ready: false })   // 先放回左上角再量：上一次的位置會把「靠右的剩餘寬度」壓窄，量到的寬度就不準
  await nextTick()
  const a = buddyModelBtn.value?.getBoundingClientRect()
  const r = buddySubEl.value?.getBoundingClientRect()
  if (!a || !r) return
  Object.assign(buddySubPos, placeSubmenu(a, { w: r.width, h: r.height }, viewSize()), { ready: true })
}
// 二級選單：滑過（或點一下、鍵盤右鍵）在右側彈出，移開／選完／Esc 收起；移開有一點延遲，滑鼠從那一項移到子選單的途中不會收掉
function subEvent(ev, delay = 0) {
  clearTimeout(buddySubTimer)
  const run = () => {
    const r = submenuNext({ open: buddyModel.open }, ev, buddySubEnabled.value)
    buddyModel.open = r.open
    if (r.open) void placeBuddySub()
  }
  if (delay) buddySubTimer = setTimeout(run, delay)
  else run()
}
// 右鍵選單的說明小字：同一個原因影響多個項目只在最上方寫一次（notes），各項目只留自己獨有的原因（why）
const buddyMenuView = computed(() => sharedWhy([
  ...(buddySlots.value ? [{ key: 'console', ok: buddySlots.value.window.ok, reason: buddySlots.value.window.reason }, { key: 'model', ok: buddySlots.value.model.ok, reason: buddySlots.value.model.reason }] : []),
  ...buddyOpItems.value,
]))
const buddyModelItem = computed(() => ({ key: 'model', label: '切換模型', ok: Boolean(buddySlots.value?.model.ok), reason: buddySlots.value?.model.reason ?? '' }))
const buddyWhyOf = key => buddyMenuView.value.rows.find(r => r.key === key)?.why ?? ''
const buddyModelLabel = computed(() => '切換模型 ▸')   // 文字固定，不隨狀態改字；不能用的原因寫在下面一行
const buddyModelWhy = computed(() => buddySlots.value?.model.reason ?? '')
const modelDlg = reactive({ open: false, name: '', target: null, current: '', busy: false, error: '', manual: '', done: '', copied: false, st: null })
const modelDlgText = computed(() => confirmText(modelDlg.name, modelDlg.current, modelDlg.target?.label ?? '', { ownWindow: Boolean(modelDlg.st?.raw?.ownWindow) }))
function closeModelDlg() { if (!modelDlg.busy) modelDlg.open = false }
const buddyConsoleState = () => buddyConsole.state
function closeBuddyMenu() { clearTimeout(buddySubTimer); buddyMenu.value = ''; buddyMenuFriend.value = null; buddyConsole.state = 'none'; resetBuddyModel() }
async function loadBuddyModel(c) {
  buddyModel.state = 'checking'
  const st = await modelSwitcher.query(c.agent || c.nick)
  if (buddyMenuFriend.value !== c) return   // 使用者已經關掉或換開別人的選單
  Object.assign(buddyModel, { state: st.state, reason: st.reason, current: st.current, items: st.items, st })
}
function pickBuddyModel(item) {
  const c = buddyMenuFriend.value
  if (!c || item.disabled || item.checked || !buddyModel.st) return
  Object.assign(modelDlg, { open: true, name: c.agent || c.nick, target: item, current: buddyModel.current, busy: false, error: '', manual: '', done: '', copied: false, st: buddyModel.st })
  closeBuddyMenu()
}
async function submitModelDlg() {
  if (modelDlg.busy || modelDlg.done) return
  modelDlg.busy = true; modelDlg.error = ''; modelDlg.manual = ''
  const r = await modelSwitcher.run(modelDlg.name, modelDlg.st, modelDlg.target.id)
  modelDlg.busy = false
  if (r.ok) modelDlg.done = r.message
  else { modelDlg.error = r.message; modelDlg.manual = r.manual }
}
async function copyModelManual() {
  try { await navigator.clipboard.writeText(modelDlg.manual); modelDlg.copied = true } catch (e) { console.info('[ASN] 複製失敗', e.message) }
}
const buddyMenuTitle = computed(() => plain(buddyMenuFriend.value?.nick ?? ''))   // 右鍵選單最上面：對話名稱
const buddyPinLabel = computed(() => (buddyMenuFriend.value ? pinMenuLabel(chatPins.value, buddyMenuFriend.value.id) : '釘選'))
function buddyMenuTogglePin() {
  const c = buddyMenuFriend.value
  closeBuddyMenu()
  if (c) togglePinChat(c.id)
}
// 群組列的右鍵選單（#1479）：名稱、釘選、邀請別人加入／加我的另一個 AI／成員與設定
const roomMenu = ref(null)
const roomMenuPos = reactive({ x: 0, y: 0 })
const roomMenuEl = ref(null)
const roomMenuItems = computed(() => groupMenuItems({ room: true }))
const roomPinLabel = computed(() => (roomMenu.value ? pinMenuLabel(chatPins.value, roomMenu.value.chatId) : '釘選'))
function closeRoomMenu() { roomMenu.value = null }
async function openRoomMenu(room, e) {
  closeBuddyMenu(); closeLaunchPicker()
  const origin = { x: e?.clientX ?? 0, y: e?.clientY ?? 0 }
  Object.assign(roomMenuPos, origin)
  roomMenu.value = { chatId: room.chatId, name: room.name }
  await nextTick()
  const r = roomMenuEl.value?.getBoundingClientRect()
  if (r) Object.assign(roomMenuPos, placeMenu(origin, { w: r.width, h: r.height }, viewSize()))
}
function roomMenuTogglePin() { const m = roomMenu.value; closeRoomMenu(); if (m) togglePinChat(m.chatId) }
function roomMenuPick(key) { const m = roomMenu.value; closeRoomMenu(); if (m) void openGroupMenu(m.chatId, key) }
// 夥伴改名完成：釘選跟著換成新的對話位址（#1479）
function onPartnerOpDone(d) {
  const f = d?.friend ?? opDlg.friend
  if (d?.op !== 'rename' || !f) return
  const next = friendId(f.node, String(d.newName ?? '').trim())
  if (next && next !== f.id) chatPins.value = renamedPinId(chatPins.value, f.id, next)
}
function buddyMenuOpenChat() {
  const c = buddyMenuFriend.value
  closeBuddyMenu()
  if (c) void openChat(c.id)
}
async function openBuddyMenu(c, e) {
  closeLaunchPicker()
  buddyMenuOrigin = { x: e?.clientX ?? 0, y: e?.clientY ?? 0 }
  buddyMenuPos.x = buddyMenuOrigin.x
  buddyMenuPos.y = buddyMenuOrigin.y
  buddyMenuFriend.value = c
  buddyMenu.value = c.id
  void refreshOpsCtx()
  void placeBuddyMenu()
  buddyConsole.visible = true
  const eng = c.engine || engineForProfile(c.launchProfile || 'claude')
  resetBuddyModel()
  buddyModel.show = canOfferModelSwitch(c, { selfNode: info.node, engine: eng })
  if (buddyModel.show) void loadBuddyModel(c)
  const why = consoleBlock(c, info.node)
  if (why) { buddyConsole.state = 'none'; buddyConsole.reason = why; return }   // 查之前就知道不能用：把原因寫在項目下面
  buddyConsole.state = 'checking'
  buddyConsole.reason = ''
  const q = await withTimeout(transport.partnerConsoleQuery(consoleReq(c, eng)), CONSOLE_QUERY_TIMEOUT_MS)
  if (buddyMenuFriend.value !== c) return   // 使用者已經關掉或換開別人的選單
  if (q?.can_toggle ?? q?.canToggle) {
    buddyConsole.state = 'toggle'
    buddyConsole.visible = Boolean(q.visible)
  } else {
    buddyConsole.state = 'none'
    buddyConsole.reason = String(q?.reason || '')
  }
}
async function toggleBuddyConsole() {
  const c = buddyMenuFriend.value
  if (!c || buddyConsole.state !== 'toggle') return   // 反灰（檢查中或切不了）：點了什麼都不做，選單不收起，使用者可以讀說明
  if (!buddySlots.value?.window.ok) return   // 和大按鈕同一套規則（例如離線）反灰時也不動
  const eng = c.engine || engineForProfile(c.launchProfile || 'claude')
  const nextVis = !buddyConsole.visible
  try {
    const r = await transport.partnerConsoleSet({ ...consoleReq(c, eng), visible: nextVis })
    if (r?.ok) buddyConsole.visible = Boolean(r.visible)
    else if (r?.notify && r.reason) showLaunchNotice({ title: '開不了終端畫面', body: String(r.reason) })   // 共用終端服務的畫面開不起來（桌面沒人登入…）：夥伴照常在背景跑
  } catch (e) { console.info('[ASN] 主控台切換', e.message) }
  closeBuddyMenu()
}
async function submitPartnerDlg() {
  partnerDlg.error = ''
  if (!partnerDlg.name.trim() || !partnerDlg.cwd) { partnerDlg.error = '請填名字與工作資料夾'; return }
  if (!partnerCanRun.value) { partnerDlg.error = dlgAuto.value.why || '這個廠牌現在不能開'; return }
  // Grok／Gemini 的 ASN 自帶 WezTerm 終端（term_start）：自動開法已經不選它們的終端（收不到信），這條路只留給將來目錄明寫 term 的 Grok／Gemini
  if (dlgAuto.value.run === 'term' && partnerDlg.node === info.node && ['grok', 'agy'].includes(dlgRow.value?.toolId)) return submitTermViaDialog()   // 後端 term_start 只收這兩個
  partnerDlg.busy = true
  const mode = MODEL_CATALOG.find(m => m.profileId === partnerDlg.profile)?.mode ?? 'window'
  const foregroundOnly = foregroundOnlyProfile(partnerDlg.profile)
  const display = !foregroundOnly && partnerShowDisplay.value && partnerDlg.display === 'background' ? 'background' : 'foreground'
  const pend = pendingFriend({ node: partnerDlg.node, device: partnerDlg.deviceLabel, name: partnerDlg.name.trim(), profileId: partnerDlg.profile, mode, launchDisplay: display })
  launchPending.value = [...launchPending.value, pend]
  let existingHit = false   // 同名夥伴已在跑（沒另外開新的）
  try {
    if (partnerDlg.node === info.node) {
      if (partnerShowDisplay.value) {
        launchPrefs.launchDisplay = display === 'background' ? 'background' : 'foreground'
        void saveLaunchPrefs()
      }
      // 經 pi：一律用 pi 的啟動設定，帶這次查到清單裡的提供者與模型（piLaunchArgs 驗過才送，清單外的不送）
      const viaPi = dlgAuto.value.run === 'pi' ? piLaunchArgs(dlgRow.value?.id, partnerDlg.piModel || piChoice.value.defaultModel, piInfo.models, piInfo.providers) : null
      if (dlgAuto.value.run === 'pi' && !viaPi) throw new Error('pi 的模型清單裡沒有這個模型，請重新選一次')
      const opened = await transport.partnerLaunchLocal(localLaunchRequest(dlgAuto.value, { name: partnerDlg.name, cwd: partnerDlg.cwd, display, firstMessage: partnerDlg.firstMessage, foregroundOnly, model: launchModelPick.value, viaPi }))
      // 內建終端開不起來、改用一般視窗：後端只在 ASN 這次執行的第一次帶 note，這裡照實顯示
      if (opened?.existing) {
        existingHit = true
        // 同名夥伴已在跑：後端沒有另開，只把原本那個切到前景；不會多出新的夥伴，所以拿掉啟動中列
        launchPending.value = launchPending.value.filter(p => p.id !== pend.id)
        showLaunchNotice(existingPartnerNoticeText(partnerDlg.name, opened.reason, opened.initial_dropped, opened.model_note))
      } else if (opened?.note) showLaunchNotice(modelNotAppliedNoticeText(partnerDlg.name, opened.model_note, { title: '已改用一般視窗', body: opened.note }))
      else if (opened?.model_note) showLaunchNotice(modelNotAppliedNoticeText(partnerDlg.name, opened.model_note))
    } else {
      // 經 pi：profile 一律 pi，帶那台清單裡的提供者與模型（不在清單裡就不送）；其他開法照舊
      // 型號（#2355 P4）：選了卻已不在那台目前的清單裡（清單剛換）就請他重選，不偷偷改成不指定
      if (partnerDlg.model && !launchModelPick.value) throw new Error(MODEL_PICK_ERR)
      const body = remoteLaunchRequest({ node: partnerDlg.node, profile: partnerDlg.profile, name: partnerDlg.name, cwd: partnerDlg.cwd, first: partnerDlg.firstMessage, piModel: partnerDlg.piModel }, { run: dlgAuto.value.run, row: dlgRow.value, launcher: dlgRemoteLauncher.value, model: launchModelPick.value })
      if (!body) throw new Error('那台的 pi 模型清單裡沒有這個模型，請重新選一次')
      const r = await transport.launch(body)
      if (r?.id) launchTrack.value = [...launchTrack.value, { id: r.id, node: partnerDlg.node, name: partnerDlg.name.trim(), profile: partnerDlg.profile, model: body.model ?? '' }]
    }
    Object.assign(launchPrefs, bumpRecentCwd(launchPrefs, partnerDlg.cwd))
    void saveLaunchPrefs()
    closePartnerDlg()
    if (partnerDlg.node === info.node && !foregroundOnly && !existingHit && partnerDlg.firstMessage.trim()) {
      setTimeout(async () => {
        const id = friendId(partnerDlg.node, partnerDlg.name.trim())
        if (core.friends.has(id)) await core.send(id, partnerDlg.firstMessage.trim())
      }, 8000)
    }
  } catch (e) {
    launchPending.value = launchPending.value.filter(p => p.id !== pend.id)
    partnerDlg.error = plainMessage(e)
    partnerDlg.open = true
  } finally { partnerDlg.busy = false }
}
async function pollLaunchResults() {
  if (launchTrack.value.length) {
    try {
      const ids = launchTrack.value.map(t => t.id)
      const trackSnap = launchTrack.value
      const body = await transport.launchers(ids)
      for (const fail of collectLaunchFailures(body?.launches, trackSnap)) {
        console.info('[ASN] 開新夥伴失敗', fail.detail)
        showLaunchNotice(launchFailedNoticeText(fail.name, fail.detail))
      }
      // 開好了而且那台回報了實際用的型號：用不打斷操作的右下角提示告訴使用者（沒回報就不講型號，不拿選的值頂替）
      for (const ok of collectLaunchModelUsed(body?.launches, trackSnap)) showLaunchOkToast(ok)
      // 已經有結果（開好或失敗）的追蹤項目從清單拿掉
      for (const row of body?.launches ?? []) {
        if (row.status === 'ok' || row.status === 'failed') {
          launchTrack.value = launchTrack.value.filter(t => t.id !== row.id)
        }
      }
    } catch { /* 略過 */ }
  }
  const still = resolvePending(launchPending.value, friends.value)
  const now = Date.now()
  for (const p of findBackgroundTimeouts(launchPending.value, still, now, info.node)) {
    p.trustRestored = true   // 每一列只查一次；#884：逾時只是候選，後端讀畫面的監看說這位在信任框（trust）才切前台
    void (async () => {
      let watching = false   // 讀畫面這次實際有沒有在跑（不看設定頁的值：非 Windows 沒設環境變數時，設定頁開著也沒在讀）
      try { watching = (await transport.partnerNoticesActive()) === true } catch { /* 查不到當成沒在跑，照舊切前台 */ }
      let alerts = []   // 讀畫面監看目前的判斷結果（名字＋代號）
      if (watching) { try { alerts = await transport.partnerNotices() } catch { /* 查不到就不切前台 */ } }
      if (!shouldRestoreForeground({ watching, alerts, name: p.agent })) { console.info('[ASN] 背景啟動逾時但後端沒看到信任框，不切前台', p.agent); return }
      if (!watching) console.info('[ASN] 讀畫面這次沒在跑，照舊切前台', p.agent)
      const eng = engineForProfile(p.launchProfile || 'claude')
      await transport.partnerConsoleSet({ engine: eng, name: p.agent, launching: true, visible: true })   // 剛開、名單上還沒有夥伴代號：照開窗時打的名字找
      console.info('[ASN] 背景啟動卡在「信任此資料夾」，已改為前台顯示，請到 ASN 打開這個夥伴的終端自己選')
      showLaunchNotice(backgroundRestoreNoticeText(p.agent))
    })().catch(() => {})
  }
  launchPending.value = still
}
void refreshCliTools()
void launchersLoop()
void loadLaunchPrefs()
void loadPiSetup()
setInterval(() => void pollLaunchResults(), LAUNCH_TRACK_POLL_MS)   // 只在有剛開的夥伴要追進度時才查
// 語音：整合模式的對話分頁用這一份；設定存在 Rust 端的 voice.json（對話視窗也讀同一份）
const voice = createVoiceUi({ invoke, hub: core.hub, createMic, createAudio: browserAudio, reactive })
const callTick = ref(0)                 // 通話狀態變動時加一，讓「關閉閒置」的可用判斷重算
const mergedCalls = reactive({})        // 整合模式：哪些分頁的 chat-pane 正在通話（chat-pane 的 call-state 事件）
const setPaneCall = (id, on) => { if (on) mergedCalls[id] = true; else delete mergedCalls[id]; callTick.value++ }
const callBeats = createCallBeats({ isLocalCall: isCallActive })   // 通話中（本視窗或對話視窗）不自動念，通話自己會念回信
core.hub.on('asn:call', p => { callBeats.onBeat(p); callTick.value++ })   // 分開模式：對話視窗的通話廣播（不能寫 hub.on：上面的 hub 是群組的）
startCallPoll({ anyCall: () => callBeats.anyCall(), pull: why => core.pull(why) })   // 通話中每 2 秒多收一次信，結束就停
const voiceCfg = reactive(normalizeCfg(await voiceApi.cfgGet().catch(() => null)))
core.on('notify', n => {
  const plan = notifyPlan(n, notifyPrefs.value, me.status)
  if (plan.sound) SOUNDS[plan.sound]?.()
  if (shouldAutoSpeak(n, voiceCfg, me.status) && !callBeats.anyCall()) voice.speakAuto(`auto:${n.friend.id}:${Date.now()}`, n.line)   // 預設關
  if (n.shake) void windowApi.shake(n.friend.id, ui.mode === 'merged')   // 整合模式抖整個主視窗
  if (plan.toast) void windowApi.showToast({ cid: n.friend.id, title: plain(n.friend.nick), line: n.line, status: n.friend.status, hue: n.friend.hue, dp: n.friend.dp, av: (a => (a.kind === 'upload' ? a.src : null))(avatarFor(n.friend, { avatars: avatars.value })) })
})

// 打開一個群組的對話（整合模式開分頁、分開模式開視窗），並讀它的新訊息與確認卡片
async function openRoomChat(id) {
  const rid = roomIdOf(id)
  const f = roomFriends.value.find(x => x.id === id)
  if (!f) return
  openedRooms.add(id)
  if (ui.mode === 'merged') {
    Object.assign(ui, openChatTab(ui, id, ui.pinnedChat))
    pane.showList = false   // 窄視窗只顯示一個窗格時：點了就切到右邊（即使那個分頁本來就開著、active 沒變）
    pushLog(id)
    await shellApi.showMain()
    sync()
  } else {
    await windowApi.openChat(id, `${plain(f.nick)} - 對話`)
    sync(); pushLog(id)
  }
  await hub.open(rid)
  pushLog(id); sync()
}
// 對話上方「群組」與「管理」的選單動作：邀請別人加入、加我的另一個 AI、成員與設定（開在名單視窗；分開模式的對話視窗也是請名單視窗代開）
async function openGroupMenu(chatId, what) {
  await shellApi.showMain().catch(() => {})
  if (isRoomChat(chatId)) {
    const rid = roomIdOf(chatId), r = hub.raw(rid)
    if (what === 'manage') groupFlow.openManage(rid)
    else if (what === 'addai') groupFlow.openManage(rid, { focusAdd: true })
    else groupFlow.openInvite({ type: 'room', roomId: rid, name: String(r?.name ?? '') })
    return
  }
  const f = friends.value.find(x => x.id === chatId)
  if (f) groupFlow.openInvite({ type: 'friend', friend: f })
}
async function decideCard(chatId, cardId, approve) {
  await hub.decide(roomIdOf(chatId), cardId, approve)
  pushLog(chatId)
}
const groupFlow = createGroupFlow({
  api: groupApi, copy: copyText, reactive,
  openRoom: rid => void openChat(`room:${rid}`),
  refreshRooms: () => refreshRooms('groupFlow'),
  getFriends: () => friends.value,
  getRoom: rid => hub.raw(rid),
  logOf: f => core.viewOf(f.id),
})
// 邀請連結一鍵開啟（asn://invite/<碼>）：Rust 端收到後通知；啟動前就收到的用 invite_pending 補取
const onInviteCode = code => { if (typeof code === 'string' && code) { void shellApi.showMain().catch(() => {}); groupFlow.openJoin(code) } }
watchInvite(core.hub, onInviteCode)   // #2038 PR-4：改走事件中心
await core.hub.ready()   // 先等註冊完再補取啟動前的邀請（跟以前 await listen 一樣）
void linkApi.invitePending().then(onInviteCode).catch(e => console.warn('[ASN] 讀不到啟動前的邀請', String(e?.message ?? e)))

// ---------- 「通知」大分頁（方案 A）：系統通知不進名單、也不開成一般對話分頁 ----------
// 整合模式：點一則＝右邊固定的「通知」內容分頁（NOTICE_TAB，沒有輸入列），窄視窗切到右邊並附「‹ 通知」返回鈕；
// 分離模式：沿用原本唯讀的「通知」對話視窗（NOTICE_ID，對話窗本來就不給通知輸入列與通話鈕）。
// 通知內容一律當純文字顯示（樣板用 {{ }}，不用 v-html）；這裡不做任何遠端動作
const noticeView = reactive({ cat: NOTICE_CAT_ALL, sel: '', opened: [] })   // opened：這次開著期間點開過、但通知對話還沒整個標已讀的那幾則
let setRailTab = () => {}   // 名單頁籤的 ref 在下面才建立，建立後換成真的
const noticeFriendNow = computed(() => friends.value.find(isNoticeFriend) ?? null)
const noticeAll = computed(() => noticeRows(logs[NOTICE_ID] ?? [], { unread: noticeFriendNow.value?.unread ?? 0, opened: noticeView.opened }))
const noticeShown = computed(() => filterNoticeRows(noticeAll.value, noticeView.cat))
const noticeUnreadN = computed(() => noticeUnreadCount(noticeAll.value))
const noticeSelRow = computed(() => noticeAll.value.find(r => r.key === noticeView.sel) ?? null)
function markAllNotices() {
  core.markRead(NOTICE_ID)
  noticeView.opened = []
}
function markNoticeOne(key) {
  const opened = noticeView.opened.includes(key) ? noticeView.opened : [...noticeView.opened, key]
  const left = noticeUnreadCount(noticeRows(logs[NOTICE_ID] ?? [], { unread: noticeFriendNow.value?.unread ?? 0, opened }))
  if (left === 0) markAllNotices()
  else noticeView.opened = opened
}
// 通知上的「查看設備」等去處按鈕（#1860 H；去哪由 notice.mjs 的 noticeGoOf 決定，手機同一份規則）：新設備通知 → 設定 → 設備
// 登入失效、夥伴要重新登入、額度（page＝acct）：電腦版的「設備與帳號」就是設定的設備頁，各台電腦的「重新登入」都在那一頁
const goNotice = go => { if (go?.page === 'devices' || go?.page === 'acct') return openPanel('setting', 'devices') }
async function openNoticeRow(key) {
  noticeView.sel = key
  if (ui.mode === 'merged') {
    if (key) markNoticeOne(key)
    Object.assign(ui, openChatTab(ui, NOTICE_TAB, ui.pinnedChat))
    pane.showList = false   // 窄視窗只顯示一個窗格時：點了就切到右邊（返回鈕寫「通知」）
    await shellApi.showMain()
    sync()
    return
  }
  // 分離模式：打開（或叫出）原本的「通知」對話視窗；視窗一打開就整段標已讀
  await windowApi.openChat(NOTICE_ID, '通知 - 對話')
  noticeView.opened = []
  sync(); pushLog(NOTICE_ID)
}
// 別處要求打開「通知」對話（點右下角提示、舊存檔）：整合模式改成切到「通知」分頁、右邊顯示最新一則
function openNoticeFromChat() {
  setRailTab('notice')
  return openNoticeRow(ui.mode === 'merged' ? (noticeAll.value[0]?.key ?? '') : '')
}

// 群組裡點成員（#1515）：換成一對一夥伴 id，在夥伴名單裡就照從名單點進去一樣開（整合模式開分頁、分離模式開視窗）；不在名單回 false（畫面自己說明）
function openMember(key) {
  const id = memberFriendId(key, core.friends)
  if (!id) return false
  void openChat(id)
  return true
}
async function openChat(id) {
  if (isRoomChat(id)) return openRoomChat(id)
  if (id === NOTICE_ID || id === NOTICE_TAB) return openNoticeFromChat()
  if (String(id).startsWith('pending:')) return
  const f = core.friends.get(id); if (!f) return
  core.markRead(id)
  void core.syncHistory(id)   // 打開對話：向後台補這位夥伴的往來（以後台為準；失敗就用本機快取）
  if (ui.mode === 'merged') {   // 整合模式：在右邊開分頁（或切過去），不開新視窗
    Object.assign(ui, openChatTab(ui, id, ui.pinnedChat))
    pane.showList = false   // 窄視窗只顯示一個窗格時：點了就切到右邊（即使那個分頁本來就開著、active 沒變）
    pushLog(id)
    await shellApi.showMain()
    sync()
    return
  }
  await windowApi.openChat(id, `${plain(f.nick)} - 對話`)
  sync(); pushLog(id)
}

// 指引、設定的聊天窗（跟 openChat 同一套）：整合模式＝右邊開（或換內容並切到）那個分頁；分離模式＝開（或叫出）那扇視窗並換內容
async function openPanel(kind, key) {
  if (!panelItem(kind, key)) return
  if (kind === 'setting') key = normalizeCatKey(key)   // 舊的 accounts 併進 devices
  ui.panel[kind] = key
  if (ui.mode === 'merged') {
    Object.assign(ui, openChatTab(ui, panelTabId(kind), ui.pinnedChat))
    pane.showList = false   // 窄視窗只顯示一個窗格時：點了就切到右邊（即使那個分頁本來就開著、active 沒變）
    await shellApi.showMain()
    sync()
    return
  }
  const { w, h } = sizes[kind]
  await windowApi.openPanel(kind, panelTitle(kind, key), w, h)
  emit('asn:panel', { kind, key })
}
async function closePanel(kind) {
  if (ui.mode === 'merged') { Object.assign(ui, closeChatTab(ui, panelTabId(kind))); sync() }
  else await windowApi.closePanels(kind)
}

// 對話視窗的指令
core.hub.on('asn:cmd', async c => {
  if (c.op === 'hello') { sync(); emit('asn:avatars', avatars.value); pushLog(c.id); core.markRead(c.id) }
  else if (c.op === 'read') core.markRead(c.id)
  // 大頭貼欄被視窗太窄自動收起而鎖定時不改（#1293；setup 裡的 sideLocked 在這裡拿不到，用同一個判斷式現算）
  else if (c.op === 'dp') { if (sideAutoFolded({ mode: ui.mode, width: window.innerWidth, collapsed: ui.collapsed })) return; ui.collapsed = toggleCollapsed(ui.collapsed) }
  else if (c.op === 'send') {
    if (isRoomChat(c.id)) { await hub.post(roomIdOf(c.id), c.text, { replySeq: c.replySeq }); pushLog(c.id) }
    else { const r = await core.send(c.id, c.text, { voice: c.voice === true }); if (!r.ok) console.info('[ASN] send failed', r.error) }
  }
  else if (c.op === 'group-menu') await openGroupMenu(c.id, c.what)
  else if (c.op === 'group-decide') await decideCard(c.id, c.cardId, c.approve === true)
  else if (c.op === 'nudge') { if (!isRoomChat(c.id)) await core.nudge(c.id) }
  else if (c.op === 'attach') await sendAttachTo(c.id, c.photo, c.caption, r => { if (c.token) emit('asn:attach-done', { id: c.id, token: c.token, ...r }) })
  else if (c.op === 'open-chat') { if (typeof c.id === 'string' && core.friends.has(c.id)) await openChat(c.id) }   // 分離模式的對話視窗點了群組成員（#1515）；id 已在對話視窗換好，這裡再確認在名單裡
  else if (c.op === 'older') { const r = await loadOlder(c.id, Number.isInteger(c.toSeq) ? { toSeq: c.toSeq } : undefined); emit('asn:older', { id: c.id, ...r }) }
})
await core.hub.ready()   // 這個接收處註冊完才往下走（第一扇對話視窗的 hello 不能比它早到）
const sendTo = async (id, text, opts) => { const r = await core.send(id, text, opts); if (!r.ok) console.info('[ASN] send failed', r.error) }
// 對話窗的送出：群組走群組發言（本人簽章），其餘照舊寄信給夥伴
const sendMsg = async (id, text, opts) => {
  if (isRoomChat(id)) { await hub.post(roomIdOf(id), text, { replySeq: opts?.replySeq }); pushLog(id); return }
  await sendTo(id, text, opts)
}
const nudgeTo = id => (isRoomChat(id) ? undefined : core.nudge(id))
// 送一張附件；done（選填）收 { ok, error }：對話框一次選多張時，等這張的結果再送下一張（#1497）
const sendAttachTo = async (id, item, caption, done) => {
  let r
  try {
    if (isRoomChat(id)) { const ok = await hub.postAttachment(roomIdOf(id), item, caption); pushLog(id); r = ok ? { ok: true } : { ok: false, error: hub.st.note || '沒有傳出去' } }
    else { r = await core.sendAttachment(id, item, caption); if (!r.ok) console.info('[ASN] attachment failed', r.error) }
  } catch (e) { r = { ok: false, error: String(e?.message ?? e) } }
  if (typeof done === 'function') done({ ok: r.ok !== false, error: r.error ?? '' })
  return r
}
const activateTab = id => { ui.active = id; core.markRead(id); sync(); if (isRoomChat(id) && openedRooms.has(id)) { void hub.read(roomIdOf(id)).then(() => { pushLog(id); sync() }); void hub.loadCards(roomIdOf(id), 'activateTab') } }   // 指引、設定的分頁 id 不是好友，markRead 會直接略過；切到群組分頁＝現在看著它，有未讀就標已讀
const closeOneChatTab = id => { Object.assign(ui, closeChatTab(ui, id)); if (ui.active) core.markRead(ui.active); sync() }
const applyChatTabClose = patch => { Object.assign(ui, patch); if (ui.active) core.markRead(ui.active); sync() }

// 切換視窗模式：已開的對話接得上（分開→整合：對話視窗關掉變分頁；整合→分開：分頁開成視窗）
async function setMode(to) {
  to = normalizeMode(to)
  const from = ui.mode
  if (to === from || switching) return
  switching = true
  try {
    sizes[from] = normalizeSize(winSize(), from)
    const closed = from === 'split' ? await windowApi.closeChats() : []
    const closedPanels = from === 'split' ? (await windowApi.closeAllPanels()).filter(k => PANEL_KINDS.includes(k)) : []   // 開著的指引、設定視窗
    // 指引、設定也跟著轉：分離→整合＝視窗變分頁；整合→分開＝分頁開成視窗。好友的對話照舊交給 switchMode
    // 「通知」不跟著轉成分頁或視窗（它只從「通知」分頁打開）
    const { chats: chatTabs, panels: panelTabs } = splitTabs(withoutNoticeTabs(ui.tabs))
    const plan = switchMode(from, to, { tabs: chatTabs, active: isPanelTab(ui.active) || ui.active === NOTICE_TAB ? '' : ui.active, windowIds: withoutNoticeTabs(closed) })
    ui.mode = to
    ui.tabs = orderTabs([...plan.tabs, ...closedPanels.map(panelTabId)], ui.pinnedChat); ui.active = plan.active || ui.tabs.at(-1) || ''
    await windowApi.mainLayout(to === 'merged', sizes[to].w, sizes[to].h, false)
    if (ui.active) core.markRead(ui.active)
    for (const id of plan.openWindows) await openChat(id)
    if (to === 'split') for (const kind of panelTabs) await openPanel(kind, ui.panel[kind])
    for (const id of plan.tabs) pushLog(id)
    sync()
  } finally { switching = false }
}
// 視窗大小記住：每種模式各記各的（拖到邊界 resize 事件很多，停下來才存）
let sizeTimer = null
window.addEventListener('resize', () => {
  clearTimeout(sizeTimer)
  sizeTimer = setTimeout(() => { if (!switching) sizes[ui.mode] = normalizeSize(winSize(), ui.mode) }, 400)
})
if (ui.mode === 'merged') await windowApi.mainLayout(true, sizes.merged.w, sizes.merged.h, true)

watchBeingViewed(core.hub, list => { beingViewed.value = list })   // #2038 PR-4
core.on('relay-bell', p => { void core.pull('bell'); core.refreshRosterSoon(); roomBells.ring(p); refreshLaunchersOnBell() })   // #2038 PR-5；Rust 端的 Realtime 門鈴：收信，也立刻重拉名單（別台設備的忙碌／閒置變了也是敲這個鈴）
window.addEventListener('focus', () => core.refreshRosterSoon())   // 回到前景立刻更新名單
core.on('asn:open', c => void openChat(c.cid))   // 提示被點了
await core.ready()   // 以前是逐個 await 底層監聽：事件註冊完才往下走

watch([me, chatPins, showNowPlaying, notifyPrefs, skin, frame, closeTo, autoAddClaude, autoCheck, dims, devPrefs, () => ui.mode, () => ui.dpMode, () => ui.bubble, () => ui.toolbar, () => ui.collapsed, () => ui.pinnedChat, sizes, () => ui.tabs, () => ui.active, () => ui.panel, () => sess.wins, () => sess.panelWins, () => sess.ready], () => { sync(); saveMe() }, { deep: true })
// #2162⓪：先展開讀進來的舊內容，這版不認得的欄位（手機版 mobilePrefs／lastChat／navTab、新版新增的欄位）原樣保留；下面列的欄位每次都明確帶值，會蓋過舊值
const saveMe = trailingThrottle(() => { const { nick, ...rest } = me; const f = { ...deviceFieldsToSave(devPrefs), chatPins: chatPins.value, me: rest, showNowPlaying: showNowPlaying.value, notify: notifyPrefs.value, skin: skin.value, frame: frame.value, closeTo: closeTo.value, autoAddClaude: autoAddClaude.value, autoUpdate: autoCheck.value, tabDim: dims.tabDim, groupDim: dims.groupDim, winMode: ui.mode, dpMode: ui.dpMode, bubble: ui.bubble, toolbar: ui.toolbar, dpCollapsed: ui.collapsed, pinnedChat: ui.pinnedChat, splitSize: sizes.split, mergedSize: sizes.merged, guideSize: sizes.guide, settingSize: sizes.setting, session: sess.ready ? currentSession() : sess.saved }; void patchWithFallback(meStore, f, () => ({ ...savedMe, ...f })) }, 600)
addEventListener('pagehide', () => saveMe.flush())
// 系統匣圖示的提示文字帶未讀總數
watch(() => totalUnread(friends.value), n => { void trayApi.setUnread(n).catch(() => { /* 常呼叫：失敗時出口 invoke 已記一行並去重，這裡不再多記，免得洗記錄 */ }) }, { immediate: true })
// 在線狀態：狀態下拉與個人訊息交給 Rust 端回報（每 60 秒一次，改了立刻送；後台沒部署就靜默不送）
watch(() => [me.status, me.psm], () => { void trayApi.setPresence(me.status, me.psm ?? '').catch(() => { /* 常呼叫：失敗時出口 invoke 已記一行並去重，這裡不再多記，免得洗記錄 */ }) }, { immediate: true })
// 正在聽的歌：開關交給 Rust 端（關著不讀不送）；歌變了 Rust 端推 asn:now-playing，自己的名單頭顯示
watchNowPlaying(core.hub, { isOn: () => showNowPlaying.value, setText: t => { nowPlaying.value = t } })   // #2038 PR-4：hub 已經把 payload 拆好交過來
watch(showNowPlaying, on => {
  if (!on) nowPlaying.value = ''
  void trayApi.setNowPlaying(on).then(t => { nowPlaying.value = on ? String(t ?? '') : '' }).catch(() => { /* 常呼叫：失敗時出口 invoke 已記一行並去重，這裡不再多記，免得洗記錄 */ })
}, { immediate: true })
// 設定頁改「分頁依」：分組若撞到自動換成剩下兩個裡的第一個
const setTabDim = v => Object.assign(dims, withTabDim(dims, v))
// 這台設備的名字（#1388）：後台的設備名，和別台看到的同一個；名單還沒讀到就先用視窗名
const selfDeviceName = computed(() => deviceNameOf(info.node, { nodeNames: nodeNames.value, friends: friends.value, fallback: info.window_name }) || info.window_name)
const pages = computed(() => pageTabs(friendsAct.value, dims.tabDim, { selfNode: info.node, selfName: selfDeviceName.value, nodeNames: nodeNames.value, nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, shown: devPrefs.deviceShown, removed: devPrefs.deviceRemoved }))

// 起始頁籤：平常是設備維度的本機；--shot 可用設定檔的 shotTab 指定固定頁籤（舊版已拿掉的通知紀錄頁籤或任何不認得的值都忽略）
const startTab = info.shot ? normalizeTab(savedMe.shotTab) : ''
const shotTab = ref(startTab || (dims.tabDim === 'device' ? info.node : ''))
setRailTab = key => { shotTab.value = key }
railTabNow = () => shotTab.value
const adI = ref(0)   // 底部小廣告與「開始」頁大幅廣告共用同一個目前位置
// 廣告：預設是打包備用（ADS）；啟動時與每 6 小時由 Rust 的 ads_fetch 從官網抓一次（--shot 模式不抓），抓不到（回空）就維持現況。內容一律當純文字顯示
const ads = ref(ADS)
const pageFail = reactive({})   // key → true：這則的網頁載入失敗或逾時，改用樣板
const refreshAds = async () => {
  if (info.shot) return
  try {
    const next = pickAds(await trayApi.adsFetch(), null)
    if (next) { ads.value = next; for (const k of Object.keys(pageFail)) delete pageFail[k]; if (adI.value >= next.length) adI.value = 0 }
  } catch { /* 抓不到就沿用目前的 */ }
}
void refreshAds()
setInterval(() => void refreshAds(), 6 * 3600_000)
// ---------- 終端（電腦版）：清單與「等你回答」的提示框 ----------
// 只列清單與提示框，不渲染終端內容（畫面由 WezTerm 視窗自己顯示）。遇到要使用者授權或選擇的提示：只跳出提示，
// 使用者先選一個選項、再按「送出」才呼叫 term_answer（termConfirm 是唯一呼叫處）；絕不自動代答、沒有預設選項。
const terms = reactive({ rows: [], open: false, dismissed: {}, selected: 0, busy: false, error: '', note: '' })
const termPrompt = computed(() => {
  for (const r of terms.rows) {
    if (!r.prompt) continue
    const key = promptKey(r.id, r.prompt)
    if (!terms.dismissed[key]) return { row: r, key, pv: r.prompt }
  }
  return null
})
const termWill = computed(() => willSendText(termPrompt.value?.pv, terms.selected))
watch(() => termPrompt.value?.key, () => { terms.selected = 0; terms.error = ''; terms.note = '' })
watch(() => termPrompt.value, p => {
  if (!p?.row?.id || !p.pv) return
  const req = answerRequest(p.row.id, p.pv, p.pv.options[0]?.n ?? 1)
  if (!req) return
  void termRemoteApi.offerAnswer(req).catch(e => console.warn('[ASN] 代答沒送出', String(e?.message ?? e)))
}, { immediate: true })
function termPick(n) { terms.selected = n; terms.error = '' }
function termDismiss() { const p = termPrompt.value; if (p) terms.dismissed[p.key] = true }   // 「我自己在視窗裡處理」：只關框，不送任何鍵
async function termConfirm(given) {
  const p = given?.row && given?.pv ? given : termPrompt.value
  const req = p ? answerRequest(p.row.id, p.pv, terms.selected) : null
  if (!req || terms.busy) return
  terms.busy = true; terms.error = ''
  try {
    const r = await transport.termAnswer(req)
    terms.note = sentText(r?.keys); terms.selected = 0
    void termPoller?.tickNow()
  } catch (e) { terms.error = termRemoteErrorText(e) } finally { terms.busy = false }
}
// ASN 替使用者往終端送字（#296）：寫文字 → 按「送出」→ 確認框 → 按「確認送出」才呼叫 term_send（termSendConfirm 是唯一呼叫處）。
const termSend = reactive({ id: '', text: '', enter: true, confirming: false, busy: false, phone: false, entryKey: '', error: '', note: '' })
const termTimeline = reactive({})   // 終端編號 → 這次開著期間送過什麼（只在記憶體，不存檔、不上傳）
let termSeq = 0
const termEntryAdd = (id, text, status) => { const key = `${Date.now()}-${++termSeq}`; termTimeline[id] = timelineAdd(termTimeline[id], { key, at: Date.now(), text, status }); return key }
const termEntrySet = (id, key, status) => { if (key) termTimeline[id] = timelineSet(termTimeline[id], key, status) }
const isTermTab = id => Boolean(termIdOf(id))
const termSendRow = computed(() => terms.rows.find(r => r.id === termSend.id) ?? null)
const termSendDraft = computed(() => sendDraftView(termSendRow.value, termSend.text))
const termSendConfirmView = computed(() => (termSend.confirming ? sendConfirmView(termSendRow.value, termSend.text, termSend.enter) : null))
function termSendWithdraw() {   // 本機取消：手機上那筆一起撤回
  if (!termSend.id) return
  void termRemoteApi.withdraw(termSend.id).catch(e => console.warn('[ASN] 撤回手機確認沒成功', String(e?.message ?? e)))
  if (termSend.phone) { termEntrySet(termSend.id, termSend.entryKey, 'withdrawn'); termSend.phone = false; termSend.entryKey = '' }
}
function termsClose() { termSendWithdraw(); terms.open = false }   // 關整個終端面板（點外面或按「關閉」）：手機上等確認的送字一起撤回
function termSendOpen(row) { termSendWithdraw(); termSend.id = termSend.id === row.id ? '' : row.id; termSend.text = ''; termSend.confirming = false; termSend.error = ''; termSend.note = '' }
function termSendAsk() { if (termSendDraft.value.ok) { termSend.confirming = true; termSend.error = '' } }   // 只是跳出確認框，不送、也不傳手機
// 按了「改用手機確認」才把同一份內容傳到手機待確認（#312 接點，與本機確認互斥，誰先按誰算）。這裡不送字
function termSendPhone() {
  const req = sendRequest(termSendRow.value, termSend.text, termSend.enter)
  if (!req || termSend.phone || termSend.busy) return
  termSend.phone = true; termSend.error = ''
  termRemoteApi.offerSend(req).then(() => {
    if (!termSend.phone || termSend.id !== req.id) { void termRemoteApi.withdraw(req.id).catch(e => console.warn('[ASN] 撤回手機確認沒成功', String(e?.message ?? e))); return }   // 傳的途中已取消或換了終端：後台剛登記的那筆馬上撤掉，不留孤兒
    termSend.entryKey = termEntryAdd(req.id, req.text, 'phone')
    termPhoneWatch()
  }).catch(e => { termSend.phone = false; termSend.error = termRemoteErrorText(e) })
}
// 手機上那筆還在不在：term_remote_pending 是電腦端記著的進行中請求（手機執行完、拒絕、過期都會移除）
async function termPhonePending(id) {
  const list = await termRemoteApi.pending()
  return Array.isArray(list) && list.some(p => p?.kind === 'send' && p?.termId === id)
}
// 手機已處理（確認、拒絕或過期）：收掉確認列，時間軸那筆改成「手機已處理」；字有沒有進去看終端畫面
function termPhoneSettled() {
  termEntrySet(termSend.id, termSend.entryKey, 'handled')
  termSend.phone = false; termSend.entryKey = ''; termSend.confirming = false; termSend.text = ''
  termSend.note = '手機已處理這一筆，請看終端畫面確認字有沒有送進去'
}
let termPhoneTimer = 0
function termPhoneWatch() {
  clearInterval(termPhoneTimer)
  termPhoneTimer = setInterval(async () => {
    if (!termSend.phone || !termSend.id) { clearInterval(termPhoneTimer); termPhoneTimer = 0; return }
    try { if (!(await termPhonePending(termSend.id))) { clearInterval(termPhoneTimer); termPhoneTimer = 0; if (termSend.phone) termPhoneSettled() } } catch { /* 查不到就下一輪再查 */ }
  }, 2000)
}
function termSendBack() { termSend.confirming = false; termSendWithdraw() }
async function termSendConfirm() {
  const req = sendRequest(termSendRow.value, termSend.text, termSend.enter)
  if (!req || termSend.busy) return
  if (composerView(termSendRow.value).mode !== 'ready') {   // 確認列出現後終端才忙碌或等你回答：不送，收掉確認列並撤回手機那筆
    termSend.error = composerView(termSendRow.value).reason; termSend.confirming = false; termSendWithdraw(); return
  }
  termSend.busy = true; termSend.error = ''
  try {
    if (termSend.phone) {   // 已傳過手機：先確認手機那筆還在。不在了＝手機已處理，再送會送兩次
      let still = false
      try { still = await termPhonePending(req.id) } catch (e) { termSend.error = '查不到手機那筆的狀態，先不送，請稍後再試'; return }
      if (!still) { termPhoneSettled(); return }
    }
    await transport.termSend(req)
    if (termSend.phone && termSend.entryKey) { termEntrySet(req.id, termSend.entryKey, 'sent') } else termEntryAdd(req.id, req.text, 'sent')   // 本機先確認：手機那筆跟著作廢，同一筆記成已送出
    termSend.phone = false; termSend.entryKey = ''
    termSend.note = '已送出'; termSend.text = ''; termSend.confirming = false
    void termPoller?.tickNow()
  } catch (e) { termEntryAdd(req.id, req.text, 'failed'); termSend.error = termRemoteErrorText(e); termSend.confirming = false } finally { termSend.busy = false }
}
// ---------- 終端放進名單與分頁（#331）：名單上每個終端一列，點開是右邊的分頁，下方輸入框送字 ----------
// 送字、代答仍然只走 termSendConfirm／termConfirm（唯一呼叫處）；分頁只是換了擺放位置。畫面文字用 term_read 只讀，純文字顯示。
const termPane = reactive({ screen: '' })
const activeTermId = computed(() => termIdOf(ui.active))
const termPaneRow = computed(() => terms.rows.find(r => r.id === activeTermId.value) ?? null)
const termPaneActive = computed(() => Boolean(activeTermId.value && termPaneRow.value && ui.tabs.length))
let termScreenTimer = 0
async function termScreenTick(id) {
  try { const r = await transport.termRead({ id, lines: 40 }); if (activeTermId.value === id) termPane.screen = screenText(r) } catch { if (activeTermId.value === id) termPane.screen = '' }
}
watch(activeTermId, id => {
  clearInterval(termScreenTimer); termScreenTimer = 0; termPane.screen = ''
  if (termSend.id && termSend.id !== id) { termSendWithdraw(); termSend.id = ''; termSend.text = ''; termSend.confirming = false; termSend.error = ''; termSend.note = '' }
  if (!id) return
  termSend.id = id
  if (!termPaneRow.value?.adopted) return   // 自己開的窗格用 xterm 看（term-view）；接手來的才讀文字
  void termScreenTick(id)
  termScreenTimer = setInterval(() => void termScreenTick(id), 3000)
}, { immediate: true })
// 終端消失（關掉、解除接手）：它的分頁一起關
watch(() => terms.rows.map(r => r.id).join(','), () => {
  const live = new Set(terms.rows.map(r => r.id))
  for (const t of [...ui.tabs]) if (isTermTab(t) && !live.has(termIdOf(t))) { Object.assign(ui, closeChatTab(ui, t)); delete termTimeline[termIdOf(t)] }
})
async function openTermTab(id) {
  if (!terms.rows.some(r => r.id === id)) return
  if (ui.mode !== 'merged') { terms.open = true; return }   // 分離模式沒有分頁區：先用舊的終端面板
  Object.assign(ui, openChatTab(ui, termFriendId(id), ui.pinnedChat))
  pane.showList = false   // 窄視窗只顯示一個窗格時：點終端（含「N 個終端等你回答」）就切到右邊
  await shellApi.showMain()
  sync()
}
// 「＋」上的紅點與選單裡的「N 個終端等你回答」（#349）：點了直接打開第一個在等的終端分頁
const termWaitCount = computed(() => terms.rows.filter(r => r.state === 'waiting_user').length)
function openWaitingTerm() {
  closeLaunchPicker()
  const r = terms.rows.find(x => x.state === 'waiting_user')
  if (r) void openTermTab(r.id)
}
// 開新夥伴對話框選「ASN 開的終端」且是 Grok／Gemini 時：呼叫 term_start（唯一呼叫處），開好直接打開那個終端的分頁
async function submitTermViaDialog() {
  const req = termStartRequest(dlgRow.value.toolId === 'agy' ? 'agy' : 'grok', partnerDlg.cwd, termStartChoices(dlgModels.value))
  if (!req) { partnerDlg.error = '這台電腦沒偵測到這個程式，或沒有選工作資料夾'; return }
  partnerDlg.busy = true
  try {
    const r = await transport.termStart(req)
    Object.assign(launchPrefs, bumpRecentCwd(launchPrefs, partnerDlg.cwd))
    void saveLaunchPrefs()
    closePartnerDlg()
    await termPoller?.tickNow()
    if (r?.id) await openTermTab(String(r.id))
  } catch (e) { partnerDlg.error = String(e?.message ?? e) } finally { partnerDlg.busy = false }
}
// 終端分頁上方的功能列（#904）：把終端列組成和夥伴一樣的物件；簡版功能列不向後端查詢，所以 api 給空物件即可
const termPaneFriend = computed(() => termFriends(termPaneRow.value ? [termPaneRow.value] : [], { selfNode: info.node })[0] ?? null)
const termBarApi = Object.freeze({})
const termBarBlockedView = computed(() => termBarBlocked(termPaneRow.value))
const termBarOps = computed(() => termManageItems(termPaneRow.value))
const termClose = reactive({ open: false, id: '', title: '', busy: false, error: '' })   // 「管理 → 關閉視窗」的確認框
function onTermBarOp(key) {
  if (key !== TERM_CLOSE_KEY || !termPaneRow.value || termPaneRow.value.adopted) return
  Object.assign(termClose, { open: true, id: termPaneRow.value.id, title: termCloseTitle(termPaneRow.value), busy: false, error: '' })
}
function termCloseCancel() { if (!termClose.busy) termClose.open = false }
async function termCloseConfirm() {
  const row = terms.rows.find(r => r.id === termClose.id)
  if (termClose.busy || !row) { termClose.open = false; return }
  termClose.busy = true; termClose.error = ''
  const r = await closeTermRun(transport, row)
  termClose.busy = false
  if (r.ok) { termClose.open = false; void termPoller?.tickNow() } else termClose.error = r.error
}
const termRoster =computed(() => termFriends(terms.rows, { selfNode: info.node, device: '' }))
const termComposer = computed(() => composerView(termPaneRow.value))   // 比終端面板嚴：忙碌或等你回答時輸入區不開放
const termTabItem = row => (row ? { id: termFriendId(row.id), panel: 'term', term: true, nick: row.title, status: row.tone === 'busy' ? 'busy' : row.tone === 'warn' ? 'away' : 'online', unread: row.state === 'waiting_user' ? 1 : 0 } : null)
async function termPaneAnswer(n) {   // 分頁裡的選項按鈕：按下就是明確選了第 n 項（沒有預設選項）；仍走 termConfirm
  const row = termPaneRow.value
  if (!row?.prompt) return
  terms.selected = n
  await termConfirm({ row, pv: row.prompt, key: promptKey(row.id, row.prompt) })
}
// 接手使用者自己開的 WezTerm 窗格（#285）：列候選 → 按「接手」→ 預設唯讀；兩個寫入開關各自要使用者逐窗格確認後才開（termAdoptUnlockConfirm 是 term_adopt_unlock 唯一呼叫處）
const adopt = reactive({ open: false, loading: false, rows: [], error: '', note: '', busy: '', unlockAsk: null })   // 「已允許」不記在這裡，讀 term_list 的 answer_unlocked／send_unlocked
async function adoptLoad() {
  adopt.open = true; adopt.loading = true; adopt.error = ''; adopt.note = ''
  try { adopt.rows = candidateRows(await transport.termAdoptCandidates()) } catch (e) { adopt.rows = []; adopt.error = String(e?.message ?? e) } finally { adopt.loading = false }
}
function adoptClose() { adopt.open = false; adopt.unlockAsk = null }
async function adoptDo(row) {
  const req = adoptRequest(row)
  if (!req || adopt.busy) return
  adopt.busy = row.key; adopt.error = ''; adopt.note = ''
  try {
    await transport.termAdopt(req)
    adopt.note = `已接手 ${row.profile}${row.folder ? `・${row.folder}` : ''}（預設只能看，不能代答或代送）`
    void termPoller?.tickNow()
    adopt.rows = candidateRows(await transport.termAdoptCandidates())
  } catch (e) { adopt.error = String(e?.message ?? e) } finally { adopt.busy = '' }
}
async function adoptRelease(row) {   // 解除接手：後端只是忘掉它，不結束那個程式
  if (!row?.adopted || adopt.busy) return
  adopt.busy = row.id; adopt.error = ''
  try { await transport.termStop({ id: row.id }); adopt.note = '已解除接手（那個視窗沒有被關掉）'; void termPoller?.tickNow() } catch (e) { adopt.error = String(e?.message ?? e) } finally { adopt.busy = '' }
}
function adoptUnlockAsk(row, kind) { adopt.unlockAsk = unlockRequest(row, kind) ? { id: row.id, kind, text: UNLOCK_TEXT[kind].ask, title: row.title } : null; adopt.error = '' }
function adoptUnlockCancel() { adopt.unlockAsk = null }
async function adoptUnlockConfirm() {
  const a = adopt.unlockAsk
  const req = a ? unlockRequest(terms.rows.find(r => r.id === a.id), a.kind) : null
  if (!req || adopt.busy) return
  adopt.busy = a.id; adopt.error = ''
  try { await transport.termAdoptUnlock(req); adopt.unlockAsk = null; void termPoller?.tickNow() } catch (e) { adopt.error = String(e?.message ?? e); adopt.unlockAsk = null } finally { adopt.busy = '' }
}
// 夥伴停在要本人處理的提示：每種情況提醒一次，提示消失後再出現才會再提醒；舊版後端沒有這個命令就靜默略過
// 權限詢問：讀完整的提示給本人看，按下去時文字變了後端就不送
const permissionDlg = reactive({ open: false, name: '', prompt: null, busy: false, error: '' })
const permissionDlgView = computed(() => permissionView(permissionDlg.prompt, permissionDlg.name))
function closePermissionDlg() { permissionDlg.open = false }
// 有危險判斷時的「不再詢問」類：按住一秒才送（比照手機）；放開、移開、視窗失焦、框關了或正在送出都取消
const permHold = createHold({ onDone: n => { void answerPermission(true, n) }, state: reactive({ key: null }) })
watch(() => [permissionDlg.open, permissionDlg.busy, permissionDlg.prompt?.choice_hash], () => permHold.cancel())
window.addEventListener('blur', () => permHold.cancel())
const permPress = o => { if (!o.hold) void answerPermission(o.kind !== 'deny', o.n) }   // 要按住的，放開時的 click 不算
const permHoldOk = o => o.hold && !o.disabled && !permissionDlg.busy
function permHoldStart(o) { if (permHoldOk(o)) permHold.start(o.n) }
function permHoldKey(o, e) { if (permHoldOk(o) && permHold.keyDown(o.n, e)) e.preventDefault() }
async function openPermissionDlg(item) {
  if (permissionDlg.open) return
  // 本人正開著它的終端畫面：不跳框搶按鍵，畫面上會有一行提示。下一輪再問，畫面關了就照常跳
  if (await termRemoteApi.viewActive(item.partner_id).catch(() => false)) return false   // 沒帶夥伴代號、查不到就當沒開著，照常跳框
  try {
    const prompt = await transport.partnerPermissionPrompt(item.name)
    Object.assign(permissionDlg, { open: true, name: item.name, prompt, busy: false, error: '' })
  } catch (e) { console.info('[ASN] 權限詢問讀不到', item.name, String(e?.message ?? e)) }
}
async function answerPermission(allow, choice = null) {
  const p = permissionDlg.prompt
  if (!p || permissionDlg.busy) return
  permissionDlg.busy = true; permissionDlg.error = ''
  try {
    // 照原選項按的：帶選項編號和綁定的雜湊；舊流程（外來訊息、舊版後端）照舊只送允許／拒絕
    if (choice !== null) await transport.partnerPermissionChoose(p.name, p.choice_hash, choice)
    else await transport.partnerPermissionAnswer(p.name, p.hash, allow)
    permissionDlg.open = false
  } catch (e) { permissionDlg.error = String(e?.message ?? e) } finally { permissionDlg.busy = false }
}
// 夥伴已經回答了：開著的提醒收掉。權限確認框正在送出時不動，結果由送出那邊處理
function closeGoneNotice(item) {
  if (launchNotice.open && noticeStillFor(item, launchNotice.body)) closeLaunchNotice()
  if ((item.code === 'permission' || item.code === 'held_message') && permissionDlg.open && permissionDlg.name === item.name && !permissionDlg.busy) closePermissionDlg()
}
if (!info.shot) { void refreshKnown(); void replaceFlow.load(); setInterval(() => { void refreshKnown(); void replaceFlow.load() }, 60_000) }
if (!info.shot) createPartnerNoticePoller({ fetch: () => transport.partnerNotices(), show: showLaunchNotice, onItem: openPermissionDlg, onGone: closeGoneNotice }).start()
if (!info.shot && transport.autoResumeStatus) createAutoResumePoller({ fetch: () => transport.autoResumeStatus(), show: showLaunchNotice, log: line => console.info('[ASN]', line) }).start()
// 沒有終端或舊版後端（沒有這幾個命令）時 term_list 會失敗，靜默略過；截圖模式不輪詢
let termSince = {}
const termPoller = info.shot ? null : createTermPoller({
  transport,
  onUpdate: raw => {
    const t = trackHeld(termSince, raw, Date.now())   // 忙碌／等你回答太久的提示（只有狀態與時間）
    termSince = t.since
    const rows = t.rows
    terms.rows = rows
    const live = new Set(rows.filter(r => r.prompt).map(r => promptKey(r.id, r.prompt)))
    for (const k of Object.keys(terms.dismissed)) if (!live.has(k)) delete terms.dismissed[k]   // 提示消失了就忘掉「我自己處理」，下次同樣的提示再跳
  },
  onError: () => {},
})

const app = createApp({
  setup() {
    const tab = shotTab, moreOpen = ref(false)
    let adTimer = null
    const startAds = () => { clearInterval(adTimer); adTimer = setInterval(() => { adI.value = nextAd(adI.value, ads.value.length) }, AD_MS) }
    // --shot 模式可用設定檔的 shotAd 固定停在某一則廣告（截圖用）；平常照常輪播
    if (info.shot && Number.isInteger(savedMe.shotAd)) adI.value = savedMe.shotAd
    else startAds()
    // 大幅廣告的左右鍵與小圓點：換了就重新計時，不會剛點完又被自動換掉
    const stepAd = d => { adI.value = d < 0 ? prevAd(adI.value, ads.value.length) : nextAd(adI.value, ads.value.length); if (!info.shot) startAds() }
    const jumpAd = i => { adI.value = goAd(i, ads.value.length); if (!info.shot) startAds() }
    setInterval(() => void refreshRooms('timer'), 60_000)
    void refreshRooms('start')
    const query = ref('')
    const collapsed = reactive({ [ARCHIVE_GROUP_KEY]: true })   // 「已封存」群組預設收合
    const dev = pages
    const isDevice = computed(() => !FIXED_TABS.some(t => t.key === tab.value))   // 名單頁（設備／廠商／狀態的頁籤）；其餘是對話、通知、使用指引、設定
    // 名單上方的四個大分頁（0.2.18）：目前在哪一個；點「夥伴」回到上次看的設備頁籤（沒有就第一個＝本機）
    const top = computed(() => topOf(tab.value))
    let lastDevTab = isDevice.value ? tab.value : ''
    watch(tab, t => { if (topOf(t) === 'partners' && t) lastDevTab = t })
    // 「⋯」小清單（設備多於 6 台時收進去的那些）：點外面、按 Esc、切到別的分頁、視窗失去焦點都收起（擁有者 11-12：「按出後，不會消失（按其它處）」）
    const moreWrap = ref(null)
    watch(tab, () => { moreOpen.value = false })
    document.addEventListener('mousedown', e => { if (moreOpen.value && !moreWrap.value?.contains(e.target)) moreOpen.value = false }, true)
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && moreOpen.value) moreOpen.value = false })
    window.addEventListener('blur', () => { moreOpen.value = false })
    function goTop(key) {
      if (key !== 'partners') { tab.value = key; return }
      const keys = dev.value.all.map(x => x.key)
      tab.value = keys.includes(lastDevTab) ? lastDevTab : keys[0] ?? ''
    }
    // 對話分頁：活動中的對話（30 天內有往來的夥伴與群組，新到舊；不含已封存、通知、已併進通知的舊列）；上方的搜尋框只篩這一頁
    const chatQuery = ref('')
    // 對話分頁的完整清單（lib/recent.mjs 的 chatListRows：活動中的對話＋有未讀的夥伴＋所有群組）；紅點用同一份算，搜尋只篩畫面上的
    const chatAll = computed(() => {
      void activityTick.value
      return chatListRows({ friends: activeFriends(friendsAct.value).filter(f => !isNoticeFriend(f) && !isMergedAway(f)), logOf: id => core.viewOf(id) ?? [], rooms: roomRows.value, now: Date.now() })
    })
    const chatRows = computed(() => filterChatRows(chatAll.value, normalizeSearchQuery(chatQuery.value), (f, q) => friendMatchesQuery(f, q, plain))   // 比對規則和名單搜尋一樣
      .map(x => (x.kind === 'room' ? x : { ...x, last: lastWords(core.viewOf(x.id) ?? []) })))
    // 釘選的對話永遠列在最上面，不受「近期有往來」限制（#1479）：清單裡沒有的，從夥伴名單／群組清單補一列；兩邊都找不到（已不存在）先不顯示，釘選紀錄照留
    const pinnedExtra = computed(() => {
      const have = new Set(chatAll.value.map(x => x.id))
      const out = []
      // 封存優先：activeFriends 已把封存的排除，釘選紀錄照留（解除封存就回來）
      for (const t of pinnedTargets(chatPins.value, activeFriends(friendsAct.value).filter(f => !isNoticeFriend(f) && !isMergedAway(f)), roomRows.value)) {
        if (have.has(t.id)) continue
        const f = t.friend, r = t.room
        if (f) out.push({ kind: 'friend', id: f.id, at: lastTrafficAt(core.viewOf(f.id) ?? []), friend: f, last: lastWords(core.viewOf(f.id) ?? []) })
        else out.push({ kind: 'room', id: r.chatId, at: Number.isFinite(r.at) ? r.at : 0, room: r })
      }
      return filterChatRows(out, normalizeSearchQuery(chatQuery.value), (f, q) => friendMatchesQuery(f, q, plain))
    })
    const chatRowsPinned = computed(() => sortPinned([...chatRows.value, ...pinnedExtra.value], chatPins.value))   // 釘選的排最上面，依釘選時間由早到晚；其餘照原順序
    const chatsUnreadN = computed(() => chatRowsUnread(chatAll.value))   // 對話清單上看得到的夥伴與群組的未讀（不含通知、已封存）；#1429 起紅點掛在「夥伴」分頁，不掛「對話」
    const partnersUnread = computed(() => dev.value.all.some(d => d.unread))   // 「夥伴」分頁的紅點：任一台設備頁籤有未讀（以前左邊直排一直看得到，現在收進夥伴裡）
    const moreOn = computed(() => dev.value.more.some(d => d.key === tab.value))
    const moreUnreadN = computed(() => moreUnread(dev.value.more))
    // 選到的頁籤不在現在的清單（改了維度、設備消失…）時退回第一個（設備維度的第一個就是本機）
    watch(dev, d => { if (!normalizeTab(tab.value, d.all.map(x => x.key))) tab.value = d.all[0]?.key ?? '' }, { immediate: true })
    const shown = computed(() => {
      if (!isDevice.value) return []
      // LINE 外觀（#1527）：沒有左邊的設備頁籤欄，名單不分頁、全部夥伴直接用分組（例如「Claude (7/20)」），每組可收合
      const flat = skin.value === 'line'
      const o = { tabDim: dims.tabDim, tabKey: flat ? null : tab.value, groupDim: dims.groupDim, selfNode: info.node, selfName: selfDeviceName.value, nodeNames: nodeNames.value, deviceOrder: devPrefs.deviceOrder, query: query.value, plainText: plain, pins: chatPins.value }
      // 「通知」對話不進名單（連搜尋也不列），只在「通知」分頁看
      const base = withoutNoticeItems(rosterShownGroups(activeFriends(friendsAct.value), o))
      // 已封存的不放進名單，另成最底下一個預設收合的「已封存（N）」群組（同一個分頁與搜尋字）
      const archived = rosterShownGroups(archivedFriends(friendsAct.value), o).flatMap(g => g.items).filter(f => !isNoticeFriend(f))
      return withArchivedGroup(injectPendingGroups(base, launchPending.value.filter(p => flat || !tab.value || p.node === tab.value)), archived)
    })
    const emptyText = computed(() => (normalizeSearchQuery(query.value) ? '沒有符合的聯絡人。' : conn.value === 'off' ? ROSTER_LOAD_FAIL_TEXT : conn.value !== 'on' ? ROSTER_CONNECTING_TEXT : '這一頁目前沒有視窗。'))
    const openAd = a => openAdWith(a, url => void linkApi.openUrl(url))
    // 左上角的名字＝這台設備的後台名字，只顯示不能改（#1803：設備名稱只在「設定 → 設備」改，全程式只有一個改名入口）
    // 設定頁「大頭貼」：選圖 → 前端裁成正方形縮成 96×96（webp／png，≤ 32 KB）→ 上傳；也可以移除改回自動產生
    const avBusy = ref(false), avMsg = ref(''), avFile = ref(null)
    const selfHasUpload = computed(() => isAvatarDataUrl(avatars.value[info.node]))
    const say = t => { avMsg.value = t; setTimeout(() => { if (avMsg.value === t) avMsg.value = '' }, 6000) }
    const avMenu = ref(false)
    const avApi = { toDataUrl: avatarFromFile, setAvatar: v => core.setSelfAvatar(v) }
    async function pickAvatar(ev) {
      const file = ev.target.files?.[0]; ev.target.value = ''
      if (!file) return
      avBusy.value = true
      try { say((await uploadAvatarFile(file, avApi)).message) } finally { avBusy.value = false }
    }
    async function removeAvatar() {
      avBusy.value = true
      try { say((await removeAvatarUpload(avApi)).message); lastSyncedAvatar = ''; void authApi.setLastAvatar(null).catch(() => {}) } finally { avBusy.value = false }
    }
    // 設定頁改「視窗外框」：Rust 端立刻改所有視窗的外框並通知各視窗的頁面換樣式
    const setFrame = async v => {
      frame.value = normalizeFrame(v)
      try { await settingsApi.setFrame(frame.value === 'native') } catch (e) { say(plainMessage(e)) }
    }
    // 設定頁改「關閉視窗時」「登入時自動啟動」：立刻通知 Rust 端
    const setCloseTo = async v => {
      closeTo.value = normalizeClose(v)
      try { await settingsApi.setCloseToTray(closeTo.value === 'tray') } catch (e) { say(plainMessage(e)) }
    }
    const setGuard = async on => {
      guard.busy = true
      try { applyGuard(await settingsApi.guardSet(on)) } catch (e) { say(plainMessage(e)); applyGuard(await settingsApi.guardGet().catch(() => null)) } finally { guard.busy = false }
    }
    const resumeGuard = async () => {
      guard.busy = true
      try { await settingsApi.guardResume(); applyGuard(await settingsApi.guardGet()) } catch (e) { say(plainMessage(e)) } finally { guard.busy = false }
    }
    const setAutostart = async on => {
      autostart.busy = true
      try { await autostartApi.set(on); autostart.on = on } catch (e) { say(plainMessage(e)); autostart.on = await autostartApi.get().catch(() => autostart.on) } finally { autostart.busy = false }
    }
    // 設定頁「讓 ASN 負責這台的收發室」與「改由 ASN 負責」（停舊版收發室橋，要再按一次確認）
    const runBridge = async fn => {
      bridge.busy = true
      try { applyBridgeStatus(await fn()) } catch (e) { bridge.error = plainMessage(e); say(bridge.error) } finally { bridge.busy = false; bridge.confirm = false }
    }
    const setBridgeRemoteLaunch = on => runBridge(() => bridgeApi.setRemoteLaunch(on))
    const setBridgeAutoResume = on => runBridge(() => bridgeApi.setAutoResume(on))
    // 壓縮 N 次自動交接（#1852）：開關與次數存在一起；次數夾在 2～10（跟 Rust 認的範圍一樣），不是數字就維持原本的
    const setBridgeCompact = (on, n) => runBridge(() => bridgeApi.setCompactHandoff(on, clampCompactN(n, bridge.compactN)))
    const setBridgeTermServer = on => runBridge(() => bridgeApi.setTermServer(on))
    const retryBridgeTermFetch = () => runBridge(() => bridgeApi.retryTermFetch())
    const setBridgePermPhone = on => runBridge(() => bridgeApi.setPermPhone(on))
    const setBridgeMobileView = on => runBridge(() => bridgeApi.setMobileView(on))
    const setBridgeRemoteInput = on => runBridge(() => bridgeApi.setRemoteInput(on))
    const setBridgeScreenWatch = on => runBridge(() => bridgeApi.setScreenWatch(on))
    const setBridgeUnaddressed = name => runBridge(() => bridgeApi.setUnaddressedTo(String(name ?? '')))
    const takeoverBridge = () => runBridge(() => bridgeApi.takeover())
    // 指引、設定的聊天窗（openPanel／closePanel 在上面）：列表只負責「點一項就開」，內容在右邊分頁或獨立視窗
    const panelGuide = computed(() => panelItem('guide', ui.panel.guide))
    const catSub = key => catSummary(key, {
      devices: visibleRows(deviceTree.value),
      hasUpload: selfHasUpload.value, nowPlayingOn: showNowPlaying.value, accountCount: accounts.state.list.length, accountCurrent: accounts.state.current?.email ?? '',
      skin: skin.value, frame: frame.value, mode: ui.mode, dpMode: ui.dpMode, toolbar: ui.toolbar, bubble: ui.bubble, tabDim: dims.tabDim, groupDim: dims.groupDim,
      notify: notifyPrefs.value, voiceEnabled: ttsVoices.value.enabled, ttsAuto: voiceCfg.tts_auto, sttLang: voiceCfg.stt_lang,
      closeTo: closeTo.value, trayOk: trayOk.value, autostartSupported: autostart.supported, autostartOn: autostart.on,
      maxPerHour: launchPrefs.maxPerHour, cwdCount: launchPrefs.cwdAllow.length, autoCheck: autoCheck.value, version: info.version,
    })
    const view = computed(() => (ui.tabs.length ? 'chat' : 'home'))
    // 窄視窗（#1192）：兩個窗格放不下就一次只顯示一個。從名單開對話、群組、設定、終端時（每個 openChatTab 之後）直接設 pane.showList = false 切到右邊；
    // 不監看 ui.tabs／ui.active：終端消失自動關分頁也會改到它們，使用者在名單看到一半會被切走。按「返回名單」回名單
    const winW = ref(window.innerWidth)
    window.addEventListener('resize', () => { winW.value = window.innerWidth })
    const paneOnly = computed(() => singlePane({ mode: ui.mode, width: winW.value, hasTabs: ui.tabs.length > 0, showList: pane.showList }))
    // 並排但右邊放不下展開的大頭貼欄時，自動收起（不改存檔的設定）
    const sideFolded = computed(() => ui.collapsed === true || autoFoldSide({ mode: ui.mode, width: winW.value }))
    const sideLocked = computed(() => sideAutoFolded({ mode: ui.mode, width: winW.value, collapsed: ui.collapsed }))
    // 自動收起鎖定時不改 ui.collapsed（鈕已反灰，這裡再擋一次，鍵盤或程式觸發也一樣）
    const toggleDp = () => { if (sideLocked.value) return; ui.collapsed = toggleCollapsed(ui.collapsed) }
    const backToList = () => { pane.showList = true }
    // 大幅廣告的網頁（iframe）：--shot 不載入；載入失敗或 5 秒內沒載入完就退回樣板（load 事件才算成功）
    const pageSrc = a => (info.shot || pageFail[a.key] ? '' : adPageUrl(a))
    const pageLoaded = reactive({})
    let pageTimer = null
    watch([adI, ads, view], () => {
      clearTimeout(pageTimer)
      const a = ads.value[adI.value]
      if (view.value !== 'home' || !a || !pageSrc(a)) return
      pageLoaded[a.key] = false
      pageTimer = setTimeout(() => { if (!pageLoaded[a.key]) pageFail[a.key] = true }, AD_PAGE_MS)
    }, { immediate: true })
    const pageDone = a => { pageLoaded[a.key] = true }
    const pageBroken = a => { pageFail[a.key] = true }
    // 分頁列：好友的對話分頁，加上「指引：…」「設定：…」兩種面板分頁（各最多一個）
    const tabItems = computed(() => ui.tabs.map(id => (id === NOTICE_TAB ? { id, panel: 'notice', nick: '通知', status: '', unread: 0 } : isPanelTab(id) ? panelTabItem(id.slice(1), ui.panel[id.slice(1)]) : isTermTab(id) ? termTabItem(terms.rows.find(r => r.id === termIdOf(id))) : tabFriend(id))).filter(Boolean))
    const mergedTabs = computed(() => tabItems.value.filter(t => !t.panel))   // 只有好友的對話才有對話窗
    const chatTabMenu = ref('')
    const chatTabMenuPin = computed(() => (chatTabMenu.value ? isPinned(chatTabMenu.value, ui.pinnedChat) : false))
    const closeChatTabMenu = () => { chatTabMenu.value = '' }
    const chatTabMenuPos = reactive({ x: 0, y: 0 })   // 選單出現在滑鼠位置（position:fixed），不受分頁列裁切
    const openChatTabMenu = (id, e) => { chatTabMenuPos.x = e?.clientX ?? 0; chatTabMenuPos.y = e?.clientY ?? 0; chatTabMenu.value = id }
    // 按選單以外任何地方（含拖曳區、別的元件攔掉 click 的地方、右鍵）、按 Esc、視窗失焦都收起選單。
    // 用 pointerdown 捕獲階段：不靠 click 冒泡到 #app（有些區域會 stopPropagation 或是拖曳區不送 click）。
    document.addEventListener('pointerdown', e => {
      const el = e.target instanceof Element ? e.target : null
      if (chatTabMenu.value && !el?.closest('.ctab-menu')) closeChatTabMenu()
      if (buddyMenu.value && !el?.closest('.buddy-menu')) closeBuddyMenu()
      if (roomMenu.value && !el?.closest('.room-menu')) closeRoomMenu()
      if (launchPicker.value && !el?.closest('.launch-picker') && !el?.closest('.search-ic')) closeLaunchPicker()
      if (deviceMenu.value && !el?.closest('.device-menu')) closeDeviceMenu()
    }, true)
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && chatTabMenu.value) closeChatTabMenu(); if (e.key === 'Escape' && roomMenu.value) closeRoomMenu() })
    // Esc：先收二級選單，再按一次才關主選單
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !buddyMenu.value) return
      const r = submenuNext({ open: buddyModel.open }, 'escape')
      if (r.consumed) buddyModel.open = false
      else closeBuddyMenu()
      e.preventDefault(); e.stopPropagation()
    }, true)
    window.addEventListener('blur', () => { if (chatTabMenu.value) closeChatTabMenu(); if (buddyMenu.value) closeBuddyMenu(); if (roomMenu.value) closeRoomMenu(); if (launchPicker.value) closeLaunchPicker(); if (deviceMenu.value) closeDeviceMenu() })
    const tabPinLabel = computed(() => (chatTabMenuPin.value ? '取消固定分頁' : '固定分頁'))
    const runTabMenu = fn => { const id = chatTabMenu.value; closeChatTabMenu(); if (id) fn(id) }
    const menuCloseTab = () => runTabMenu(id => applyChatTabClose(closeChatTab(ui, id)))
    const menuCloseOther = () => runTabMenu(id => applyChatTabClose(closeOtherChatTabs(ui, id, ui.pinnedChat)))
    const menuCloseRight = () => runTabMenu(id => applyChatTabClose(closeRightChatTabs(ui, id, ui.pinnedChat)))
    const menuCloseAll = () => { closeChatTabMenu(); applyChatTabClose(closeAllChatTabs(ui, ui.pinnedChat)) }
    const tabFriendOf = id => withCallState(tabFriend(id), mergedCalls[id] || callBeats.isCalling(id))   // 通話中的分頁算忙碌，關閉閒置不關
    const hasIdleTabs = computed(() => callTick.value >= 0 && idleTabIds(ui.tabs, ui.pinnedChat, tabFriendOf).length > 0)
    const menuCloseIdle = () => { closeChatTabMenu(); applyChatTabClose(closeIdleChatTabs(ui, ui.pinnedChat, tabFriendOf)) }
    // 「通知」內容分頁不能固定（還原時本來就會丟掉，釘了看起來像壞了）
    const menuTogglePin = () => runTabMenu(id => { if (id === NOTICE_TAB) return; const r = toggleChatPin(ui, id, ui.pinnedChat); ui.pinnedChat = r.pinned; ui.tabs = r.tabs })
    const chatTabMenuPanel = computed(() => isPanelTab(chatTabMenu.value) || chatTabMenu.value === NOTICE_TAB)   // 指引、設定、通知的分頁不能固定，選單不給「固定分頁」
    const isChatTabPinned = id => isPinned(id, ui.pinnedChat)
    // 左邊設備頁籤的手動排序：滑鼠拖放，或聚焦頁籤後按 Alt+上／下（設定的「設備與帳號」也有上移／下移鈕）。本機固定第一、不能拖
    const deviceDrag = ref('')
    const deviceDrop = reactive({ over: '', after: false })
    const clearDeviceDrag = () => { deviceDrag.value = ''; deviceDrop.over = ''; deviceDrop.after = false }
    const applyDeviceMove = (key, dir) => { devPrefs.deviceOrder = moveDevice(deviceTree.value.map(d => d.key), key, dir, { selfNode: info.node, visible: dev.value.all.map(d => d.key) }) }
    const onDeviceDragStart = (key, e) => { if (key === info.node) { e.preventDefault(); return } deviceDrag.value = key; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', key) }
    const onDeviceDragOver = (key, e) => {
      if (!deviceDrag.value || deviceDrag.value === key) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const r = e.currentTarget.getBoundingClientRect()
      deviceDrop.over = key
      deviceDrop.after = e.clientY > r.top + r.height / 2
    }
    const onDeviceDrop = (key, e) => {
      e.preventDefault()
      const drag = deviceDrag.value
      if (drag) devPrefs.deviceOrder = reorderDevice(deviceTree.value.map(d => d.key), drag, key, deviceDrop.over === key && deviceDrop.after, { selfNode: info.node })
      clearDeviceDrag()
    }
    const onDeviceTabKey = (key, e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || key === info.node || dims.tabDim !== 'device') return
      e.preventDefault()
      applyDeviceMove(key, e.key === 'ArrowUp' ? -1 : 1)
      setTimeout(() => document.querySelector(`[data-dev="${CSS.escape(key)}"]`)?.focus(), 0)
    }
    const tabDragId = ref('')
    const tabDrop = reactive({ over: '', after: false })   // 拖到哪個分頁上、左半還是右半（右半＝插在它後面，才放得到最後一個）
    const clearTabDrag = () => { tabDragId.value = ''; tabDrop.over = ''; tabDrop.after = false }
    const onTabDragStart = (id, e) => {
      tabDragId.value = id
      tabDrop.over = ''
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', id)
    }
    const onTabDragEnd = () => clearTabDrag()
    const onTabDragOver = (beforeId, e) => {
      const dragId = tabDragId.value
      if (!dragId || dragId === beforeId) return
      if (!chatTabSameZone(dragId, beforeId, ui.pinnedChat)) {
        e.dataTransfer.dropEffect = 'none'
        return
      }
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const r = e.currentTarget.getBoundingClientRect()
      tabDrop.over = beforeId
      tabDrop.after = e.clientX > r.left + r.width / 2
    }
    const onTabDrop = (beforeId, e) => {
      e.preventDefault()
      const dragId = tabDragId.value || e.dataTransfer.getData('text/plain')
      if (!dragId || dragId === beforeId || !chatTabSameZone(dragId, beforeId, ui.pinnedChat)) {
        clearTabDrag()
        return
      }
      const r = moveChatTab(ui.tabs, ui.pinnedChat, dragId, dropInsertBefore(ui.tabs, ui.pinnedChat, beforeId, tabDrop.over === beforeId && tabDrop.after))
      ui.pinnedChat = r.pinned
      ui.tabs = r.tabs
      clearTabDrag()
    }
    const tabDragClass = id => ({
      'tab-dragging': tabDragId.value === id,
      'tab-drop-before': tabDrop.over === id && !tabDrop.after,
      'tab-drop-after': tabDrop.over === id && tabDrop.after,
    })
    // 設定頁「語音」：改了就寫回 Rust 端（驗證在那裡；失敗就還原成存檔的值並提示）
    const ttsVoices = ref({ enabled: true, voices: [], default: '' }), sttSt = ref(null), voiceMsg = ref('')
    const sttText = computed(() => sttStatusText(sttSt.value))
    const refreshVoice = async () => {
      try { ttsVoices.value = await voiceApi.ttsVoices() } catch (e) { voiceMsg.value = plainMessage(e) }
      try { sttSt.value = await voiceApi.sttStatus() } catch { /* 取不到就不顯示 */ }
    }
    void refreshVoice()
    const saveVoice = async patch => {
      const next = normalizeCfg({ ...voiceCfg, ...patch })
      try { await voiceApi.cfgSet(next); Object.assign(voiceCfg, next); voiceMsg.value = ''; void refreshVoice() }
      catch (e) { voiceMsg.value = plainMessage(e) }
    }
    // 設定頁「帳號」（檔案操作全在 Rust 端）：Claude 帳號庫、Codex 目前登入、遠端設備的 Claude 帳號切換
    const accounts = createAccountsUi({
      invoke, transport, reactive,
      devices: () => launchDeviceRowsList.value.filter(d => d.key !== info.node && asnMap.value[d.key]),
      nodeLabel: n => launchDeviceRowsList.value.find(d => d.key === n)?.label ?? n,
    })
    watch(() => accounts.state.mod, m => stateLog.claudeMod(m), { deep: true })   // Claude 外掛狀態（啟動後的安裝檢查、設定頁讀取、claude-mod-status 事件）都走這一個出口
    const acctReady = ref(false)   // 帳號讀過一輪了（新手引導卡判斷已登入／沒登入要等它）
    void accounts.refresh().finally(() => { acctReady.value = true })
    // 設定頁「用量」：打開那一頁才讀本機記錄（Rust 端有快取，不會每次重掃）
    const usage = createUsageUi({ invoke, reactive })
    void accounts.loadTrust()
    // 設備細部頁「安裝並登入 Claude Code」：確認窗、進度（agent-setup 事件，手機要求的那一輪也會來）、取消、結果
    const agentInstall = createAgentInstall({ invoke, reactive, signedIn: async () => (await authApi.status().catch(() => null))?.signed_in === true })
    void agentInstall.load()
    // 設備細部頁「重新登入 Claude」（#1645）：別台走和手機同一套請求，本機開官方登入終端；本機登入好了才停（每幾秒讀一次帳號）
    const reloginFlow = createReloginFlow({
      invoke, reactive,
      checkLoggedIn: async () => { await accounts.refresh(); const cur = accounts.state.list.find(a => a.current === true); return !!cur && accounts.state.loginFailed !== true },
      // 登入成功後重讀列表與那台的帳號回報，帳號頁的「登入已失效」提示與標籤才會一起消失（#1960）
      onDone: (ok, node) => { if (!ok) return; void accounts.refreshRoster(); if (node && node !== info.node) void accounts.loadReports([node]) },
    })
    onBeforeUnmount(() => reloginFlow.stop())
    agentInstall.attach(core.hub)   // 只訂一次（再呼叫會先退訂舊的）；hub 把事件內容（payload）直接交給函式
    onBeforeUnmount(() => agentInstall.detach())
    // ---------- 新手引導卡（#1605）：這台電腦一個視窗也沒有時，取代「還沒有視窗」的空白字 ----------
    // 狀態全沿用既有偵測（ai_cli_detect 的 cliTools＋本機帳號），規則在 lib/new-computer-guide.mjs
    const guideHidden = ref(loadGuideHidden())
    const guideMsg = ref('')
    // 這台電腦的視窗數：跟名單同一套過濾（封存、通知、併進通知的舊列都不算），再加上正在開的
    const localWindowCount = computed(() => activeFriends(friendsAct.value).filter(f => f.node === info.node && !isNoticeFriend(f) && !isMergedAway(f)).length + launchPending.value.filter(p => p.node === info.node).length)
    const guideCtx = q => ({ conn: conn.value, rosterLoaded: rosterReady.value, query: q, localWindows: localWindowCount.value, hidden: guideHidden.value })
    const guideStates = computed(() => localVendorStates({
      detected: Object.keys(cliTools.value).length > 0, accountsReady: acctReady.value,
      installed: Object.fromEntries(GUIDE_VENDORS.map(v => [v.key, cliInstalled(cliTools.value, v.tool)])),
      accounts: { claude: accounts.state.list, grok: accounts.state.grok, codex: accounts.state.codex ? [{ email: codexLine(accounts.state.codex, accounts.state.codexErr), current: true }] : [] },
    }))
    const guideRowList = computed(() => guideRows({ states: guideStates.value, installAvail: Object.fromEntries(Object.entries(cliTools.value).map(([id, t]) => [id, t?.install_available === true])) }))
    // 夥伴頁：這一頁沒有視窗、而且看的是這台電腦那一頁（或不分設備頁）才出現
    const guideHereTab = computed(() => dims.tabDim !== 'device' || skin.value === 'line' || tab.value === info.node)
    const guideOnPartners = computed(() => !shown.value.length && guideHereTab.value && guideVisible(guideCtx(query.value)))
    const guideOnChats = computed(() => !chatRowsPinned.value.length && guideVisible(guideCtx(chatQuery.value)))
    const guideReshowPartners = computed(() => !shown.value.length && guideHereTab.value && guideReshowVisible(guideCtx(query.value)))
    const guideReshowChats = computed(() => !chatRowsPinned.value.length && guideReshowVisible(guideCtx(chatQuery.value)))
    // 「重新檢查」：重新偵測這台裝了哪些 AI（不用重開 ASN）；偵測期間鈕反灰、寫「正在檢查…」
    const guideRechecking = ref(false)
    const guideRecheck = async () => { guideRechecking.value = true; try { await refreshCliTools() } finally { guideRechecking.value = false } }
    const setGuideHidden = v => { guideHidden.value = v === true; saveGuideHidden(guideHidden.value) }
    // 「開一個視窗」：直接開「開新夥伴」對話框，選好這台電腦與那一家（本機偵測還沒好、不能開時停在第 1 頁）
    function openGuideWindow(vendor) {
      openPartnerDlg(info.node)
      if (partnerDlg.node !== info.node) return
      const m = dlgModels.value.find(x => x.id === vendor && x.installed)
      if (m) pickPartnerModel(m)
      partnerDlg.step = 2
    }
    async function guideAct(row) {
      guideMsg.value = ''
      const v = GUIDE_VENDORS.find(x => x.key === row?.key)
      if (!v) return
      if (row.action === 'open') { openGuideWindow(v.key); return }
      if (row.action === 'login') {
        // 登入：跟設定裡同一條路（ai_cli_login 開登入）
        if (v.key === 'claude') { await agentInstall.openTerminal(); guideMsg.value = agentInstall.state.msg; return }
        try { await cliLoginApi.login(v.tool) } catch (e) { guideMsg.value = String(e?.message ?? e) }
        return
      }
      if (row.action === 'install') { await agentInstall.ask(); await openPanel('setting', 'devices') }   // 安裝並登入：跟設備頁同一個確認窗與進度
    }
    // 官網：用系統瀏覽器開（open_link 只放行 http／https）；只開引導卡列出的那四個網址
    function guideSite(site) {
      if (!GUIDE_VENDORS.some(v => v.url === site?.url)) return
      linkApi.openLink(site.url).catch(e => console.info('[ASN] 開啟官網失敗', String(e?.message ?? e)))
    }
    // 本機帳號庫清單定期回報給收發室在 Rust 背景工作（report_loop），停在登入畫面也照跑；別台送來的切換指令定期取走（預設要本機按確認才切）。--shot 不輪詢指令。
    // 每 5 分鐘回報時順便重讀這台的額度紀錄，設備卡的額度條才不會停在開機那時的數字
    // 帳號列表（#374）也跟著這個節奏，但只在「設備與帳號」開著時讀（打開那一刻另讀一次，見下面監看設定頁那段）
    const devicesOpen = () => ['devices', 'accounts'].includes(normalizeCatKey(ui.panel.setting))
    setInterval(() => { void accounts.refreshQuota(); if (devicesOpen()) void accounts.refreshRoster() }, 5 * 60_000)
    // 帳號類事件走事件中心（#2038 PR-3）；兩處 Rust 送同名 claude-mod-status，前端一個訂閱
    const offAccountEvents = watchAccountEvents(core.hub, accounts)
    onBeforeUnmount(offAccountEvents)
    if (!info.shot) {
      setInterval(() => void accounts.pollIncoming(), ACCT_INCOMING_POLL_MS)
      core.hub.on('relay-bell', () => void accounts.pollIncoming())
    }
    // 有人要求切換這台的帳號：把視窗叫到前面，讓使用者看得到確認框
    watch(() => accounts.state.incoming.length, n => { if (n) void shellApi.showMain().catch(() => {}) })
    // 免確認切好之後也叫到前面，讓使用者看得到「已切換／還原」
    watch(() => accounts.state.done.length, n => { if (n) void shellApi.showMain().catch(() => {}) })
    // 名單設備標題右鍵：切換那台設備的 Claude 帳號
    const deviceMenu = ref('')
    const deviceMenuPos = reactive({ x: 0, y: 0 })
    const deviceAcct = reactive({ node: '', label: '', selected: '' })   // 右鍵「切換這台的 Claude 帳號」的專屬對話框
    const openDeviceMenu = (g, e) => {
      if (g.kind !== 'device' || g.node === info.node || !asnMap.value[g.node]) return
      closeBuddyMenu(); closeLaunchPicker()
      deviceMenuPos.x = e?.clientX ?? 0; deviceMenuPos.y = e?.clientY ?? 0
      deviceMenu.value = g.node
    }
    const closeDeviceMenu = () => { deviceMenu.value = '' }
    // 打開「切換這台的 Claude 帳號」專屬對話框（名單右鍵與設定的「設備」分類共用）
    const openDeviceAcct = async (node, email = '', vendor = 'claude') => {
      if (!node) return
      deviceAcct.node = node; deviceAcct.label = deviceTree.value.find(d => d.key === node)?.label ?? accounts.remoteNodes().find(d => d.key === node)?.label ?? ''; deviceAcct.selected = email   // 設備頁籤上點某個帳號的「切換」＝預先選好那個帳號，仍要在對話框按送出
      void shellApi.showMain().catch(() => {})
      if (!accounts.state.roster) void accounts.refreshRoster()   // 從名單右鍵直接開、還沒讀過帳號列表：讀一次讓各帳號帶額度
      await accounts.remoteSelect(node, vendor)
    }
    const deviceMenuSwitch = async () => {
      const node = deviceMenu.value
      closeDeviceMenu()
      await openDeviceAcct(node)
    }
    // 設定「設備」分類：設備 → 廠商 → 帳號。其他設備的帳號回報在有新設備出現時讀一次，也可按「重新整理」
    const cloudMem = ref(loadCloudNodes())   // 本機記住「上次判成雲端」的節點，離線時標示才不會消失
    const deviceTree = computed(() => buildDeviceTree({
      cloudNodes: cloudMem.value,
      friends: friends.value, nodeNames: nodeNames.value, nodeFacts: nodeFacts.value, version: info.version ?? '', nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, shown: devPrefs.deviceShown, removed: devPrefs.deviceRemoved, selfNode: info.node, asn: asnMap.value, launchers: {
        ...remoteLaunchers.value,
        [info.node]: { profiles: partnerModels.value.filter(m => m.installed).map(m => ({ id: m.profileId ?? m.id })), detected: Object.keys(cliTools.value).length > 0 },
      }, machines: remoteMachines.value,
      reports: accounts.state.reports, roster: accounts.state.roster, claudeState: accounts.state.quotaState,
      self: { claude: accounts.state.list.map(a => (a.current === true && accounts.state.loginFailed === true ? { ...a, login_failed: true } : a)), grok: accounts.state.grok, codex: { loggedIn: Boolean(accounts.state.codex), text: codexLine(accounts.state.codex, accounts.state.codexErr) } },
    }))
    watch(deviceTree, rows => { const next = nextCloudNodes(cloudMem.value, rows); if (!sameNodes(next, cloudMem.value)) { cloudMem.value = next; saveCloudNodes(next) } })
    // 開新夥伴第 2 頁廠牌卡的「尚未登入」（#2354）：本機看偵測得到的登入（Claude、Codex）加帳號庫（Grok）；別台看它的帳號回報，回報沒收到、過期的不標。Gemini 偵測不到登入，永遠不標
    watch([deviceTree, cliStatus, acctReady, () => partnerDlg.node], () => {
      const node = partnerDlg.node
      const states = vendorStatesOf(deviceTree.value.find(d => d.key === node))
      dlgLoginOut.value = !node ? {} : node === info.node
        ? { ...(acctReady.value ? loggedOutFromStates(states, ['grok']) : {}), ...loggedOutFromCli(cliStatus.value) }
        : loggedOutFromStates(states)
    }, { immediate: true })
    // 選著的廠牌變成不能選（剛查到沒登入）：改選第一個能選的，不停在反灰的卡片上
    watch(dlgVendors, rows => {
      if (!partnerDlg.open || !partnerDlg.node) return
      const cur = rows.find(m => m.id === partnerDlg.vendor)
      if (cur?.disabled) { const f = rows.find(m => !m.disabled); if (f) pickPartnerModel(f) }
    })
    const otherDeviceNodes = () => launchDeviceRowsList.value.map(d => d.key).filter(k => k && k !== info.node).slice(0, 20)
    watch(() => otherDeviceNodes().join(','), () => {
      const missing = otherDeviceNodes().filter(k => !accounts.state.reports[k])
      if (missing.length) void accounts.loadReports(missing)
    }, { immediate: true })
    // 別台的帳號回報自動重讀（#2158）：設備／帳號頁開著時每分鐘檢查一次，讀失敗超過 1 分鐘的、讀成功超過 5 分鐘的再讀；頁面關掉就停。剛登入就立刻讀
    // 離線中的設備讀過就不再重讀（讀取報錯時才不會每分鐘打一次）；App 在背景不排程，回到前景補一次（report-reload.mjs）
    const deviceOnline = n => isDeviceOnline(n, friends.value, { selfNode: info.node, asn: asnMap.value })
    const reportScheduler = createReportScheduler({ run: () => accounts.retryReports(otherDeviceNodes(), { isOnline: deviceOnline }), isOpen: devicesOpen })
    watch(devicesOpen, open => { if (open) reportScheduler.start(); else reportScheduler.stop() }, { immediate: true })
    onSignedIn = () => void accounts.retryReports(otherDeviceNodes(), { force: true })
    const closeDeviceAcct = () => { deviceAcct.node = '' }
    // 帳號列表裡的設備名（#374）：跟設備樹同一份名單
    const rosterNodeLabel = computed(() => nodeLabelOf(friends.value, { selfNode: info.node, nodeNames: nodeNames.value }))
    const deviceAcctView = computed(() => deviceAcctViewOf(accounts.state.remote, deviceAcct.selected, Date.now(), {
      quotaOf: email => rosterQuotaFor(accounts.state.roster, accounts.state.remote.vendor, email, { nodeLabel: rosterNodeLabel.value }),
    }))
    // 設定「設備與帳號」最上面的「我的帳號」：後台讀不到時是 null，不顯示這一區
    const myAccounts = computed(() => rosterView(accounts.state.roster, { nodeLabel: rosterNodeLabel.value }))
    const quotaReaders = createQuotaReaders({ invoke, onShareChanged: () => { void accounts.refreshRoster() }, reactive })
    void quotaReaders.load()
    // 帳號卡設備列的「切換」：不跳框，結果在那一列下方原位顯示；成功後重讀列表，卡片頂端與設備列一起變（#2111 ③）
    const switchAccountRow = v => {
      const vendor = v?.vendor === 'grok' ? 'grok' : 'claude'
      const email = String(v?.email ?? ''), node = String(v?.node ?? '')
      if (!email || !node) return
      const nowCurrent = () => {
        const acc = (myAccounts.value?.vendors ?? []).find(x => x.key === vendor)?.accounts.find(a => String(a.account).trim().toLowerCase() === email.trim().toLowerCase())
        return accountDeviceRows(deviceTree.value, vendor, email, acc?.usedOn).find(r => r.node === node)?.current === true
      }
      return accounts.switchRow({ vendor, email, node, label: String(v?.label ?? ''), self: node === info.node, synced: nowCurrent })
    }
    const deviceAcctTitleText = computed(() => deviceAcctTitle(deviceAcct.label))
    const deviceAcctSubmit = () => { const v = deviceAcctView.value; if (v.canSwitch) void accounts.remoteSwitch(v.switchEmail) }
    const installFromSettings = async () => {
      voiceMsg.value = '正在下載…'
      await voice.installStt()
      voiceMsg.value = voice.state.note
      void refreshVoice()
    }
    // ---------- 設定聊天窗的狀態快照與指令 ----------
    // 設定的狀態與動作都留在這裡（名單視窗的樞紐）。整合模式的分頁直接讀這份快照；分離模式的設定視窗用 asn:settings 事件收同一份，
    // 改了什麼用 asn:set 事件送回來，一律進同一個 applySetting。金鑰、存檔、Rust 指令都不離開這個視窗。
    const settingsState = computed(() => ({
      nowPlaying: { on: showNowPlaying.value, current: nowPlaying.value },
      status: me.status, hasUpload: selfHasUpload.value, avBusy: avBusy.value, avMsg: avMsg.value,
      notify: notifyPrefs.value, skin: skin.value, frame: frame.value, mode: ui.mode, dpMode: ui.dpMode, toolbar: ui.toolbar, bubble: ui.bubble,
      tabDim: dims.tabDim, groupDim: dims.groupDim,
      voice: { cfg: { tts_voice: voiceCfg.tts_voice, tts_auto: voiceCfg.tts_auto, stt_lang: voiceCfg.stt_lang, stt_model: voiceCfg.stt_model }, enabled: ttsVoices.value.enabled, voices: ttsVoices.value.voices, sttReady: Boolean(sttSt.value?.ready), installBusy: voice.state.install.busy, note: voice.state.install.text || voiceMsg.value || sttText.value },
      taskMgr: taskMgr.view(),
      devices: deviceTree.value, myAccounts: myAccounts.value, quotaReaders: quotaReadersView(quotaReaders.state),
      install: installView(agentInstall.state),
      relogin: reloginSnap(reloginFlow.state),
      accounts: {
        list: accounts.state.list.map(a => ({ ...a, quota: selfClaudeQuota(accounts.state.quotaState, a.email, { current: a.current === true, roster: accounts.state.roster, nodeLabel: rosterNodeLabel.value }) })), current: accounts.state.current, codexLine: codexLine(accounts.state.codex, accounts.state.codexErr),
        rowSwitch: { ...accounts.state.rowSwitch },   // 帳號卡設備列的切換結果（#2111 ③）
        busy: accounts.state.busy, confirmDel: accounts.state.confirmDel, msg: accounts.state.msg, mod: accounts.state.mod, allowSwitch: accounts.state.allowSwitch, autoAdd: autoAddClaude.value, autoNote: accounts.state.autoNote,
        remote: { node: accounts.state.remote.node, devices: accounts.remoteNodes(), list: accounts.state.remote.list, loading: accounts.state.remote.loading, busy: accounts.state.remote.busy, msg: accounts.state.remote.msg },
      },
      closeTo: closeTo.value, trayOk: trayOk.value, autostart: { supported: autostart.supported, on: autostart.on, busy: autostart.busy, blocked: autostart.blocked }, guard: { supported: guard.supported, on: guard.on, busy: guard.busy, paused: guard.paused, blocked: guard.blocked },
      replace: { cards: replaceFlow.view(), busy: replaceSt.busy, error: replaceSt.error, note: replaceSt.note },
      known: known.shown ? { peers: known.peers, busy: known.busy, error: known.error, ownFp: known.ownFp } : null,
      bridge: bridge.shown ? { compactHandoff: bridge.compactHandoff, compactN: bridge.compactN, enabled: bridge.enabled, running: bridge.running, legacy: bridge.legacy, takeoverAllowed: bridge.takeoverAllowed, remoteLaunch: bridge.remoteLaunch, autoResume: bridge.autoResume, screenWatch: bridge.screenWatch, permPhone: bridge.permPhone, mobileView: bridge.mobileView, remoteInput: bridge.remoteInput, termServer: bridge.termServer, termServerSupported: bridge.termServerSupported, termServerMissing: bridge.termServerMissing, keyProtection: bridge.keyProtection, termServerActive: bridge.termServerActive, termServerWhy: bridge.termServerWhy, envNotice: bridge.envNotice,termServerLocked: bridge.termServerLocked, termServerBackground: bridge.termServerBackground, termFetch: bridge.termFetch, termFetchKind: bridge.termFetchKind, termFetchDetail: bridge.termFetchDetail, unaddressedTo: bridge.unaddressedTo, error: bridge.error, busy: bridge.busy, confirm: bridge.confirm } : null,
      askpass: askpassInfo.shown ? { path: askpassInfo.path, example: askpassInfo.example, copied: askpassInfo.copied } : null,
      autoCheck: autoCheck.value, upd: { checking: upd.checking, installing: upd.phase === 'installing', manual: upd.manual, status: updateStatus({ checking: upd.checking, phase: upd.phase, info: upd.info, lastCheck: upd.lastCheck, error: upd.checkErr, current: info.version }) },
      usage: { loading: usage.state.loading, error: usage.state.error, data: usage.state.data, updated: usage.state.updated },
      launch: { tools: launchToolRows.value.map(t => ({ ...t, view: toolStatusView(cliStatus.value[t.toolId ?? t.id], cliStatusBusy.value), install: installRowView({ enabled: launchInstallOn(), toolId: t.toolId ?? t.id, installAvail: cliTools.value[t.toolId ?? t.id]?.install_available, installed: t.installed, status: cliStatus.value[t.toolId ?? t.id], ui: toolInstall.state }) })), checking: cliStatusBusy.value, maxPerHour: launchPrefs.maxPerHour, cwdList: launchPrefs.cwdAllow, cwdSuggest: suggestCwds(launchPrefs.cwdAllow, launchPrefs.recentCwd), cwdMsg: launchCwdMsg.value, msg: launchMsg.value },
      piSetup: piSetupView(piSetup.raw, piSetup),
      version: info.version, deviceName: selfDeviceName.value, uiLogMsg: uiLogMsg.value,
      log: buildLogView({ entries: releases.entries, current: info.version, available: upd.phase === 'idle' ? null : upd.info }),
      logNote: releasesNote(releases), logRetry: releases.phase === 'error',
    }))
    const applySetting = async (op, value) => {
      switch (op) {
        case 'notify': notifyPrefs.value = notifyWith(notifyPrefs.value, value?.key, value?.on); break
        case 'now-playing': showNowPlaying.value = value === true; break
        case 'frame': await setFrame(value); break
        case 'mode': await setMode(value); break
        case 'dpMode': ui.dpMode = normalizeDpMode(value); break
        case 'toolbar': ui.toolbar = TOOLBARS.includes(value) ? value : ui.toolbar; break
        case 'bubble': ui.bubble = normalizeBubble(value); break
        case 'skin': skin.value = normalizeSkin(value); break
        case 'tabDim': setTabDim(value); break
        case 'groupDim': dims.groupDim = value; break
        case 'voice-save': await saveVoice(value); break
        case 'voice-install': await installFromSettings(); break
        case 'acct-switch': await accounts.switchTo(value); break
        case 'row-switch': await switchAccountRow(value); break
        case 'acct-remove': await (value && typeof value === 'object' ? accounts.remove(String(value.email ?? ''), value.confirmed === true) : accounts.remove(value)); break   // 設備頁帳號行「⋯」的刪除：在那一行確認過就帶 confirmed
        case 'acct-allow-switch': await accounts.setAllowSwitch(value === true); break
        case 'quota-source': await quotaReaders.setSource(value?.source, value?.on); break
        case 'quota-refresh': await quotaReaders.setRefresh(value); break
        case 'quota-mm-add': await quotaReaders.addMinimax(value); break
        case 'quota-mm-remove': await quotaReaders.removeMinimax(value); break
        case 'quota-share': await quotaReaders.share(value); break
        case 'quota-unshare': await quotaReaders.unshare(value); break
        case 'quota-copy': await quotaReaders.copyCode(); break
        case 'quota-close': quotaReaders.closeCode(); break
        case 'quota-cancel': quotaReaders.cancelConfirm(); break
        case 'install-ask': await agentInstall.ask(); break
        case 'install-yes': await agentInstall.confirm(); break
        case 'install-no': agentInstall.decline(); break
        case 'install-cancel': await agentInstall.cancel(); break
        case 'install-terminal': await agentInstall.openTerminal(); break
        case 'install-close': agentInstall.dismiss(); break
        case 'install-allow': await agentInstall.setRemoteAllow(value === true); break
        case 'relogin-ask': reloginFlow.ask(String(value?.node ?? ''), value?.kind === 'local' ? 'local' : 'remote'); break
        case 'relogin-yes': await reloginFlow.yes(); break
        case 'relogin-no': reloginFlow.no(); break
        case 'relogin-close': reloginFlow.close(); break
        case 'grok-switch': await accounts.grokSwitch(String(value ?? '')); break
        case 'device-move': devPrefs.deviceOrder = moveDevice(deviceTree.value.map(d => d.key), String(value?.node ?? ''), value?.dir === -1 ? -1 : 1, { selfNode: info.node, visible: visibleRows(deviceTree.value).map(d => d.key) }); break
        case 'device-reorder': devPrefs.deviceOrder = reorderDevice(deviceTree.value.map(d => d.key), String(value?.drag ?? ''), String(value?.target ?? ''), value?.after === true, { selfNode: info.node }); break
        case 'device-restore': devPrefs.deviceRemoved = restoreDevice(devPrefs.deviceRemoved, String(value ?? '')); break
        case 'device-remove': devPrefs.deviceRemoved = removeDevice(devPrefs.deviceRemoved, String(value ?? ''), { selfNode: info.node }); break
        case 'device-show': devPrefs.deviceShown = showDevice(devPrefs.deviceShown, String(value ?? '')); break
        case 'device-switch': await (typeof value === 'object' && value ? openDeviceAcct(String(value.node ?? ''), String(value.email ?? ''), String(value.vendor ?? 'claude')) : openDeviceAcct(String(value ?? ''))); break
        case 'closeTo': await setCloseTo(value); break
        case 'autostart': await setAutostart(value === true); break
        case 'guard': await setGuard(value === true); break
        case 'guard-resume': await resumeGuard(); break
        case 'bridge-launch': await setBridgeRemoteLaunch(value === true); break
        case 'known-forget': if (value) await forgetKnown(value); break
        case 'device-rename': if (value?.node) await renameDevice(value.node, value.name); break
        case 'device-rename-clear': known.renameError = ''; break
        case 'replace-pick': if (value?.node && value?.old) replaceFlow.choose(String(value.node), String(value.old)); break
        case 'replace-do': if (value?.node && value?.old) await replaceFlow.replace(String(value.node), String(value.old)); break
        case 'replace-keep': if (value) await replaceFlow.dismiss(String(value)); break
        case 'known-login-ok': if (value?.node) await setKnownLoginOk(value.node, value.on); break
        case 'bridge-auto-resume': await setBridgeAutoResume(value === true); break
        case 'bridge-compact': await setBridgeCompact(value === true, bridge.compactN); break
        case 'bridge-compact-n': await setBridgeCompact(bridge.compactHandoff, value); break
        case 'bridge-term-server': await setBridgeTermServer(value === true); break
        case 'bridge-term-fetch-retry': await retryBridgeTermFetch(); break
        case 'bridge-screen-watch': await setBridgeScreenWatch(value === true); break
        case 'bridge-perm-phone': await setBridgePermPhone(value === true); break
        case 'bridge-mobile-view': await setBridgeMobileView(value === true); break
        case 'bridge-remote-input': await setBridgeRemoteInput(value === true); break
        case 'bridge-unaddressed': await setBridgeUnaddressed(value); break
        case 'bridge-takeover': bridge.confirm = true; break
        case 'bridge-takeover-yes': await takeoverBridge(); break
        case 'bridge-takeover-no': bridge.confirm = false; break
        case 'launch-recheck': toolInstall.clear(); await Promise.all([refreshCliTools(), refreshCliStatus(true)]); break   // 重新偵測並略過快取
        case 'launch-install-ask': toolInstall.ask(value); break
        case 'launch-install-yes': await toolInstall.confirm(); break
        case 'launch-install-no': toolInstall.decline(); break
        case 'askpass-copy': await copyAskpassPath(); break
        case 'autoCheck': autoCheck.value = value === true; break
        case 'check-update': await checkUpdate(true); break
        case 'releases-retry': await reloadReleases(true); break
        case 'usage-refresh': await usage.refresh(); break
        case 'launch-max': launchPrefs.maxPerHourSet = launchPrefs.maxPerHour = clampMaxPerHour(value); await saveLaunchPrefs(); break   // 只有這裡寫 maxPerHourSet；夾在 1～20（跟 Rust 認的範圍一樣），不然存了也不算數
        case 'launch-cwd-add': await addLaunchCwd(); break
        case 'launch-cwd-remove': await removeLaunchCwd(String(value ?? '')); break
        case 'launch-cwd-suggest': await addSuggestedCwd(String(value ?? '')); break
        case 'pi-setup-ask': piSetup.confirm = true; piSetup.msg = ''; break
        case 'pi-setup-cancel': piSetup.confirm = false; break
        case 'pi-setup-install': await runPiSetup(() => transport.piSetupInstall(), PI_SETUP_TEXT.installed); break
        case 'pi-setup-remove': await runPiSetup(() => transport.piSetupRemove(), PI_SETUP_TEXT.removed); break
        case 'pi-login': try { await cliLoginApi.login('pi'); piSetup.msg = CONNECT_TEXT.piLoginNote } catch (e) { piSetup.msg = piSetupError(e) } break
        case 'open-link': if (isAboutUrl(value) || value === PI_DOC_URL) { try { await linkApi.openLink(value) } catch (e) { console.info('[ASN] 開啟連結失敗', String(e?.message ?? e)); if (value === PI_DOC_URL) piSetup.msg = CONNECT_TEXT.openFail } } break   // 只放行「關於」頁那幾個網址與 pi 的官方說明
        case 'open-update': await openPanel('setting', 'update'); break   // 版本紀錄在 App 內設定的「更新」
        case 'open-guide': await openPanel('guide', ui.panel.guide || GUIDES[0]?.key); break
        case 'open-ui-log': uiLogMsg.value = ''; uiLogMsg.value = await openUiLog(invoke); break
        case 'tm-open': taskMgr.open(); break
        case 'tm-close': taskMgr.close(); break
        case 'tm-ask': taskMgr.ask(String(value ?? '')); break
        case 'tm-cancel': taskMgr.cancel(); break
        case 'tm-confirm': await taskMgr.confirm(); break
        case 'tm-view': taskMgr.openScreen(String(value ?? '')); break   // 視窗開著、在等你按確認的夥伴（#1635）：打開它的對話頁看終端
        case 'tm-wake': await taskMgr.wake(String(value ?? '')); break
        case 'tm-restart-ask': taskMgr.askRestart(String(value ?? '')); break   // 「重啟」：原位確認（#1860 F）
        case 'tm-restart-cancel': taskMgr.cancelRestart(); break
        case 'tm-restart-confirm': await taskMgr.confirmRestart(); break
        case 'tm-handover': await taskMgr.handover(String(value ?? '')); break   // 「請交接」列的「交接」鈕（#1852）
        case 'tm-adopt': void adoptLoad(); break   // 工作管理員「納入管理」（#1557）：打開跟以前同一個接手清單，安全檢查照舊
        case 'avatar-remove': await removeAvatar(); break
        case 'avatar-upload': avBusy.value = true; try { say((await uploadAvatarFile(value, { toDataUrl: async u => u, setAvatar: v => core.setSelfAvatar(v) })).message) } finally { avBusy.value = false } break   // 分離視窗已在自己那邊裁好圖，送來的是 data URL
        default: break
      }
    }
    // 分離模式的指引、設定視窗：開起來先問一聲（hello），樞紐回目前要顯示哪一篇與設定快照；之後設定一變就推新快照
    watch(() => ui.panel.setting, k => {
      if (normalizeCatKey(k) !== 'devices') taskMgr.close()   // 離開「設備」頁就不再更新工作管理員
      if (k === 'usage') void usage.refresh()
      if (normalizeCatKey(k) === 'launch') void refreshCliStatus(false)   // 打開「啟動設定」時查一次版本與登入（最新版 6 小時內不重抓）
      if (k) void accounts.refreshQuota()   // 打開設定頁（或換頁籤）時重讀額度
      if (['devices', 'accounts'].includes(normalizeCatKey(k))) void accounts.refreshRoster()   // 打開「設備」或「帳號」時讀一次帳號列表（#374）
    }, { immediate: true })
    const pushSettings = () => { if (ui.mode === 'split') emit('asn:settings', settingsState.value) }
    watch(settingsState, pushSettings, { deep: true })
    core.hub.on('asn:cmd', c => {
      if (c.op !== 'panel-hello' || !PANEL_KINDS.includes(c.kind)) return
      sync()   // 設定視窗的大頭貼要用 asn:state 裡的自己的節點與視窗名
      emit('asn:panel', { kind: c.kind, key: ui.panel[c.kind] })
      if (c.kind === 'setting') pushSettings()
      emit('asn:avatars', avatars.value)
    })
    core.hub.on('asn:set', c => {
      if (c.op === 'panel-size') { if (PANEL_KINDS.includes(c.kind)) sizes[c.kind] = normalizePanelSize({ w: c.w, h: c.h }) }
      else void applySetting(c.op, c.value)
    })
    const pickAvatarFile = file => applySetting('avatar-upload', file)
    return {
      eventHub: core.hub,   // 終端畫面的事件走這座（#2038 PR-6）；不能叫 hub（上面已有群組的 hub）
      termOpSlotEl,
      version: info.version, skin, lookNow, paneOnly, sideFolded, sideLocked, backToList, NOTICE_TAB, NOTICE_CATS, NOTICE_CAT_ICON, NOTICE_CAT_LABEL, noticeView, noticeShown, noticeAll, noticeUnreadN, noticeSelRow, goNotice, noticeTime, markAllNotices, openNoticeRow, accounts, accountLine, deviceMenu, deviceMenuPos, openDeviceMenu, closeDeviceMenu, deviceMenuSwitch, deviceAcct, deviceAcctView, deviceAcctTitleText, closeDeviceAcct, deviceAcctSubmit, DEVICE_CONFIRM_NOTE, DEVICE_CLOSE_NOTE, voice, voiceCfg, ttsVoices, sttSt, sttText, voiceMsg, saveVoice, installFromSettings, AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL,
      upd, autoCheck, checkUpdate, installUpdate, updateNoticeText, progressText, progressPct,
      reloginBar, LOGIN_NOT_SAVED_TEXT, LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_DISMISS, dismissNotSaved, dismissReloginBar, goLogin, rosterFail, retryRoster, sysAlert, retrySysAlert, partnerSync, retryPartnerSync, keyless, removeKeyless, roomsNote, refreshRooms,
      frame, FRAMES, FRAME_LABEL, setFrame, closeTo, CLOSE_CHOICES, CLOSE_LABEL, setCloseTo, trayOk, autostart, setAutostart, RESIZE_DIRS, resizeFrom, avMenu,
      contextLabel, avOf, elevatedBadge, meAv, avBusy, avMsg, avFile, selfHasUpload, pickAvatar, removeAvatar,
      openMember, ui, MODES, MODE_LABEL, setMode, tabItems, mergedTabs, logs, sendTo: sendMsg, nudgeTo, sendAttachTo, loadOlder, photoApi, shotApi, activateTab, closeChatTab: closeOneChatTab, toggleDp, plain,
      chatTabMenu, chatTabMenuPanel, chatTabMenuPos, openChatTabMenu, closeChatTabMenu, tabPinLabel, menuCloseTab, menuCloseOther, menuCloseRight, menuCloseAll, menuCloseIdle, hasIdleTabs, setPaneCall, menuTogglePin, isChatTabPinned,
      onTabDragStart, onTabDragEnd, onTabDragOver, onTabDrop, tabDragClass,
      MY_STATUS: MY_STATUS_OPTIONS, selfDeviceName, CONN_LABEL, connWhy, TOP_TABS_LINE, FIXED_TABS, TOP_TABS, top, goTop, chatRows, chatQuery, chatsUnreadN, partnersUnread, listTimeText, chatRowsPinned, isChatPinned, buddyMenuTitle, buddyPinLabel, buddyMenuTogglePin, roomMenu, roomMenuPos, roomMenuEl, roomMenuItems, roomPinLabel, openRoomMenu, roomMenuTogglePin, roomMenuPick, onPartnerOpDone, GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB, ads, adImageSrc, pageSrc, pageDone, pageBroken, DIMS, dims, setTabDim, groupOptions, dev, dimTab: computed(() => dims.tabDim), isDevice, moreOn, moreOpen, moreWrap, moreUnreadN, me, nowPlayingText: computed(() => nowPlayingLine(nowPlaying.value)), notifyPrefs, friends, conn, shown, query, collapsed,
      deviceDrag, deviceDrop, onDeviceDragStart, onDeviceDragOver, onDeviceDrop, onDeviceTabKey, clearDeviceDrag,
      GUIDE_TEXT, guideRechecking, guideRecheck, guideHidden, guideMsg, guideRowList, guideOnPartners, guideOnChats, guideReshowPartners, guideReshowChats, setGuideHidden, guideAct, guideSite,
      tab, adI, hub, roomRows, roomHue, roomInitial, groupFlow, openGroupMenu, decideCard, emptyText, openAd, stepAd, jumpAd, groupHeading, statusNote, asnBadge, remoteBtn, requestRemoteUpdate,
      GUIDES, view, SETTING_CATS, catSub, PANEL_KINDS, panelTabId, panelGuide, panelTitle, openPanel, closePanel, settingsState, applySetting, pickAvatarFile,
      selfNode: info.node, transport, remotePiModelsFor, emo, initial, openChat, ctl, vendorIcon: vendorIconSvg,
      searchInput, focusSearch, launchPicker, launchPickerPos, launchPickerEl, openLaunchPicker, closeLaunchPicker, launchDeviceRows: launchDeviceRowsList, launchDisableReason: launchDisableReasonFor, pickPartnerDevice, partnerDevKey, partnerCanNext, partnerNext,
      DISPLAY_MODES, partnerShowDisplay,
      terms, termPrompt, termWill, termPick, termConfirm, termDismiss,
      termSend, termSendRow, termSendDraft, termSendConfirmView, termSendOpen, termsClose, termSendAsk, termSendPhone, termSendBack, termSendConfirm, SEND_MAX,
      beingViewed, stopBeingViewed, termViewApi, remoteViewApi: mineViewApi, remoteInputApi, termPane, termPaneRow, termPaneFriend, termBarApi, termBarBlocked: termBarBlockedView, termBarOps, onTermBarOp, termClose, termCloseCancel, termCloseConfirm, TERM_CLOSE_NOTE, termPaneActive, termRoster, termComposer, openTermTab, termPaneAnswer, termTimeline, entryLabel,
      dlgRow, dlgVendors, dlgRemote, PI_REMOTE_VERSION_NOTE, piChoice, dlgAuto, dlgPiPick, partnerCanRun, launchModel, reloadLaunchModels, termWaitCount, openWaitingTerm,
      adopt, adoptLoad, adoptClose, adoptDo, adoptRelease, adoptUnlockAsk, adoptUnlockCancel, adoptUnlockConfirm, UNLOCK_TEXT,
      openPartnerDlg, closePartnerDlg, partnerDlg, PARTNER_NAME_MAX, partnerFgOnly, partnerModels, dlgModels, partnerCwdChoices, browsePartnerCwd, CWD_EMPTY_HINT, pickPartnerModel, submitPartnerDlg,
      launchNotice, closeLaunchNotice, openLaunchLogFolder,
      ruleSegs, permissionDlg, permissionDlgView, closePermissionDlg, answerPermission, permHold, permPress, permHoldStart, permHoldKey, HOLD_TIP,
      opDlg, closeOpDlg, launchNewFromOp, opRun, opRunner, onOpRun, buddyOpItems, openPartnerOp, buddyMenuEl, buddySubEl, buddyModelBtn, buddySubPos, buddySubEnabled, subEvent,
      buddyMenu, buddyMenuPos, openBuddyMenu, closeBuddyMenu, buddySlots, buddyModelItem, buddyMenuOpenChat, toggleBuddyConsole,
      buddyModel, buddyModelOp, buddyModelLabel, buddyModelWhy, buddyMenuView, buddyWhyOf, pickBuddyModel, modelDlg, modelDlgText, closeModelDlg, submitModelDlg, copyModelManual,
      launchToolRows, launchPrefs, launchCwdMsg, saveLaunchPrefs,
    }
  },
})
app.component('chat-pane', ChatPane)
app.component('term-view', TermView)
app.component('action-bar', ActionBar)
app.component('AsnToast', AsnToast)   // 結果提示（封存結果、釘選滿）：頁面根部掛一個，呼叫端用 showResult
app.component('asn-button', AsnButton)   // 共用按鈕：「這次登入沒能保存」橫幅的兩個動作用
app.component('AsnNote', AsnNote)    // 一般說明（info 灰字）：開新夥伴第 2 頁 Codex 型號清單的說明（#2353）
app.component('group-sheet', GroupSheet)
app.component('asn-dialog', AsnDialog)
app.component('asn-avatar', AsnAvatar)
app.component('pin-dot', PinDot)
app.component('new-guide-card', NewGuideCard)
app.component('partner-op-dialog', PartnerOpDialog)
app.component('partner-op-strip', PartnerOpStrip)
app.component('guide-doc', GuideDoc)
app.component('line-icon', LineIcon)
app.component('settings-panel', SettingsPanel)
app.component('relogin-bar', ReloginBar)
app.component('partner-sync-bar', PartnerSyncBar)   // 夥伴資料同步不上的橫幅（#2559）
app.component('keyless-bar', KeylessBar)   // 舊的內建通道夥伴要重新建立的橫幅（#2479）
app.component('sys-alert-bar', SysAlertBar)   // 自動發佈的告警沒能送到群組的橫幅（#2440）
app.component('roster-fail-bar', RosterFailBar)   // 名單傳不上去的橫幅（#2504）
const root = app.mount('#app')

await core.start()
if (!info.shot) void (async () => { await syncPendingDeviceName(invoke, store(ONBOARD_STORE), { info, core, me }, { node: info.node, notify: nickNotice }); await alignDeviceName(invoke, { info, core, me }, nickNotice) })()   // 啟動後對齊一次：本機視窗名以後台的設備名為準
pushLog(NOTICE_ID)   // 「通知」分頁讀這份（之後有新通知時 core 的 log 事件會再推）
sync()

// 還原上次開著的分頁與對話視窗：要等 1 對 1 名單（夥伴 ID 才對得上）與群組列表都載入；名單一直連不上、或群組列表讀取失敗，
// 就維持存檔不動，不會把它蓋掉（群組列表每 60 秒重抓，成功時再還原）
const restorePlan = () => planRestore(sess.saved, { friends: core.friends, rooms: roomFriends.value, pinned: ui.pinnedChat, rosterLoaded: core.rosterLoaded, roomsLoaded: hub.st.loaded, roomsErr: hub.st.err })
async function restoreOpenSession(r) {
  if (JSON.stringify(r.pinned) !== JSON.stringify(ui.pinnedChat)) ui.pinnedChat = r.pinned
  for (const k of PANEL_KINDS) if (!ui.panel[k]) ui.panel[k] = k === 'setting' ? normalizeCatKey(r.panel[k]) : r.panel[k]
  let rooms = []
  if (ui.mode === 'merged') {
    const saved = withoutNoticeTabs(r.tabs)   // 舊存檔裡的「通知」對話分頁一律不還原（通知只在「通知」分頁看）
    const tabs = orderTabs([...saved, ...ui.tabs.filter(id => !saved.includes(id))], ui.pinnedChat)
    ui.tabs = tabs
    if (!ui.active || !tabs.includes(ui.active)) ui.active = (tabs.includes(r.active) ? r.active : '') || tabs.at(-1) || ''
    rooms = tabs.filter(isRoomChat)
    for (const id of rooms) openedRooms.add(id)   // 群組分頁要持續讀新訊息（不經 openRoomChat：它會把主視窗拉到前面）
    for (const id of tabs) if (!isPanelTab(id)) pushLog(id)
    if (ui.active && !isPanelTab(ui.active) && !isRoomChat(ui.active)) { core.markRead(ui.active); void core.syncHistory(ui.active) }
  } else {
    for (const id of withoutNoticeTabs(r.windows)) await openChat(id)
    for (const kind of r.panelWindows) await openPanel(kind, ui.panel[kind])
  }
  sess.ready = true
  sync()
  // 整合模式的群組分頁讀進訊息：只有目前分頁照常標已讀，背景的分頁不標
  for (const id of rooms) { await hub.open(roomIdOf(id), id === ui.active ? {} : { mark: false }); pushLog(id) }
  if (rooms.length) sync()
}
if (!info.shot) {
  let restoring = false
  const go = () => { if (restoring) return; const r = restorePlan(); if (!r) return; restoring = true; void restoreOpenSession(r) }
  go(); core.on('state', go)
  watch(() => [hub.st.loaded, hub.st.err], go)   // 群組列表載完（或讀取失敗後重抓成功）也試一次
  setInterval(() => void pollOpenWindows(), 3000)
}

// ---------- --shot 模式：開一個對話、寄一封信＋一個震動、彈一則提示，然後截圖並結束 ----------
// 設定檔（asn-me.json）可帶：winMode（'merged' 才是整合模式，欄位名就是 winMode，不是 mode）、shotNoTabs（true＝不拍逐頁籤，只驗請求的測試用，#1991）、shotNoChat（true＝不開任何對話，
// 整合模式停在「開始」大幅廣告）、shotAd（固定停在第幾則廣告）、shotTab（起始頁籤）、shotSetting（逐頁籤截圖時設定聊天窗顯示哪一類，預設 look）、shotSettingSet（[{ op, value }…]：在設定窗裡改值的模擬）、shotLaunchNotice（true＝只拍背景逾時通知對話框）、shotPartnerDlg（true＝只拍開新夥伴對話框）。
if (info.shot) {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const waitPaint = async (frames = 3) => {
    for (let i = 0; i < frames; i++) await new Promise(r => requestAnimationFrame(r))
    await sleep(350)
  }
  if (savedMe.shotPartnerDlg) {
    // 開新夥伴對話框：三頁各拍一張，設備先選本機、不能開就選第一台能開的（候選來自 Rust 端的真實合併；截圖用暫存家目錄）
    const shotNode = [info.node, ...launchDeviceRowsList.value.map(d => d.key)].find(k => k && !launchDisableReasonFor(k)) ?? ''
    openPartnerDlg(shotNode)
    await refreshCwdCandidates()
    if (!partnerDlg.cwd) partnerDlg.cwd = partnerCwdChoices.value[0] ?? ''
    await waitPaint()
    await shellApi.showMain().catch(() => {})
    await waitPaint()
    await sleep(900)
    await shellApi.captureUiReady('partner-dlg-ready')
    await shellApi.takeShot('partner-dlg')   // 第 1 頁：設備
    // 沒有能開的設備就不硬切到第 2、3 頁（會拍出空白的設備與灰掉的按鈕），只在記錄寫原因
    if (partnerDlg.node) for (const n of [2, 3]) { partnerDlg.step = n; await waitPaint(); await shellApi.takeShot(`partner-dlg-${n}`) }
    else console.info('[ASN] 截圖：沒有能開新夥伴的設備，只拍第 1 頁', launchDeviceRowsList.value.map(d => [d.key, launchDisableReasonFor(d.key)]))
    closePartnerDlg()
  } else if (savedMe.shotLaunchNotice) {
    showLaunchNotice(backgroundRestoreNoticeText('夥伴-7'))
    await waitPaint()
    await shellApi.showMain().catch(() => {})
    await waitPaint()
    await shellApi.captureUiReady('launch-notice-ready')
    await shellApi.takeShot('launch-notice')
    closeLaunchNotice()
  } else {
  const all = core.snapshot().friends
  const target = savedMe.shotNoChat ? null : (all.find(f => f.unread > 0) ?? all.find(f => f.status !== 'offline') ?? all[0])
  if (target) {
    await openChat(target.id)
    if (ui.mode === 'merged') { const other = all.find(f => f.id !== target.id && f.status !== 'offline'); if (other) await openChat(other.id); await openChat(target.id) }
    await sleep(600)
    await core.send(target.id, '收到！我晚點看一下 :)')
    await core.nudge(target.id)
    await sleep(400)
    core.emit('notify', { kind: 'login', friend: core.friends.get(target.id), line: '已經登入', toast: true })
  }
  await sleep(1500)
  await shellApi.takeShot()
  // 沒開對話的整合模式：再各拍一張別則大幅廣告（正見、招租＝按鈕不可點）
  if (savedMe.shotNoChat && ui.mode === 'merged') {
    for (const [name, i] of [['ad-policy', Math.max(0, ads.value.findIndex(a => a.key === 'policy'))], ['ad-rent', ads.value.length - 1]]) { adI.value = i; await sleep(700); await shellApi.takeShot(name) }
    adI.value = Number.isInteger(savedMe.shotAd) ? savedMe.shotAd : 0
  }
  // 逐頁籤截圖：本機、第二台設備、對話（含群組）、使用指引（清單與一篇內容）、設定
  const p = pages.value.all
  // 指引、設定各拍一張「清單」與一張「點了一項之後的聊天窗」：整合模式＝右邊的分頁（拍名單視窗就看得到）；分離模式＝獨立視窗（另存 panel-*.png）
  for (const [name, key] of savedMe.shotNoTabs ? [] : [['local', p[0]?.key], ['device', p[1]?.key], ['last', p.at(-1)?.key], ['chats', 'chats'], ['guide', 'guide'], ['guide-doc', 'guide'], ['settings', 'settings'], ['settings-doc', 'settings']]) {
    if (!key) continue
    shotTab.value = key
    if (name === 'guide-doc') await root.openPanel('guide', 'bridge')
    if (name === 'settings-doc') {
      await root.openPanel('setting', savedMe.shotSetting || 'look')
      // shotSettingSet：[{ op, value }…]，模擬在設定窗裡改值——走跟分離視窗一樣的 asn:set 事件（整合模式也一樣），驗證改了馬上生效、也寫進存檔
      if (Array.isArray(savedMe.shotSettingSet)) for (const c of savedMe.shotSettingSet) { emit('asn:set', c); await sleep(400) }
    }
    await sleep(name.endsWith('-doc') ? 900 : 500)
    await shellApi.takeShot(name)
    if (name === 'guide-doc') await root.closePanel('guide')
    if (name === 'settings-doc') await root.closePanel('setting')
  }
  }
  await core.stop()
  await shellApi.quitApp()
}
blockContextMenu(document)
