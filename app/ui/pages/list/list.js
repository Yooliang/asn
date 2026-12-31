// 好友名單視窗：同時是整個程式的「樞紐」——AsnCore 跑在這裡，對話視窗與提示視窗只顯示、用事件下指令。
// 關掉這扇＝結束程式（Rust 端處理）。
import { LineIcon } from '../../lib/chat/line-icons.mjs'
import { caps, isPhone } from '../../shells/current-shell.mjs'
export { caps } from '../../shells/current-shell.mjs'
import { listTimeText } from '../../lib/chat/line-chat.mjs'
import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { guardBlankScreen } from '../../lib/core/blank-guard.mjs'
import { guardImeKeys } from '../../lib/core/ime-keys.mjs'
import { listenShortcuts } from '../../lib/core/shortcuts.mjs'
import { keepHandlersOnClockBack } from '../../lib/core/clock-back.mjs'
import { createListPaneDrag } from '../../lib/roster/list-pane-drag.mjs'
import { keepSpot } from '../../lib/roster/keep-spot.mjs'
import { normalizeSkin } from '../../lib/settings/skin.mjs'
import { GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB } from '../../lib/mobile/mobile-guides.mjs'
import { FIXED_TABS, TOP_TABS, TOP_TABS_LINE, groupHeading, groupUnread, adImageSrc, lampSay, statusNote, tabSay } from '../../lib/roster/tabs.mjs'
import { GUIDES } from '../../lib/settings/guides.mjs'
import { shellKind } from '../../shells/current-shell.mjs'
import { GuideDoc } from '../../lib/settings/guide-doc.mjs'
import { buildLogView } from '../../lib/update/changelog.mjs'
import { releasesNote } from '../../lib/update/releases.mjs'
import { SettingsPanel } from '../../lib/settings/settings-panel.mjs'
import { openUiLog } from '../../lib/settings/view-log.mjs'
import { shareUiLog } from '../../lib/settings/share-log.mjs'
import { isAboutUrl } from '../../lib/update/about-info.mjs'
import { PANEL_KINDS, isPanelTab, normalizePanelSize, panelTabId, panelTitle } from '../../lib/settings/panels.mjs'
import { winSizeAt } from '../../lib/core/win-size.mjs'
import { AsnDialog } from '../../lib/core/dialog.mjs'
import { toolStatusView } from '../../lib/launch/tool-status.mjs'
import { installRowView } from '../../lib/launch/tool-install.mjs'
import { launchInstallOn } from '../../lib/core/flags.mjs'
import { shownSettingCat, watchTermFetch } from '../../lib/term/term-fetch-watch.mjs'
import { normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { SECURITY_KEY, securityScope } from '../../lib/settings/security.mjs'
import { createSettingReread } from '../../lib/settings/setting-reread.mjs'
import { peerVerifyPanel, widePhonePanelProps, wideSettingCats } from '../../lib/roster/narrow-settings.mjs'
import { advancedVendorOf } from '../../lib/settings/advanced.mjs'
import { DIMS, groupOptions, normalizeRowLine, normalizeSortBy, rosterPick } from '../../lib/roster/dims.mjs'
import { NARROW_VIEW_BASE, VIEW_BASE } from '../../lib/core/core.mjs'
import { createReportScheduler } from '../../lib/core/report-reload.mjs'
import { emo, initial, plain } from '../../lib/chat/text.mjs'
import { nickWithDevice } from '../../lib/roster/twin-device.mjs'
import { ChatPane } from '../../lib/chat/chatpane.mjs'
import { TermView } from '../../lib/term/term-view.mjs'
import { ActionBar } from '../../lib/chat/actionbar.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../../lib/core/ui-kit.mjs'
import { AsnAvatar } from '../../lib/avatar/avatar-badge.mjs'
import { GroupSheet } from '../../lib/rooms/group-sheet.mjs'
import { AsnRoomAvatar } from '../../lib/avatar/room-avatar.mjs'
import { isRoomChat, roomIdOf } from '../../lib/mobile/mobile-rooms.mjs'
import { selfSeed, uploadAvatarFile } from '../../lib/avatar/avatar.mjs'
import { currentAvatarStyle, loadAvatarStyle, setAvatarStyle } from '../../lib/avatar/avatar-style.mjs'
import { sampleSeeds } from '../../lib/avatar/avatar-styles.mjs'
import {
  BUBBLES, BUBBLE_LABEL, TOOLBARS, TOOLBAR_LABEL, DP_LABEL, DP_MODES, MODES, MODE_LABEL, normalizeBubble,
  normalizeDpMode
} from '../../lib/roster/merge.mjs'
import { planRestore, sameSession } from '../../lib/chat/session.mjs'
import { draftsOf, setDraftKeeper } from '../../lib/chat/draft-store.mjs'
import { createAppDrafts } from '../../lib/chat/app-drafts.mjs'
import { pageVisibility } from '../../shells/page-visibility.mjs'
import { keepWindowDrafts } from '../../lib/chat/window-drafts.mjs'
import { orderTabs } from '../../lib/roster/ctabs.mjs'
import { nowPlayingLine } from '../../lib/roster/now-playing.mjs'
import { CLOSE_CHOICES, CLOSE_LABEL, FRAMES, FRAME_LABEL, notifyWith } from '../../lib/settings/prefs.mjs'
import { entryLabel } from '../../lib/term/term-chat.mjs'
import { usageAccountOf } from '../../lib/usage/usage-account.mjs'
import {
  RESIZE_DIRS, authApi, cliLoginApi, mobileAskApi, cloudApi, ctl, emit, invoke, linkApi, resizeFrom, shellApi,
  shotApi, store, termViewApi, usageApi
} from '../../lib/core/tauri.mjs'
import { useNarrowSettings } from '../../lib/roster/narrow-settings-view.mjs'
import { createRemoteCli } from '../../lib/mobile/remote-cli.mjs'
import { AsnCloudClaim } from '../../parts/cloud-claim.mjs'
import { AsnLeaveAsk } from '../../parts/leave-ask.mjs'
import { AsnDropHint } from '../../parts/drop-hint.mjs'
import { useFileDrop } from './use-file-drop.mjs'
import { AsnNarrowAsks } from '../../parts/narrow-asks.mjs'
import { AsnPeerVerify } from '../../parts/known-peers.mjs'
import { createCloudClaim } from '../../lib/account/cloud-claim.mjs'
import { AsnAcctTabs, AsnSettingHome } from '../../parts/setting-home.mjs'
import { AsnPageHead } from '../../parts/page-head.mjs'
import { AsnGuidePage } from '../../parts/guide-page.mjs'
import { bindBanner } from '../../lib/notice/banner-bind.mjs'
import { installBanner } from '../../lib/notice/notify-sinks.mjs'
import { notify, pageResult, setForeground } from '../../lib/notice/notify.mjs'
import { openChatLinkWhenReady } from '../../lib/web/web-chat-link.mjs'
import { sessionStore } from '../../lib/settings/local-prefs.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { WEB_LOCK_TEXT } from '../../lib/settings/web-lock.mjs'
import { saveFailText } from '../../lib/settings/save-health.mjs'
import { AsnNoticeList } from '../../lib/notice/notice-local.mjs'
import { reloginBarText } from '../../lib/account/relogin-bar.mjs'
import { PI_SETUP_TEXT, piSetupError, piSetupView } from '../../lib/launch/pi-setup.mjs'
import { CONNECT_TEXT, PI_DOC_URL } from '../../lib/launch/connect-tools.mjs'
import { CWD_EMPTY_HINT, clampMaxPerHour, suggestCwds } from '../../lib/launch/launch-prefs.mjs'
import { platformOf } from '../../lib/device/node-platform.mjs'
import { PartnerOpDialog } from '../../lib/partner/partner-ops-ui.mjs'
import { contextLabel } from '../../lib/account/context-usage.mjs'
import { elevatedBadge } from '../../lib/partner/elevated.mjs'
import {
  NOTICE_CATS, NOTICE_CAT_ICON, NOTICE_ID, NOTICE_TAB, withoutNoticeTabs
} from '../../lib/notice/notice.mjs'
import { LAUNCH_DEVICES_TEXT } from '../../lib/partner/partner-launch-ui.mjs'
import { ONBOARD_STORE } from '../../lib/onboard/onboard.mjs'
import { PinDot } from '../../lib/chat/pin-dot.mjs'
import { vendorIconSvg } from '../../lib/roster/vendor-icons.mjs'
import { PI_REMOTE_VERSION_NOTE } from '../../lib/mobile/mobile-launch.mjs'
import { PARTNER_NAME_MAX } from '../../lib/partner/partner-name.mjs'
import { accountLine, codexLine } from '../../lib/account/claude-accounts.mjs'
import { createQuotaReaders, quotaReadersView } from '../../lib/account/quota-readers.mjs'
import { createDeepseekBalance } from '../../lib/account/deepseek-balance.mjs'
import { createPiLogins } from '../../lib/account/pi-logins.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { installView } from '../../lib/launch/agent-install.mjs'
import { reloginSnap } from '../../lib/account/relogin-flow.mjs'
import { pressReloginAsk } from '../../lib/account/auth-entry.mjs'
import { GUIDE_TEXT } from '../../lib/device/new-computer-guide.mjs'
import { NewGuideCard } from '../../lib/device/new-computer-guide-view.mjs'
import { accountDeviceRows, nodeLabelOf, rosterQuotaFor, rosterView, selfClaudeQuota } from '../../lib/account/account-roster.mjs'
import {
  isDeviceOnline, moveDevice, removeDevice, reorderDevice, restoreDevice, showDevice, visibleRows
} from '../../lib/device/device-order.mjs'
import { dialogTitle as deviceAcctTitle, dialogView as deviceAcctViewOf } from '../../lib/device/device-acct-dialog.mjs'
import { deviceNameError, deviceNameOf, displayDeviceName } from '../../lib/device/device-known.mjs'
import { alignDeviceName, syncPendingDeviceName } from '../../lib/device/device-rename.mjs'
import { progressText, updateBarOn, updateNoticeText, updateStatus } from '../../lib/update/update.mjs'
import {
  AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL, keepsVoiceCfg
} from '../../lib/voice/voice-prefs.mjs'
import { MY_STATUS_OPTIONS } from '../../lib/partner/partner-status.mjs'
import { createApp, reactive, ref, computed, watch, nextTick, onBeforeUnmount } from './boot.mjs'
import {
  CONN_LABEL, autoAddClaude, autoCheck, autostart, bridge, browserNotify, checkUpdate, closeTo,
  devPrefs, frame, guard, hideUpdateBar, info, installUpdate, isChatPinned, listPace, me, meStore,
  notifyPrefs, nowPlaying, projectsShown, releases, reloadReleases, saveHealth, savedMe, setProjectOrder, showNowPlaying, skin, trayOk, uiScale, upd, updateFeed
} from './startup-prefs.mjs'
import { runShots } from './shot-run.mjs'
import { isHeldStore } from '../../lib/settings/settings-load.mjs'
import { createPhonePush } from './phone-push.mjs'
import { createPhoneVibrate } from './phone-vibrate.mjs'
import { createPhonePlay } from './phone-play.mjs'
import { accountAuthApi, phoneUsageApi, photoApi } from './ops-transport.mjs'
import { chatBarApi, opDialogApi, phoneBarApi, piLocalApi } from './ops-transport.mjs'
import { narrowPeerVerifyApi, peerVerifyApi } from './ops-transport.mjs'
import { remoteSetupApi } from './ops-transport.mjs'
import {
  asnMap, avOf, avatars,beingViewed, cloudOnline, conn,connWhy, core, dims, dismissNotSaved, dismissReloginBar,
  askLocalNotice, askQuiet, cancelLocalNotice, confirmLocalNotice, dismissLocalNotice, friends, goLogin, hub, linkReplaced, loadOlder, localConfirm, localNotices, logs, noticeD, wideLogs, lookNow, meAv, mineViewApi, nodeNames, realNames, openedRooms, paneNames, readIfWatched, noticeView, readListedNotices,
  partnerSync, phoneRest, pollOpenWindows, pushLog, refreshRooms, reloginBar, remoteBtn, deskRemoteInput,
  remoteFlow, requestRemoteUpdate, retryPartnerSync, rosterGap, pendingRows, retryLink, retryRoster, retrySysAlert, roomFriends, roomRows, roomsNote,
  narrowBack, narrowFourth, narrowFourthSt, narrowLeave, narrowLeaveSt, narrowSetSt, narrowSheetNav, narrowSheetGate, pushNarrowSheet, launchUnseen, rosterFail, sess, setLaunchGoRoster, setOnSignedIn, sizes, sync, sysAlert, ui, usageShare, rosterBusy, rosterMiss, rosterRetry, rosterUnread
} from './core-roster.mjs'
import { listScreen, listVisible } from './list-screen.mjs'
import { pageNetwork } from '../../shells/page-screen.mjs'
import { PANE_TELL } from '../../lib/chat/chatpane/pane-bar.mjs'
import { NOTICE_API } from '../../lib/settings/notice-prefs.mjs'
import { LOGIN_URL_HUB } from '../../lib/account/login-url.mjs'
import { TAKEOVER_API } from '../../lib/partner/takeover.mjs'
import { taskManagerApi } from './ops-transport.mjs'
import { createTermTell } from './term-tell.mjs'
import {
  addLaunchCwd, addSuggestedCwd, cliStatus, cliStatusBusy, cliTools, closeLaunchNotice,
  forgetKnown, restoreKnown, known, launchCwdMsg,launchMsg, launchNotice, launchPrefs, loadLaunchPrefs, loadPiSetup, remoteControlMsg, openLaunchLogFolder, piSetup,
  refreshCliStatus, refreshCliTools, refreshKnown, removeLaunchCwd, renameDevice, replaceFlow,
  ensureLaunchPrefs, launchPrefsUnread, listSeen, replacePace, replaceSt, runPiSetup, saveLaunchPrefs, sayPiSetup, setKnownLoginOk, setRemoteControl, stopBeingViewed,
  toolInstall, launchersSeen, remoteLaunchers, remoteMachines, uiLogMsg
} from './launch-state.mjs'
import {
  browsePartnerCwd, closeLaunchPicker, closePartnerDlg, dismissPartnerDlg, dlgModels, dlgPiPick, dlgRemote, dlgRow,
  dlgVendorNote, dlgVendors, focusSearch, launchDisableReasonFor, launchModel, launchModelPick, launchPicker,
  launchPickerEl, launchPickerPos, launchToolRows, openGuideSite, openPartnerDlg, openPartnerDlgOn, partnerActions, partnerCanNext, partnerCanRun,
  partnerChips, partnerCwdChoices, partnerDeviceRows, partnerDevKey, partnerDlg,
  partnerBack, partnerFgOnly, partnerModels, partnerNext, piChoice, pickPartnerDevice, pickPartnerModel,
  reloadLaunchModels, searchInput, startVendorLogin, termOpSlotEl, vendorLogin, vendorLoginGo, vendorModelLabel, vendorModelShown, vendorPicked
} from './partner-dialog.mjs'
import {
  buddyMenu, buddyMenuEl, buddyMenuPos, buddyMenuProject, buddyMenuTitle, buddyMenuTogglePin, buddyMenuView,
  buddyModelItem, buddyPin, buddySlots, buddyWhyOf, closeBuddyMenu,
  closeModelPick, closeOpDlg, launchNewFromOp, modelPick, modelSwitcher, onModelRecord, onModelRun, onOpRun, opNoteOf,
  buddyOpsCtx, listRowPressOf, onPartnerOpDone, opDlg, opRun, opRunner, openBuddyMenu, openLaunchPicker, openPartnerOp, openPartnerOpFor, openRoomMenu, refreshOpsCtx, handoverFromCard,
  roomMenu, roomMenuEl, roomMenuItems, roomMenuPos, roomMenuProject, roomMenuTogglePin, roomPin
} from './buddy-menu.mjs'
import {
  activateTab, addBarRecord, buddyMenuOpenChat, closeOneChatTab, closePanel, decideCard, goNotice, retryRoom, actUnsent, skipCard, submitCard, groupFlow, narrowGoto, panelHello, setWideDevicePick,
  markAllNotices, noticeAll, noticeListAll, noticeSelRow, noticeHiddenN, noticeShown, noticeUnreadN, nudgeTo, openChat,
  notifySync, openGroupMenu, openMember, openNoticeRow, openPanel, roomMenuPick, saveMe, sendAttachTo, sendMsg, setMode,
  setPaneCall, taskMgr, voice, voiceCfg, phoneShell, readAloud, phoneDict, phoneCall, bellTaps, phonePrefs, savePhonePrefs, phoneVoice, showDeviceSettings
} from './chat-open.mjs'
import {
  adI, adopt, adoptClose, adoptDo, adoptLoad, adoptRelease, adoptUnlockAsk, adoptUnlockCancel,
  adoptUnlockConfirm, ads, onTermBarOp, openTermTab,
  openWaitingTerm,
  partnerAct, selfDeviceName, setTabDim, submitPartnerDlg, termBarApi,
  termBarBlockedView, termBarOps, termClose, termCloseCancel, termCloseConfirm, termComposer,
  termConfirm, termDismiss, termPane, termPaneActive, termPaneAnswer, termPaneFriend, termPaneRow,
  termPick, termPrompt, termSend, termSendAsk, termSendBack, termSendConfirm,
  termSendConfirmView, termSendDraft, termSendOpen, termSendPhone, termSendRow, termTimeline,
  termWaitCount, termWill, terms, termsClose
} from './ads-terms.mjs'
import { useTabsPrefs } from './use-tabs-prefs.mjs'
import { withTermRows } from './term-rows.mjs'
import { useDevicesVoice } from './use-devices-voice.mjs'
import { useDeskAsk } from './use-desk-ask.mjs'
import { useNarrowChat } from './use-narrow-chat.mjs'
import { bindNarrowBoxBack, bindNarrowClaimBack, bindNarrowGroupBack } from './narrow-claim-back.mjs'
import { createSheetHold } from '../../lib/mobile/sheet-back.mjs'
import { useNarrowAsks } from './use-narrow-asks.mjs'
import { useAddPick } from './use-add-pick.mjs'
import { usePlusMenu } from './use-plus-menu.mjs'
import { useQuotaWall } from './use-quota-wall.mjs'
import { AsnAccountViewToggle } from '../../parts/account-view-toggle.mjs'
import { accountViewState, pickAccountView } from '../../lib/account/account-view.mjs'
import { useNarrowPeerVerify } from './use-narrow-peer-verify.mjs'
import { createBackfill, createNarrowPtr, makePtrZone } from '../../lib/mobile/pull-refresh.mjs'
import { lastWords } from '../../lib/mobile/mobile.mjs'
import { useDevicePane } from '../../lib/device/use-device-pane.mjs'
import { carryPanelToFourth } from '../../lib/roster/narrow-shell.mjs'
import { createKeyAcrossLayouts, holdsNewKey } from '../../lib/roster/key-layout.mjs'
import { useWideDevice } from './use-wide-device.mjs'
import { withCloudKeys } from '../../lib/settings/wide-device.mjs'
import { AsnNoticePage, useNarrowNotice } from '../../parts/notice-page.mjs'
import { AsnNoticeFeedList } from '../../parts/notice-feed-list.mjs'
import { AsnNoticeDetail } from '../../parts/notice-detail.mjs'
import { AsnRosterRow } from '../../parts/roster-row.mjs'
import { AsnGroupHead } from '../../parts/group-head.mjs'
import { UsageSheet } from '../../lib/usage/usage-bar.mjs'
import { AsnUrlsDrawer } from '../../parts/urls-drawer.mjs'
import { AsnAskBox, AsnWaitHand } from '../../parts/ask-box.mjs'
import { AsnPhoneChatHead, AsnPhoneHead, AsnPhoneOpsSheet, AsnPhonePlus, AsnPhoneTabs } from '../../parts/phone-frame.mjs'
import { AsnSelect } from '../../parts/setting-parts.mjs'
import { deskTabOf, narrowHeadKind, narrowPhoneCur, narrowPhoneDot, narrowPhoneIcon, narrowPhoneIndicator, narrowPhoneLabel, narrowPhoneTabs, narrowPlusPick, ONLY_VIEW_ARIA } from '../../lib/roster/narrow-phone-frame.mjs'
import { AsnLaunchStage } from '../../parts/launch-stage.mjs'
import { AsnTermAdopt, AsnTermClose, AsnTermList, AsnTermPaneAsk, AsnTermPrompt, AsnTermSendBody, AsnTermSendConfirm, AsnTermSendForm, AsnTermUnlock } from '../../parts/term-dialogs.mjs'
import { AsnPaneBox } from '../../parts/pane-box.mjs'
import { AsnChoiceCard, AsnChoiceGroup } from '../../parts/choice-card.mjs'
import { AsnAcctDone, AsnAcctIncoming, AsnDeviceAcct } from '../../parts/account-dialogs.mjs'
import { AsnLaunchNotice, AsnVendorLogin } from '../../parts/launch-dialogs.mjs'
import { AsnModelPicker } from '../../lib/launch/model-picker.mjs'
import { PROJECT_MOVE_LABEL, PROJECT_NEW_LABEL, openProjectAdd, addProjectParts, closeProjectDlg, closeProjectMenu, isProjectChat, pickProjectMenu, projectDlg, projectMenu, projectMenuItems, submitProjectDlg } from './project-menu.mjs'
import { LAUNCH_ACTION_TEXT } from '../../lib/launch/launch-stage.mjs'

const phonePush = caps.push && !info.shot ? createPhonePush({ node: info.node, native: phoneShell?.push ?? null, prefs: phonePrefs, state: reactive({ value: 'unavailable' }), save: savePhonePrefs }) : null
if (phonePush) phoneRest.pushed = phonePush.pushed
const phonePlay = createPhonePlay({ storeUpdate: caps.storeUpdate, rel: releases, version: () => info.version, open: url => linkApi.openLink(url), computed })
const playNew = () => phonePlay.view.value?.kind === 'new'
const phoneVibrate = caps.vibrate && !info.shot ? createPhoneVibrate({ caps, prefs: phonePrefs, save: savePhonePrefs, bridge: phoneShell }) : null

const termTell = createTermTell({ ref })
const termBarMsg = computed(() => termTell.current())

const app = createApp({
  setup() {
    const renameNode = ref('')
    const {
      tab, moreOpen, stepAd, jumpAd, query, collapsed, dev, isDevice, top, moreWrap, morePop, morePos, toggleMore, rail, goTop, chatQuery,
      chatRows, chatRowsPinned, chatsUnreadN, partnersUnread, moreOn, moreUnreadN, onlyView, onlyOptions, shown, partnerGroups, emptyText, setAccountRoster, openAd,
      avBusy, avMsg, avFile, selfHasUpload, say, avMenu, pickAvatar, uploadPicked, removeAvatar, prefFail, setFrame, setUiScale, setCloseTo,
      setGuard, resumeGuard, setAutostart, setBridgeRemoteLaunch, setBridgeAutoResume, setBridgeCompact,
      setBridgeTermServer, retryBridgeTermFetch, readBridge, setBridgePermPhone, setBridgeMobileView,
      setBridgeScreenWatch, setBridgeStatusNudge, setBridgeUnaddressed, takeoverBridge, panelGuide, panelGuideNote
    } = withTermRows(useTabsPrefs())
    const cloudClaim = createCloudClaim({ api: cloudApi, reactive, cloudAdd: caps.cloudAdd })
    const {
      catSub, view, paneOnly, sideFolded, sideLocked, toggleDp, backToList, pickTop, pageSrc, chatHint, swipe, swipeStart, swipeMove, swipeEnd, swipeStyle, pagerStyle, pagerMoved, pageStyle, chatPeek, chatPeekStyle, swipeTargetKey, pageDone, pageBroken,
      tabItems, tabBar, wheelTabs, mergedTabs, chatTabMenu, closeChatTabMenu, chatTabMenuPos, openChatTabMenu, tabPinLabel,
      menuCloseTab, menuCloseOther, menuCloseRight, menuCloseAll, hasIdleTabs, menuCloseIdle, menuTogglePin,
      chatTabMenuPanel, isChatTabPinned, deviceDrag, deviceDrop, deviceSort,
      onDeviceTabKey, tabSort,
      tabDragClass, ttsVoices, voicesFailed, sttSt, voiceMsg, sttText, refreshVoice, saveVoice, accounts, usage,
      agentInstall, reloginFlow, authPending, guideHidden, guideMsg, guideRowList, guideOnPartners, guideOnChats,
      guideReshowPartners, guideReshowChats, guideRechecking, guideRecheck, setGuideHidden, guideAct,
      guideSite, devicesOpen, deviceMenu, deviceMenuPos, deviceAcct, openDeviceMenu, closeDeviceMenu, groupHeadPressOf, chatTabPressOf, chatTabCloseIndex, avPressOf,
      openDeviceAcct, deviceMenuSwitch, deviceTree, otherDeviceNodes, fourthViewing, fourthLabel, fourthHead, fourthTitle, topShown, fourthPage, fourthBack
    } = useDevicesVoice({ tab, goTop, query, dev, chatQuery, chatRowsPinned, shown, selfHasUpload, avMenu, cloudClaim, playView: phonePlay.view })
    const deviceOnline = n => isDeviceOnline(n, friends.value, { selfNode: info.node, asn: asnMap.value, cloudOnline: cloudOnline.value })
    const reportScheduler = createReportScheduler({ run: () => accounts.retryReports(otherDeviceNodes(), { isOnline: deviceOnline }), isOpen: devicesOpen, isVisible: () => listSeen(), onVisibleChange: fn => listScreen.onVisibility(fn) })
    watch(devicesOpen, open => { if (open) reportScheduler.start(); else reportScheduler.stop() }, { immediate: true })
    setOnSignedIn(() => { void accounts.retryReports(otherDeviceNodes(), { force: true }); void core.syncReads(true) })
    setLaunchGoRoster(() => pickTop('partners'))
    const closeDeviceAcct = () => { deviceAcct.node = '' }
    const listPaneDrag = createListPaneDrag({ enabled: !caps.touchKeyboard, state: reactive({}) })
    const shellEl = ref(null)
    const shellStyle = computed(() => Object.assign({}, swipeStyle, listPaneDrag.style()))
    watch(shellEl, el => {
      if (!el || caps.touchKeyboard) return
      listPaneDrag.resize(el.clientWidth)
      new ResizeObserver(() => listPaneDrag.resize(el.clientWidth)).observe(el)
    })
    const rosterNodeLabel = computed(() => nodeLabelOf(friends.value, { selfNode: info.node, nodeNames: nodeNames.value }))
    const deviceAcctView = computed(() => deviceAcctViewOf(accounts.state.remote, deviceAcct.selected, Date.now(), {
      quotaOf: email => rosterQuotaFor(accounts.state.roster, accounts.state.remote.vendor, email, { nodeLabel: rosterNodeLabel.value }),
    }))
    const myAccounts = computed(() => rosterView(accounts.state.roster, { nodeLabel: rosterNodeLabel.value }))
    void accounts.refreshRoster()
    watch(() => accounts.state.roster, setAccountRoster, { immediate: true })
    const usageAccount = f => usageAccountOf(f, accounts.state.roster, caps.accountRoster)
    const compactLimit = computed(() => (bridge.shown && bridge.compactHandoff ? bridge.compactN : null))
    let usageShareKey = JSON.stringify(usageShare.value)
    watch([friends, () => accounts.state.roster, compactLimit], () => {
      const next = { accounts: Object.fromEntries(friends.value.map(f => [f.id, usageAccountOf(f, accounts.state.roster, caps.accountRoster)]).filter(([, a]) => a != null)), compactLimit: compactLimit.value }
      const key = JSON.stringify(next)
      if (key === usageShareKey) return
      usageShareKey = key
      usageShare.value = next
      sync()
    })
    const narrowPtr = createNarrowPtr({ reactive, enabled: () => paneOnly.value !== '', locked: () => swipe.locked === 'h', refreshAll: () => Promise.all([core.refreshRoster(), core.pull('manual')]) })
    const backfillLast = createBackfill({
      order: () => { const own = new Set(friends.value.map(f => f.id)); return partnerGroups.value.flatMap(g => g.items).filter(f => own.has(f.id) && !isRoomChat(f.id)) },
      lastOf: id => lastWords(core.viewOf(id) ?? []), syncHistory: id => core.syncHistory(id, { background: true }), signedIn: () => reloginBar.signedIn && paneOnly.value !== ''
    })
    watch([partnerGroups, () => reloginBar.signedIn], () => { void backfillLast() }, { immediate: true })
    const deskAsk = useDeskAsk({ view, ui, friends, pendingRows, selfNode: info.node, signedIn: () => reloginBar.signedIn, say: addBarRecord, hub: core.hub, paneOnly, quiet: askQuiet, pace: listPace })
    watch(paneOnly, only => core.setViewBase(only !== '' ? NARROW_VIEW_BASE : VIEW_BASE, deskAsk.paneOf(ui.active)?.holdOlder() ? ui.active : ''), { immediate: true })
    watch(() => reloginBar.signedIn, () => sync())
    const goLoginHere = isPhone ? () => narrowGoto.panel('setting', 'me') : goLogin
    bindBanner(watch, 'relogin_needed', () => ({ on: reloginBar.show, slots: { text: reloginBarText('desk') } }), { onAction: goLoginHere, onClose: dismissReloginBar })
    bindBanner(watch, 'login_not_saved', () => ({ on: reloginBar.notSavedShow }), { onAction: goLoginHere, onClose: dismissNotSaved })
    bindBanner(watch, 'roster_upload_failed', () => ({ on: rosterFail.show, busy: rosterFail.retrying }), { onAction: retryRoster })
    bindBanner(watch, 'store_failed', () => ({ on: saveHealth.st.show, busy: saveHealth.st.busy, slots: { text: saveFailText({ web: isWeb, desk: caps.hostAgents, names: saveHealth.st.names, held: saveHealth.st.held }) } }), { onAction: saveHealth.saveNow })
    bindBanner(watch, 'sys_alert_failed', () => ({ on: sysAlert.show, busy: sysAlert.retrying }), { onAction: retrySysAlert })
    bindBanner(watch, 'partner_sync_failed', () => ({ on: partnerSync.show, busy: partnerSync.retrying }), { onAction: retryPartnerSync })
    bindBanner(watch, 'partner_directory_failed', () => ({ on: partnerSync.directory }), { onAction: openLaunchLogFolder })
    bindBanner(watch, 'link_replaced', () => ({ on: linkReplaced.show }), { onAction: retryLink })
    bindBanner(watch, 'update_available', () => ({ on: updateBarOn(upd, 'available'), slots: { text: updateNoticeText(upd.info) } }), { onAction: installUpdate, onClose: hideUpdateBar })
    bindBanner(watch, 'update_running', () => ({ on: upd.phase === 'installing', slots: { text: progressText(upd.done, upd.total) } }))
    bindBanner(watch, 'update_failed', () => ({ on: updateBarOn(upd, 'failed'), slots: { text: upd.error } }), { onAction: installUpdate, onClose: hideUpdateBar })
    bindNarrowClaimBack({ flow: cloudClaim, sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate } })
    const addPick = useAddPick({ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    const quotaWall = useQuotaWall({ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    const acctView = accountViewState()
    bindNarrowBoxBack('partner-op', { state: opDlg, hide: closeOpDlg }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    bindNarrowBoxBack('model-pick', { state: modelPick, hide: closeModelPick }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    bindNarrowGroupBack({ flow: groupFlow, sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate } })
    bindNarrowBoxBack('new-partner', { state: partnerDlg, hide: dismissPartnerDlg }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    bindNarrowBoxBack('launch-notice', { state: launchNotice, hide: closeLaunchNotice }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    bindNarrowBoxBack('project-dlg', { state: projectDlg, hide: closeProjectDlg }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    bindNarrowBoxBack('device-acct', { state: { get open() { return deviceAcct.node !== '' } }, hide: closeDeviceAcct }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    bindNarrowBoxBack('tm-confirm', { state: { get open() { return Boolean(taskMgr.state.confirm) } }, hide: () => taskMgr.cancel() }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    const takeoverBox = reactive({ open: false })
    let takeoverClose = null
    bindNarrowBoxBack('takeover', { state: takeoverBox, hide: () => { if (takeoverClose?.()) { takeoverClose = null; takeoverBox.open = false } } }, { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    const takeoverHold = close => { takeoverClose = close; takeoverBox.open = true; return () => { if (takeoverClose !== close) return; takeoverClose = null; takeoverBox.open = false } }
    const forgetHold = createSheetHold({ record: 'forget-device', nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate })
    const wideCloudKey = isPhone ? has => narrowLeave.setKey(has, () => { void cloudClaim.add.leave() }) : null
    const newKey = () => Boolean(cloudClaim.add.state.secret)
    const keepKey = createKeyAcrossLayouts({
      watch, nextTick, isWide: () => paneOnly.value === '', holding: () => holdsNewKey(cloudClaim.add.state),
      hasKey: newKey, gone: () => narrowLeave.setKey(false),
      toWide: () => { wideCloudKey?.(newKey()); showDeviceSettings() }, toNarrow: () => narrowLeave.setKey(newKey()),
    })
    const { dev: wideDev, shown: wideDeviceShown, me: wideMeShown } = useWideDevice({ ui, paneOnly, view, deviceTree: computed(() => withCloudKeys(deviceTree.value, cloudClaim)), tabId: panelTabId('setting'), catOf: () => normalizeCatKey(ui.panel.setting) })
    setWideDevicePick(node => { if (paneOnly.value === '') wideDev.value = node })
    const narrowAsks = reactive(useNarrowAsks({
      reactive, enabled: () => isPhone, drawerEnabled: () => accountAuthApi?.supported?.() === true, askApi: mobileAskApi, accountAuth: accountAuthApi, verifyApi: peerVerifyApi,
      openLink: linkApi.openLink, notify: pageResult, readClipboard: () => navigator.clipboard.readText(), signedIn: () => reloginBar.signedIn, visible: () => listScreen.visible(),
      deviceName: node => deviceNameOf(node, { nodeNames: nodeNames.value, friends: friends.value }), realLabel: node => displayDeviceName(realNames.value[node]), bellTaps, onAuthorized: ({ node, account, healthy }) => { if (!healthy) authPending.start(node, account); void accounts.refreshRoster(); void accounts.loadReports([node]) },
      sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate }, onVisible: fn => listScreen.onVisibility(fn), pace: listPace,
    }))
    const narrowAccountAuth = Object.freeze({ ...accountAuthApi, authorize: pick => narrowAsks.openRelogin(pick) })
    const narrowRemoteCli = remoteSetupApi ? createRemoteCli({ api: remoteSetupApi, reactive, openLink: linkApi.openLink, screen: listScreen }) : null
    const fileDrop = useFileDrop({ target: window, view, ui, paneOnly, tabs: () => mergedTabs.value, paneOf: deskAsk.paneOf, fail: text => pageResult(text, 'fail') })
    const narrow = reactive(useNarrowChat({ ui, paneOnly, mergedTabs, skin, askBox: deskAsk.askBox, paneOf: deskAsk.paneOf, opsCtx: buddyOpsCtx, refreshOpsCtx, runOp: openPartnerOpFor, openGroup: openGroupMenu, voice: readAloud, caps, isPhone, sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate }, extraPhoneCss: () => paneOnly.value !== '', deviceCss: () => isPhone || wideDeviceShown.value || wideMeShown.value,dict: phoneDict, call: phoneCall, barApi: phoneBarApi, open: openChat, cardView: id => (isRoomChat(id) ? hub.cardViewOf(roomIdOf(id)) : null), skipCard, selfNode: () => info.node }))
    core.on('notify', n => { if (n.shake) narrow.shakeFor(n.friend.id) })
    core.on('notify', narrow.onNotice)
    const onHandover = (f, e) => (narrow.on ? narrow.handover(f.id) : handoverFromCard(f, e))
    if (phoneVibrate) core.on('notify', n => phoneVibrate.onNotice(n, view.value === 'chat' && paneOnly.value !== 'list' ? ui.active : ''))
    const actLocalNotice = (row, id) => (row.friendId ? openChat(row.friendId) : askLocalNotice(row, id))
    const narrowNotice = reactive(useNarrowNotice({
      paneOnly, tab, fourthViewing, friends, log: computed(() => logs[NOTICE_ID] ?? []), locals: localNotices, context: computed(() => noticeD.st.list), devices: deviceTree, roster: computed(() => (accounts.state.rosterLive ? accounts.state.roster : null)),
      unread: noticeUnreadN, markAllRead: readListedNotices, filter: noticeView, refreshRoster: () => accounts.refreshRoster(), caps, replaceState: replaceSt, refreshReplace: () => replacePace.wake(), screen: listScreen,
    }))
    const quotaReaders = createQuotaReaders({ invoke, onShareChanged: () => { void accounts.refreshRoster() }, reactive })
    if (caps.quotaReader) void quotaReaders.load()
    const deepseek = createDeepseekBalance({ invoke, reactive })
    if (caps.quotaReader) void deepseek.load()
    const piLogins = createPiLogins({ providers: force => piLocalApi.piProviders(force), login: () => cliLoginApi.login('pi'), errorText: plainMessage, reactive, log: (m, e) => console.info('[ASN]', m, String(e?.message ?? e)) })
    watch(friends, rows => piLogins.see(rows, info.node), { immediate: true })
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
      status: me.status, psm: me.psm, hasUpload: selfHasUpload.value, avBusy: avBusy.value, avMsg: avMsg.value,
      avSelf: selfSeed(info.node, info.window_name), avMates: sampleSeeds(friends.value),
      notify: phoneVibrate ? { ...notifyPrefs.value, ...phoneVibrate.values() } : notifyPrefs.value, skin: skin.value, frame: frame.value, uiScale: uiScale.value, mode: ui.mode, dpMode: ui.dpMode, toolbar: ui.toolbar, bubble: ui.bubble,
      tabDim: dims.tabDim, groupDim: dims.groupDim, groupPicked: dims.groupPicked === true, groupOrder: dims.groupOrder ?? [], sortBy: normalizeSortBy(dims.sortBy), rowLine: normalizeRowLine(dims.rowLine), projects: projectsShown.value.list.map(p => ({ id: p.id, name: p.name })),
      voice: caps.shellVoice ? phoneVoice.view() : { cfg: { tts_voice: voiceCfg.tts_voice, tts_auto: voiceCfg.tts_auto, stt_lang: voiceCfg.stt_lang, stt_model: voiceCfg.stt_model }, enabled: ttsVoices.value.enabled, voices: ttsVoices.value.voices, voicesFailed: voicesFailed.value, sttReady: Boolean(sttSt.value?.ready), installBusy: voice.state.install.busy, note: voice.state.install.text || voiceMsg.value, sttHelp: sttText.value },
      taskMgr: taskMgr.view(),
      remoteUpdates: remoteFlow.state(), devices: deviceTree.value, rosterUnread: rosterUnread.value, myAccounts: myAccounts.value, quotaReaders: { ...quotaReadersView(quotaReaders.state), deepseek: { ...deepseek.state } },
      install: installView(agentInstall.state),
      relogin: reloginSnap(reloginFlow.state),
      accounts: {
        list: accounts.state.list.map(a => ({ ...a, quota: selfClaudeQuota(accounts.state.quotaState, a.email, { current: a.current === true, roster: accounts.state.roster, nodeLabel: rosterNodeLabel.value }) })), current: accounts.state.current, currentErr: accounts.state.currentErr, codexLine: codexLine(accounts.state.codex, accounts.state.codexErr),
        rowSwitch: { ...accounts.state.rowSwitch }, switchVendors: accounts.state.switchVendors,
        busy: accounts.state.busy, confirmDel: accounts.state.confirmDel, msg: accounts.state.msg, mod: accounts.state.mod, modFresh: accounts.state.modFresh, msgKind: accounts.state.msgKind, allowSwitch: accounts.state.allowSwitch, autoAdd: autoAddClaude.value, autoNote: accounts.state.autoNote,
        remote: { node: accounts.state.remote.node, devices: accounts.remoteNodes(), list: accounts.state.remote.list, loading: accounts.state.remote.loading, busy: accounts.state.remote.busy, msg: accounts.state.remote.msg },
      },
      prefFail: { at: prefFail.at, text: prefFail.text }, closeTo: closeTo.value, trayOk: trayOk.value, autostart: { supported: autostart.supported, on: autostart.on, busy: autostart.busy, blocked: autostart.blocked, note: autostart.note }, guard: { supported: guard.supported, on: guard.on, busy: guard.busy, paused: guard.paused, blocked: guard.blocked },
      replace: { cards: replaceFlow.view(), busy: replaceSt.busy, error: replaceSt.error, note: replaceSt.note },
      renameError: known.renameError, renameNode: renameNode.value,
      known: known.shown ? { peers: known.peers, forgotten: known.forgotten, busy: known.busy, error: known.error, listError: known.listError, loginFail: known.loginFail, forgetFail: known.forgetFail, ownFp: known.ownFp } : null,
      bridge: bridge.shown ? { compactHandoff: bridge.compactHandoff, compactN: bridge.compactN, compactQuotaPct: bridge.compactQuotaPct, enabled: bridge.enabled, running: bridge.running, legacy: bridge.legacy, takeoverAllowed: bridge.takeoverAllowed, remoteLaunch: bridge.remoteLaunch, autoResume: bridge.autoResume, screenWatch: bridge.screenWatch, statusNudge: bridge.statusNudge, permPhone: bridge.permPhone, mobileView: bridge.mobileView, termServer: bridge.termServer, termServerSupported: bridge.termServerSupported, termServerMissing: bridge.termServerMissing, termServerFixed: bridge.termServerFixed, keyProtection: bridge.keyProtection, termServerActive: bridge.termServerActive, termServerWhy: bridge.termServerWhy, envNotice: bridge.envNotice,termServerLocked: bridge.termServerLocked, termServerBackground: bridge.termServerBackground, termFetch: bridge.termFetch, termFetchKind: bridge.termFetchKind, termFetchDetail: bridge.termFetchDetail, unaddressedTo: bridge.unaddressedTo, unaddressedMissing: bridge.unaddressedMissing, error: bridge.error, failAt: bridge.failAt, busy: bridge.busy, confirm: bridge.confirm } : null,
      autoCheck: autoCheck.value, upd: { checking: upd.checking, installing: upd.phase === 'installing', manual: upd.manual, status: updateStatus({ checking: upd.checking, phase: upd.phase, info: upd.info, lastCheck: upd.lastCheck, error: upd.checkErr, current: info.version, hidden: upd.hidden }) },
      usage: { loading: usage.state.loading, error: usage.state.error, data: usage.state.data, updated: usage.state.updated },
      launch: { tools: launchToolRows.value.map(t => ({ ...t, view: toolStatusView(cliStatus.value[t.toolId ?? t.id], cliStatusBusy.value), install: installRowView({ enabled: launchInstallOn(t.toolId ?? t.id), toolId: t.toolId ?? t.id, installAvail: cliTools.value[t.toolId ?? t.id]?.install_available, updateAvail: cliTools.value[t.toolId ?? t.id]?.update_available, installed: t.installed, status: cliStatus.value[t.toolId ?? t.id], ui: toolInstall.state }) })), checking: cliStatusBusy.value, maxPerHour: launchPrefs.maxPerHour, claudeRemoteControl: launchPrefs.claudeRemoteControl === true, cwdList: launchPrefs.cwdAllow, cwdSuggest: suggestCwds(launchPrefs.cwdAllow, launchPrefs.recentCwd, 3, platformOf(info.node)), cwdMsg: launchCwdMsg.value, msg: launchMsg.value, unread: launchPrefsUnread.value, remoteControlMsg: remoteControlMsg.value, accountSecurityPending: launchPrefs.accountSecurityPending },
      piSetup: piSetupView(piSetup.raw, piSetup), piLogins: piLocalApi && piSetup.raw?.pi === true ? piLogins.view() : null, piLoginsAway: { of: piLogins.away(remoteLaunchers.value, remoteMachines.value), failed: launchersSeen.value === 'failed' },
      version: info.version, deviceName: selfDeviceName.value, uiLogMsg: uiLogMsg.value,
      log: buildLogView({ entries: releases.entries, current: info.version, available: upd.phase === 'idle' ? null : upd.info }),
      logNote: releasesNote(releases), logRetry: releases.phase === 'error',
      push: phonePush?.view(), releasePush: phonePush?.release, play: phonePlay.view.value ?? undefined,
      browserNotify: caps.browserNotify ? browserNotify.view() : null,
    }))
    const settingReread = createSettingReread({
      read: still => Promise.all([readBridge(still), loadLaunchPrefs(still), accounts.loadTrust(still)]),
      ask: authApi.getAccountSecurity, shown: listVisible, onVisible: listScreen.onVisibility,
    })
    const applySetting = (op, value) => (op.startsWith('bridge-') || securityScope(op) ? settingReread.during(() => runSetting(op, value)) : runSetting(op, value))
    if (!caps.touchKeyboard) listenShortcuts(document, (op, value) => { void applySetting(op, value) })
    const runSetting = async (op, value) => {
      switch (op) {
        case 'notify': await notifySync?.catchUp(); if (!phoneVibrate?.set(value?.key, value?.on)) notifyPrefs.value = notifyWith(notifyPrefs.value, value?.key, value?.on); break
        case 'now-playing': showNowPlaying.value = value === true; break
        case 'push': phonePush?.setOn(value === true); break
        case 'browser-notify': await browserNotify.set(value === true); break
        case 'me-status': if (Object.hasOwn(MY_STATUS_OPTIONS, value)) me.status = value; break
        case 'me-psm': me.psm = typeof value === 'string' ? value.slice(0, 60) : me.psm; break
        case 'frame': await setFrame(value); break
        case 'uiScale': await setUiScale(value); break
        case 'mode': await setMode(value); break
        case 'dpMode': ui.dpMode = normalizeDpMode(value); break
        case 'toolbar': ui.toolbar = TOOLBARS.includes(value) ? value : ui.toolbar; break
        case 'bubble': ui.bubble = normalizeBubble(value); break
        case 'skin': skin.value = normalizeSkin(value); break
        case 'avatar-style': setAvatarStyle(value, emit); break
        case 'tabDim': setTabDim(value); break
        case 'rowLine': case 'groupDim': case 'groupOrder': case 'sortBy': Object.assign(dims, rosterPick(dims, op, value, { skin: skin.value })); break
        case 'projectOrder': setProjectOrder(value); break
        case 'voice-save': if (caps.shellVoice) phoneVoice.set(value); else await saveVoice(value); break
        case 'voice-install': await installFromSettings(); break
        case 'voice-preview': if (caps.shellVoice) phoneVoice.preview(); break
        case 'voice-mic-settings': if (caps.shellVoice) phoneVoice.openMicSettings(); break
        case 'acct-switch': await accounts.switchTo(value); break
        case 'row-switch': await switchAccountRow(value); break
        case 'acct-remove': await (value && typeof value === 'object' ? accounts.remove(String(value.email ?? ''), value.confirmed === true) : accounts.remove(value)); break
        case 'acct-remove-cancel': accounts.cancelRemove(); break
        case 'acct-allow-switch': await accounts.setAllowSwitch(value === true); break
        case 'quota-refresh': await quotaReaders.setRefresh(value); break
        case 'quota-mm-add': await quotaReaders.addMinimax(value); break
        case 'quota-mm-remove': await quotaReaders.removeMinimax(value); break
        case 'deepseek-key-save': await deepseek.saveKey(value); break
        case 'deepseek-key-remove': await deepseek.removeKey(); break
        case 'deepseek-balance-read': await deepseek.read(); break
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
        case 'relogin-ask': await pressReloginAsk(value, { api: accountAuthApi, devOf: node => deviceTree.value.find(d => d.key === node), confirm: (node, kind) => reloginFlow.ask(node, kind), drawer: pick => narrowAsks.openRelogin(pick), authPage: node => narrowGoto.panel('setting', 'devices', node), show: () => shellApi.showMain() }); break
        case 'relogin-yes': await reloginFlow.yes(); break
        case 'relogin-no': reloginFlow.no(); break
        case 'relogin-close': reloginFlow.close(); break
        case 'grok-switch': await accounts.grokSwitch(String(value ?? '')); break
        case 'device-move': devPrefs.deviceOrder = moveDevice(deviceTree.value.map(d => d.key), String(value?.node ?? ''), value?.dir === -1 ? -1 : 1, { selfNode: info.node, visible: visibleRows(deviceTree.value).map(d => d.key) }); break
        case 'device-reorder': devPrefs.deviceOrder = reorderDevice(deviceTree.value.map(d => d.key), String(value?.drag ?? ''), String(value?.target ?? ''), value?.after === true, { selfNode: info.node }); break
        case 'device-restore': replaceSt.note = ''; devPrefs.deviceRemoved = restoreDevice(devPrefs.deviceRemoved, String(value ?? '')); break
        case 'device-remove': devPrefs.deviceRemoved = removeDevice(devPrefs.deviceRemoved, String(value ?? ''), { selfNode: info.node }); break
        case 'device-show': devPrefs.deviceShown = showDevice(devPrefs.deviceShown, String(value ?? '')); break
        case 'device-switch': await (typeof value === 'object' && value ? openDeviceAcct(String(value.node ?? ''), String(value.email ?? ''), String(value.vendor ?? 'claude')) : openDeviceAcct(String(value ?? ''))); break
        case 'closeTo': await setCloseTo(value); break
        case 'autostart': await setAutostart(value === true); break
        case 'guard': await setGuard(value === true); break
        case 'guard-resume': await resumeGuard(); break
        case 'bridge-launch': await setBridgeRemoteLaunch(value === true); break
        case 'known-forget': if (value) await forgetKnown(value); break
        case 'known-restore': if (value) await restoreKnown(value); break
        case 'known-refresh': await refreshKnown(); break
        case 'roster-refresh': await core.refreshRoster(); break
        case 'device-rename': if (value?.node) { renameNode.value = value.node; await renameDevice(value.node, value.name) } break
        case 'device-rename-clear': known.renameError = ''; renameNode.value = ''; break
        case 'replace-pick': if (value?.node && value?.old) replaceFlow.choose(String(value.node), String(value.old)); break
        case 'replace-do': if (value?.node && value?.old) await replaceFlow.replace(String(value.node), String(value.old)); break
        case 'replace-clear': replaceSt.note = ''; break
        case 'replace-keep': if (value) await replaceFlow.dismiss(String(value)); break
        case 'known-login-ok': if (value?.node) await setKnownLoginOk(value.node, value.on); break
        case 'bridge-auto-resume': await setBridgeAutoResume(value === true); break
        case 'bridge-compact': await setBridgeCompact(value === true, bridge.compactN, bridge.compactQuotaPct); break
        case 'bridge-compact-n': await setBridgeCompact(bridge.compactHandoff, value, bridge.compactQuotaPct); break
        case 'bridge-compact-quota': await setBridgeCompact(bridge.compactHandoff, bridge.compactN, value); break
        case 'bridge-term-server': await setBridgeTermServer(value === true); break
        case 'bridge-term-fetch-retry': await retryBridgeTermFetch(); break
        case 'bridge-screen-watch': await setBridgeScreenWatch(value === true); break
        case 'bridge-status-nudge': await setBridgeStatusNudge(value === true); break
        case 'bridge-perm-phone': await setBridgePermPhone(value === true); break
        case 'bridge-mobile-view': await setBridgeMobileView(value === true); break
        case 'bridge-unaddressed': await setBridgeUnaddressed(value); break
        case 'bridge-takeover': bridge.confirm = true; break
        case 'bridge-takeover-yes': await takeoverBridge(); break
        case 'bridge-takeover-no': bridge.confirm = false; break
        case 'launch-recheck': toolInstall.clear(); await Promise.all([refreshCliTools(), refreshCliStatus(true)]); break   // 重新偵測並略過快取
        case 'launch-install-ask': toolInstall.ask(value); break
        case 'launch-install-yes': await toolInstall.confirm(); break
        case 'launch-install-no': toolInstall.decline(); break
        case 'open-play': if (caps.storeUpdate) phonePlay.open(); break
        case 'autoCheck': autoCheck.value = value === true; break
        case 'check-update': await checkUpdate(true); break
        case 'releases-retry': await reloadReleases(true); break
        case 'usage-refresh': await usage.refresh(); break
        case 'launch-max': { const n = clampMaxPerHour(value); await saveLaunchPrefs(() => ({ maxPerHour: n, maxPerHourSet: n })); break }
        case 'launch-remote-control': await setRemoteControl(value === true); break
        case 'launch-cwd-add': await addLaunchCwd(); break
        case 'launch-cwd-remove': await removeLaunchCwd(String(value ?? '')); break
        case 'launch-cwd-suggest': await addSuggestedCwd(String(value ?? '')); break
        case 'mod-install': await accounts.installMod(); break
        case 'pi-logins-read': await piLogins.show(); break
        case 'pi-logins-recheck': await piLogins.recheck(); break
        case 'pi-logins-open': await piLogins.open(String(value ?? '')); break
        case 'pi-logins-leave': piLogins.leave(); break
        case 'pi-setup-ask': piSetup.confirm = true; sayPiSetup(''); break
        case 'pi-setup-cancel': piSetup.confirm = false; break
        case 'pi-setup-install': await runPiSetup(() => piLocalApi.piSetupInstall(), PI_SETUP_TEXT.installed); break
        case 'pi-setup-remove': await runPiSetup(() => piLocalApi.piSetupRemove(), PI_SETUP_TEXT.removed); break
        case 'pi-login': try { await cliLoginApi.login('pi'); sayPiSetup(CONNECT_TEXT.piLoginNote) } catch (e) { sayPiSetup(piSetupError(e), true) } break
        case 'open-link': if (isAboutUrl(value) || value === PI_DOC_URL) { try { await linkApi.openLink(value) } catch (e) { console.info('[ASN] 開啟連結失敗', String(e?.message ?? e)); if (value === PI_DOC_URL) sayPiSetup(CONNECT_TEXT.openFail, true) } } break
        case 'open-update': await narrowGoto.panel('setting', 'update'); break
        case 'open-guide': await narrowGoto.panel('guide', ui.panel.guide || GUIDES[0]?.key); break
        case 'open-setting': await narrowGoto.panel('setting', String(value ?? '')); break
        case 'open-ui-log': uiLogMsg.value = ''; uiLogMsg.value = await openUiLog(invoke); break
        case 'share-ui-log': uiLogMsg.value = ''; uiLogMsg.value = await shareUiLog(); break
        case 'tm-open': taskMgr.open(); break
        case 'tm-close': taskMgr.close(); break
        case 'tm-ask': taskMgr.ask(String(value ?? '')); break
        case 'tm-cancel': taskMgr.cancel(); break
        case 'tm-confirm': await taskMgr.confirm(); break
        case 'tm-view': taskMgr.openScreen(String(value ?? '')); break
        case 'tm-wake': await taskMgr.wake(String(value ?? '')); break
        case 'tm-restart-ask': taskMgr.askRestart(String(value ?? '')); break
        case 'tm-restart-cancel': taskMgr.cancelRestart(); break
        case 'tm-restart-confirm': await taskMgr.confirmRestart(); break
        case 'tm-handover': await taskMgr.handover(String(value ?? '')); break
        case 'tm-adopt': if (!taskMgr.takeover(String(value ?? ''))) void adoptLoad(); break
        case 'avatar-remove': await removeAvatar(); break
        case 'avatar-upload': avBusy.value = true; try { say((await uploadAvatarFile(value, { toDataUrl: async u => u, setAvatar: v => core.setSelfAvatar(v) })).message) } finally { avBusy.value = false } break
        default: break
      }
    }
    const settingShown = k => {
      if (normalizeCatKey(k) !== 'devices') taskMgr.close()
      if (advancedVendorOf(k)) void refreshCliStatus(false)
      if (k === SECURITY_KEY) void ensureLaunchPrefs()
      if (advancedVendorOf(k) === 'pi') void loadPiSetup()
      if (advancedVendorOf(k) === 'claude') void accounts.refreshMod()
      if (normalizeCatKey(k) === 'devices') { void loadPiSetup(); void refreshCliStatus(false) }
      if (['devices', 'accounts'].includes(normalizeCatKey(k))) { void accounts.openPage() }
      else if (k) void accounts.refreshQuota()
    }
    watch([() => ui.panel.setting, () => ui.settingVisits], ([k], [was]) => { if (k !== was || ['devices', 'accounts'].includes(normalizeCatKey(k))) settingShown(k) }, { immediate: true })
    const narrowSet = reactive(useNarrowSettings({
      fourth: narrowFourth, st: narrowFourthSt, setSt: narrowSetSt, summary: catSub, apply: applySetting,
      wakeDevices: () => void replacePace.wake(), updateWaiting: () => (upd.phase !== 'idle' && !!upd.info) || playNew(), kind: shellKind, phone: isPhone, caps, settle: () => (narrowBack.busy() ? narrowBack.whenSettled() : null), addFlow: cloudClaim.add,
    }))
    watch(() => caps.shellVoice && (narrowSet.panel?.catKey === 'notify' || normalizeCatKey(ui.panel.setting) === 'notify'), on => { if (on) void phoneVoice.load() }, { immediate: true })
    const voicePageShown = () => narrowSet.panel?.catKey === 'notify' || (normalizeCatKey(ui.panel.setting) === 'notify' && (ui.mode === 'split' || ui.active === panelTabId('setting')))
    const rereadVoices = () => { if (voicesFailed.value && keepsVoiceCfg(caps) && voicePageShown()) void refreshVoice() }
    watch(voicePageShown, rereadVoices)
    document.addEventListener('visibilitychange', () => { if (caps.shellVoice && document.visibilityState === 'visible') phoneVoice.refreshMic() })
    const peerVerify = useNarrowPeerVerify({ api: narrowPeerVerifyApi, reactive, watch, panel: () => peerVerifyPanel({ paneOnly: paneOnly.value, view: view.value, active: ui.active, tabId: panelTabId('setting'), cat: normalizeCatKey(ui.panel.setting), dev: wideDev.value, narrowPanel: narrowSet.panel }), sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate } })
    const narrowDevice = useDevicePane({ panel: computed(() => narrowSet.panel), viewing: fourthViewing, deviceTree, openChat, rel: releases, feed: updateFeed, loadRel: reloadReleases, playView: phonePlay.view, openPlay: phonePlay.open, remote: remoteFlow })
    const wideDevice = useDevicePane({ panel: computed(() => ({ catKey: 'devices', dev: wideDev.value })), viewing: wideDeviceShown, deviceTree, openChat, rel: releases, feed: updateFeed, loadRel: reloadReleases, playView: phonePlay.view, openPlay: phonePlay.open, remote: remoteFlow })
    watch(() => narrowSet.panel?.catKey, k => { if (k) settingShown(k) })
    watch([myAccounts, deviceTree], () => accounts.settleRows())
    const shownCat = computed(() => normalizeCatKey(shownSettingCat({ mode: ui.mode, panelWins: sess.panelWins, paneOnly: paneOnly.value, view: view.value, active: ui.active, tabId: panelTabId('setting'), cat: ui.panel.setting, narrowPanel: narrowSet.panel })))
    watchTermFetch({ watch, onBeforeUnmount, state: bridge, open: () => shownCat.value === 'window', read: readBridge })
    watch(shownCat, k => {
      if (bridge.failAt) { bridge.failAt = ''; bridge.error = '' }
      remoteControlMsg.value = ''
      prefFail.at = ''
      void settingReread.show(caps.hostAgents && (k === SECURITY_KEY || k === 'devices' || advancedVendorOf(k) === 'claude'))
    }, { immediate: true })
    onBeforeUnmount(() => void settingReread.show(false))
    carryPanelToFourth({ watch, column: () => paneOnly.value, ui, toList: narrowBack.back, openCat: narrowSet.openCat, openGuides: narrowSet.openGuides })
    const pushSettings = () => { if (ui.mode === 'split') emit('asn:settings', settingsState.value) }
    watch(settingsState, pushSettings, { deep: true })
    core.hub.on('asn:cmd', c => {
      if (c.op !== 'panel-hello' || !PANEL_KINDS.includes(c.kind)) return
      sync()
      emit('asn:panel', panelHello(c.kind))
      if (c.kind === 'setting') { pushSettings(); rereadVoices() }
      emit('asn:avatars', avatars.value)
    })
    core.hub.on('asn:set', c => {
      if (c.op === 'panel-size') { if (PANEL_KINDS.includes(c.kind)) sizes[c.kind] = normalizePanelSize(winSizeAt(c, uiScale.value), sizes[c.kind]) }
      else void applySetting(c.op, c.value)
    })
    const phoneTabs = computed(() => narrowPhoneTabs(narrowFourthSt.fourth))
    const phoneCur = computed(() => narrowPhoneCur(swipeTargetKey.value || topShown.value, swipeTargetKey.value ? swipeTargetKey.value === 'notice' && !!narrowFourthSt.fourth : fourthViewing.value))
    const phoneIndicator = computed(() => narrowPhoneIndicator(phoneTabs.value, phoneCur.value, swipe))
    const phoneTabLabel = t => narrowPhoneLabel(t, fourthLabel.value)
    const phoneTabIcon = t => narrowPhoneIcon(t, fourthPage.value, narrowSet.acctTab)
    const phoneTabDot = t => narrowPhoneDot(t, { chats: chatsUnreadN.value, partners: partnersUnread.value, notice: noticeUnreadN.value + Number(launchUnseen.st.unseen), update: upd.phase === 'available' || playNew() })
    const pickPhoneTab = t => pickTop(deskTabOf(t))
    const plus = usePlusMenu({ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate }, op => { const pick = narrowPlusPick(op); if (pick === 'create') groupFlow.openCreate(); else if (pick === 'join') groupFlow.openJoin(); else if (pick === 'launch') openPartnerDlg(); else if (pick === 'project') openProjectAdd() })
    const narrowHead = computed(() => narrowHeadKind({ paneOnly: paneOnly.value, fourthViewing: fourthViewing.value, isDevice: isDevice.value, tab: tab.value }))
    const narrowHeadSub = computed(() => (conn.value === 'on' ? MY_STATUS_OPTIONS[me.status] + (me.psm ? ' · ' + me.psm : '') : CONN_LABEL[conn.value]))
    watch([paneOnly, narrowHead], plus.close)
    const pickAvatarFile = file => uploadPicked(file)
    return {
      eventHub: core.hub,
      fileDrop: fileDrop.state,
      askBox: deskAsk.askBox, askBody: deskAsk.askBody, rowAskBox: deskAsk.rowAskBox, rowAskBody: deskAsk.rowAskBody, openAskTerm: deskAsk.openAskTerm, handOf: deskAsk.handOf, setPane: deskAsk.setPane, paneRef: deskAsk.paneRef,
      narrow,
      narrowAsks, narrowAccountAuth,
      narrowRemoteCli,
      peerVerify,
      narrowPtr,
      narrowNotice, rosterGap,
      termOpSlotEl,
      version: info.version, skin, lookNow, paneOnly, sideFolded, sideLocked, backToList, pickTop, NOTICE_TAB, chatHint, swipe, swipeStart, swipeMove, swipeEnd, swipeStyle, shellEl, shellStyle, listPaneDrag, pagerStyle, pagerMoved, pageStyle, chatPeek, chatPeekStyle, swipeTargetKey, NOTICE_CATS, NOTICE_CAT_ICON, noticeView, noticeShown, noticeAll, noticeListAll, noticeUnreadN, noticeHiddenN, noticeSelRow, goNotice,markAllNotices, openNoticeRow, accounts, accountLine, deviceMenu, deviceMenuPos, openDeviceMenu, closeDeviceMenu, groupHeadPressOf, chatTabPressOf, chatTabCloseIndex, avPressOf, deviceMenuSwitch, deviceAcct, deviceAcctView, deviceAcctTitleText, closeDeviceAcct, deviceAcctSubmit, voice, voiceCfg, ttsVoices, sttSt, sttText, voiceMsg, saveVoice, installFromSettings, AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL,
      upd, autoCheck, checkUpdate, installUpdate,
      reloginBar, localNotices, localConfirm, dismissLocalNotice, actLocalNotice, askLocalNotice, cancelLocalNotice, confirmLocalNotice, roomsNote, refreshRooms,
      frame, FRAMES, FRAME_LABEL, setFrame, closeTo, CLOSE_CHOICES, CLOSE_LABEL, setCloseTo, trayOk, autostart, setAutostart, RESIZE_DIRS, resizeFrom, avMenu,
      contextLabel, avOf, avatars, elevatedBadge, meAv, headLock: isWeb ? WEB_LOCK_TEXT : null, avBusy, avMsg, avFile, selfHasUpload, pickAvatar, removeAvatar,
      openMember, ui, MODES, MODE_LABEL, setMode, tabItems, tabBar, wheelTabs, mergedTabs, paneNames, logs, wideLogs, sendTo: sendMsg, nudgeTo, addBarRecord, sendAttachTo, loadOlder, photoApi, shotApi, usageApi: phoneUsageApi ?? usageApi, usageAccount,compactLimit, activateTab, closeChatTab: closeOneChatTab, toggleDp, plain, nickWithDevice,
      chatTabMenu, chatTabMenuPanel, chatTabMenuPos, openChatTabMenu, closeChatTabMenu, tabPinLabel, menuCloseTab, menuCloseOther, menuCloseRight, menuCloseAll, menuCloseIdle, hasIdleTabs, setPaneCall, menuTogglePin, isChatTabPinned,
      tabSort, tabDragClass,
      caps, MY_STATUS: MY_STATUS_OPTIONS, selfDeviceName, CONN_LABEL, connWhy, rosterMiss, rosterBusy, rosterRetry, TOP_TABS_LINE, FIXED_TABS, TOP_TABS, top, goTop, chatRows, chatQuery, chatsUnreadN, partnersUnread, listTimeText, chatRowsPinned, isChatPinned, buddyMenuTitle, buddyPin, buddyMenuTogglePin, roomMenu, roomMenuPos, roomMenuEl, roomMenuItems, roomPin, openRoomMenu, listRowPressOf, roomMenuTogglePin, roomMenuPick, onPartnerOpDone, GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB, ads, adImageSrc, pageSrc, pageDone, pageBroken, DIMS, dims, setTabDim, groupOptions, dev, dimTab: computed(() => dims.tabDim), isDevice, moreOn, moreOpen, moreWrap, morePop, morePos, toggleMore, rail, moreUnreadN, me, nowPlayingText: computed(() => nowPlayingLine(nowPlaying.value)), notifyPrefs, friends, conn, shown, query, onlyView, onlyOptions, ONLY_VIEW_ARIA, collapsed,
      deviceDrag, deviceDrop, deviceSort, onDeviceTabKey,
      GUIDE_TEXT, panelGuideNote, guideRechecking, guideRecheck, guideHidden, guideMsg, guideRowList, guideOnPartners, guideOnChats, guideReshowPartners, guideReshowChats, setGuideHidden, guideAct, guideSite,
      tab, adI, hub, roomRows, groupFlow, openGroupMenu, decideCard, submitCard, skipCard, retryRoom, actUnsent, partnerGroups, emptyText, openAd, stepAd, jumpAd, groupHeading, groupUnread, lampSay, statusNote, tabSay, remoteBtn, requestRemoteUpdate,
      narrowDevice, wideDev, wideDevice,
      view, settingCats: wideSettingCats({ phone: isPhone, caps }), widePanel: widePhonePanelProps({ phone: isPhone, peerVerify, caps }), catSub, PANEL_KINDS, panelTabId, panelGuide, panelTitle, openPanel, closePanel, settingsState, applySetting, pickAvatarFile,
      selfNode: info.node, opDialogApi, chatBarApi, emo, initial, openChat, ctl, vendorIcon: vendorIconSvg,
      searchInput, focusSearch, launchPicker, launchPickerPos, launchPickerEl, openLaunchPicker, closeLaunchPicker, LAUNCH_DEVICES_TEXT, launchDeviceRows: partnerDeviceRows, launchDisableReason: launchDisableReasonFor, pickPartnerDevice, partnerDevKey, partnerCanNext, partnerNext, partnerBack, vendorLogin, vendorLoginGo, startVendorLogin, openGuideSite, vendorModelLabel, vendorModelShown, vendorPicked,
      termBarMsg, terms, termPrompt, termWill, termPick, termConfirm, termDismiss,
      termSend, termSendRow, termSendDraft, termSendConfirmView, termSendOpen, termsClose, termSendAsk, termSendPhone, termSendBack, termSendConfirm,
      beingViewed, stopBeingViewed, termViewApi, remoteViewApi: mineViewApi, remoteInputApi: deskRemoteInput, termPane, termPaneRow, termPaneFriend, termBarApi, termBarBlocked: termBarBlockedView, termBarOps, onTermBarOp, termClose, termCloseCancel, termCloseConfirm,termPaneActive, termComposer, openTermTab, termPaneAnswer, termTimeline, entryLabel,
      dlgRow, dlgVendors, dlgVendorNote, dlgRemote, PI_REMOTE_VERSION_NOTE, piChoice, dlgPiPick, partnerCanRun, launchModel, launchModelPick, reloadLaunchModels, termWaitCount, openWaitingTerm,
      adopt, adoptLoad, adoptClose, adoptDo, adoptRelease, adoptUnlockAsk, adoptUnlockCancel, adoptUnlockConfirm,
      partnerActions, partnerChips, partnerAct, LAUNCH_ACTION_TEXT,
      openPartnerDlg, openPartnerDlgOn, closePartnerDlg, dismissPartnerDlg, partnerDlg, PARTNER_NAME_MAX, partnerFgOnly, partnerModels, dlgModels, partnerCwdChoices, browsePartnerCwd, CWD_EMPTY_HINT, pickPartnerModel, submitPartnerDlg,
      launchNotice, closeLaunchNotice, openLaunchLogFolder,
      opDlg, closeOpDlg, launchNewFromOp, opRun, opRunner, onOpRun, opNoteOf, onHandover, openPartnerOp, buddyMenuEl,
      buddyMenu, buddyMenuPos, openBuddyMenu, closeBuddyMenu, buddySlots, buddyModelItem, buddyMenuOpenChat, PROJECT_MOVE_LABEL, PROJECT_NEW_LABEL, openProjectAdd, isProjectChat, closeProjectDlg, closeProjectMenu, pickProjectMenu, projectDlg, projectMenu, projectMenuItems, submitProjectDlg, buddyMenuProject, roomMenuProject,
      buddyMenuView, buddyWhyOf, modelPick, modelSwitcher, closeModelPick, onModelRecord, onModelRun,
      launchToolRows, launchPrefs, launchCwdMsg, saveLaunchPrefs,
      forgetHold, takeoverHold, narrowLeave, narrowLeaveSt, fourthViewing, fourthLabel, topShown, fourthPage, fourthBack, narrowFourth, fourthHead, fourthTitle, narrowSet, authApi, accountAuthApi, listScreen, pageNetwork, cloudClaim, wideCloudKey, keepKey, addPick, quotaWall, acctView, pickAcctView: pickAccountView,
      phoneTabs, phoneCur, phoneIndicator, phoneTabLabel, phoneTabIcon, phoneTabDot, pickPhoneTab, plus, narrowHead, narrowHeadSub,
    }
  },
})
app.component('AsnCloudClaim', AsnCloudClaim)
app.directive('keep-spot', keepSpot)
installBanner(app)
setForeground(() => document.visibilityState !== 'hidden')
app.component('AsnLeaveAsk', AsnLeaveAsk)
app.component('AsnDropHint', AsnDropHint)
app.component('AsnNarrowAsks', AsnNarrowAsks)
app.component('AsnPeerVerify', AsnPeerVerify)
app.component('chat-pane', ChatPane)
app.component('asn-ask-box', AsnAskBox)
app.component('asn-phone-tabs', AsnPhoneTabs)
app.component('asn-phone-head', AsnPhoneHead)
app.component('asn-phone-plus', AsnPhonePlus)
app.component('asn-launch-stage', AsnLaunchStage)
app.component('asn-phone-chat-head', AsnPhoneChatHead)
app.component('asn-phone-ops-sheet', AsnPhoneOpsSheet)
app.component('asn-notice-page', AsnNoticePage)
app.component('usage-sheet', UsageSheet)
app.component('asn-urls-drawer', AsnUrlsDrawer)
app.component('asn-term-prompt', AsnTermPrompt)
app.component('asn-term-send-confirm', AsnTermSendConfirm)
app.component('asn-term-list', AsnTermList)
app.component('asn-term-adopt', AsnTermAdopt)
app.component('asn-term-unlock', AsnTermUnlock)
app.component('asn-term-close', AsnTermClose)
app.component('asn-model-picker', AsnModelPicker)
addProjectParts(app)
app.component('ptr-zone', makePtrZone({ computed }))
app.component('asn-device-acct', AsnDeviceAcct)
app.component('asn-acct-incoming', AsnAcctIncoming)
app.component('asn-acct-done', AsnAcctDone)
app.component('asn-launch-notice', AsnLaunchNotice)
app.component('asn-vendor-login', AsnVendorLogin)
app.component('asn-pane-box', AsnPaneBox)
app.component('asn-choice-card', AsnChoiceCard)
app.component('asn-choice-group', AsnChoiceGroup)
app.component('asn-term-pane-ask', AsnTermPaneAsk)
app.component('asn-term-send-body', AsnTermSendBody)
app.component('asn-term-send-form', AsnTermSendForm)
app.component('asn-wait-hand', AsnWaitHand)
app.component('term-view', TermView)
app.component('action-bar', ActionBar)
app.component('asn-status', AsnStatus)
app.component('asn-button', AsnButton)
app.component('asn-actions', AsnActions)
app.component('asn-select', AsnSelect)
app.component('AsnNote', AsnNote)
app.component('group-sheet', GroupSheet)
app.component('asn-dialog', AsnDialog)
app.component('asn-avatar', AsnAvatar)
app.component('pin-dot', PinDot)
app.component('asn-room-avatar', AsnRoomAvatar)
app.component('new-guide-card', NewGuideCard)
app.component('partner-op-dialog', PartnerOpDialog)
app.component('guide-doc', GuideDoc)
app.component('line-icon', LineIcon)
app.component('settings-panel', SettingsPanel)
app.component('asn-setting-home', AsnSettingHome)
app.component('asn-guide-page', AsnGuidePage)
app.component('asn-acct-tabs', AsnAcctTabs)
app.component('asn-account-view-toggle', AsnAccountViewToggle)
app.component('asn-page-head', AsnPageHead)
app.component('asn-notice-list', AsnNoticeList)
app.component('asn-notice-feed-list', AsnNoticeFeedList)
app.component('asn-notice-detail', AsnNoticeDetail)
app.component('asn-roster-row', AsnRosterRow)
app.component('asn-group-head', AsnGroupHead)
await loadAvatarStyle(currentAvatarStyle())
app.provide(NOTICE_API, authApi)
app.provide(LOGIN_URL_HUB, core.hub)
app.provide(TAKEOVER_API, taskManagerApi)
if (!isWeb && !info.shot) setDraftKeeper(await createAppDrafts({ store: store('drafts'), onHide: fn => pageVisibility.watch(shown => { if (!shown) void fn() }) }))
keepWindowDrafts({ hub: core.hub, emit, drafts: draftsOf(app) })
app.provide(PANE_TELL, termTell.api)
const root = app.mount('#app')
if (isHeldStore(meStore)) notify('settings_unread')
guardBlankScreen(document.getElementById('app'))

await core.start()
phonePush?.start()
if (!info.shot) void (async () => { await syncPendingDeviceName(invoke, store(ONBOARD_STORE), { info, core, me }, { node: info.node, phone: isPhone, notify: pageResult }); await alignDeviceName(invoke, { info, core, me }, pageResult) })()
pushLog(NOTICE_ID)
sync()
if (isWeb && !info.shot) openChatLinkWhenReady({
  storage: sessionStore(), open: openChat, fail: text => pageResult(text, 'fail'),
  friendsReady: () => core.rosterLoaded === true, roomsReady: () => hub.st.loaded === true && !hub.st.err,
  ids: () => ({ friends: [...core.friends.values()], roomIds: roomFriends.value.map(r => r.id) }),
  on: fn => { core.on('state', fn); watch(() => [hub.st.loaded, hub.st.err], fn) },
})

const restorePlan = () => planRestore(sess.saved, { friends: core.friends, rooms: roomFriends.value, pinned: ui.pinnedChat, rosterLoaded: core.rosterLoaded, roomsLoaded: hub.st.loaded, roomsErr: hub.st.err, roomsLate: hub.st.late, roomsSigned: hub.st.signed })
async function restoreOpenSession(r) {
  if (JSON.stringify(r.pinned) !== JSON.stringify(ui.pinnedChat)) ui.pinnedChat = r.pinned
  for (const k of PANEL_KINDS) if (!ui.panel[k]) ui.panel[k] = k === 'setting' ? normalizeCatKey(r.panel[k]) : r.panel[k]
  let rooms = []
  if (ui.mode === 'merged') {
    const saved = withoutNoticeTabs(r.tabs)   // 舊存檔裡的「通知」對話分頁一律不還原（通知只在「通知」分頁看）
    const tabs = orderTabs([...saved, ...ui.tabs.filter(id => !saved.includes(id))], ui.pinnedChat)
    ui.tabs = tabs
    if (!ui.active || !tabs.includes(ui.active)) ui.active = (tabs.includes(r.active) ? r.active : '') || (tabs.includes(savedMe.lastChat) ? savedMe.lastChat : '') || tabs.at(-1) || ''
    rooms = tabs.filter(isRoomChat)
    for (const id of rooms) openedRooms.add(id)
    for (const id of tabs) if (!isPanelTab(id)) pushLog(id)
    if (ui.active && !isPanelTab(ui.active) && !isRoomChat(ui.active)) { void readIfWatched(ui.active); void core.syncHistory(ui.active) }
    narrowBack.catchUp()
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
  watch(() => [hub.st.loaded, hub.st.err, hub.st.late], go)
  setInterval(() => void pollOpenWindows(), 3000)
}

if (info.shot) await runShots(root)
blockContextMenu(document)
guardImeKeys(window)
keepHandlersOnClockBack(window)
