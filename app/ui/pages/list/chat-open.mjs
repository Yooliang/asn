// list.js 的「通話、通知、開對話與面板、傳送、切換模式」（#2479 清債，只搬不改）：原本在 list.js 第 1215～1464 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { PANEL_KINDS, isPanelTab, panelItem, panelTabId, panelTitle, splitTabs } from '../../lib/settings/panels.mjs'
import { normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { plain } from '../../lib/chat/text.mjs'
import { createGroupFlow } from '../../lib/rooms/group-flow.mjs'
import { createSendAttachTo } from '../../lib/photo/attach-send.mjs'
import { copyText, memberFriendId } from '../../lib/rooms/groups.mjs'
import { isRoomChat, roomIdOf } from '../../lib/mobile/mobile-rooms.mjs'
import { androidBridge } from '../../lib/mobile/mobile.mjs'
import { bindShellEvents } from '../../lib/mobile/shell-events.mjs'
import { speakerFor } from '../../lib/mobile/mobile-speak.mjs'
import { avatarFor } from '../../lib/avatar/avatar.mjs'
import { normalizeSize, sideAutoFolded, switchMode, toggleCollapsed } from '../../lib/roster/merge.mjs'
import { narrowShell } from '../../lib/roster/narrow-shell.mjs'
import { friendId } from '../../lib/partner-id.mjs'
import { createViewedOpener, viewedBarShown } from '../../lib/term/term-viewed.mjs'
import { trailingThrottle } from '../../lib/chat/session.mjs'
import { closeChatTab, openChatTab, orderTabs } from '../../lib/roster/ctabs.mjs'
import { totalUnread, notifyPlan } from '../../lib/settings/prefs.mjs'
import { patchWithFallback } from '../../lib/settings/settings-save.mjs'
import { emit, invoke, linkApi, trayApi, voiceApi } from '../../lib/core/tauri.mjs'
import { caps, isPhone, shellPorts as shellApi, windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { taskManagerApi } from './ops-transport.mjs'
import { createTaskManager, initialState as initialTaskState } from '../../lib/tasks/task-manager.mjs'
import { createPhoneDictApi } from '../../lib/mobile/phone-dictation.mjs'
import { createPhoneCallApi } from '../../lib/mobile/phone-call.mjs'
import {
  NOTICE_CAT_ALL, NOTICE_ID, NOTICE_TAB, filterNoticeRows, isNoticeFriend, noticeRows, noticeUnreadCount,
  withoutNoticeTabs
} from '../../lib/notice/notice.mjs'
import { chatStateIn } from '../../lib/notice/ask-box.mjs'
import { createMic } from '../../lib/voice/mic.mjs'
import { browserAudio } from '../../lib/voice/tts-player.mjs'
import { createVoiceUi } from '../../lib/voice/voice-ui.mjs'
import { watchInvite, watchNowPlaying, watchBeingViewed } from '../../lib/notice/notice-events.mjs'
import { createCallBeats } from '../../lib/call/call-beats.mjs'
import { startCallPoll } from '../../lib/call/call-poll.mjs'
import { isCallActive } from '../../lib/call/call-session.mjs'
import { deviceFieldsToSave } from '../../lib/device/device-order.mjs'
import { dimsToSave } from '../../lib/roster/dims.mjs'
import { normalizeCfg, shouldAutoSpeak } from '../../lib/voice/voice-prefs.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'
import {
  SOUNDS, autoAddClaude, autoCheck, chatPins, closeTo, devPrefs, frame, info, me, meStore, notifyPrefs,
  nowPlaying, savedMe, showNowPlaying, skin
} from './startup-prefs.mjs'
import {
  avatars, beingViewed, core, currentSession, dims, enterChatPane, friends, groupApi, hub, loadOlder, logs, openedRooms, pane, pendingRows,
  pushLog, refreshRooms, roomBells, roomFriends, sess, sizes, sync, ui, win, narrowBack, narrowColumn, narrowFourth, narrowFourthSt, narrowSetSt, modeHere, narrowHangUpOnBack
} from './core-roster.mjs'
import { createNarrowGoto } from '../../lib/roster/narrow-goto.mjs'
import { winSize } from '../../lib/core/win-size.mjs'
import { launchPending, refreshLaunchersOnBell, replacePace, stopBeingViewed } from './launch-state.mjs'
import { pendingHandover } from '../../lib/launch/open-wait.mjs'
import {
  buddyOpsCtx, closeRoomMenu, onBuddyMenuPick, refreshOpsCtx, roomMenu
} from './buddy-menu.mjs'

// ---- 從別處搬來的宣告（函式宣告會提升、位置不影響行為；放這裡是為了讓檔案之間的依賴只往前指）----
let switching = false
export function roomMenuPick(key) { const m = roomMenu.value; closeRoomMenu(); if (m) void openGroupMenu(m.chatId, key) }
export function buddyMenuOpenChat() { onBuddyMenuPick(c => { void openChat(c.id) }) }
// 工作管理員（設定 → 設備 → 這台電腦）：清單只在頁面開著時每 5 秒更新；「停止」走既有的關閉流程（lib/tasks/task-manager.mjs）
export const taskMgr = createTaskManager({ api: taskManagerApi, getFriends: () => friends.value, getSelfNode: () => info.node, getOpsCtx: () => buddyOpsCtx.value, refreshOps: refreshOpsCtx, openChat: id => void openChat(id), sendMail: (id, text) => core.send(id, text), state: reactive(initialTaskState()) })

// 語音：整合模式的對話分頁用這一份；設定存在 Rust 端的 voice.json（對話視窗也讀同一份）
export const voice = createVoiceUi({ invoke, hub: core.hub, createMic, createAudio: browserAudio, reactive })
bindShellEvents(window, core.hub)
export const phoneShell = androidBridge(window)
export const readAloud = speakerFor({ isPhone, phoneRead: phoneShell?.read, desktop: voice, voice: () => savedMe.mobilePrefs?.voice?.tts_voice ?? '', reactive, log: m => console.info('[ASN]', m) })
export const phoneDict = isPhone ? createPhoneDictApi({ shell: phoneShell, reactive, log: m => console.info('[ASN]', m) }) : null
export const phoneCall = isPhone ? createPhoneCallApi({ shell: phoneShell, send: (id, text, opts) => core.send(id, text, opts), reactive, log: m => console.info('[ASN]', m), holdBack: narrowHangUpOnBack.hold }) : null
export const callTick = ref(0)                 // 通話狀態變動時加一，讓「關閉閒置」的可用判斷重算
export const mergedCalls = reactive({})        // 整合模式：哪些分頁的 chat-pane 正在通話（chat-pane 的 call-state 事件）
export const setPaneCall = (id, on) => { if (on) mergedCalls[id] = true; else delete mergedCalls[id]; callTick.value++ }
export const callBeats = createCallBeats({ isLocalCall: () => isCallActive() || (isPhone && Object.keys(mergedCalls).length > 0) })   // 通話中（本視窗或對話視窗）不自動念，通話自己會念回信
core.hub.on('asn:call', p => { callBeats.onBeat(p); callTick.value++ })   // 分開模式：對話視窗的通話廣播（不能寫 hub.on：上面的 hub 是群組的）
startCallPoll({ anyCall: () => callBeats.anyCall(), pull: why => core.pull(why) })   // 通話中每 2 秒多收一次信，結束就停
export const voiceCfg = reactive(normalizeCfg(caps.localSpeech ? await voiceApi.cfgGet().catch(() => null) : null))
core.on('notify', n => {
  const plan = notifyPlan(n, notifyPrefs.value, me.status, { desktop: caps.desktopToast })
  if (plan.sound) SOUNDS[plan.sound]?.()
  if (shouldAutoSpeak(n, voiceCfg, me.status) && !callBeats.anyCall()) readAloud?.speakAuto(`auto:${n.friend.id}:${Date.now()}`, n.line)   // 預設關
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
    enterChatPane()   // 窄視窗只顯示一個窗格時：點了就切到右邊（即使那個分頁本來就開著、active 沒變），並推一筆瀏覽記錄讓系統返回退回名單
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
export async function openGroupMenu(chatId, what) {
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
export async function decideCard(chatId, cardId, approve) {
  await hub.decide(roomIdOf(chatId), cardId, approve)
  pushLog(chatId)
}
export const groupFlow = createGroupFlow({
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
export const noticeView = reactive({ cat: NOTICE_CAT_ALL, sel: '', opened: [] })   // opened：這次開著期間點開過、但通知對話還沒整個標已讀的那幾則
let setRailTab = () => {}   // 名單頁籤的 ref 在下面才建立，建立後換成真的
export function setSetRailTab(f) { setRailTab = f }
const noticeFriendNow = computed(() => friends.value.find(isNoticeFriend) ?? null)
export const noticeAll = computed(() => noticeRows(logs[NOTICE_ID] ?? [], { unread: noticeFriendNow.value?.unread ?? 0, opened: noticeView.opened, chatState: chatStateIn(friends.value) }))
export const noticeShown = computed(() => filterNoticeRows(noticeAll.value, noticeView.cat))
export const noticeUnreadN = computed(() => noticeUnreadCount(noticeAll.value))
export const noticeSelRow = computed(() => noticeAll.value.find(r => r.key === noticeView.sel) ?? null)
export function markAllNotices() {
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
// 前往對話（#3083）：開那位夥伴的對話
let deviceShownNow = () => false
export function setDeviceShown(f) { deviceShownNow = f }
export const narrowGoto = createNarrowGoto({
  hasDevice: node => deviceShownNow(node),
  column: narrowColumn, back: () => narrowBack.back(), settled: () => narrowBack.whenSettled(), fourth: narrowFourth, st: narrowFourthSt, setSt: narrowSetSt,
  openWide: (kind, key) => openPanel(kind, key), showNoticeTab: () => setRailTab('notice'), shown: async () => { await shellApi.showMain(); sync() },
})
export const goNotice = go => { if (go?.page === 'devices') return narrowGoto.panel('setting', 'devices'); if (go?.page === 'acct') return narrowGoto.panel('setting', 'devices', go.node); if (go?.page === 'chat') return openChat(go.friendId) }
export async function openNoticeRow(key) {
  noticeView.sel = key
  if (ui.mode === 'merged') {
    if (key) markNoticeOne(key)
    Object.assign(ui, openChatTab(ui, NOTICE_TAB, ui.pinnedChat))
    enterChatPane()   // 窄視窗只顯示一個窗格時：點了就切到右邊（返回鈕寫「通知」）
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
  if (narrowColumn() !== '') return narrowGoto.noticeList()
  setRailTab('notice')
  return openNoticeRow(ui.mode === 'merged' ? (noticeAll.value[0]?.key ?? '') : '')
}

// 群組裡點成員（#1515）：用成員的夥伴代號換成一對一夥伴 id，在夥伴名單裡就照從名單點進去一樣開（整合模式開分頁、分離模式開視窗）；找不到回 false（畫面自己說明）
export function openMember(key, partnerId) {
  const id = memberFriendId(key, partnerId, core.friends)
  if (!id) return false
  void openChat(id)
  return true
}
export async function openChat(id) {
  if (isRoomChat(id)) return openRoomChat(id)
  if (id === NOTICE_ID || id === NOTICE_TAB) return openNoticeFromChat()
  if (String(id).startsWith('pending:')) return openPendingChat(id)
  const f = core.friends.get(id); if (!f) return
  core.markRead(id)
  void core.syncHistory(id)   // 打開對話：向後台補這位夥伴的往來（以後台為準；失敗就用本機快取）
  if (ui.mode === 'merged') {   // 整合模式：在右邊開分頁（或切過去），不開新視窗
    Object.assign(ui, openChatTab(ui, id, ui.pinnedChat))
    enterChatPane()   // 窄視窗只顯示一個窗格時：點了就切到右邊（即使那個分頁本來就開著、active 沒變），並推一筆瀏覽記錄讓系統返回退回名單
    pushLog(id)
    await shellApi.showMain()
    sync()
    return
  }
  await windowApi.openChat(id, `${plain(f.nick)} - 對話`)
  sync(); pushLog(id)
}

// 開窗中的暫時列（#3113）：點進去只看「開啟中」與終端入口，不讀信、不補往來
async function openPendingChat(id) {
  const p = pendingRows.value.find(x => x.id === id); if (!p) return
  if (ui.mode === 'merged') {
    Object.assign(ui, openChatTab(ui, id, ui.pinnedChat))
    enterChatPane()
    await shellApi.showMain()
  } else await windowApi.openChat(id, `${plain(p.nick)} - 對話`)
  sync()
}
// 在原地換成那位夥伴的分頁：不叫出主視窗，人可能正在別的程式打字
// 人沒在看這扇窗就不標已讀（回到視窗時才標）
const readIfWatching = id => { if (id && document.hasFocus()) core.markRead(id) }
function swapPendingTab(from, to) {
  Object.assign(ui, { tabs: ui.tabs.map(x => (x === from ? to : x)), active: to })
  readIfWatching(to)
  void core.syncHistory(to)
  pushLog(to)
}
// 暫時列消失（連上了或開不起來）：開著的分頁換成那位夥伴，開不起來就收掉
watch(launchPending, (list, before) => {
  pendingRows.value = list
  for (const { from, to } of pendingHandover(before, list, friends.value)) {
    if (!ui.tabs.includes(from)) continue
    const was = ui.active === from
    if (to && was && !ui.tabs.includes(to)) swapPendingTab(from, to)
    else {
      Object.assign(ui, closeChatTab(ui, from))
      if (to && was) ui.active = to
      readIfWatching(ui.active)
    }
  }
  sync()
})

// 指引、設定的聊天窗（跟 openChat 同一套）：整合模式＝右邊開（或換內容並切到）那個分頁；分離模式＝開（或叫出）那扇視窗並換內容
export async function openPanel(kind, key) {
  if (!panelItem(kind, key)) return
  if (kind === 'setting') key = normalizeCatKey(key)   // 舊的 accounts 併進 devices
  ui.panel[kind] = key
  if (kind === 'setting' && key === 'devices') void replacePace.wake()   // 打開設備頁（新設備卡片在這裡）立刻補查（#2161）
  if (ui.mode === 'merged') {
    Object.assign(ui, openChatTab(ui, panelTabId(kind), ui.pinnedChat))
    enterChatPane()   // 窄視窗只顯示一個窗格時：點了就切到右邊（即使那個分頁本來就開著、active 沒變），並推一筆瀏覽記錄讓系統返回退回名單
    await shellApi.showMain()
    sync()
    return
  }
  const { w, h } = sizes[kind]
  await windowApi.openPanel(kind, panelTitle(kind, key), w, h)
  emit('asn:panel', { kind, key })
}
export async function closePanel(kind) {
  if (ui.mode === 'merged') { Object.assign(ui, closeChatTab(ui, panelTabId(kind))); sync() }
  else await windowApi.closePanels(kind)
}

// 對話視窗的指令
core.hub.on('asn:cmd', async c => {
  if (c.op === 'hello') { sync(); emit('asn:avatars', avatars.value); pushLog(c.id); core.markRead(c.id) }
  else if (c.op === 'read') core.markRead(c.id)
  // 大頭貼欄被視窗太窄自動收起而鎖定時不改（#1293；setup 裡的 sideLocked 在這裡拿不到，用同一個判斷式現算）
  else if (c.op === 'dp') { if (sideAutoFolded({ mode: ui.mode, width: win.width, collapsed: ui.collapsed })) return; ui.collapsed = toggleCollapsed(ui.collapsed) }
  else if (c.op === 'send') {
    if (isRoomChat(c.id)) { await hub.post(roomIdOf(c.id), c.text, { replySeq: c.replySeq }); pushLog(c.id) }
    else { const r = await core.send(c.id, c.text, { voice: c.voice === true }); if (!r.ok) console.info('[ASN] send failed', r.error) }
  }
  else if (c.op === 'group-menu') await openGroupMenu(c.id, c.what)
  else if (c.op === 'group-decide') await decideCard(c.id, c.cardId, c.approve === true)
  else if (c.op === 'nudge') { if (!isRoomChat(c.id)) await core.nudge(c.id) }
  else if (c.op === 'bar-record') { if (!isRoomChat(c.id)) core.addBarRecord(c.id, c.text, c.rid, c.look) }   // 對話視窗底部那一條要留的記錄：寫進這位夥伴對話尾端
  else if (c.op === 'forget') core.forgetFriend({ id: c.id })   // 對話視窗封存時後台查不到那位（#2852）
  else if (c.op === 'attach') await sendAttachTo(c.id, c.photo, c.caption, r => { if (c.token) emit('asn:attach-done', { id: c.id, token: c.token, ...r }) })
  else if (c.op === 'viewed-stop') { if (typeof c.id === 'string' && c.id) await stopBeingViewed(c.id) }   // 獨立對話視窗：本人在這台切到那位夥伴的「終端」，請名單視窗結束別台的連線（跟整合模式的分頁同一條路）
  else if (c.op === 'open-chat') { if (typeof c.id === 'string' && core.friends.has(c.id)) await openChat(c.id) }   // 分離模式的對話視窗點了群組成員（#1515）；id 已在對話視窗換好，這裡再確認在名單裡
  else if (c.op === 'older') { const r = await loadOlder(c.id, Number.isInteger(c.toSeq) ? { toSeq: c.toSeq } : undefined); emit('asn:older', { id: c.id, ...r }) }
})
await core.hub.ready()   // 這個接收處註冊完才往下走（第一扇對話視窗的 hello 不能比它早到）
const sendTo = async (id, text, opts) => { const r = await core.send(id, text, opts); if (!r.ok) console.info('[ASN] send failed', r.error) }
// 對話窗的送出：群組走群組發言（本人簽章），其餘照舊寄信給夥伴
export const sendMsg = async (id, text, opts) => {
  if (isRoomChat(id)) { await hub.post(roomIdOf(id), text, { replySeq: opts?.replySeq }); pushLog(id); return }
  await sendTo(id, text, opts)
}
export const nudgeTo = id => (isRoomChat(id) ? undefined : core.nudge(id))
// 對話底部那一條要留的記錄（整合模式的對話分頁）：e＝{ friendId, text, tone, key }；群組沒有這種記錄
export const addBarRecord = e => (isRoomChat(e?.friendId) ? false : core.addBarRecord(e?.friendId, e?.text, e?.rid, e?.look))
// 送一張附件；done（選填）收 { ok, error }：對話框一次選多張時，等這張的結果再送下一張（#1497）。流程跟手機共用（lib/photo/attach-send.mjs），群組送完這邊重畫那個房間
export const sendAttachTo = createSendAttachTo({ hub, getCore: () => core, afterRoomPost: pushLog })
export const activateTab = id => { ui.active = id; if (id === panelTabId('setting') && ui.panel.setting === 'devices') void replacePace.wake(); core.markRead(id); sync(); if (isRoomChat(id) && openedRooms.has(id)) { void hub.read(roomIdOf(id)).then(() => { pushLog(id); sync() }); void hub.loadCards(roomIdOf(id), 'activateTab') } }   // 指引、設定的分頁 id 不是好友，markRead 會直接略過；切到群組分頁＝現在看著它，有未讀就標已讀
export const closeOneChatTab = id => { Object.assign(ui, closeChatTab(ui, id)); if (ui.active) core.markRead(ui.active); sync() }
export const applyChatTabClose = patch => { Object.assign(ui, patch); if (ui.active) core.markRead(ui.active); sync() }

// 切換視窗模式：已開的對話接得上（分開→整合：對話視窗關掉變分頁；整合→分開：分頁開成視窗）
export async function setMode(to) {
  to = modeHere(to)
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

// 這台沒有任何對話窗格看得到底部訊息列（名單首頁、通知頁、設定頁、主視窗最小化、窄視窗停在名單，或分開模式沒開著對話視窗）：連線來的當下把被連的那位夥伴的對話打開，紅字才看得到。
// 照從名單點進去一樣開（整合模式開分頁、分開模式開那位的視窗）；找不到那位夥伴（沒帶代號、不在名單）就不開，紅字照常在已開的窗格上。
// 流程與守則（已經看得到就不開、同一位正在開不重複開、等視窗回答時連線結束就不開）寫在 createViewedOpener，有測試真的執行它
const openViewedChat = createViewedOpener({
  current: () => beingViewed.value,
  friendIdOf: pid => { const fid = friendId(info.node, pid); return fid && core.friends.has(fid) ? fid : '' },
  shown: barPaneShown,
  open: openChat,
  log: (what, why) => console.info(what, why),
})
// 別台電腦連到這台的終端（#597、#2038 PR-4）：只有名單視窗訂閱，存起來、跟著名單快照送給獨立對話視窗；底部的紅字由各對話窗格自己寫（lib/term/term-viewed.mjs）
watchBeingViewed(core.hub, list => {
  const prev = beingViewed.value
  beingViewed.value = list
  sync()
  void openViewedChat(prev, list)
})
async function barPaneShown() {
  if (ui.mode === 'merged') {
    const activeIsChat = Boolean(ui.active) && (core.friends.has(ui.active) || isRoomChat(ui.active))
    const listOnly = narrowShell({ mode: ui.mode, width: win.width, active: ui.active, hasTabs: ui.tabs.length > 0, showList: pane.showList }).column === 'list'
    return viewedBarShown({ merged: true, mainVisible: await windowApi.mainVisible(), activeIsChat, listOnly })
  }
  const [chats] = await windowApi.openWindows()
  const seen = await Promise.all(chats.map(cid => windowApi.chatVisible(cid)))
  return viewedBarShown({ merged: false, chatsVisible: seen.filter(Boolean).length })
}
export const bellTaps = []
core.on('relay-bell', p => { void core.pull('bell'); core.refreshRosterSoon(); roomBells.ring(p); refreshLaunchersOnBell(); for (const tap of bellTaps) tap() })   // #2038 PR-5；Rust 端的 Realtime 門鈴：收信，也立刻重拉名單（別台設備的忙碌／閒置變了也是敲這個鈴）
core.on('window-spool', () => void core.pull('spool'))
window.addEventListener('focus', () => core.refreshRosterSoon())   // 回到前景立刻更新名單
core.on('asn:open', c => void openChat(c.cid))   // 提示被點了
await core.ready()   // 以前是逐個 await 底層監聽：事件註冊完才往下走

watch([me, chatPins, showNowPlaying, notifyPrefs, skin, frame, closeTo, autoAddClaude, autoCheck, dims, devPrefs, () => ui.mode, () => ui.dpMode, () => ui.bubble, () => ui.toolbar, () => ui.collapsed, () => ui.pinnedChat, sizes, () => ui.tabs, () => ui.active, () => ui.panel, () => sess.wins, () => sess.panelWins, () => sess.ready], () => { sync(); saveMe() }, { deep: true })
// #2162⓪：先展開讀進來的舊內容，這版不認得的欄位（手機版 mobilePrefs／lastChat／navTab、新版新增的欄位）原樣保留；下面列的欄位每次都明確帶值，會蓋過舊值
export const saveMe = trailingThrottle(() => { const { nick, ...rest } = me; const f = { ...deviceFieldsToSave(devPrefs), chatPins: chatPins.value, me: rest, showNowPlaying: showNowPlaying.value, notify: notifyPrefs.value, skin: skin.value, frame: frame.value, closeTo: closeTo.value, autoAddClaude: autoAddClaude.value, autoUpdate: autoCheck.value, ...dimsToSave(dims), winMode: ui.mode, dpMode: ui.dpMode, bubble: ui.bubble, toolbar: ui.toolbar, dpCollapsed: ui.collapsed, pinnedChat: ui.pinnedChat, splitSize: sizes.split, mergedSize: sizes.merged, guideSize: sizes.guide, settingSize: sizes.setting, session: sess.ready ? currentSession() : sess.saved }; void patchWithFallback(meStore, f, () => ({ ...savedMe, ...f })) }, 600)
addEventListener('pagehide', () => saveMe.flush())
// 系統匣圖示的提示文字帶未讀總數
watch(() => totalUnread(friends.value), n => { if (caps.tray) void trayApi.setUnread(n).catch(() => { /* 常呼叫：失敗時出口 invoke 已記一行並去重，這裡不再多記，免得洗記錄 */ }) }, { immediate: true })
// 在線狀態：狀態下拉與個人訊息交給 Rust 端回報（每 60 秒一次，改了立刻送；後台沒部署就靜默不送）
watch(() => [me.status, me.psm], () => { void trayApi.setPresence(me.status, me.psm ?? '').catch(() => { /* 常呼叫：失敗時出口 invoke 已記一行並去重，這裡不再多記，免得洗記錄 */ }) }, { immediate: true })
// 正在聽的歌：開關交給 Rust 端（關著不讀不送）；歌變了 Rust 端推 asn:now-playing，自己的名單頭顯示
watchNowPlaying(core.hub, { isOn: () => showNowPlaying.value, setText: t => { nowPlaying.value = t } })   // #2038 PR-4：hub 已經把 payload 拆好交過來
watch(showNowPlaying, on => {
  if (!on) nowPlaying.value = ''
  if (!isPhone) void trayApi.setNowPlaying(on).then(t => { nowPlaying.value = on ? String(t ?? '') : '' }).catch(() => { /* 常呼叫：失敗時出口 invoke 已記一行並去重，這裡不再多記，免得洗記錄 */ })
}, { immediate: true })
