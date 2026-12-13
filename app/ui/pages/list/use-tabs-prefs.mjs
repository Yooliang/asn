// list.js 的「分頁、廣告、名單搜尋、大頭貼、設定開關」（#2479 清債，只搬不改）：setup() 的前一段，原本在 list.js 第 186～315 行（tab～panelGuide）。
// 組合函式：主檔的 setup() 依原順序呼叫；不 import list.js（互相 import 載入會卡住），需要的東西從前面的檔案 import。
import { chatListRows, chatRowsUnread, filterChatRows, lastTrafficAt } from '../../lib/roster/recent.mjs'
import { withUnreadGroup } from '../../lib/roster/unread-group.mjs'
import { lastWords } from '../../lib/mobile/mobile.mjs'
import { isMergedAway } from '../../lib/notice/notice.mjs'
import { AD_MS, FIXED_TABS, topOf, goAd, moreUnread, nextAd, normalizeTab, openAdWith, prevAd } from '../../lib/roster/tabs.mjs'
import { panelItem } from '../../lib/settings/panels.mjs'
import { friendMatchesQuery, normalizeSearchQuery, rosterShownGroups } from '../../lib/chat/search.mjs'
import { plain } from '../../lib/chat/text.mjs'
import { isAvatarDataUrl, removeAvatarUpload } from '../../lib/avatar/avatar.mjs'
import { useAvatarPick } from '../../lib/avatar/avatar-pick.mjs'
import { normalizeClose, normalizeFrame } from '../../lib/settings/prefs.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { authApi, autostartApi, bridgeApi, linkApi, settingsApi } from '../../lib/core/tauri.mjs'
import { ROSTER_CONNECTING_TEXT, ROSTER_LOAD_FAIL_TEXT } from '../../lib/account/relogin-bar.mjs'
import { injectPendingGroups } from '../../lib/partner/partner.mjs'
import { clampCompactN, clampCompactQuota } from '../../lib/settings/compact-handoff.mjs'
import { isNoticeFriend, withoutNoticeItems } from '../../lib/notice/notice.mjs'
import { ARCHIVE_GROUP_KEY, activeFriends, archivedFriends, withArchivedGroup } from '../../lib/partner/archive.mjs'
import { pinnedTargets, sortPinned } from '../../lib/chat/chat-pins.mjs'
import { reactive, ref, computed, watch } from './boot.mjs'
import {
  applyBridgeStatus, applyGuard, autostart, bridge, chatPins, closeTo, devPrefs, frame, guard, info,
  savedMe, skin
} from './startup-prefs.mjs'
import {
  activityTick, avatars, conn, core, dims, friendsAct, hub, nodeNames, refreshRooms, roomRows, roomsPace,
  setLastSyncedAvatar, ui, win
} from './core-roster.mjs'
import { isNarrow } from '../../lib/roster/merge.mjs'
import { withRoomsGroup } from '../../lib/roster/narrow-chat-tab.mjs'
import { narrowRosterPlan } from '../../lib/roster/narrow-phone-frame.mjs'
import { launchPending } from './launch-state.mjs'
import { adI, ads, pages, selfDeviceName, shotTab } from './ads-terms.mjs'

