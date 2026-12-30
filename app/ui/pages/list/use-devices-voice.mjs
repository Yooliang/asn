// list.js 的「聊天分頁選單與拖曳、語音、帳號與設備選單」（#2479 清債，只搬不改）：setup() 的中間一段，原本在 list.js 第 316～613 行（catSub～otherDeviceNodes）。
// 組合函式：主檔的 setup() 依原順序呼叫；不 import list.js（互相 import 載入會卡住），需要的東西由外面傳進來或從前面的檔案 import。
import { isMergedAway } from '../../lib/notice/notice.mjs'
import { AD_PAGE_MS, TOP_TABS, adPageUrl, topOf } from '../../lib/roster/tabs.mjs'
import { isPanelTab, panelTabItem } from '../../lib/settings/panels.mjs'
import { catSummary, normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { loadCloudNodes, saveCloudNodes, nextCloudNodes, sameNodes } from '../../lib/account/cloud-memory.mjs'
import { autoFoldSide, isNarrow, sideAutoFolded, toggleCollapsed } from '../../lib/roster/merge.mjs'
import { narrowShell } from '../../lib/roster/narrow-shell.mjs'
import { createNarrowSwipe, narrowChatTransform, narrowNeighborKey, narrowPageOffset, narrowSettleLoop, narrowTrackIndex, narrowPagerTransform, narrowSwipeShift, narrowSwipeState, narrowSwipeTargetKey, narrowSwipeLanded, narrowClearSwipeTarget } from '../../lib/roster/narrow-swipe.mjs'
import { perf } from '../../lib/perf/perf-trace.mjs'
import { FOURTH_CHECK_MS, narrowFourthLabel } from '../../lib/roster/narrow-fourth.mjs'
import { chatTabHint, createNarrowChatTab } from '../../lib/roster/narrow-chat-tab.mjs'
import { rememberNarrowTab, narrowSaveTab } from '../../lib/roster/narrow-phone-frame.mjs'
import { normalizeLastChat } from '../../lib/mobile/mobile-ops.mjs'
import { patchWithFallback } from '../../lib/settings/settings-save.mjs'
import { FOURTH_SLOT, PAGER_SETTLE_MS, isNewNotice, normalizePrefs, noticeLastAt } from '../../lib/mobile/mobile.mjs'
import {
  closeAllChatTabs, closeIdleChatTabs, idleTabIds, withCallState,
  closeChatTab, closeOtherChatTabs, closeRightChatTabs, isPinned, toggleChatPin
} from '../../lib/roster/ctabs.mjs'
import { createPageMenuKeys } from '../../lib/roster/page-menu-keys.mjs'
import { createTabKeys } from '../../lib/roster/tab-keys.mjs'
import { termIdOf } from '../../lib/term/term-chat.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { pageResult } from '../../lib/notice/notify.mjs'
import { playUpdateSummary } from '../../lib/update/play-update.mjs'
import { reloadOnly } from '../../parts/update-panel.mjs'
import { authApi, cliLoginApi, invoke, linkApi, voiceApi } from '../../lib/core/tauri.mjs'
import { accountSwitchApi } from './ops-transport.mjs'
import { accountPhoneApi, accountsApi } from './ops-transport.mjs'
import { caps, isPhone, isWeb, shellPorts as shellApi, windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { cliInstalled } from '../../lib/partner/partner.mjs'
import { submenuNext } from '../../lib/roster/menu-place.mjs'
import { createTabStrip } from '../../lib/roster/tab-strip.mjs'
import { NOTICE_TAB, isNoticeFriend } from '../../lib/notice/notice.mjs'
import { activeFriends } from '../../lib/partner/archive.mjs'
import { loggedOutFromCli, loggedOutFromStates, vendorStatesOf } from '../../lib/launch/auto-run.mjs'
import { watchAccountEvents } from '../../lib/account/account-events.mjs'
import { NOTICE_POLL_MS } from '../../lib/partner/partner-notice.mjs'
import { ROSTER_POLL_MS, nodeLabelOf, rosterAccountCount, rosterView } from '../../lib/account/account-roster.mjs'
import { codexLine, createAccountsUi } from '../../lib/account/claude-accounts.mjs'
import { createAccountsLedger, keepAccountsLedger } from '../../lib/account/accounts-ledger.mjs'
import { createAgentInstall } from '../../lib/launch/agent-install.mjs'
import { agentInstallUiOn } from '../../lib/core/flags.mjs'
import { createReloginFlow } from '../../lib/account/relogin-flow.mjs'
import { createAuthPending } from '../../lib/account/auth-pending.mjs'
import { createReportAsk } from '../../lib/account/ask-report.mjs'
import { withDeviceBuddies } from '../../lib/device/device-buddies.mjs'
import { buildDeviceTree } from '../../lib/device/device-tree.mjs'
import {
  GUIDE_VENDORS, guideReshowVisible, guideRows, guideVisible, localVendorStates, useGuideHidden
} from '../../lib/device/new-computer-guide.mjs'
import { platformOf } from '../../lib/device/node-platform.mjs'
import { DEVICE_TEXT, moveDevice, visibleRows } from '../../lib/device/device-order.mjs'
import { STATE } from '../../lib/device/device-state.mjs'
import { narrowPageHead, narrowPageTitle } from '../../lib/roster/narrow-settings.mjs'
import { withCloudKeys } from '../../lib/settings/wide-device.mjs'
import { createUsageUi } from '../../lib/account/usage.mjs'
import { keepsVoiceCfg, saveVoicePatch, sttStatusText } from '../../lib/voice/voice-prefs.mjs'
import { PROJECT_DIM } from '../../lib/roster/dims.mjs'
import { needsAccounts } from '../../lib/partner/row-line.mjs'
import { openProjectHead } from './project-menu.mjs'
import { reactive, ref, computed, watch, onBeforeUnmount } from './boot.mjs'
import { createPacedQuery } from '../../lib/core/paced-query.mjs'
import {
  autoCheck, autostart, browserNotify, chatPins, closeTo, devPrefs, frame, info, listPace, meStore, notifyPrefs, savedMe, showNowPlaying, skin, trayOk
} from './startup-prefs.mjs'
import {
  asnLastMap, asnMap, cloudOnline, cloudStateMap, conn, core, dims, friends,friendsAct, hub, launchUnseen, narrowBack, narrowFourth, narrowFourthSt, narrowSetSt, narrowSheetGate, nodeFacts, nodeKinds, nodeNames, nodeOrder, realNames, pane, rosterMiss, rosterReady,
  tabFriend, ui, win
} from './core-roster.mjs'
import {
  cliStatus, cliTools, launchPending, listSeen, refreshCliTools, remoteLaunchers, remoteMachines,
  stateLog
} from './launch-state.mjs'
import { listScreen } from './list-screen.mjs'
import {
  closeLaunchPicker, dlgLoginOut, dlgModels, dlgVendors, launchDeviceRowsList, launchPicker, launchPickerKey,
  openPartnerDlg, partnerDlg, partnerModels, pickPartnerModel, vendorLoginPorts
} from './partner-dialog.mjs'
import { buddyMenu, buddyModel, buddyModelBtn, closeBuddyMenu, closeRoomMenu, roomMenu } from './buddy-menu.mjs'
import { createRowPress, rowPressBind } from '../../lib/roster/row-press.mjs'
import { createPointerSort } from '../../lib/core/pointer-sort.mjs'
import { chatTabSortOptions, deviceTabSortOptions } from '../../lib/roster/tab-sort.mjs'
import { activateTab, applyChatTabClose, callBeats, callTick, closeOneChatTab, enterShownChat, mergedCalls, narrowGoto, openChat, phonePrefs, phoneShell, phoneVoice, setDeviceShown, voiceCfg } from './chat-open.mjs'
import { adI, ads, isTermTab, pageFail, termTabItem, terms } from './ads-terms.mjs'

const sortState = () => reactive({ key: '', over: '', after: false })

export function useDevicesVoice({ tab, goTop, query, dev, chatQuery, chatRowsPinned, shown, selfHasUpload, avMenu, cloudClaim, playView }) {
    const catSub = key => catSummary(key, {
      devices: visibleRows(deviceTree.value),
      hasUpload: selfHasUpload.value, nowPlayingOn: showNowPlaying.value, accountCount: rosterAccountCount(rosterView(accounts.state.roster), accounts.state.list.length + accounts.state.grok.length + (accounts.state.codex ? 1 : 0)), accountCurrent: accounts.state.current?.email ?? '',
      skin: skin.value, frame: frame.value, mode: ui.mode, dpMode: ui.dpMode, toolbar: ui.toolbar, bubble: ui.bubble, tabDim: dims.tabDim, groupDim: dims.groupDim, groupPicked: dims.groupPicked === true, sortBy: dims.sortBy, rowLine: dims.rowLine,
      notify: notifyPrefs.value, browserNotifyOn: caps.browserNotify && browserNotify.isOn(), voiceEnabled: caps.shellVoice || ttsVoices.value.enabled, ttsAuto: (caps.shellVoice ? phoneVoice.cfg() : voiceCfg).tts_auto, sttLang: (caps.shellVoice ? phoneVoice.cfg() : voiceCfg).stt_lang,
      closeTo: closeTo.value, trayOk: trayOk.value, autostartSupported: autostart.supported, autostartOn: autostart.on,
      autoCheck: autoCheck.value, version: info.version, reloadOnly: reloadOnly(caps),
      updateText: playUpdateSummary(playView.value), vibrateMsg: normalizePrefs(phonePrefs.value).vibrateMsg, vibrateNudge: normalizePrefs(phonePrefs.value).vibrateNudge,
    }, { narrow: isNarrow({ mode: ui.mode, width: win.width }), mobile: isPhone, caps, noticeLocked: isWeb })
    const view = computed(() => (ui.tabs.length ? 'chat' : 'home'))
    const paneOnly = computed(() => narrowShell({ mode: ui.mode, width: win.width, active: ui.active, hasTabs: ui.tabs.length > 0, showList: pane.showList }).column)
    const sideFolded = computed(() => ui.collapsed === true || autoFoldSide({ mode: ui.mode, width: win.width }))
    const sideLocked = computed(() => sideAutoFolded({ mode: ui.mode, width: win.width, collapsed: ui.collapsed }))
    const toggleDp = () => { if (sideLocked.value) return; ui.collapsed = toggleCollapsed(ui.collapsed) }
    const backToList = () => narrowBack.back()
    if (caps.perfTrace) perf.install({ core, narrowBack }, { perfLog: phoneShell?.perfLog, context: () => paneOnly.value === 'chat' ? '對話頁' : `${paneOnly.value === 'list' ? '名單頁' : '寬版'}（${TOP_TABS.find(t => t.key === topOf(tab.value))?.label ?? '其他'}分頁）` })
    const fourthViewing = computed(() => narrowFourthSt.viewing && paneOnly.value === 'list')
    const fourthLabel = computed(() => (paneOnly.value === '' ? null : narrowFourthLabel(narrowFourthSt.fourth, narrowSetSt)))
    const fourthHead = computed(() => narrowPageHead(narrowFourthSt.fourth?.page, { devices: withCloudKeys(deviceTree.value, cloudClaim), hiddenTag: DEVICE_TEXT.hiddenTag }))
    const fourthTitle = computed(() => narrowPageTitle(narrowFourthSt.fourth?.page, { acctTab: narrowSetSt.acctTab }))
    const lastChat = ref(normalizeLastChat(savedMe.lastChat))
    const chatTab = createNarrowChatTab({
      column: () => paneOnly.value, active: () => ui.active, tabs: () => ui.tabs, tab: () => tab.value, goTop,
      isChat: id => { const f = tabFriend(id); return !!f && !isNoticeFriend(f) && !isMergedAway(f) },
      openChat: id => void openChat(id), enterShown: id => void enterShownChat(id), backToList,
      memory: lastChat, save: id => void patchWithFallback(meStore, { lastChat: id }, { ...savedMe, lastChat: id }).catch(e => console.warn('最後聊的對話沒存起來', e)),
      visible: () => document.hasFocus() && windowApi.mainVisible(),
    })
    watch(() => ui.active, chatTab.remember, { immediate: true })
    watch(paneOnly, chatTab.columnChanged)
    watch(() => chatTab.target(), () => void chatTab.arrive())
    window.addEventListener('focus', () => void chatTab.arrive())
    const chatHint = computed(() => chatTabHint({ last: lastChat.value, rosterReady: rosterReady.value, offline: conn.value === 'off', miss: rosterMiss.value, rooms: hub.st }))
    const topShown = computed(() => (chatTab.showing() ? 'chats' : fourthViewing.value ? FOURTH_SLOT : topOf(tab.value)))
    const fourthPage = computed(() => narrowFourthSt.fourth?.page ?? null)
    const fourthBack = () => { narrowFourth.back() }
    let swipeRef = null
    const pickTop = (key, fromSwipe = false) => {
      if (!fromSwipe && swipeRef && narrowSwipeTargetKey(swipeRef, TOP_TABS.map(t => t.key)) !== key) narrowClearSwipeTarget(swipeRef)
      if (paneOnly.value === '') goTop(key); else narrowFourth.whenIdle(() => pickNarrow(key))
    }
    const pickNarrow = key => {
      if (key !== FOURTH_SLOT) narrowFourth.forget()
      if (key !== 'chats') chatTab.cancel()
      if (key === FOURTH_SLOT && narrowFourth.holds()) {
        if (paneOnly.value === 'chat') { backToList(); void narrowBack.whenSettled().then(narrowFourth.resume) } else narrowFourth.resume()
        return
      }
      narrowFourth.leave({ run: () => { if (key === 'chats') { chatTab.open(); return } goTop(key); if (paneOnly.value === 'chat') backToList() } })
    }
    if (isPhone) rememberNarrowTab({
      saved: savedMe.navTab, pick: pickTop, list: backToList, watch,
      now: () => narrowSaveTab(chatTab.showing(), topOf(tab.value)),
      save: navTab => void patchWithFallback(meStore, { navTab }, { ...savedMe, navTab }).catch(e => console.warn('大分頁沒存起來', e)),
    })
    narrowBack.useTabs({ top: () => topOf(tab.value), goHome: () => goTop('partners'), others: narrowSheetGate })
    watch(() => [paneOnly.value, topOf(tab.value)], narrowBack.syncTab, { immediate: true })
    const fourthTick = setInterval(() => narrowFourth.check(), FOURTH_CHECK_MS)
    const fourthVisible = () => { if (document.visibilityState === 'visible') { perf.foreground(); narrowFourth.check() } }
    document.addEventListener('visibilitychange', fourthVisible)
    onBeforeUnmount(() => { clearInterval(fourthTick); document.removeEventListener('visibilitychange', fourthVisible) })
    watch(() => noticeLastAt(friends.value), (at, before) => { if (isNewNotice(before, at)) narrowFourth.noticeArrived() })
    watch(() => launchUnseen.st.unseen, on => { if (on) narrowFourth.noticeArrived() })
    watch(() => [fourthViewing.value ? '' : topShown.value, launchUnseen.st.unseen], ([t]) => launchUnseen.viewing(t))
    watch(tab, (t, before) => {
      if (topOf(t) !== topOf(before)) narrowFourth.forget()
      narrowFourth.check()
      if (narrowFourthSt.viewing) narrowFourth.leave({ run: () => { if (topOf(t) === FOURTH_SLOT) narrowFourthSt.fourth = null } })
    })
    const swipe = reactive(narrowSwipeState())
    const { start: swipeStart, move: swipeMove, end: swipeEnd } = createNarrowSwipe({
      state: swipe, order: () => TOP_TABS.map(t => t.key), current: () => topShown.value, pick: key => pickTop(key, true), narrow: () => paneOnly.value !== '',
    })
    swipeRef = swipe
    const swipeOrder = TOP_TABS.map(t => t.key)
    const trackIndex = computed(() => narrowTrackIndex(swipe, swipeOrder, topShown.value))
    const pageStyle = key => {
      const off = paneOnly.value === '' ? 0 : narrowPageOffset(swipe, swipeOrder, topShown.value, key)
      return off ? { transform: `translate3d(${off * 100}%, 0, 0)` } : {}
    }
    const swipeTargetKey = computed(() => narrowSwipeTargetKey(swipe, swipeOrder))
    const swipeNeighbor = computed(() => narrowNeighborKey(swipe, swipeOrder, swipeTargetKey.value || topShown.value))
    const swipePeek = ref('')
    watch(swipeNeighbor, k => { if (k) swipePeek.value = k })
    const swipeStyle = { '--nsw-pages': swipeOrder.length }
    const pagerStyle = computed(() => (paneOnly.value === '' ? {} : { transform: narrowPagerTransform(trackIndex.value, narrowSwipeShift(swipe), swipeOrder.length) }))
    const chatPeek = computed(() => paneOnly.value !== '' && (swipe.dragging || swipe.moving || swipeTargetKey.value) && (topShown.value === 'chats' || swipeNeighbor.value === 'chats' || swipePeek.value === 'chats' || swipeTargetKey.value === 'chats'))
    const chatPeekStyle = computed(() => (chatPeek.value ? { transform: narrowChatTransform(trackIndex.value, narrowSwipeShift(swipe), swipeOrder.indexOf('chats'), swipeOrder.length) } : {}))
    let swipeSettleTimer = 0
    const swipeSettled = () => { if (swipe.dragging) return; clearTimeout(swipeSettleTimer); swipeSettleTimer = 0; swipe.moving = false; swipePeek.value = ''; narrowSettleLoop(swipe) }
    watch(() => pagerStyle.value.transform, () => {
      if (swipe.dragging || swipe.snap || paneOnly.value === '') return
      swipe.moving = true
      clearTimeout(swipeSettleTimer)
      swipeSettleTimer = setTimeout(swipeSettled, PAGER_SETTLE_MS)
    })
    const pagerMoved = e => { if (e.target === e.currentTarget && e.propertyName === 'transform' && !swipe.dragging) swipeSettled() }
    watch(topShown, current => { if (narrowSwipeLanded(swipe, swipeOrder, current) && swipe.loopIndex != null) setTimeout(() => { if (!swipe.dragging) narrowSettleLoop(swipe) }, PAGER_SETTLE_MS) })
    watch(paneOnly, only => { if (only === '') narrowClearSwipeTarget(swipe) })
    let swipeTargetTimer = 0
    const swipeTargetFallback = key => {
      swipeTargetTimer = setTimeout(() => {
        if (swipeTargetKey.value !== key) return
        if (swipe.dragging) { swipeTargetFallback(key); return }
        narrowClearSwipeTarget(swipe)
      }, 5000)
    }
    watch(swipeTargetKey, key => {
      clearTimeout(swipeTargetTimer)
      if (key) swipeTargetFallback(key)
    })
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
      if (avMenu.value && !el?.closest('.me-av')) avMenu.value = false
    }, true)
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && chatTabMenu.value) closeChatTabMenu(); if (e.key === 'Escape' && roomMenu.value) closeRoomMenu(); if (e.key === 'Escape' && deviceMenu.value) closeDeviceMenu(); if (e.key === 'Escape') avMenu.value = false; launchPickerKey(e) })
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !buddyMenu.value) return
      const r = submenuNext({ open: buddyModel.open }, 'escape')
      if (r.consumed) buddyModel.open = false
      else closeBuddyMenu()
      e.preventDefault(); e.stopPropagation()
    }, true)
    window.addEventListener('blur', () => { if (chatTabMenu.value) closeChatTabMenu(); if (buddyMenu.value) closeBuddyMenu(); if (roomMenu.value) closeRoomMenu(); if (launchPicker.value) closeLaunchPicker(); if (deviceMenu.value) closeDeviceMenu(); avMenu.value = false })
    const tabPinLabel = computed(() => (chatTabMenuPin.value ? '取消固定分頁' : '固定分頁'))
    const runTabMenu = fn => { const id = chatTabMenu.value; closeChatTabMenu(); if (id) fn(id) }
    const menuCloseTab = () => runTabMenu(id => applyChatTabClose(closeChatTab(ui, id)))
    const menuCloseOther = () => runTabMenu(id => applyChatTabClose(closeOtherChatTabs(ui, id, ui.pinnedChat)))
    const menuCloseRight = () => runTabMenu(id => applyChatTabClose(closeRightChatTabs(ui, id, ui.pinnedChat)))
    const menuCloseAll = () => { closeChatTabMenu(); applyChatTabClose(closeAllChatTabs(ui, ui.pinnedChat)) }
    const tabFriendOf = id => withCallState(tabFriend(id), mergedCalls[id] || callBeats.isCalling(id))
    const hasIdleTabs = computed(() => callTick.value >= 0 && idleTabIds(ui.tabs, ui.pinnedChat, tabFriendOf).length > 0)
    const menuCloseIdle = () => { closeChatTabMenu(); applyChatTabClose(closeIdleChatTabs(ui, ui.pinnedChat, tabFriendOf)) }
    const menuTogglePin = () => runTabMenu(id => { if (id === NOTICE_TAB) return; const r = toggleChatPin(ui, id, ui.pinnedChat); ui.pinnedChat = r.pinned; ui.tabs = r.tabs })
    const chatTabMenuPanel = computed(() => isPanelTab(chatTabMenu.value) || chatTabMenu.value === NOTICE_TAB)
    const isChatTabPinned = id => isPinned(id, ui.pinnedChat)
    const deviceDrop = sortState()
    const deviceDrag = computed(() => deviceDrop.key)
    const applyDeviceMove = (key, dir) => { devPrefs.deviceOrder = moveDevice(deviceTree.value.map(d => d.key), key, dir, { selfNode: info.node, visible: dims.tabDim === 'device' ? dev.value.all.map(d => d.key) : null }) }
    const deviceSort = createPointerSort(deviceTabSortOptions({
      drag: deviceDrop,
      selfNode: () => info.node,
      byDevice: () => dims.tabDim === 'device',
      keys: () => deviceTree.value.map(d => d.key),
      setOrder: order => { devPrefs.deviceOrder = order },
      onStart: () => headTabPress.up(),
    }))
    const onDeviceTabKey = (key, e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || key === info.node || dims.tabDim !== 'device') return
      e.preventDefault()
      applyDeviceMove(key, e.key === 'ArrowUp' ? -1 : 1)
      setTimeout(() => document.querySelector(`[data-dev="${CSS.escape(key)}"]`)?.focus(), 0)
    }
    const { tabBar, wheelTabs } = createTabStrip({ ref, watch, shown: () => [ui.active, view.value, tabItems.value.length, win.width] })
    const tabDrop = sortState()
    const tabSort = createPointerSort(chatTabSortOptions({ drag: tabDrop, ui, onStart: () => headTabPress.up() }))
    const tabDragClass = id => ({
      'tab-dragging': tabDrop.key === id,
      'tab-drop-before': tabDrop.over === id && !tabDrop.after,
      'tab-drop-after': tabDrop.over === id && tabDrop.after,
    })
    const ttsVoices = ref({ enabled: true, voices: null, default: '' }), voicesFailed = ref(false), sttSt = ref(null), voiceMsg = ref('')
    const sttText = computed(() => sttStatusText(sttSt.value))
    const refreshVoice = async () => {
      try { ttsVoices.value = await voiceApi.ttsVoices(); voicesFailed.value = false } catch (e) { voicesFailed.value = true; console.warn('[ASN] 念出訊息的聲音清單讀不到', e) }
      if (caps.localSpeech) { try { sttSt.value = await voiceApi.sttStatus() } catch { sttSt.value = null } }
    }
    if (keepsVoiceCfg(caps)) void refreshVoice()
    const saveVoice = async patch => {
      try { Object.assign(voiceCfg, await saveVoicePatch(voiceApi, patch)); voiceMsg.value = ''; void refreshVoice() }
      catch (e) { voiceMsg.value = plainMessage(e) }
    }
    const accountsLedger = caps.hostAgents && caps.accountRoster ? createAccountsLedger({ api: accountsApi }) : null
    const accounts = createAccountsUi({
      invoke, transport: accountSwitchApi, reactive, ledger: accountsLedger,
      devices: () => launchDeviceRowsList.value.filter(d => d.key !== info.node && asnMap.value[d.key]),
      api: accountsApi,
      remoteRun: accountPhoneApi?.run ?? null,
      switchVendors: accountPhoneApi?.switchVendors() ?? null,
      nodeLabel: n => launchDeviceRowsList.value.find(d => d.key === n)?.label ?? n,
      local: caps.hostAgents,
      rosterOn: caps.accountRoster,
      selfNode: () => info.node,
      notify: pageResult,
    })
    watch(() => accounts.state.mod, m => stateLog.claudeMod(m), { deep: true })
    const acctReady = ref(false)
    void accounts.refresh().finally(() => { acctReady.value = true })
    const usage = createUsageUi({ invoke, reactive })
    void accounts.loadTrust()
    const agentInstall = createAgentInstall({ invoke, reactive, signedIn: async () => (await authApi.status().catch(() => null))?.signed_in === true })
    if (caps.hostAgents) void agentInstall.load()
    const reloginFlow = createReloginFlow({
      invoke, reactive,
      checkLoggedIn: async () => { await accounts.refresh(); const cur = accounts.state.list.find(a => a.current === true); return !!cur && accounts.state.loginFailed !== true },
      onDone: (ok, node) => { if (!ok) return; void accounts.refreshRoster(); if (node && node !== info.node) { authPending.start(node); reloginFlow.close(); void accounts.loadReports([node]) } },
    })
    onBeforeUnmount(() => reloginFlow.stop())
    agentInstall.attach(core.hub)
    onBeforeUnmount(() => agentInstall.detach())
    const { guideHidden, setGuideHidden } = useGuideHidden(ref)
    const guideMsg = ref(null)
    const localWindowCount = computed(() => activeFriends(friendsAct.value).filter(f => f.node === info.node && !isNoticeFriend(f) && !isMergedAway(f)).length + launchPending.value.filter(p => p.node === info.node).length)
    const guideCtx = q => ({ hosts: caps.hostAgents, conn: conn.value, rosterLoaded: rosterReady.value, query: q, localWindows: localWindowCount.value, hidden: guideHidden.value })
    const guideStates = computed(() => localVendorStates({
      detected: Object.keys(cliTools.value).length > 0, accountsReady: acctReady.value,
      installed: Object.fromEntries(GUIDE_VENDORS.map(v => [v.key, cliInstalled(cliTools.value, v.tool)])),
      accounts: { claude: accounts.state.list.length ? accounts.state.list : [accounts.state.current].filter(Boolean), grok: accounts.state.grok, codex: accounts.state.codex ? [{ email: codexLine(accounts.state.codex, accounts.state.codexErr), current: true }] : [] },
    }))
    const guideRowList = computed(() => guideRows({ states: guideStates.value, installUi: agentInstallUiOn(), installAvail: Object.fromEntries(Object.entries(cliTools.value).map(([id, t]) => [id, t?.install_available === true])), platform: platformOf(info.node) }))
    const guideHereTab = computed(() => dims.tabDim !== 'device' || skin.value === 'line' || tab.value === info.node)
    const guideOnPartners = computed(() => !shown.value.length && guideHereTab.value && guideVisible(guideCtx(query.value)))
    const guideOnChats = computed(() => !chatRowsPinned.value.length && guideVisible(guideCtx(chatQuery.value)))
    const guideReshowPartners = computed(() => !shown.value.length && guideHereTab.value && guideReshowVisible(guideCtx(query.value)))
    const guideReshowChats = computed(() => !chatRowsPinned.value.length && guideReshowVisible(guideCtx(chatQuery.value)))
    const guideRechecking = ref(false)
    const guideRecheck = async () => { guideRechecking.value = true; try { await Promise.all([refreshCliTools(), accounts.refresh()]) } finally { guideRechecking.value = false } }
    function openGuideWindow(vendor) {
      openPartnerDlg(info.node)
      if (partnerDlg.node !== info.node) return
      const m = dlgModels.value.find(x => x.id === vendor && x.installed)
      if (m) pickPartnerModel(m)
      partnerDlg.step = 2
    }
    async function guideAct(row) {
      guideMsg.value = null
      const v = GUIDE_VENDORS.find(x => x.key === row?.key)
      if (!v) return
      const failed = text => { guideMsg.value = { key: v.key, kind: 'fail', text } }
      if (row.action === 'open') { openGuideWindow(v.key); return }
      if (row.action === 'login') {
        if (v.key === 'claude') { failed(await agentInstall.openTerminal()); return }
        try { await cliLoginApi.login(v.tool) } catch (e) { failed(String(e?.message ?? e)) }
        return
      }
      if (row.action === 'install') { await agentInstall.ask(); await narrowGoto.panel('setting', 'devices') }
    }
    function guideSite(site) {
      if (!GUIDE_VENDORS.some(v => v.url === site?.url)) return
      linkApi.openLink(site.url).catch(e => console.info('[ASN] 開啟官網失敗', String(e?.message ?? e)))
    }
    const devicesOpen = () => ['devices', 'accounts'].includes(normalizeCatKey(ui.panel.setting)) || (fourthViewing.value && fourthPage.value?.kind === 'acct')
    const accountsPace = createPacedQuery({ run: () => accounts.refreshRoster(), shownMs: () => listPace.floor(ROSTER_POLL_MS) })
    let accountsOwed = false
    const accountsWanted = () => (devicesOpen() || needsAccounts(dims.rowLine)) && listSeen()
    const accountsAgain = () => { accountsOwed = !accountsWanted(); if (!accountsOwed) void accountsPace.wake(true) }
    setInterval(() => { void accounts.refreshQuota(); if (!accountsWanted()) return; if (accountsOwed) accountsAgain(); else void accountsPace.tick() }, ROSTER_POLL_MS)
    listScreen.onVisibility(() => { if (accountsOwed) accountsAgain() })
    listPace.onTurn(accountsAgain)
    listPace.onChanged('accounts', accountsAgain)
    watch(() => needsAccounts(dims.rowLine), on => { if (on && listSeen()) void accounts.refreshRoster() })
    watch(devicesOpen, on => { if (on) void accounts.refreshLogin() })
    setInterval(() => { if (devicesOpen() && listSeen()) void accounts.refreshLogin() }, NOTICE_POLL_MS)
    const offAccountEvents = watchAccountEvents(core.hub, accounts)
    onBeforeUnmount(offAccountEvents)
    if (!info.shot) void core.hub.ready().then(() => accounts.readIncoming())
    watch(() => accounts.state.incoming.length, n => { if (n) void shellApi.showMain().catch(() => {}) })
    watch(() => accounts.state.done.length, n => { if (n) void shellApi.showMain().catch(() => {}) })
    const deviceMenu = ref('')
    const deviceMenuPos = reactive({ x: 0, y: 0 })
    const deviceAcct = reactive({ node: '', label: '', selected: '' })
    const openDeviceMenu = (g, e) => {
      if (g.kind !== 'device' || g.node === info.node || !asnMap.value[g.node]) return
      closeBuddyMenu(); closeLaunchPicker()
      deviceMenuPos.x = e?.clientX ?? 0; deviceMenuPos.y = e?.clientY ?? 0
      deviceMenu.value = g.node
    }
    const closeDeviceMenu = () => { deviceMenu.value = '' }
    const pageMenus = createPageMenuKeys([
      { at: '.av-menu.buddy-subpop', open: () => Boolean(buddyMenu.value) && buddyModel.open, opener: () => buddyModelBtn.value, shut: () => { buddyModel.open = false } },
      { at: '.av-menu.room-menu', open: () => roomMenu.value, shut: closeRoomMenu },
      { at: '.av-menu.buddy-menu', open: () => buddyMenu.value, shut: closeBuddyMenu },
      { at: '.av-menu.ctab-menu', open: () => chatTabMenu.value, shut: closeChatTabMenu },
      { at: '.av-menu.device-menu', open: () => deviceMenu.value, shut: closeDeviceMenu },
      { at: '.me-av .av-menu', open: () => avMenu.value, shut: () => { avMenu.value = false } },
    ], at => document.querySelector(at))
    document.addEventListener('keydown', pageMenus)
    const headTabPress = createRowPress({ onLong: (t, at) => (t.group?.kind === PROJECT_DIM ? t.group.project && openProjectHead(t.group.project, at) : t.avatar ? (avMenu.value = !avMenu.value) : t.tab ? openChatTabMenu(t.tab, at) : openDeviceMenu(t.group, at)) })
    const groupHeadPressOf = g => (g.kind === 'terms' || g.kind === 'archived' ? { onContextmenu: e => e.preventDefault() } : rowPressBind(headTabPress, { group: g }))
    const tabKeys = createTabKeys({ ids: () => tabItems.value.map(t => t.id), active: () => ui.active, open: id => activateTab(id), close: id => closeOneChatTab(id), canClose: id => !isChatTabPinned(id) })
    const chatTabPressOf = id => tabKeys.over(id, rowPressBind(headTabPress, { tab: id }))
    const chatTabCloseIndex = tabKeys.indexOf
    const avPressOf = () => rowPressBind(headTabPress, { avatar: true })
    const openDeviceAcct = async (node, email = '', vendor = 'claude') => {
      if (!node) return
      deviceAcct.node = node; deviceAcct.label = deviceTree.value.find(d => d.key === node)?.label ?? accounts.remoteNodes().find(d => d.key === node)?.label ?? ''; deviceAcct.selected = email
      void shellApi.showMain().catch(() => {})
      void accounts.refreshRoster()
      await accounts.remoteSelect(node, vendor)
    }
    const deviceMenuSwitch = async () => {
      const node = deviceMenu.value
      closeDeviceMenu()
      await openDeviceAcct(node)
    }
    const cloudMem = ref(loadCloudNodes())
    const authPending = createAuthPending({ reactive, read: node => accounts.state.reports[node], reload: node => accounts.loadReports([node]) })
    onBeforeUnmount(() => authPending.stop())
    watch(() => accounts.state.reports, () => authPending.settle(), { deep: true })
    const deviceTree = computed(() => withDeviceBuddies(buildDeviceTree({
      cloudNodes: cloudMem.value,
      friends: friends.value, nodeNames: nodeNames.value, realNames: realNames.value, nodeFacts: nodeFacts.value, nodeKinds: nodeKinds.value, selfIsWeb: isWeb, version: info.version ?? '', nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, shown: devPrefs.deviceShown, removed: devPrefs.deviceRemoved, selfNode: info.node, asn: asnMap.value, asnLast: asnLastMap.value, cloudOnline: cloudOnline.value, cloudState: cloudStateMap.value, launchers: {
        ...remoteLaunchers.value,
        [info.node]: { profiles: partnerModels.value.filter(m => m.installed).map(m => ({ id: m.profileId ?? m.id })), detected: Object.keys(cliTools.value).length > 0 },
      }, machines: remoteMachines.value,
      reports: authPending.mark(accounts.state.reports), roster: accounts.state.roster, claudeState: accounts.state.quotaState,
      self: { claude: accounts.state.list.map(a => (a.current === true && accounts.state.loginFailed === true ? { ...a, login_failed: true } : a)), grok: accounts.state.grok, codex: { loggedIn: Boolean(accounts.state.codex), text: codexLine(accounts.state.codex, accounts.state.codexErr) } },
    }), { friends: friends.value, selfNode: info.node, pins: chatPins.value }))
    if (accountsLedger) keepAccountsLedger({ watch, computed, state: accounts.state, ledger: accountsLedger, devices: () => deviceTree.value, nodeLabel: () => nodeLabelOf(friends.value, { nodeNames: nodeNames.value }) })
    setDeviceShown(node => visibleRows(deviceTree.value).some(d => d.key === node))
    watch(deviceTree, rows => { const next = nextCloudNodes(cloudMem.value, rows); if (!sameNodes(next, cloudMem.value)) { cloudMem.value = next; saveCloudNodes(next) } })
    const loginAsk = createReportAsk({ reactive, ask: accounts.askReport, reload: node => accounts.loadReports([node]), read: node => accounts.state.reports[node] })
    watch(() => (partnerDlg.open && partnerDlg.node !== info.node ? partnerDlg.node : ''), node => { if (node) void loginAsk.start(node); else loginAsk.stop() }, { immediate: true })
    onBeforeUnmount(loginAsk.stop)
    watch([deviceTree, cliStatus, acctReady, () => partnerDlg.node, () => loginAsk.confirmed(partnerDlg.node)], () => {
      const node = partnerDlg.node
      const states = vendorStatesOf(deviceTree.value.find(d => d.key === node))
      dlgLoginOut.value = !node ? {} : node === info.node
        ? { ...(acctReady.value ? loggedOutFromStates(states, ['grok']) : {}), ...loggedOutFromCli(cliStatus.value) }
        : loginAsk.confirmed(node) ? loggedOutFromStates(states) : {}
    }, { immediate: true })
    vendorLoginPorts.account = async t => { if (t.local) return accounts.refresh(); await loginAsk.start(t.node); await accounts.loadReports([t.node]) }
    vendorLoginPorts.accountIn = t => (t.local || loginAsk.confirmed(t.node)) && vendorStatesOf(deviceTree.value.find(d => d.key === t.node))[t.id] === STATE.LOGGED_IN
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
  return { authPending, catSub, view, paneOnly, sideFolded, sideLocked, toggleDp, backToList, pickTop, chatHint, swipe, swipeStart, swipeMove, swipeEnd, swipeStyle, pagerStyle, pagerMoved, pageStyle, chatPeek, chatPeekStyle, swipeTargetKey, pageSrc, pageDone, pageBroken, tabItems, tabBar, wheelTabs, mergedTabs, chatTabMenu, closeChatTabMenu, chatTabMenuPos, openChatTabMenu, tabPinLabel, menuCloseTab, menuCloseOther, menuCloseRight, menuCloseAll, hasIdleTabs, menuCloseIdle, menuTogglePin, chatTabMenuPanel, isChatTabPinned, deviceDrag, deviceDrop, deviceSort, onDeviceTabKey, tabSort, tabDragClass, ttsVoices, voicesFailed, sttSt, voiceMsg, sttText, refreshVoice, saveVoice, accounts, usage, agentInstall, reloginFlow, guideHidden, guideMsg, guideRowList, guideOnPartners, guideOnChats, guideReshowPartners, guideReshowChats, guideRechecking, guideRecheck, setGuideHidden, guideAct, guideSite, devicesOpen, deviceMenu, deviceMenuPos, deviceAcct, openDeviceMenu, closeDeviceMenu, groupHeadPressOf, chatTabPressOf, chatTabCloseIndex, avPressOf, openDeviceAcct, deviceMenuSwitch, deviceTree, otherDeviceNodes, fourthViewing, fourthLabel, fourthHead, fourthTitle, topShown, fourthPage, fourthBack }
}
