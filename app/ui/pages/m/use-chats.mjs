// use-chats：手機版主程式（ui/pages/m/m.js）setup() 本體的第 1 段（#2479 清債，只搬不改）。
// 原本在 m.js 第 149～401 行；順序不變，前面段落宣告的名字由參數傳進來，後面段落用到的名字從回傳值拿。
// 這段的函式執行時才會用到、但在後面段落才宣告的名字，原本同在一個 setup 裡；這裡先宣告成 let，主檔在那些名字宣告完之後呼叫 bindLate 補上。
import { createInviteHold } from '../../lib/rooms/invite-hold.mjs'
import { watchInvite } from '../../lib/notice/notice-events.mjs'
import { tabIcon } from '../../lib/chat/line-icons.mjs'
import { createRowPress, rowPressBind } from '../../lib/roster/row-press.mjs'
import { isPinned, pinnedTargets, togglePin } from '../../lib/chat/chat-pins.mjs'
import { avatarSrc, selfAvatarSrc } from '../../lib/avatar/avatar.mjs'
import {
  tabNav, offlineNav, photoNav, tabLabel as tabLabelOf, rosterGroups, HOME_TAB, isNewNotice,
  noticeLastAt, noticeUnread, tabDot
} from '../../lib/mobile/mobile.mjs'
import { createSheetCloser } from '../../lib/mobile/sheet-closer.mjs'
import { bindSheetBack } from '../../lib/mobile/sheet-back.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import { MOBILE_PHASE_TEXT, createMobileCall } from '../../lib/mobile/mobile-call.mjs'
import { canDictate, createMobileDictation } from '../../lib/mobile/mobile-dictation.mjs'
import { chatPageState } from '../../lib/mobile/mobile-ops.mjs'
import { chatGroupItems, nameplateView } from '../../lib/chat/actionbar.mjs'
import { offlineView } from '../../lib/rooms/group-offline.mjs'
import { activeFriends, archivedFriends, withArchivedGroup } from '../../lib/partner/archive.mjs'
import { NOTICE_ID, isMergedAway, isNoticeFriend } from '../../lib/notice/notice.mjs'
import { plain } from '../../lib/chat/text.mjs'
import {
  UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL, chatListRows, lastTrafficAt, chatRowsUnread, showUnreadGroup,
  unreadChatRows
} from '../../lib/roster/recent.mjs'
import { friendMatchesQuery, normalizeSearchQuery } from '../../lib/chat/search.mjs'
import { invoke, mobileStateApi } from '../../lib/core/tauri.mjs'
import { deviceNameOf } from '../../lib/device/device-known.mjs'
import { playUpdateVersion } from '../../lib/update/play-update.mjs'
import {
  ROOM_POLL_MS, ROOM_EMPTY_HINT, ROOM_EMPTY_TEXT, ROOM_GONE_TEXT, ROOM_LOAD_FAIL_TEXT, isRoomChat, reconcileRoomChat, roomChatId,
  roomIdOf, roomPseudoFriend
} from '../../lib/mobile/mobile-rooms.mjs'
import { createGroupFlow } from '../../lib/rooms/group-flow.mjs'
import { createSendAttachTo } from '../../lib/photo/attach-send.mjs'
import { MEMBER_NOT_FRIEND, copyText, createGroupApi, memberFriendId } from '../../lib/rooms/groups.mjs'
import { createRoomHub } from '../../lib/rooms/room-hub.mjs'
import { ROSTER_CONNECTING_TEXT, ROSTER_LOAD_FAIL_TEXT, roomsNoteText } from '../../lib/account/relogin-bar.mjs'
import { PAGE_TAB, pageIcon, pageTabName } from '../../lib/mobile/mobile-fourth.mjs'
import { pageTitle } from '../../lib/mobile/mobile-nav.mjs'
import {
  bridge, callOn, setLiveCall, info, screen, reloginWatch, nav, fourthSt, fourthNav, lastChat,
  setMemberJump, prefs, speaker, friends, conn, nodeNames, devPrefs, logs, avatars, query, banner,
  core, roomsHook, roomBells, lastMap, go, goTab, pushLog, dropPageJump, pageJumpActive, launchResultNotice
} from './boot.mjs'
import { capsAndroid } from '../../shells/caps-android.mjs'
import { transportsFor } from '../../shells/transports.mjs'

