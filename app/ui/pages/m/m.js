// 手機版（安卓）主程式：四個大分頁——夥伴、對話、設定、通知（#1429）。和電腦版共用 AsnCore（收寄信、記錄）、ChatPane（對話版面）與 Rust 端指令；
// 電腦才有的功能（內建收發室、開 Claude 視窗、密碼小幫手、用量、系統匣、多視窗）手機沒有，這個檔案也不叫它們。
// 打開 App 才收信：前景時照電腦版的節奏輪詢，加上門鈴一響就拉；回到前景時立刻拉一次（推播留給第二期）。
import { capsAndroid } from '../../shells/caps-android.mjs'
import { pageVisibility } from '../../shells/page-visibility.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { ChatPane } from '../../lib/chat/chatpane.mjs'
import { LineIcon, itemIcon, isDangerItem, tabIcon } from '../../lib/chat/line-icons.mjs'
import { FpMark, phoneFpMark } from '../../lib/device/fp-mark.mjs'
import { DeviceIdentity, IDENTITY_TEXT } from '../../lib/device/device-identity.mjs'
import { ACTION_TEXT } from '../../lib/device/device-order.mjs'
import { listTimeText } from '../../lib/chat/line-chat.mjs'
import { AsnAvatar } from '../../lib/avatar/avatar-badge.mjs'
import { PinDot } from '../../lib/chat/pin-dot.mjs'
import { isAvatarDataUrl, removeAvatarUpload } from '../../lib/avatar/avatar.mjs'
import { useAvatarPick } from '../../lib/avatar/avatar-pick.mjs'
import { PROVIDERS, canStart } from '../../lib/account/login.mjs'
import { contextLabel } from '../../lib/account/context-usage.mjs'
import { elevatedBadge } from '../../lib/partner/elevated.mjs'
import {
  TAB_LABEL, tabList, accountDisplayName, SWIPE_BLOCK_SELECTOR,
  indicatorPos, PAGER_SETTLE_MS, tabIndex,
  PTR_LOADING_H, pullHeight, pullPhase, pullRatio,
  shouldRefreshOnRelease, BACKFILL_GAP_MS, backfillQueue
} from '../../lib/mobile/mobile.mjs'
import { createSwipePager } from '../../lib/core/swipe-pager.mjs'
import { PI_REMOTE_VERSION_NOTE } from '../../lib/mobile/mobile-launch.mjs'
import { PARTNER_NAME_MAX } from '../../lib/partner/partner-name.mjs'
import { OnboardCard } from '../../lib/onboard/onboard-card.mjs'
import { UI_KIT } from '../../lib/core/ui-kit.mjs'
import { AsnReloginDrawer } from '../../parts/relogin-drawer.mjs'
import { AsnAuthEntry } from '../../parts/auth-entry.mjs'
import { pushSettingView } from '../../lib/mobile/mobile-push.mjs'
import { TEXT as ONBOARD_TEXT } from '../../lib/onboard/onboard.mjs'
import { TEXT as SECRET_TEXT } from '../../lib/notice/secret-ask.mjs'
import { TEXT as TERMREQ_TEXT } from '../../lib/term/term-ask.mjs'
import { OP_PROGRESS_TEXT } from '../../lib/partner/partner-ops.mjs'
import { LOGIN_LOST_TEXT, ROSTER_TEXT, usedOnText } from '../../lib/account/account-roster.mjs'
import { PLAN_UNKNOWN } from '../../lib/account/account-quota.mjs'
import { CURRENT_FAILED_ARIA, CURRENT_LABEL, INCOMPLETE_LABEL, INCOMPLETE_REASON, LOGIN_FAILED_LABEL } from '../../lib/account/claude-accounts.mjs'
import { SETUP_TEXT } from '../../lib/mobile/mobile-setup.mjs'
import { LOGIN_TEXT, VENDORS as LOGIN_VENDORS } from '../../lib/mobile/mobile-device-login.mjs'
import { GUIDE_TEXT } from '../../lib/device/new-computer-guide.mjs'
import { NewGuideCard } from '../../lib/device/new-computer-guide-view.mjs'
import { ACCT_TEXT, acctSwitchTargets as acctSwitchTargetsOf } from '../../lib/mobile/mobile-acct.mjs'
import { DEVICE_TEXT } from '../../lib/device/device-order.mjs'
import { groupHeading, statusNote } from '../../lib/roster/tabs.mjs'
import { nameplateView } from '../../lib/chat/actionbar.mjs'
import { AsnNoticeList } from '../../lib/notice/notice-local.mjs'
import { REPLACE_TEXT } from '../../lib/device/device-replace.mjs'
import { AsnNoticePage } from '../../parts/notice-page.mjs'
import { emo, plain } from '../../lib/chat/text.mjs'
import { headTone } from '../../lib/call/head-tone.mjs'
import { UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL } from '../../lib/roster/recent.mjs'
import { authApi, updateApi } from '../../lib/core/tauri.mjs'
import { TEXT as KNOWN_TEXT, NAME_MAX } from '../../lib/mobile/mobile-known-peers.mjs'
import { FP_SHOW_TEXT } from '../../lib/device/fp-show.mjs'
import { CLOUD_TEXT } from '../../lib/mobile/mobile-cloud.mjs'
import { COPY_NOTE as CLOUD_COPY_NOTE, INVITE_NOTE as CLOUD_INVITE_NOTE } from '../../lib/account/cloud-invite.mjs'
import { ROOM_GROUP_KEY, ROOM_GROUP_LABEL } from '../../lib/mobile/mobile-rooms.mjs'
import { GroupSheet } from '../../lib/rooms/group-sheet.mjs'
import { reloginBarText } from '../../lib/account/relogin-bar.mjs'
import { bindBanner } from '../../lib/notice/banner-bind.mjs'
import { installBanner } from '../../lib/notice/notify-sinks.mjs'
import { AsnAboutPanel } from '../../parts/about-panel.mjs'
import { AsnNotifyPanel } from '../../parts/notify-panel.mjs'
import { AsnVoicePanel } from '../../parts/voice-panel.mjs'
import { AsnLookPanel } from '../../parts/look-panel.mjs'
import { AsnReleaseLog, AsnUpdatePanel } from '../../parts/update-panel.mjs'
import { AsnProfilePanel } from '../../parts/profile-panel.mjs'
import { AsnCloudPanel } from '../../parts/cloud-panel.mjs'
import { AsnDeviceList } from '../../parts/device-list.mjs'
import { AsnAccountCard } from '../../parts/account-card.mjs'
import { AsnCloudClaim } from '../../parts/cloud-claim.mjs'
import { AsnAccountList } from '../../parts/account-list.mjs'
import { AsnOtherAccountAuto } from '../../parts/other-account-auto.mjs'
import { NoticePrefsPanel } from '../../lib/settings/notice-panel.mjs'
import { NOTICE_API } from '../../lib/settings/notice-prefs.mjs'
import { AsnAdvancedSettings } from '../../parts/advanced-settings.mjs'
import { AsnAvatarStylePage } from '../../parts/avatar-style-page.mjs'
import { currentAvatarStyle, loadAvatarStyle } from '../../lib/avatar/avatar-style.mjs'
import { AsnAccountAction } from '../../parts/account-action.mjs'
import { AsnDeviceDetail, AsnDeviceReplace } from '../../parts/device-detail.mjs'
import { AsnPeerBlocked, AsnPeerFingerprint, AsnPeerVerify } from '../../parts/known-peers.mjs'
import { AsnPeerForgotten } from '../../parts/peer-forgotten.mjs'
import { GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB } from '../../lib/mobile/mobile-guides.mjs'
import { AsnAcctTabs, AsnSettingHome } from '../../parts/setting-home.mjs'
import { AsnPageHead } from '../../parts/page-head.mjs'
import { AsnPhoneChatHead, AsnPhoneHead, AsnPhoneOpsSheet, AsnPhonePlus, AsnPhoneTabs } from '../../parts/phone-frame.mjs'
import { narrowHeadView } from '../../lib/roster/narrow-chat-view.mjs'
import { AsnGuidePage } from '../../parts/guide-page.mjs'
import { PAGE_TAB, LEAVE_ASK_TEXT } from '../../lib/mobile/mobile-fourth.mjs'
import { profileAccountText, profileFieldsState } from '../../lib/settings/profile-fields.mjs'
import { otherAccountAutoState } from '../../lib/settings/other-account-auto.mjs'
import { GuideDoc } from '../../lib/settings/guide-doc.mjs'
import { MY_STATUS_OPTIONS, friendStatusText } from '../../lib/partner/partner-status.mjs'   // 對話標題副標與「我的狀態」下拉的字都來自唯一的對照表（#2441）
import {
  CONN_LABEL, bridge, pushSt, push, photoApi, info, screen, fatal, login, onboard, onboardApi,
  finishOnboard, loginNote, startLogin, cancelLogin, reloginBar, dismissReloginBar, dismissNotSaved,
  goLogin, backFromLogin, nav, go, fourthNav, fourthSt, me, prefs, speakApi, readVoices, friends, conn, localNotices, dismissLocalNotice, actLocalNotice, avatars,
  query, collapsed, banner, shake, refreshing, ownerName, core,
  lastMap, refreshLast, startCore, goTab, PtrZone, sw, usageBar, setUsageBar, opsTransport, phoneRemoteView as mobileRemoteViewApi, phoneRemoteInput as mobileRemoteInputApi
} from './boot.mjs'
import { useChats } from './use-chats.mjs'
import { INVITE_HELD_TEXT } from '../../lib/rooms/invite-hold.mjs'
import { usePeersSettings } from './use-peers-settings.mjs'
import { useAccountSwitch } from './use-account-switch.mjs'
import { useOpsRequests } from './use-ops-requests.mjs'
import { useAskBox } from './use-ask-box.mjs'
import { AsnAskBox, AsnWaitHand } from '../../parts/ask-box.mjs'
import { AsnLaunchStage } from '../../parts/launch-stage.mjs'
import { LAUNCH_ACTION_TEXT } from '../../lib/launch/launch-stage.mjs'
import { useUsageSheet } from './use-usage-sheet.mjs'
import { useUrlsSheet } from './use-urls-sheet.mjs'
import { useDeviceUpdate } from '../../lib/update/device-update.mjs'
import { usageAccountOf } from '../../lib/usage/usage-account.mjs'
import { UsageIcon, UsageSheet } from '../../lib/usage/usage-bar.mjs'