export function useTabsPrefs() {
    const tab = shotTab, moreOpen = ref(false)
    let adTimer = null
    const startAds = () => { clearInterval(adTimer); adTimer = setInterval(() => { adI.value = nextAd(adI.value, ads.value.length) }, AD_MS) }
    // --shot 模式可用設定檔的 shotAd 固定停在某一則廣告（截圖用）；平常照常輪播
    if (info.shot && Number.isInteger(savedMe.shotAd)) adI.value = savedMe.shotAd
    else startAds()
    // 大幅廣告的左右鍵與小圓點：換了就重新計時，不會剛點完又被自動換掉
    const stepAd = d => { adI.value = d < 0 ? prevAd(adI.value, ads.value.length) : nextAd(adI.value, ads.value.length); if (!info.shot) startAds() }
    const jumpAd = i => { adI.value = goAd(i, ads.value.length); if (!info.shot) startAds() }
    setInterval(() => void roomsPace.tick(), 60_000)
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
    // 對話分頁的完整清單（lib/roster/recent.mjs 的 chatListRows：活動中的對話＋有未讀的夥伴＋所有群組）；紅點用同一份算，搜尋只篩畫面上的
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
      if (!isDevice.value && !isNarrow({ mode: ui.mode, width: win.width })) return []
      const { flat, tabKey, groupDim } = narrowRosterPlan({ narrow: isNarrow({ mode: ui.mode, width: win.width }), skin: skin.value, groupDim: dims.groupDim, tab: tab.value })
      const o = { tabDim: dims.tabDim, tabKey, groupDim, selfNode: info.node, selfName: selfDeviceName.value, nodeNames: nodeNames.value, deviceOrder: devPrefs.deviceOrder, query: query.value, plainText: plain, pins: chatPins.value }
      // 「通知」對話不進名單（連搜尋也不列），只在「通知」分頁看
      const base = withoutNoticeItems(rosterShownGroups(activeFriends(friendsAct.value), o))
      // 已封存的不放進名單，另成最底下一個預設收合的「已封存（N）」群組（同一個分頁與搜尋字）
      const archived = rosterShownGroups(archivedFriends(friendsAct.value), o).flatMap(g => g.items).filter(f => !isNoticeFriend(f))
      return withArchivedGroup(injectPendingGroups(base, launchPending.value.filter(p => flat || !tab.value || dims.tabDim !== 'device' || p.node === tab.value)), archived)
    })
    const narrowRooms = computed(() => (isNarrow({ mode: ui.mode, width: win.width }) ? hub.rows({ query: query.value, plainText: plain }) : []))
    // 畫面上的分組：最上面多一組「未讀」（#3003），不分設備頁籤與分組方式；和紅點同一份 chatAll
    const partnerGroups = computed(() => ((isDevice.value || isNarrow({ mode: ui.mode, width: win.width })) ? withUnreadGroup(withRoomsGroup(shown.value, narrowRooms.value), chatAll.value, normalizeSearchQuery(query.value), id => lastWords(core.viewOf(id) ?? [])) : []))
    const emptyText = computed(() => (normalizeSearchQuery(query.value) ? '沒有符合的聯絡人。' : conn.value === 'off' ? ROSTER_LOAD_FAIL_TEXT : conn.value !== 'on' ? ROSTER_CONNECTING_TEXT : '這一頁目前沒有視窗。'))
    const openAd = a => openAdWith(a, url => void linkApi.openUrl(url))
    // 左上角的名字＝這台設備的後台名字，只顯示不能改（#1803：設備名稱只在「設定 → 設備」改，全程式只有一個改名入口）
    // 設定頁「大頭貼」：選圖 → 前端裁成正方形縮成 96×96（webp／png，≤ 32 KB）→ 上傳；也可以移除改回自動產生
    const { avBusy, avMsg, say, avApi, pickAvatar, uploadPicked } = useAvatarPick(ref, v => core.setSelfAvatar(v))
    const avFile = ref(null)
    const selfHasUpload = computed(() => isAvatarDataUrl(avatars.value[info.node]))
    const avMenu = ref(false)
    async function removeAvatar() {
      avBusy.value = true
      try { say((await removeAvatarUpload(avApi)).message); setLastSyncedAvatar(''); void authApi.setLastAvatar(null).catch(() => {}) } finally { avBusy.value = false }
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
      try { await autostartApi.set(on); autostart.on = on } catch (e) { say(plainMessage(e)); autostart.on = await autostartApi.get().catch(() => autostart.on) } finally { autostart.note = (await autostartApi.note().catch(() => null)) || ''; autostart.busy = false }   // 接手後啟動項是這份的，提示要跟著消失
    }
    // 設定頁「讓 ASN 負責這台的收發室」與「改由 ASN 負責」（停舊版收發室橋，要再按一次確認）
    const runBridge = async fn => {
      bridge.busy = true
      try { applyBridgeStatus(await fn()) } catch (e) { bridge.error = plainMessage(e); say(bridge.error) } finally { bridge.busy = false; bridge.confirm = false }
    }
    const setBridgeRemoteLaunch = on => runBridge(() => bridgeApi.setRemoteLaunch(on))
    const setBridgeAutoResume = on => runBridge(() => bridgeApi.setAutoResume(on))
    // 壓縮 N 次自動交接（#1852）：開關與次數存在一起；次數夾在 2～10（跟 Rust 認的範圍一樣），不是數字就維持原本的
    const setBridgeCompact = (on, n, quotaPct) => runBridge(() => bridgeApi.setCompactHandoff(on, clampCompactN(n, bridge.compactN), clampCompactQuota(quotaPct, bridge.compactQuotaPct)))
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
  return { tab, moreOpen, stepAd, jumpAd, query, collapsed, dev, isDevice, top, moreWrap, goTop, chatQuery, chatRows, chatRowsPinned, chatsUnreadN, partnersUnread, moreOn, moreUnreadN, shown, partnerGroups, emptyText, openAd, avBusy, avMsg, avFile, selfHasUpload, say, avMenu, pickAvatar, uploadPicked, removeAvatar, setFrame, setCloseTo, setGuard, resumeGuard, setAutostart, setBridgeRemoteLaunch, setBridgeAutoResume, setBridgeCompact, setBridgeTermServer, retryBridgeTermFetch, setBridgePermPhone, setBridgeMobileView, setBridgeRemoteInput, setBridgeScreenWatch, setBridgeUnaddressed, takeoverBridge, panelGuide }
}