const { reactive, ref, computed, watch } = Vue
const { rooms: mobileRooms } = transportsFor(capsAndroid)

export function useChats() {
    let rel, cloudSt, loadLaunchers, openLaunch, lchDraft, acctSw, acctTitle,
      acctCur, opsFriend, opsItems, openRowMenu, openOps, pickOp
    // 已封存的不放進名單，另成最底下一個預設收合的「已封存（N）」群組（搜尋字同樣適用）
    const groups = computed(() => {
      const o = { query: query.value, selfNode: info.node, selfName: deviceNameOf(info.node, { nodeNames: nodeNames.value, friends: friends.value, fallback: info.window_name }) || info.window_name, nodeNames: nodeNames.value, deviceOrder: devPrefs.deviceOrder, plainText: plain, pins: prefs.chatPins }
      return withArchivedGroup(rosterGroups(activeFriends(friends.value), o), rosterGroups(archivedFriends(friends.value), o).flatMap(g => g.items))   // 通知有自己的分頁，不再列在夥伴名單最上面
    })
    // ---------- 群組對話：名單裡的一個分組（永遠顯示，沒有群組時有「建立群組」「加入群組」）；點進去在對話分頁看訊息、發言（lastChat 記成 room:<代號>） ----------
    // 資料與動作都在 lib/rooms/room-hub.mjs（電腦版共用）；發言與讀取走 Rust 指令並帶本人簽章
    const groupApi = createGroupApi(invoke)
    const hub = createRoomHub({ invoke, groupApi, selfNode: info.node, windowName: info.window_name, roomApi: mobileRooms, photos: true, reactive, visible: rid => core.isChatVisible(roomChatId(rid)), onRooms: r => reloginWatch.noteRooms(r), onFail: e => reloginWatch.noteError(e) })   // 跟 1 對 1 同一套：只有正在看的那個群組才標已讀
    const rooms = computed(() => hub.st.rooms)
    const roomsLoaded = computed(() => hub.st.loaded), roomsErr = computed(() => hub.st.err)
    const roomNote = computed({ get: () => hub.st.note, set: v => { hub.st.note = v } })   // 對話頁上方的一行提示（讀不到、發言失敗）
    // 最近有活動：24 小時內有往來的夥伴與群組（名單最上面；同一位在設備分組照常出現）
    const recentTick = ref(Date.now())
    setInterval(() => { recentTick.value = Date.now() }, 60_000)
    // 有往來的對話（lib/roster/recent.mjs 的 chatListRows：活動中的對話＋最後使用的那一位＋有未讀的夥伴＋所有群組）；夥伴頁「未讀」與「夥伴」分頁的紅點都從這一份算
    const chatAll = computed(() => chatListRows({ friends: activeFriends(friends.value).filter(f => !isNoticeFriend(f) && !isMergedAway(f)), logOf: id => { void lastMap[id]; return core?.logOf(id) ?? [] }, rooms: hub.rows({ plainText: plain }), now: Math.max(recentTick.value, Date.now()), lastId: lastChat.value }))
    // 夥伴頁最上面的「未讀」（#1438）：只放有未讀的夥伴與群組，最新的在前；「夥伴」分頁的紅點用同一份算（不套搜尋字，兩邊一定對得上）
    const unreadRows = computed(() => unreadChatRows(chatAll.value))
    // 夥伴頁有搜尋字時藏起「未讀」那一組（#1442）：它不套搜尋字（和紅點同一份），搜尋時留著會像是沒篩到；紅點照舊
    const unreadShown = computed(() => showUnreadGroup(unreadRows.value, normalizeSearchQuery(query.value)))
    // 釘選（#1479）：存在手機本機設定 mobilePrefs.chatPins（格式就是之後帳號層同步用的那一份）。夥伴頁最上面多一組「釘選」，依釘選時間由早到晚；
    // 釘選的對話不管有沒有近期往來都列（不從 chatListRows 篩），找不到的（夥伴已不在名單、群組已退出）就不列
    const PIN_GROUP_KEY = 'pinned', PIN_GROUP_LABEL = '釘選'
    const isChatPinned = id => isPinned(prefs.chatPins, id)
    function togglePinChat(id) {
      const r = togglePin(prefs.chatPins, id)
      if (r.ok) prefs.chatPins = r.state
      else showResult('fail', r.text)   // 滿 50 個：結果提示說明，不動原本的釘選
    }
    // 搜尋時照搜尋條件過濾、仍排最上面（跟電腦版一致，#1479）；封存優先：已封存的不顯示（activeFriends 已排除），釘選紀錄照留
    const pinnedRowsM = computed(() => {
      const out = pinnedTargets(prefs.chatPins, activeFriends(friends.value).filter(f => !isNoticeFriend(f) && !isMergedAway(f)), hub.rows({ plainText: plain })).map(t => (t.friend
        ? { kind: 'friend', id: t.friend.id, at: lastTrafficAt(core?.logOf(t.friend.id) ?? []), friend: t.friend }
        : { kind: 'room', id: t.room.chatId, at: Number.isFinite(t.room.at) ? t.room.at : 0, room: t.room }))
      const q = normalizeSearchQuery(query.value)
      return q ? out.filter(x => friendMatchesQuery(x.kind === 'room' ? { nick: x.room.name } : x.friend, q, plain)) : out   // 比對規則和名單搜尋一樣（跟電腦版對話分頁搜尋同一條）
    })
    const topGroups = computed(() => {
      return [
        { key: PIN_GROUP_KEY, label: PIN_GROUP_LABEL, cls: 'm-pinned', rows: pinnedRowsM.value, shown: pinnedRowsM.value.length > 0 },
        { key: UNREAD_GROUP_KEY, label: UNREAD_GROUP_LABEL, cls: 'm-unread', rows: unreadRows.value, shown: unreadShown.value },
      ].filter(g => g.shown)
    })
    // 名單列長按（電腦版是右鍵）：叫出那一列的選單（名稱、釘選、一對一的管理項目／群組的三項）。選單沿用對話頁「⋯」那一份（opsRows）
    const rowPress = createRowPress({ onLong: id => openRowMenu(id) })
    const rowPressOf = id => rowPressBind(rowPress, id)
    const plusOpen = ref(false)   // 名單右上角「＋」選單
    const pickPlus = op => { plusOpen.value = false; if (op === 'create') groupFlow.openCreate(); else if (op === 'join') groupFlow.openJoin(); else openLaunch('') }
    const roomRows = computed(() => hub.rows({ query: query.value, plainText: plain }))
    const roomsNote = computed(() => roomsNoteText(hub.st))   // 群組清單原位的說明（讀不到、或登入失效只列得出這台的群組）；正常時是空字串
    const roomRowOf = id => hub.rowOf(id)
    const roomEmptyText = computed(() => (query.value.trim() ? '找不到符合的群組。' : hub.st.err ? ROOM_LOAD_FAIL_TEXT : ROOM_EMPTY_HINT))
    async function refreshRooms() {
      roomBells.noteRefresh()
      await hub.refresh()
      if (isRoomChat(lastChat.value) && nav.tab === 'chats') await showRoom()
    }
    roomsHook.refresh = refreshRooms
    watch([rooms, roomsLoaded, roomsErr, () => hub.st.signed], () => {
      const next = reconcileRoomChat(lastChat.value, rooms.value, { loaded: roomsLoaded.value, err: roomsErr.value, signed: hub.st.signed })
      if (next !== lastChat.value) lastChat.value = next
    })
    // 讀這個群組新的訊息（接在已有的後面）與待主持人確認的卡片；在看的時候順便標已讀
    async function showRoom() { const id = roomIdOf(lastChat.value); await hub.read(id); await hub.loadCards(id) }
    const postRoom = (chatId, text, opts) => hub.post(roomIdOf(chatId), text, { replySeq: opts?.replySeq })
    const chatCards = computed(() => (isRoomChat(lastChat.value) ? hub.st.cards[roomIdOf(lastChat.value)] : null) ?? [])
    const decideCard = (chatId, cardId, approve) => hub.decide(roomIdOf(chatId), cardId, approve)
    // 群組的對話框（建立、邀請、加入、成員與設定）：蓋在畫面上的一層，系統返回鍵＝關掉它
    const groupFlow = createGroupFlow({
      api: groupApi, copy: copyText, reactive,
      openRoom: rid => openRoom(roomChatId(rid)),
      refreshRooms: () => refreshRooms(),
      getFriends: () => friends.value,
      getRoom: rid => hub.raw(rid),
      logOf: f => logs[f.id] ?? [],
    })
    watch(() => groupFlow.state.view, v => {
      if (v && nav.sheet !== 'group') go({ tab: nav.tab, sheet: 'group' })
      else if (!v && nav.sheet === 'group') fourthNav.backOnce()
    })
    watch(() => nav.sheet, s => { if (s !== 'group' && groupFlow.state.view) groupFlow.close() })
    // 對話標頭「⋯」多出的項目：一對一對話「邀請別人加入」；群組再加「成員與設定」
    const groupItems = computed(() => {
      const f = opsFriend.value
      if (!f) return []
      return chatGroupItems(f)   // 跟電腦版「群組」按鈕、現代外觀的「更多」同一份（#539 之四、#1421）
    })
    function pickGroup(key) {
      const f = opsFriend.value
      if (!f) return
      if (!fourthNav.backOnce()) return
      setTimeout(() => {
        if (key === 'manage' && f.room) groupFlow.openManage(roomIdOf(f.id))
        else if (key === 'addai' && f.room) groupFlow.openManage(roomIdOf(f.id), { focusAdd: true })
        else if (f.room) groupFlow.openInvite({ type: 'room', roomId: roomIdOf(f.id), name: f.nick })
        else groupFlow.openInvite({ type: 'friend', friend: f })
      }, 80)
    }
    // 邀請連結（Android App Links：https://asnmessenger.web.app/i/<碼>）：外殼收到後由 Rust 通知；啟動前就收到的用 invite_pending 補取
    const inviteHold = createInviteHold({
      reactive, isMain: () => screen.value === 'main', open: code => groupFlow.openJoin(code),
      takePending: () => mobileStateApi.invitePending(), log: m => console.info('[ASN]', m),
    })
    const onInviteCode = inviteHold.receive
    watch(screen, () => inviteHold.settle())
    if (screen.value === 'main') {
      setInterval(() => { if (document.visibilityState === 'visible') void refreshRooms() }, ROOM_POLL_MS)
      watchInvite(core.hub, onInviteCode)   // #2038 PR-4：改走事件中心
      void mobileStateApi.invitePending().then(onInviteCode).catch(() => { /* 出口已留警告記錄；沒帶邀請碼進來照常使用 */ })
      void refreshRooms()
    }
    const unreadTotal = computed(() => chatRowsUnread(unreadRows.value))   // 「夥伴」分頁的紅點（#1429）：和夥伴頁最上面的「未讀」那一組同一份（#1438）
    const noticeDot = computed(() => noticeUnread(friends.value) + Number(launchResultNotice.st.unseen))
    // Play 安裝的版本（不能自己下載更新）：版本紀錄裡 Play 上最新的版本比自己新 → 「設定」分頁與設定列表的「更新」那列亮紅點（#1437）
    const playNewVersion = computed(() => playUpdateVersion(rel, info.version))
    const tabHasDot = t => tabDot(t, { chats: unreadTotal.value, notice: noticeDot.value, update: playNewVersion.value !== '' })
    // 內頁佔著第四格、人已經離開它（3 分鐘計時中）時有新通知進來：第四格馬上變回「通知」（#1429）。雲端代理的金鑰還在內頁上時不動（金鑰只顯示一次）
    // 看通知最新一則的時間（不看未讀數：名單重載時未讀數會 0→N，不是新通知）
    watch(() => noticeLastAt(friends.value), (n, o) => { if (isNewNotice(o, n) && !cloudSt.created && !lchDraft.value) fourthNav.noticeArrived() })
    watch(() => launchResultNotice.st.unseen, on => { if (on && !cloudSt.created && !lchDraft.value) fourthNav.noticeArrived() })
    watch(() => [nav.tab, launchResultNotice.st.unseen], () => launchResultNotice.viewing(nav.tab))
    const emptyText = computed(() => (query.value.trim() ? '找不到符合的聯絡人。' : conn.value === 'off' ? ROSTER_LOAD_FAIL_TEXT : conn.value === 'connecting' ? ROSTER_CONNECTING_TEXT : '名單上還沒有夥伴。'))
    const avOf = f => avatarSrc(f, { avatars: avatars.value })
    const avById = id => { const f = friends.value.find(x => x.id === id); return f ? avOf(f) : '' }
    const meAv = computed(() => selfAvatarSrc({ selfNode: info.node, windowName: info.window_name, avatars: avatars.value }))
    const chatState = computed(() => {
      if (!isRoomChat(lastChat.value)) return chatPageState(friends.value, lastChat.value)
      const row = roomRowOf(roomIdOf(lastChat.value))
      if (row) return { kind: 'friend', friend: roomPseudoFriend(row), text: '' }
      return roomsLoaded.value ? { kind: 'empty', friend: null, text: rooms.value.length ? ROOM_GONE_TEXT : ROOM_EMPTY_TEXT } : { kind: 'loading', friend: null, text: roomsErr.value ? ROOM_LOAD_FAIL_TEXT : '載入中…' }
    })
    const chatFriend = computed(() => chatState.value.friend)
    const chatEmptyText = computed(() => chatState.value.text)
    // 現代外觀的對話頂端（#1421 B 之三）：置中名牌（頭像、名字、哪台電腦・狀態，和電腦頂部共用 nameplateView）；
    // 點名牌開「⋯」選單；右邊「看終端」直接切對話窗格裡同一顆切換（chatPaneEl 是 <chat-pane> 的元件實例）。復古 Aero 不顯示這兩樣（mobile.css）
    const chatPlate = computed(() => (chatFriend.value ? nameplateView(chatFriend.value) : null))
    const chatPaneEl = ref(null)
    // 群組頂端右邊的「N 人離線」（#1460）：一對一放「看終端」的位置；名單與人數和電腦頂部共用 offlineView，全員在線＝null 不顯示
    const chatOffline = computed(() => (chatFriend.value?.room ? offlineView(chatFriend.value.offline) : null))
    // LINE 外觀：進到對話頁時底部導覽收起來（只在 LINE 才設 data-line-chat，其他外觀的畫面不變）
    const lineChat = computed(() => prefs.skin === 'line' && nav.tab === 'chats' && !!chatFriend.value)
    // 名單是蓋在對話上的一層浮層（nav.sheet === 'offline'，同「⋯」選單）：開＝推一筆記錄，系統返回鍵／點外面／Esc／切分頁／人數變了＝退掉那一筆（#1466）
    // 收起（已在收不連退、名單沒了或換了對象就自動收、導覽忙時補收）走 lib/mobile/sheet-closer.mjs（#2799）
    const offline = createSheetCloser({ sheet: 'offline', nav, fourthNav, who: () => chatFriend.value?.id, gone: () => !chatOffline.value })
    const offlineOpen = computed(() => nav.sheet === 'offline')
    const closeOffline = offline.close
    function toggleOffline() { if (offlineOpen.value) closeOffline(); else if (!nav.sheet && !fourthNav.busy()) go(offlineNav()) }
    let afterOffline = null   // 名單裡點了人：等名單那一筆記錄退掉（popstate 回來）再跳，不留多餘的記錄（#1515）
    watch(() => nav.sheet, s => { if (s !== 'offline') { if (afterOffline) { const f = afterOffline; afterOffline = null; f() } } })
    watch([() => !!chatOffline.value, () => chatFriend.value?.id], () => offline.autoClose())
    // 看大圖（#1537）：跟名單同一套浮層（nav.sheet === 'photo'）。開＝推一筆記錄；系統返回鍵退掉那一筆＝關掉看圖、留在同一個對話；
    // 用「關閉」鈕、點背景、Esc 關掉＝把那一筆退掉，不留多的記錄（之後再按返回照原本的行為）。縮放中按返回也是直接關掉
    let photoShown = false
    function onPhotoViewer(open) {
      photoShown = open
      if (open) { if (nav.tab === HOME_TAB && !nav.sheet && !fourthNav.busy()) go(photoNav()) }
      else if (nav.sheet === 'photo') fourthNav.backOnce()
    }
    watch(() => nav.sheet, s => { if (s !== 'photo' && photoShown) chatPaneEl.value?.closeViewer?.() })
    window.addEventListener('keydown', e => { if (e.key === 'Escape') closeOffline() })
    const headTerm = computed(() => { const p = chatPaneEl.value; return p && p.mSwitch ? { ...p.mToggle, on: p.remoteShown === true } : null })
    function toggleHeadTerm() { const p = chatPaneEl.value; if (!p || !p.mSwitch) return; if (p.remoteShown) p.showMsgs(); else p.showTerm() }
    const chatLog = computed(() => (isRoomChat(lastChat.value) ? hub.view(roomIdOf(lastChat.value)) : logs[lastChat.value]) ?? [])
    // 群組裡點成員（#1515）：用成員的夥伴代號換成夥伴 id，在夥伴名單裡就換成那一位，推一筆對話分頁的記錄（返回鍵回到群組，見 popstate）；
    // 名單開著先退掉名單那一筆再跳。找不到回 false（呼叫端說明）
    function openMember(key, partnerId) {
      const id = memberFriendId(key, partnerId, core?.friends)
      if (!id) return false
      const jump = () => {
        if (fourthNav.busy() || nav.tab !== HOME_TAB) return
        const from = lastChat.value
        if (from === id) return
        history.replaceState({ ...(history.state ?? {}), jumpFrom: from, jumpTo: id }, '')
        setMemberJump({ from, to: id })
        lastChat.value = id
        banner.value = null
        history.pushState({ ...tabNav(HOME_TAB), jumpBack: true }, '')
      }
      if (nav.sheet === 'offline') {
        if (offline.isClosing() || fourthNav.busy()) return true   // 名單正在收（或導覽中）：這一下不跳，也不留著等
        afterOffline = jump; closeOffline()
      } else jump()
      return true
    }
    // 「N 人離線」名單的一列（只有帶成員鍵的能點）：不在夥伴名單就收起名單、在對話上方說明
    function pickOffline(it) {
      if (!it?.key) return
      if (openMember(it.key, chatFriend.value?.partners?.[it.key]) === false) { closeOffline(); roomNote.value = MEMBER_NOT_FRIEND }
    }
    // 點群組：成為「最後使用」，切到對話分頁並進那一則
    function openRoom(chatId) { lastChat.value = chatId; banner.value = null; roomNote.value = ''; fourthNav.openChat() }

    // 點夥伴（或橫幅）：那位成為「最後使用」，切到對話分頁並進那一則
    function openChat(id) {
      const f = core.friends.get(id); if (!f) return
      dropPageJump()
      lastChat.value = id
      banner.value = null
      fourthNav.openChat()
    }
    // 設備詳情裡點夥伴（#2983）：開那位的對話，按返回（系統鍵或左上）回到那台的詳情。沿用群組點成員那一套（jumpFrom／jumpTo＋memberJump）：
    // 內頁的記錄要先退完才進得了對話，所以等導覽結束，再把回程的記錄鋪回去（#3132，見 mobile-nav.mjs 的 layJump）
    let buddyTap = 0   // 內頁退完之前連按，每一下都等在同一次導覽上：只讓最後一下推跳轉記錄（#2836）
    async function openDeviceBuddy(id) {
      const f = fourthSt.fourth
      if (nav.tab !== PAGE_TAB || f?.page?.kind !== 'acct' || !f.page.node) return
      const to = { tab: f.from, page: f.page }
      const tap = ++buddyTap
      setMemberJump(null)   // 先前的跳轉（例如群組點了同一位）到此作廢，退記錄時它多推的那一筆跟著退掉，返回才不會兩套打架
      openChat(id)
      await fourthNav.whenSettled()
      if (tap !== buddyTap || nav.tab !== HOME_TAB || lastChat.value !== id) return
      setMemberJump({ from: id, to: id, page: to })
      fourthNav.layJump(to, { jumpFrom: id, jumpTo: id })
    }
    // 對話左上「返回」：從設備詳情點進來的回那台（跟系統返回鍵同一步），其他回「夥伴」分頁
    const chatBack = () => { if (history.state?.jumpBack === true && pageJumpActive()) fourthNav.backOnce(); else goTab('list') }
    // 對話往上捲到頂：載入更舊的信；群組訊息編號點了、那一則還沒載入（opts.toSeq，#1530）：往前補載到那一則
    const loadOlder = (id, opts) => (isRoomChat(id) && Number.isInteger(opts?.toSeq) ? hub.loadBack(roomIdOf(id), opts.toSeq) : core.loadOlder(id))
    // 對話分頁正在顯示某位：標已讀、補往來。切到對話分頁、換了最後使用的那位、名單載入完都會跑
    function showLastChat() {
      const id = lastChat.value
      if (isRoomChat(id)) { if (nav.tab === 'chats') void showRoom(); return }
      if (nav.tab !== 'chats' || !id || !core?.friends.get(id)) return
      core.markRead(id)
      pushLog(id)
      void core.syncHistory(id)   // 向後台補這位夥伴 90 天的往來（以後台為準；失敗就用本機快取）
    }
    watch([() => nav.tab, () => nav.chat, () => nav.sheet, lastChat, () => friends.value.length, () => rooms.value.length], showLastChat, { immediate: true })
    // 通知分頁的「通知」對話（PR-H）：唯讀，沒有輸入列與通話鈕（chat-pane 看 friend.isNotice 自己隱藏）。正在看它（含收到新通知的當下）就標已讀
    const noticeChat = computed(() => friends.value.find(isNoticeFriend) ?? null)
    const noticeLog = computed(() => logs[NOTICE_ID] ?? [])
    const noticeShown = computed(() => nav.tab === 'notice' && !nav.sheet && !!noticeChat.value)
    function showNotice() { if (!noticeShown.value) return; core.markRead(NOTICE_ID); pushLog(NOTICE_ID) }
    watch([noticeShown, () => noticeChat.value?.unread, () => noticeLog.value.length], showNotice, { immediate: true })
    const back = () => fourthNav.backOnce()
    // 內頁：目前的內頁與標題（標題在內頁自己的頂端）
    const fourthPage = computed(() => fourthSt.fourth?.page ?? null)
    const fourthTitle = computed(() => (fourthPage.value?.kind === 'acct' ? acctTitle.value : pageTitle(fourthPage.value)))
    const tabIconOf = t => (t === PAGE_TAB ? pageIcon(fourthPage.value, acctCur.value ? 'devices' : acctSw.tab) : tabIcon(t))   // 第四格有內頁時用內頁自己的圖示（設定的某一項＝設定清單那一列的圖）
    const tabLabel = t => tabLabelOf(t, pageTabName(fourthPage.value) || fourthTitle.value)   // 第四格有內頁時寫內頁的標題（進階設定的某一家除外）
    const openBanner = () => { const b = banner.value; banner.value = null; if (b) openChat(b.id) }
    // 橫幅上的「換班接手」：開啟那位的對話，直接帶到「換班接手」的確認框（不能換手時停在「⋯」選單，由選單說明原因）
    async function bannerHandover() {
      const b = banner.value; banner.value = null
      if (!b) return
      openChat(b.id)
      await fourthNav.whenSettled()   // 從別的分頁來要先退回對話分頁再進那一則（等 popstate）；「⋯」選單的記錄要推在那一則上面，不能搶先
      await Vue.nextTick()
      await loadLaunchers()
      openOps()
      if (opsItems.value.find(i => i.key === 'handover')?.ok) pickOp('handover')
    }

    const callApi = bridge?.call?.available() ? {
      phaseText: MOBILE_PHASE_TEXT,
      newCall: ({ hints } = {}) => setLiveCall(createMobileCall({
        hints, native: bridge.call, reactive, log: m => console.info('[ASN]', m),
        send: async (text, opts) => { const r = await core.send(lastChat.value, text, opts); if (!r.ok) throw new Error(r.error || '寄信失敗') },   // 寄給目前這位；換人時通話會先掛斷
      })),
    } : null
    // 語音輸入（純輸入法，不限對象）：同一套外殼；這支手機沒有語音辨識服務就不給（畫面不出現按鈕）
    const voiceHeld = ref(false)
    let voiceOnBack = null
    const voiceSheet = bindSheetBack({ record: 'voice', nav, push: sheet => go({ tab: nav.tab, chat: nav.chat, sheet }), gate: fourthNav, isOpen: () => voiceHeld.value, onBack: () => voiceOnBack?.() })
    const holdBack = onBack => {
      if (!voiceSheet.open()) return null
      voiceOnBack = onBack
      voiceHeld.value = true
      return () => { voiceOnBack = null; voiceHeld.value = false }
    }
    const dictApi = canDictate(bridge?.call) ? {
      newDictation: ({ hints, onText } = {}) => createMobileDictation({ hints, onText, native: bridge.call, reactive, log: m => console.info('[ASN]', m) }),
      holdBack,
      keepAwake: on => bridge?.keepAwake(on),
    } : null
    const onCallState = on => { callOn.value = on; if (on) speaker?.stop(); bridge?.keepAwake(on) }   // 開始通話就停掉念出（兩邊不要同時出聲）
    const sendTo = async (id, text, opts) => { if (isRoomChat(id)) return postRoom(id, text, opts); const r = await core.send(id, text, opts); if (!r.ok) console.info('[ASN] send failed', r.error) }
    const nudgeTo = id => { if (!isRoomChat(id)) core.nudge(id) }   // 群組沒有震動與傳檔（工具列的鈕在群組畫面已藏起來）
    const addBarRecord = e => { if (!isRoomChat(e?.friendId)) core.addBarRecord(e?.friendId, e?.text, e?.rid, e?.look) }   // 對話底部那一條要留的記錄：e＝{ friendId, text, tone, key }，寫進那位夥伴對話尾端
    // 送一張附件；done（選填）收 { ok, error }：一次選多張時等這張的結果再送下一張（#1497）。流程跟電腦版共用（lib/photo/attach-send.mjs）；core 開機後才有，所以傳取得它的函式；群組送完在對話分頁時重讀那個群組
    const sendAttachTo = createSendAttachTo({ hub, getCore: () => core, afterRoomPost: () => { if (nav.tab === 'chats') void showRoom() } })
    const bindLate = v => {
      ({
        rel = rel, cloudSt = cloudSt, loadLaunchers = loadLaunchers,
        openLaunch = openLaunch, lchDraft = lchDraft, acctSw = acctSw,
        acctTitle = acctTitle, acctCur = acctCur, opsFriend = opsFriend, opsItems = opsItems,
        openRowMenu = openRowMenu, openOps = openOps, pickOp = pickOp
      } = v)
    }
    return {
      groups, rooms, roomsLoaded, roomsErr, roomNote, unreadRows, unreadShown, isChatPinned, togglePinChat,
      topGroups, rowPress, rowPressOf, plusOpen, pickPlus, roomRows, roomsNote, roomRowOf, roomEmptyText,
      refreshRooms, chatCards, decideCard, groupFlow, groupItems, pickGroup, unreadTotal, playNewVersion,
      tabHasDot, emptyText, avOf, avById, meAv, chatFriend, chatEmptyText, chatPlate, chatPaneEl,
      chatOffline, lineChat, offlineOpen, closeOffline, toggleOffline, onPhotoViewer, headTerm,
      toggleHeadTerm, chatLog, openMember, pickOffline, openRoom, openChat, openDeviceBuddy, chatBack, loadOlder, noticeChat, noticeLog,
      back, fourthPage, fourthTitle, tabIconOf, tabLabel, openBanner, bannerHandover, callApi,
      dictApi, onCallState, sendTo, nudgeTo, addBarRecord, sendAttachTo, bindLate,
      inviteHeld: computed(() => inviteHold.st.held)
    }
}