const { createApp, reactive, ref, computed, watch } = Vue

export const caps = capsAndroid   // 這個入口的平台能力表（#1763 F1）；目前還沒有元件使用

const app = createApp({
  setup() {
    const {
      groups, rooms, roomsLoaded, roomsErr, roomNote, unreadRows, unreadShown, isChatPinned, togglePinChat,
      topGroups, rowPress, rowPressOf, plusOpen, pickPlus, roomRows, roomsNote, roomRowOf, roomEmptyText,
      refreshRooms, chatCards, decideCard, groupFlow, groupItems, pickGroup, unreadTotal, playNewVersion,
      tabHasDot, emptyText, avOf, avById, meAv, chatFriend, chatEmptyText, chatPlate, chatPaneEl,
      chatOffline, lineChat, offlineOpen, closeOffline, toggleOffline, onPhotoViewer, headTerm,
      toggleHeadTerm, chatLog, openMember, pickOffline, openRoom, openChat, openDeviceBuddy, chatBack, loadOlder, noticeChat, noticeLog,
      back, fourthPage, fourthTitle, tabIconOf, tabLabel, openBanner, bannerHandover, callApi,
      dictApi, onCallState, sendTo, nudgeTo, addBarRecord, sendAttachTo, bindLate: bindLate1, inviteHeld
    } = useChats()
    const {
      guides, guideOpen, kp, loadKnown, forgetKnown, restoreKnown, reaccept, reacceptAsk, reacceptNo, reacceptYes, dn,
      dnBad, dnHint, devRenameStart, devRenameCancel, devRenameSave, vp, onRemoteStarted, onRemoteEnded,
      peerStrip, openPeerSheet, openMethodSheet, closeMethodSheet, confirmKnown, methodPickInstead, scanPeer,
      fs, fpShowStart, fpShowRetry, fpShowEnd, fpShowScan, closePeerSheet, choosePeer, peerSheetTitle,
      peerSheetBody, replaceSt, replaceFlow, replaceCards, replacePick, replaceDo, replaceKeep, noticeGos,
      goNotice, settingRows, settingCat, settingTitle, rel, loadRel, relLog, relNote, playView, rowHasDot,
      openPlay, cloud, cloudSt, cloudLayout, openSetting, about, openLoginPage, openAboutLink, notifyList,
      notifyLayout, setNotifyPref, voiceList, voiceLayout, voiceVoices, voiceVoicesFailed, setVoicePref, lookList, lookLayout, setSkin, fixedLook, updateList, updateLayout,
      profileLayout, aboutLayout, aboutLogViewer, openGuides, askBeforeLeave, answerLeave,
      leaveAsk, leaveText, openGuide, lch, lchData, acctSigned, lchCtx, lchDevices, lchElig, lchChoices,
      lchVendors, lchRow, lchPi, lchAuto, lchModelLoader, lchModelChoice, lchModel, reloadLchModels, lchReq,
      lchFormErr, pickLaunchVendor, loadLaunchers, pickLaunchDevice, openLaunch, lchStep, lchDraft, lchPickErr,
      lchProgress, lchActions, lchChips, lchCanNext, nextLaunch, closeLaunch, bindLate: bindLate2,
      advVendor, isAdvanced, advancedLayout, openAdvanced, ADVANCED_TEXT,
      avSelf, avMates, openAvatarStyle, setAvatarStyle, AVATAR_STYLE_PAGE
    } = usePeersSettings({ playNewVersion, noticeLog, fourthPage, openChat })
    bindLate1({ rel, cloudSt, loadLaunchers, openLaunch, lchDraft })
    const {
      acctKeys, acctSw, acctMy, acctAllDevs, acctDevs, joined, removedBlock, acctRowLine, deviceListLayout,
      peerBlockedLayout, deviceDetailLayout, acctRowFp, acctRowBlocked, curKnown, curForgotten, acctTitle, acctHead,
      acctCur, acctCanRemove, acctCanShowBack, acctRep, openAcct,
      openAcctInfo, setAcctTab, acctCanSwitchTo, acctDevRows, acctCloudSlot, claimFlow, openClaim, openPartners, acctLoginLostOf,
      acctLoginNotices, acctLoginTargets, acctLoginPress, acctReloginPress, acctCurLost, acctDevPress,
      acctRowResult, setupSt, setupAsk, reloginDrawer, acctAuth, setupNo, setupYes, setupClose, guideNode,
      guideRowList, guideOn, guideReshow, guideHintView, setGuideHidden, guideSite, guideAct, loginSt,
      loginOpenPage, loginAsk, loginNo, loginYes, loginClose, acctBackToList, acctShowBack, acctAskRemove,
      acctRemoveText, acctRemoveNow, acctRestore, acctDrag, acctMove, gripDown, gripMove, gripUp, gripCancel, gripKey,
      acctBackToPick, acctRoster, bindLate: bindLate3
    } = useAccountSwitch({
      groups, back, fourthPage, kp, loadKnown, reaccept, dn, vp, replaceFlow, openLoginPage, askBeforeLeave,
      lchData, lchCtx, loadLaunchers, openLaunch
    })
    bindLate1({ acctSw, acctTitle, acctCur })
    bindLate2({ acctMy, acctAllDevs, acctDevs, acctRoster, openAcct })
    const deviceOnScreen = computed(() => nav.tab === PAGE_TAB && fourthPage.value?.kind === 'acct')   // 設備詳情要在畫面上才查版本紀錄與更新狀態
    const { devUpdate, pressDevUpdate } = useDeviceUpdate({ cur: acctCur, onScreen: deviceOnScreen, rel, loadRel, api: updateApi, errorText: plainMessage, playView, openPlay, visibility: pageVisibility })
    const {
      submitLaunch, lchAct, opsTargetId, opsFriend, headWake, opsItems, opsRows, opsView, ops,
      opsAcpReading, opsAcp, opsAcpNote, opsAcpCanRetry, opsAcpRetryLabel, reloadOpsAcp, opsText, opsTitle,
      opsModels, opsModelNote, opsIsPi, opsPiChoices, opsPiNote, opsBanner, opsClickGuard, openRowMenu,
      opsPinLabel, pickPin, openOps, pickOp, submitOp, setArchived, retryInfo, holdRun, releaseRun, sec,
      secCountdown, secOpenPage, answerSecret, laterSecret, pq,
      pqDeviceName, permHold,
      permView, permOn, pqQuietId, pqWaiting, pqBar, tq, tqCountdown, decideTermReq, laterTermReq, bindLate: bindLate4
    } = useOpsRequests({
      togglePinChat, rowPress, roomRowOf, groupItems, chatFriend, fourthPage, openLoginPage, lch, lchData,
      acctSigned, lchModelLoader, lchModelChoice, lchModel, lchReq, lchFormErr, loadLaunchers, lchDraft,
      closeLaunch, reloginDrawer, chatPaneEl
    })
    bindLate1({ opsFriend, opsItems, openRowMenu, openOps, pickOp })
    const { askBox, askBody, askPlate, openAskTerm, openAskBar, handOf } = useAskBox({ friends, chatFriend, chatPaneEl,chatPlate, headTerm, openChat, askBeforeLeave, pq, pqBar, pqQuietId, pqWaiting, permView, permHold, permOn })
    bindBanner(watch, 'relogin_needed', () => ({ on: reloginBar.show, slots: { text: reloginBarText('phone') } }), { onAction: goLogin, onClose: dismissReloginBar })
    bindBanner(watch, 'login_not_saved', () => ({ on: reloginBar.notSavedShow && !pqBar.value }), { onAction: goLogin, onClose: dismissNotSaved })
    const usageAccount = f => usageAccountOf(f, acctRoster.value)
    const phoneChatHead = computed(() => (chatFriend.value ? narrowHeadView({ friend: chatFriend.value, skin: prefs.skin, askLine: askBox.value?.headLine ?? '', hasOps: opsItems.value.length > 0 || groupItems.value.length > 0, wake: headWake.value, call: chatPaneEl.value ? { show: chatPaneEl.value.showCallBtn === true, displayOnly: chatPaneEl.value.displayOnly === true, disabled: chatPaneEl.value.callActive === true || chatPaneEl.value.dictPhase !== 'idle' } : null, term: headTerm.value, offline: chatOffline.value }) : null))
    const phonePickOps = ({ kind, key } = {}) => { if (kind === 'usage') pickUsage(); else if (kind === 'group') pickGroup(key); else if (kind === 'op') pickOp(key) }
    const phoneOpsView = computed(() => ({ title: opsTitle.value, usage: usageMenuShown.value ? { label: USAGE_TEXT.sheetTitle } : null, notes: opsView.value.notes, rows: opsView.value.rows, groups: groupItems.value }))
    const { usageSheetView, usageMenuShown, openUsage, closeUsage, pickUsage, sinceUsage, usageSinceApi, USAGE_TEXT } = useUsageSheet({ chatFriend, chatPaneEl, nav, go, fourthNav, usageBar, opsTransport })   // 用量抽屜的收起走 lib/mobile/sheet-closer.mjs（#2799）
    const { urlsSheetView, openUrls, closeUrls, pickUrlsRow, URLS_TEXT } = useUrlsSheet({ chatFriend, chatPaneEl, nav, go, fourthNav })   // 看遠端終端時按鍵區「多個連結」的網址清單抽屜（#2737）
    bindLate3({ pqDeviceName })
    // 名單第三行「最後一句話」：本機有記錄就用；沒有的（例如剛裝）向後台補一次往來（每位最多一次、依畫面順序、慢慢來、整個執行期有上限），補到的記錄存在本機當快取
    const lastOf = id => lastMap[id] ?? ''
    const backfillTried = new Set()
    let backfilling = false
    async function backfillLast() {
      if (backfilling || !acct.value.signed_in) return
      backfilling = true
      try {
        for (;;) {
          const order = groups.value.flatMap(g => g.items)
          const [id] = backfillQueue(order, { lastOf, tried: backfillTried })
          if (!id) break
          backfillTried.add(id)
          await core.syncHistory(id)
          refreshLast(id)
          await new Promise(r => setTimeout(r, BACKFILL_GAP_MS))
        }
      } finally { backfilling = false }
    }
    const refreshAll = async () => { refreshing.value = true; try { await Promise.all([core.refreshRoster(), core.pull('manual')]) } finally { refreshing.value = false } }
    // 下拉重整：頁面捲到最上面時往下拉，頂端長出機器人；拉過門檻放開才更新，完成後收回。只在夥伴頁（對話清單、通知、設定頁沒有）
    function makePtr() {
      const ptr = reactive({ h: 0, ratio: 0, phase: 'idle', dragging: false, el: null })
      let y0 = null
      const set = h => { ptr.h = h; ptr.ratio = pullRatio(h); ptr.phase = pullPhase(h, refreshing.value) }
      const start = e => { y0 = !refreshing.value && (ptr.el?.scrollTop ?? 1) <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null }
      const move = e => {
        if (y0 === null) return
        if (sw.locked === 'h') { y0 = null; ptr.dragging = false; set(0); return }   // 已經是左右滑動：不拉重整
        const dy = e.touches[0].clientY - y0
        if (dy <= 0 || (ptr.el?.scrollTop ?? 1) > 0) { if (ptr.h) { set(0); ptr.dragging = false } return }
        if (e.cancelable) e.preventDefault()   // 拉到頂時不讓系統的捲動／回彈搶走手勢
        ptr.dragging = true
        set(pullHeight(dy))
      }
      const end = async () => {
        if (y0 === null) return
        y0 = null; ptr.dragging = false
        if (!shouldRefreshOnRelease(ptr.h, refreshing.value)) { set(0); return }
        const t0 = Date.now()
        ptr.h = PTR_LOADING_H; ptr.phase = 'loading'
        await refreshAll()
        await new Promise(r => setTimeout(r, Math.max(0, 700 - (Date.now() - t0))))   // 至少讓「更新中…」看得到一下
        set(0)
      }
      return { ptr, start, move, end }
    }
    const pf = makePtr()

    // 左右滑動切換大分頁。夥伴／對話／設定／通知四頁並排，手指拖動時整排跟著動，放開吸附到最近的一頁。
    // 邊緣 24px 留給系統的返回手勢；輸入框、工具列、放大照片上不接手；水平位移要明顯大於垂直（2 倍）才算，所以上下捲動與文字選取不會被誤判。
    // 頁數固定四頁；內頁暫時佔第四格（tabs 的最後一格換成 PAGE_TAB），跟其他頁一樣滑
    const tabs = computed(() => tabList(fourthSt.fourth))
    const pages = computed(() => tabs.value.length)
    const curTab = computed(() => nav.tab)   // 分頁列標著哪一格（在內頁上＝第四格）
    const pageSlot = computed(() => tabs.value.indexOf(PAGE_TAB))   // 內頁在第幾格（沒有內頁是 -1）
    const idx = computed(() => tabIndex(curTab.value, tabs.value))
    const pagerStyle = computed(() => ({ transform: `translate3d(calc(${-idx.value * 100 / pages.value}% + ${sw.shift}px), 0, 0)` }))
    const indicator = computed(() => indicatorPos(idx.value, sw.mode === 'pager' ? sw.shift : 0, sw.width, pages.value))
    // will-change 只在手指拖動（dragging）和程式控制的滑頁轉場期間加（#1565）：一直開著的話，Chrome 會沿用轉場途中某一格的小數 x 位移畫內頁，
    // 滑完也不重畫，字和直線偏半像素、變糊。轉場結束（transitionend，或保險逾時）拿掉，內頁就重畫到整像素
    let settleTimer = 0
    const pagerSettled = () => { clearTimeout(settleTimer); settleTimer = 0; sw.moving = false }
    watch(() => pagerStyle.value.transform, () => {
      if (sw.dragging) return
      sw.moving = true
      clearTimeout(settleTimer)
      settleTimer = setTimeout(pagerSettled, PAGER_SETTLE_MS)
    })
    function pagerMoved(e) { if (e.target === e.currentTarget && e.propertyName === 'transform' && !sw.dragging) pagerSettled() }
    // 手勢本體（起手判斷、鎖定、跟手、吸附）在共用的 lib/core/swipe-pager.mjs，電腦窄版也用它；這裡只接手機自己的部分：
    // 浮層開著不接手、多擋拖排序把手、剛判定左右滑時叫掉下拉重整、放開換到哪一頁就走 goTab
    const { start: swipeStart, move: swipeMove, end: swipeEnd } = createSwipePager({
      state: sw,
      index: () => idx.value,
      count: () => pages.value,
      blocked: () => !!nav.sheet,
      blockSelector: SWIPE_BLOCK_SELECTOR,
      onLock: () => { for (const z of [pf]) { z.ptr.dragging = false; if (z.ptr.h && !refreshing.value) { z.ptr.h = 0; z.ptr.ratio = 0; z.ptr.phase = 'idle' } } },
      commit: target => goTab(tabs.value[target]),
    })

    // 「我」：大頭貼（裁成正方形縮成 96×96 上傳）。設備名稱不在這裡改（#1803）：只有設備頁一個改名入口，這裡一行連結帶過去
    const { avBusy, avMsg, say, avApi, pickAvatar } = useAvatarPick(ref, v => core.setSelfAvatar(v))
    const selfHasUpload = computed(() => isAvatarDataUrl(avatars.value[info.node]))
    bindLate2({ selfHasUpload })
    async function removeAvatar() {
      avBusy.value = true
      try { say((await removeAvatarUpload(avApi)).message) } finally { avBusy.value = false }
    }

    // 我的名字（帳號層）可改：走後台 account_name，所有設備共用；不合格或失敗就還原並提示
    const { nameDraft, nameErr, commitName } = profileFieldsState(ref, authApi, plainMessage, { accountName: () => myName.value, setAccountName: v => { ownerName.value = v } })
    const autoContinue = otherAccountAutoState(ref, authApi, plainMessage)   // 換帳號後自動選繼續（帳號層設定，#2725）
    void autoContinue.load()
    const acct = ref({ signed_in: false, email: '', known: false, error: '' })
    bindLate2({ acct })
    bindLate4({ acct })
    // 要放在 acct 定義之後：watch 的來源函式會立刻執行一次，放前面會踩到「初始化之前就取用」而整個監看失效
    watch([() => friends.value.length, () => acct.value.signed_in], () => { void backfillLast() })
    void authApi.status().then(s => { acct.value = s ? { ...s, known: true, error: '' } : { ...acct.value, error: '沒有收到回應' } }).catch(e => { acct.value = { ...acct.value, error: String(e?.message ?? e).slice(0, 80) } })
    // 我的名字（帳號層）：先用上次存的，登入帳號的資料取到後更新並存起來（離線也有名字可顯示）
    void authApi.accountInfo().then(i => { if (typeof i?.owner_name === 'string') ownerName.value = i.owner_name }).catch(() => {})
    const myName = computed(() => accountDisplayName(ownerName.value, acct.value.email))
    bindLate2({ myName })
    watch(myName, v => { nameDraft.value = v }, { immediate: true })
    const meForChat = computed(() => ({ ...me, nick: myName.value }))   // 對話裡自己的名字用帳號名；設備名只在「從 …」小標
    const accountText = computed(() => profileAccountText(acct.value))
    const loggingOut = ref(false)
    async function doLogout() {
      if (loggingOut.value) return
      loggingOut.value = true
      try { await push?.logout(); await authApi.logout(); location.reload() } catch (e) { push?.resume(); loggingOut.value = false; say(plainMessage(e)) }
    }

    return {
      pageScreen,
      eventHub: core?.hub ?? null,
      itemIcon, isDangerItem, tabIcon, tabIconOf,
      mobileRemoteViewApi, mobileRemoteInputApi, selfNode: computed(() => info.node),
      onboard, onboardApi, finishOnboard, ONBOARD_TEXT, acct, nameDraft, nameErr, commitName,
      autoOn: autoContinue.on, autoBusy: autoContinue.busy, autoMsg: autoContinue.msg, toggleAuto: autoContinue.toggle,
      inviteHeld, INVITE_HELD_TEXT, screen, fatal, login, loginNote, PROVIDERS, canStart, startLogin, cancelLogin, reloginBar, goLogin, backFromLogin,
      pf, sw, pagerStyle, pagerMoved, indicator, swipeStart, swipeMove, swipeEnd, goTab, tabs, curTab, pages, TAB_LABEL, tabLabel, fourthPage, pageSlot, fourthTitle, myName, meForChat, lastOf,
      pushView: computed(() => pushSettingView(pushSt.state, prefs.push)), notifyList, notifyLayout, setNotifyPref, lookList, lookLayout, setSkin, fixedLook, setPush: on => { prefs.push = on === true; if (on === true) push?.enable(); else void push?.disable() },
      listTimeText, nav, me, prefs, conn, localNotices, dismissLocalNotice, actLocalNotice, query, collapsed, groups, unreadTotal, emptyText, MY_STATUS: MY_STATUS_OPTIONS, friendStatusText, headTone, CONN_LABEL, info, banner, shake, refreshing,
      sec, SECRET_TEXT, secCountdown, answerSecret, laterSecret, secOpenPage, loginOpenPage,
      pqBar, openAskBar, askBox, askBody, askPlate, openAskTerm, handOf, phoneChatHead, phoneOpsView, phonePickOps,
      tq, TERMREQ_TEXT, tqCountdown, decideTermReq, laterTermReq,
      peerBlockedLayout, caps, KNOWN_TEXT, IDENTITY_TEXT, ACTION_TEXT, phoneFpMark, NAME_MAX, kp, forgetKnown, restoreKnown, curForgotten, reaccept, reacceptAsk,reacceptNo, reacceptYes, dn, dnBad, dnHint, devRenameStart, devRenameCancel, devRenameSave, removedBlock, acctRowLine, joined, curKnown, openAcctInfo, vp, peerStrip, onRemoteStarted, onRemoteEnded, openPeerSheet, closePeerSheet, choosePeer, openMethodSheet, closeMethodSheet, confirmKnown, methodPickInstead, scanPeer, peerSheetTitle, peerSheetBody, fs, FP_SHOW_TEXT, fpShowStart, fpShowRetry, fpShowEnd, fpShowScan,
      usageAccount, usageSheetView, usageMenuShown, openUsage, closeUsage, pickUsage, sinceUsage, usageSinceApi, usageBar, setUsageBar, USAGE_TEXT, urlsSheetView, openUrls, closeUrls, pickUrlsRow, URLS_TEXT, avOf, avById, meAv, chatFriend, chatEmptyText, chatPlate, chatPaneEl, onPhotoViewer, headTerm, toggleHeadTerm, headWake, chatOffline, lineChat, offlineOpen, toggleOffline, closeOffline, chatLog, opsItems, opsRows, opsView, opsAcp, opsAcpNote, opsAcpReading, opsAcpCanRetry, opsAcpRetryLabel, reloadOpsAcp, ops, opsText, opsTitle, opsModels, opsModelNote, opsIsPi, opsPiNote, opsPiChoices, opsBanner, openOps, pickOp, submitOp, retryInfo, OP_PROGRESS_TEXT, holdRun, releaseRun, setArchived, photoApi, emo, groupHeading, statusNote,
      GUIDE_TEXT, guideNode, guideOn, guideReshow, guideRowList, guideHintView, setGuideHidden, guideAct, guideSite,
      setupSt, setupAsk, setupNo, setupYes, setupClose, SETUP_TEXT, reloginDrawer, acctAuth, acctCurLost, loginSt, loginAsk, loginNo, loginYes, loginClose, LOGIN_TEXT, LOGIN_VENDORS, acctSw, setAcctTab, acctCanSwitchTo, acctSwitchTargets: (vendor, a) => acctSwitchTargetsOf(acctDevs.value, vendor, a, info.node), acctDevRows, acctCloudSlot, claimFlow, openClaim, openPartners, acctLoginTargets, acctLoginPress, acctLoginLostOf, acctLoginNotices, acctReloginPress, LOGIN_LOST_TEXT, acctDevPress, acctRowResult, usedOnText, ROSTER_TEXT, acctMy, acctDevs, acctCanRemove, acctCanShowBack, acctDrag, acctShowBack, acctAskRemove, acctRemoveText, acctRemoveNow, acctRestore, acctBackToList, gripDown, gripMove, gripUp, gripCancel, gripKey, acctMove, DEVICE_TEXT, acctCur, acctRep, ACCT_TEXT, acctTitle, acctHead, acctKeys, openAcct, acctBackToPick,PLAN_UNKNOWN, INCOMPLETE_LABEL, INCOMPLETE_REASON, LOGIN_FAILED_LABEL, CURRENT_LABEL, CURRENT_FAILED_ARIA,
      PARTNER_NAME_MAX, lch, lchData, lchDevices, lchElig, lchFormErr, lchChoices, lchVendors, lchRow, lchAuto, lchPi, lchModel, reloadLchModels, pickLaunchVendor, PI_REMOTE_VERSION_NOTE, lchStep, lchDraft, lchPickErr, lchProgress, lchActions, lchChips, lchAct, LAUNCH_ACTION_TEXT, lchCanNext, nextLaunch, closeLaunch, openLaunch, pickLaunchDevice, submitLaunch,
      openMember, pickOffline, topGroups, rowPressOf, opsClickGuard, isChatPinned, opsTargetId, opsPinLabel, pickPin, unreadRows, unreadShown, UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL, plusOpen, pickPlus, rooms, roomRows, roomsNote, roomsErr, roomsLoaded, refreshRooms, roomNote, openRoom, ROOM_GROUP_KEY, ROOM_GROUP_LABEL, roomEmptyText, groupFlow, groupItems, pickGroup, chatCards, decideCard, guides, guideOpen, openGuides, openGuide, about, openAboutLink, aboutLayout, aboutLogViewer, GUIDE_ENTRY_LABEL, GUIDE_ENTRY_SUB,
      leaveAsk, answerLeave, LEAVE_ASK_TEXT, leaveText,
      friends, callApi, dictApi, speakApi, readVoices, onCallState, openChat, openDeviceBuddy, chatBack, nameplateView, plain, back, openBanner, bannerHandover, contextLabel, elevatedBadge, sendTo, nudgeTo, addBarRecord, sendAttachTo, loadOlder, refreshAll,
      deviceListLayout, deviceDetailLayout, devUpdate, pressDevUpdate, acctRowFp, acctRowBlocked, cloud, cloudSt, cloudLayout, CLOUD_TEXT, CLOUD_COPY_NOTE, CLOUD_INVITE_NOTE,
      settingRows, settingCat, settingTitle, openSetting, voiceList, voiceLayout, voiceVoices, voiceVoicesFailed, setVoicePref, avSelf, avMates, openAvatarStyle, setAvatarStyle, AVATAR_STYLE_PAGE, advVendor, isAdvanced, advancedLayout, openAdvanced, ADVANCED_TEXT, replaceSt, replaceCards, replacePick, replaceDo, replaceKeep, REPLACE_TEXT, noticeGos, goNotice, noticeChat, noticeLog, tabHasDot, rel, relLog, relNote, loadRel, playView, rowHasDot, openPlay, updateList, updateLayout, profileLayout, avBusy, avMsg, selfHasUpload, pickAvatar, removeAvatar, accountText, loggingOut, doLogout,
    }
  },
})
app.component('chat-pane', ChatPane)
app.component('asn-avatar', AsnAvatar)
app.component('pin-dot', PinDot)
app.component('asn-notice-list', AsnNoticeList)   // 通知分頁最上面的本機通知（還沒更新的電腦上的夥伴）
app.component('asn-notice-page', AsnNoticePage)
app.component('new-guide-card', NewGuideCard)
app.component('group-sheet', GroupSheet)
app.component('usage-sheet', UsageSheet)
app.component('usage-icon', UsageIcon)
app.component('onboard-card', OnboardCard)
app.component('guide-doc', GuideDoc)
app.component('line-icon', LineIcon)
app.component('asn-setting-home', AsnSettingHome)
app.component('asn-guide-page', AsnGuidePage)
app.component('asn-acct-tabs', AsnAcctTabs)
app.component('asn-page-head', AsnPageHead)
app.component('asn-phone-tabs', AsnPhoneTabs)
app.component('asn-phone-head', AsnPhoneHead)
app.component('asn-phone-plus', AsnPhonePlus)
app.component('asn-phone-chat-head', AsnPhoneChatHead)
app.component('asn-phone-ops-sheet', AsnPhoneOpsSheet)
app.component('asn-ask-box', AsnAskBox)
app.component('asn-launch-stage', AsnLaunchStage)
app.component('asn-wait-hand', AsnWaitHand)
app.component('fp-mark', FpMark)
app.component('device-identity', DeviceIdentity)
app.component('ptr-zone', PtrZone)
app.component('asn-relogin-drawer', AsnReloginDrawer)
app.component('asn-auth-entry', AsnAuthEntry)
app.component('AsnAboutPanel', AsnAboutPanel)
app.component('AsnNotifyPanel', AsnNotifyPanel)
app.component('AsnVoicePanel', AsnVoicePanel)
app.component('AsnLookPanel', AsnLookPanel)
app.component('AsnUpdatePanel', AsnUpdatePanel)
app.component('AsnProfilePanel', AsnProfilePanel)
app.component('AsnCloudPanel', AsnCloudPanel)
app.component('AsnDeviceList', AsnDeviceList)
app.component('AsnAccountList', AsnAccountList)
app.component('AsnOtherAccountAuto', AsnOtherAccountAuto)
app.component('notice-prefs-panel', NoticePrefsPanel)
app.provide(NOTICE_API, authApi)
app.component('AsnAdvancedSettings', AsnAdvancedSettings)
app.component('AsnAvatarStylePage', AsnAvatarStylePage)
app.component('AsnAccountCard', AsnAccountCard)
app.component('AsnCloudClaim', AsnCloudClaim)
app.component('AsnAccountAction', AsnAccountAction)
app.component('AsnDeviceDetail', AsnDeviceDetail)
app.component('AsnDeviceReplace', AsnDeviceReplace)
app.component('AsnPeerBlocked', AsnPeerBlocked)
app.component('AsnPeerForgotten', AsnPeerForgotten)
app.component('AsnPeerFingerprint', AsnPeerFingerprint)
app.component('AsnPeerVerify', AsnPeerVerify)
app.component('AsnReleaseLog', AsnReleaseLog)
for (const [name, comp] of Object.entries(UI_KIT)) app.component(name, comp)
await loadAvatarStyle(currentAvatarStyle())
installBanner(app)
app.mount('#app')
watch(screen, s => document.getElementById('app').classList.toggle('is-login', s === 'login' || s === 'onboard'), { immediate: true })
document.getElementById('splash')?.remove()
void startCore?.()
