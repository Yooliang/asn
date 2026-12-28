// list.js 的「通話、通知、開對話與面板、傳送、切換模式」（#2479 清債，只搬不改）：原本在 list.js 第 1215～1464 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { PANEL_KINDS, isPanelTab, panelItem, panelTabId, panelTitle, splitTabs } from '../../lib/settings/panels.mjs'
import { normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { plain } from '../../lib/chat/text.mjs'
import { nickWithDevice } from '../../lib/roster/twin-device.mjs'
import { createGroupFlow } from '../../lib/rooms/group-flow.mjs'
import { bellJobs } from '../../lib/rooms/bell-rooms.mjs'
import { createInviteHold } from '../../lib/rooms/invite-hold.mjs'
import { createSendAttachTo } from '../../lib/photo/attach-send.mjs'
import { LEFT_CLOSED_TEXT, createLeftWatch } from '../../lib/photo/attach-left.mjs'
import { copyText, memberFriendId } from '../../lib/rooms/groups.mjs'
import { isRoomChat, roomIdOf, totalUnreadWithRooms } from '../../lib/mobile/mobile-rooms.mjs'
import { androidBridge } from '../../shells/android-bridge.mjs'
import { bindShellEvents } from '../../lib/mobile/shell-events.mjs'
import { speakerFor } from '../../lib/mobile/mobile-speak.mjs'
import { phonePrefsSaver } from './phone-vibrate.mjs'
import { createPhoneVoice, hushWhenAway } from './phone-voice.mjs'
import { avatarFor } from '../../lib/avatar/avatar.mjs'
import { normalizeSize, sideAutoFolded, switchMode, toggleCollapsed } from '../../lib/roster/merge.mjs'
import { narrowShell } from '../../lib/roster/narrow-shell.mjs'
import { friendId } from '../../lib/partner-id.mjs'
import { opShare } from '../../lib/partner/op-share.mjs'
import { rosterLook } from '../../lib/partner/roster-look.mjs'
import { createViewedOpener, viewedBarShown } from '../../lib/term/term-viewed.mjs'
import { trailingThrottle } from '../../lib/chat/session.mjs'
import { closeChatTab, openChatTab, orderTabs } from '../../lib/roster/ctabs.mjs'
import { totalUnread, unreadTitle } from '../../lib/settings/prefs.mjs'
import { notifyPlan } from '../../lib/notice/notify-plan.mjs'
import { pageAway } from '../../lib/notice/browser-notify.mjs'
import { lookedAtElsewhere, tellLooking } from '../../lib/web/web-looking.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import { patchWithFallback } from '../../lib/settings/settings-save.mjs'
import { emit, invoke, linkApi, trayApi, voiceApi } from '../../lib/core/tauri.mjs'
import { caps, isWeb, shellPorts as shellApi, windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { mountWebLogin, mountWebLoginIfSignedOut } from './web-login-mount.mjs'
import { onEachGesture } from '../../shells/web-gesture.mjs'
import { taskManagerApi } from './ops-transport.mjs'
import { createTaskManager, initialState as initialTaskState } from '../../lib/tasks/task-manager.mjs'
import { createPhoneDictApi } from '../../lib/mobile/phone-dictation.mjs'
import { createPhoneCallApi } from '../../lib/mobile/phone-call.mjs'
import {
  NOTICE_CAT_ALL, NOTICE_ID, NOTICE_TAB, filterNoticeRows, isNoticeFriend, noticeRows, noticeUnreadCount,
  withoutNoticeTabs
} from '../../lib/notice/notice.mjs'
import { chatStateIn } from '../../lib/notice/ask-box.mjs'
import { contextRows, mergeNoticeRows, noticeRowAction } from '../../lib/notice/notice-context.mjs'
import { notifyToast } from '../../lib/notice/toast-notify.mjs'
import { createMic } from '../../lib/voice/mic.mjs'
import { browserAudio, primeAudio } from '../../lib/voice/tts-player.mjs'
import { createVoiceUi } from '../../lib/voice/voice-ui.mjs'
import { watchInvite, watchNowPlaying, watchBeingViewed } from '../../lib/notice/notice-events.mjs'
import { createCallBeats } from '../../lib/call/call-beats.mjs'
import { startCallPoll } from '../../lib/call/call-poll.mjs'
import { isCallActive } from '../../lib/call/call-session.mjs'
import { deviceFieldsToSave } from '../../lib/device/device-order.mjs'
import { dimsToSave } from '../../lib/roster/dims.mjs'
import { keepsVoiceCfg, normalizeCfg, shouldAutoSpeak } from '../../lib/voice/voice-prefs.mjs'
import { createNotifySync, onOtherTabPrefs } from '../../lib/web/web-prefs.mjs'
import { browserPage } from '../../shells/web-page.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'
import {
  SOUNDS, wakeSounds, autoAddClaude, autoCheck, browserNotify, chatPins, chatPinsOwner, closeTo, devPrefs, frame, info, listPace, me, meStore, notifyPrefs, projectOrder, projects, projectsOwner,
  nowPlaying, saveHealth, savedMe, showNowPlaying, skin, tabTitleBase, uiScale
} from './startup-prefs.mjs'
import {
  askQuiet, avatars, beingViewed, core, currentSession, dims, enterChatPane, friends, groupApi, hub, loadOlder, logs, mineViewApi, noticeD, openedRooms, pane, pendingRows,
  pushLog, unsent, refreshRooms, roomBells, roomFriends, sess, sizes, sync, ui, win, narrowBack, narrowColumn, narrowFourth, narrowFourthSt, narrowSetSt, modeHere, narrowHangUpOnBack, narrowSheetNav, setChatBack,
  heldForKey, readActive, readIfWatched, readNow, remoteFlow, rosterShown
} from './core-roster.mjs'
import { afterSheetRecord } from '../../lib/mobile/sheet-back.mjs'
import { createNarrowGoto } from '../../lib/roster/narrow-goto.mjs'
import { winSize, winSizeAt } from '../../lib/core/win-size.mjs'
import { launchPending, launchersPace, refreshLaunchersOnBell, replacePace, stopBeingViewed } from './launch-state.mjs'
import { createPendingRecordCarry, pendingHandover } from '../../lib/launch/open-wait.mjs'
import { authWant, createPanelAim } from '../../lib/device/auth-jump.mjs'
import {
  buddyOpsCtx, closeRoomMenu, onBuddyMenuPick, refreshOpsCtx, roomMenu
} from './buddy-menu.mjs'

// ---- 從別處搬來的宣告（函式宣告會提升、位置不影響行為；放這裡是為了讓檔案之間的依賴只往前指）----
let switching = false
export function roomMenuPick(key) { const m = roomMenu.value; closeRoomMenu(); if (m) void openGroupMenu(m.chatId, key) }
export function buddyMenuOpenChat() { onBuddyMenuPick(c => { void openChat(c.id) }) }
export const taskMgr = createTaskManager({ api: taskManagerApi, getFriends: () => friends.value, getSelfNode: () => info.node, getOpsCtx: () => buddyOpsCtx.value, refreshOps: refreshOpsCtx, openChat: id => void openChat(id), sendMail: (id, text) => core.send(id, text), state: reactive(initialTaskState()) })

export const voice = createVoiceUi({ invoke, hub: core.hub, createMic, createAudio: browserAudio, prime: isWeb ? primeAudio : undefined, reactive, listens: caps.localSpeech })
bindShellEvents(window, core.hub)
export const phoneShell = androidBridge(window)
export const phonePrefs = reactive({ value: savedMe.mobilePrefs })
export const savePhonePrefs = phonePrefsSaver({ store: meStore, base: savedMe, resave: () => saveMe() })
export const phoneVoice = createPhoneVoice({ prefs: phonePrefs, save: savePhonePrefs, read: phoneShell?.read, call: phoneShell?.call, reactive, log: m => console.info('[ASN]', m) })
export const readAloud = speakerFor({ shellVoice: caps.shellVoice, phoneRead: phoneShell?.read, desktop: voice, voice: () => phoneVoice.cfg().tts_voice, reactive, log: m => console.info('[ASN]', m) })
if (caps.shellVoice) hushWhenAway(window, () => readAloud?.stop(), phoneVoice.stopPreview)
export const phoneDict = caps.shellVoice ? createPhoneDictApi({ shell: phoneShell, reactive, log: m => console.info('[ASN]', m), lang: () => phoneVoice.cfg().stt_lang }) : null
export const phoneCall = caps.shellVoice ? createPhoneCallApi({ shell: phoneShell, send: unsent.send, reactive, log: m => console.info('[ASN]', m), holdBack: narrowHangUpOnBack.hold, lang: () => phoneVoice.cfg().stt_lang }) : null
export const callTick = ref(0)
export const mergedCalls = reactive({})
export const setPaneCall = (id, on) => { if (on) mergedCalls[id] = true; else delete mergedCalls[id]; callTick.value++ }
export const callBeats = createCallBeats({ isLocalCall: () => isCallActive() || (caps.shellVoice && Object.keys(mergedCalls).length > 0) })
core.hub.on('asn:call', p => { callBeats.onBeat(p); callTick.value++ })
if (isWeb) {
  core.hub.on('asn:web-signed-out', () => { void mountWebLogin() })
  void mountWebLoginIfSignedOut()
}
startCallPoll({ anyCall: () => callBeats.anyCall(), pull: why => core.pull(why) })
export const voiceCfg = reactive(normalizeCfg(keepsVoiceCfg(caps) ? await voiceApi.cfgGet().catch(() => null) : null))
if (isWeb) onEachGesture(document, () => { wakeSounds(); if (voiceCfg.tts_auto) void primeAudio() })
if (isWeb) {
  const lookingAt = () => (narrowColumn() === 'list' || pageAway(document) ? '' : ui.active)
  watch(() => [narrowColumn(), ui.active], tellLooking(lookingAt, { screen: pageScreen }))
}
export const notifySync = isWeb ? createNotifySync({ store: meStore, prefs: notifyPrefs }) : null
if (isWeb) browserPage().onStorage(onOtherTabPrefs({ notifySync, browserNotify, skin, voiceCfg, loadVoice: voiceApi.cfgGet }))
core.on('notify', n => {
  const plan = notifyPlan(n, { caps, notifyPrefs: notifyPrefs.value, status: me.status, browserOn: browserNotify.isOn(), tabHidden: pageAway(document), seenElsewhere: lookedAtElsewhere(n.friend?.id) })
  if (plan.sound) SOUNDS[plan.sound]?.()
  if (plan.browser) browserNotify.show(plan.browser, { open: id => openChat(id) })
  if (caps.shellVoice ? phoneVoice.autoSpeak(n, { foreground: document.visibilityState === 'visible', calling: callBeats.anyCall() }) : shouldAutoSpeak(n, voiceCfg, me.status) && !callBeats.anyCall()) readAloud?.speakAuto(`auto:${n.friend.id}:${Date.now()}`, n.line)
  if (n.shake) void windowApi.shake(n.friend.id, ui.mode === 'merged')
  if (plan.toast || (n.kind === 'context' && caps.desktopToast)) notifyToast(n, { hue: n.friend.hue, dp: n.friend.dp, av: (a => (a.kind === 'upload' ? a.src : null))(avatarFor(n.friend, { avatars: avatars.value })) }, { recordOnly: !plan.toast })
})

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
  await hub.open(rid, { mark: ui.mode === 'merged' ? () => ui.active === id && narrowColumn() !== 'list' : undefined })
  pushLog(id); sync()
}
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
  const done = hub.decide(roomIdOf(chatId), cardId, approve)
  pushLog(chatId)
  await done
  pushLog(chatId)
}
export async function submitCard(chatId, reqId, submit) {
  const done = hub.cardSubmit(roomIdOf(chatId), reqId, submit === true)
  pushLog(chatId)
  await done
  pushLog(chatId)
}
export function skipCard(chatId, reqId) {
  hub.skipCard(roomIdOf(chatId), reqId)
  pushLog(chatId)
}
export const groupFlow = createGroupFlow({
  api: groupApi, copy: copyText, reactive,
  openRoom: rid => afterSheetRecord(narrowSheetNav, 'group', () => void openChat(`room:${rid}`)),
  refreshRooms: () => refreshRooms('groupFlow'),
  getFriends: () => friends.value,
  onFriends: f => watch(friends, f),
  getRoom: rid => hub.raw(rid),
  logOf: f => core.viewOf(f.id),
  web: isWeb,
  hasRoom: rid => hub.raw(rid) !== null,
  spot: () => `${narrowColumn()}|${ui.active}`,
  watching: () => document.hasFocus(),
})
watch(() => hub.raw(groupFlow.state.made?.id), () => groupFlow.syncMade())
watch(() => [hub.raw(groupFlow.state.roomId), friends.value], () => groupFlow.syncManage())
watch(() => hub.raw(groupFlow.state.roomId)?.last_seq, () => { if (rosterShown()) groupFlow.syncManage() })
const inviteHold = createInviteHold({
  reactive, isMain: () => true,
  open: code => { void shellApi.showMain().catch(() => {}); groupFlow.openJoin(code) },
  takePending: () => linkApi.invitePending(), log: m => console.info('[ASN]', m),
})
const onInviteCode = inviteHold.receive
watchInvite(core.hub, onInviteCode)
await core.hub.ready()
void linkApi.invitePending().then(onInviteCode).catch(e => console.warn('[ASN] 讀不到啟動前的邀請', String(e?.message ?? e)))

export const noticeView = reactive({ cat: NOTICE_CAT_ALL, sel: '', opened: [] })
let setRailTab = () => {}
export function setSetRailTab(f) { setRailTab = f }
const noticeFriendNow = computed(() => friends.value.find(isNoticeFriend) ?? null)
export const noticeAll = computed(() => noticeRows(logs[NOTICE_ID] ?? [], { unread: noticeFriendNow.value?.unread ?? 0, opened: noticeView.opened, chatState: chatStateIn(friends.value) }))
export const noticeListAll = computed(() => mergeNoticeRows(noticeAll.value, contextRows(noticeD.st.list, { chatState: chatStateIn(friends.value) })))
export const noticeShown = computed(() => filterNoticeRows(noticeListAll.value, noticeView.cat))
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
let deviceShownNow = () => false
export function setDeviceShown(f) { deviceShownNow = f }
let pickWideDevice = () => {}
export function setWideDevicePick(f) { pickWideDevice = f }
export const narrowGoto = createNarrowGoto({
  hasDevice: node => deviceShownNow(node), aim: node => { authWant().wantedDevice = node }, pickWide: node => pickWideDevice(node),
  column: narrowColumn, back: () => narrowBack.back(), settled: () => narrowBack.whenSettled(), fourth: narrowFourth, st: narrowFourthSt, setSt: narrowSetSt,
  openWide: (kind, key, node) => openPanel(kind, key, node), showNoticeTab: () => setRailTab('notice'), shown: async () => { await shellApi.showMain(); sync() },
})
export const goNotice = go => { if (go?.page === 'devices') return narrowGoto.panel('setting', 'devices'); if (go?.page === 'acct') return narrowGoto.panel('setting', 'devices', go.node); if (go?.page === 'chat') return openChat(go.friendId) }
export async function openNoticeRow(key) {
  if (heldForKey(() => openNoticeRow(key))) return
  const act = noticeRowAction(noticeListAll.value, key)
  if (act?.kind === 'chat') return openChat(act.friendId)
  if (act?.kind === 'none') return
  noticeView.sel = key
  if (ui.mode === 'merged') {
    if (key) markNoticeOne(key)
    Object.assign(ui, openChatTab(ui, NOTICE_TAB, ui.pinnedChat))
    enterChatPane()   // 窄視窗只顯示一個窗格時：點了就切到右邊（返回鈕寫「通知」）
    await shellApi.showMain()
    sync()
    return
  }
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

export function openMember(key, partnerId) {
  const id = memberFriendId(key, partnerId, core.friends)
  if (!id) return false
  if (ui.mode === 'merged') narrowBack.jump(ui.active, id)
  void openChat(id)
  return true
}
setChatBack(id => {
  if (!ui.tabs.includes(id)) return false
  activateTab(id)
  return true
})
export async function openChat(id) {
  if (heldForKey(() => openChat(id))) return
  if (isRoomChat(id)) return openRoomChat(id)
  if (id === NOTICE_ID || id === NOTICE_TAB) return openNoticeFromChat()
  if (String(id).startsWith('pending:')) return openPendingChat(id)
  const f = core.friends.get(id); if (!f) return
  if (ui.mode !== 'merged') return openChatWindow(id, f)
  core.trimOlder(id)
  core.markRead(id)
  void core.syncHistory(id)
  Object.assign(ui, openChatTab(ui, id, ui.pinnedChat))
  enterChatPane()
  pushLog(id)
  await shellApi.showMain()
  sync()
}
async function openChatWindow(id, f) {
  core.trimOlder(id)
  void core.syncHistory(id)
  await windowApi.openChat(id, `${plain(nickWithDevice(f))} - 對話`)
  sync(); pushLog(id)
}

export function enterShownChat(id) {
  if (ui.mode !== 'merged' || ui.active !== id || isRoomChat(id) || !core.friends.get(id) || !logs[id]) return openChat(id)
  core.markRead(id)
  enterChatPane()
  setTimeout(() => void core.syncHistory(id), 0)
}

async function openPendingChat(id) {
  const p = pendingRows.value.find(x => x.id === id); if (!p) return
  if (ui.mode === 'merged') {
    Object.assign(ui, openChatTab(ui, id, ui.pinnedChat))
    enterChatPane()
    await shellApi.showMain()
  } else await windowApi.openChat(id, `${plain(p.nick)} - 對話`)
  sync()
}
function swapPendingTab(from, to) {
  Object.assign(ui, { tabs: ui.tabs.map(x => (x === from ? to : x)), active: to })
  readActive()
  void core.syncHistory(to)
  pushLog(to)
}
const pendingRecords = createPendingRecordCarry()
watch(launchPending, (list, before) => {
  pendingRows.value = list
  for (const { from, to } of pendingHandover(before, list, friends.value)) {
    for (const e of pendingRecords.handover(from, to)) core.addBarRecord(to, e.text, e.rid, e.look)
    if (!ui.tabs.includes(from)) continue
    const was = ui.active === from
    if (to && was && !ui.tabs.includes(to)) swapPendingTab(from, to)
    else {
      Object.assign(ui, closeChatTab(ui, from))
      if (to && was) ui.active = to
      readActive()
    }
  }
  sync()
})

export function showDeviceSettings() {
  ui.panel.setting = 'devices'
  Object.assign(ui, openChatTab(ui, panelTabId('setting'), ui.pinnedChat))
}

const panelAim = createPanelAim()
export const panelHello = kind => ({ kind, key: ui.panel[kind], node: panelAim.take(kind) })
export async function openPanel(kind, key, node) {
  if (!panelItem(kind, key)) return
  if (kind === 'setting') key = normalizeCatKey(key)
  const samePage = key === 'devices' && ui.active === panelTabId('setting') && kind === 'setting'
  if (!samePage && heldForKey(() => openPanel(kind, key, node))) return
  ui.panel[kind] = key
  if (kind === 'setting') ui.settingVisits = (ui.settingVisits || 0) + 1
  if (kind === 'setting' && key === 'devices') { void replacePace.wake(); void launchersPace.wake() }
  if (ui.mode === 'merged') {
    Object.assign(ui, openChatTab(ui, panelTabId(kind), ui.pinnedChat))
    enterChatPane()
    await shellApi.showMain()
    sync()
    return
  }
  if (kind === 'setting') authWant().wantedDevice = ''
  panelAim.keep(kind, node)
  const { w, h } = sizes[kind]
  await windowApi.openPanel(kind, panelTitle(kind, key), w, h)
  emit('asn:panel', { kind, key, node })
}
export async function closePanel(kind) {
  if (ui.active === panelTabId(kind) && heldForKey(() => closePanel(kind))) return
  if (ui.mode === 'merged') { Object.assign(ui, closeChatTab(ui, panelTabId(kind))); sync() }
  else await windowApi.closePanels(kind)
}

export async function retryRoom(id) {
  await hub.read(roomIdOf(id), { force: true })
  pushLog(id)
  sync()
}

const leftFiles = createLeftWatch({
  isOpen: async id => (await windowApi.openWindows())[0].includes(id),
  say: (id, names) => sendAttachTo(id, { name: names, lost: LEFT_CLOSED_TEXT }, ''),
})
opShare.onTell = () => sync()
rosterLook.read = async () => { await core.refreshRoster(); return core.snapshot() }
core.hub.on('asn:cmd', async c => {
  if (c.op === 'hello') { leftFiles.reopened(c.id); sync(); emit('asn:avatars', avatars.value); core.trimOlder(c.id); pushLog(c.id); void readIfWatched(c.id, windowApi.chatWatched(c.id)) }
  else if (c.op === 'read') { readNow(c.id); if (!isRoomChat(c.id)) void core.syncHistory(c.id) }
  else if (c.op === 'dp') { if (sideAutoFolded({ mode: ui.mode, width: win.width, collapsed: ui.collapsed })) return; ui.collapsed = toggleCollapsed(ui.collapsed) }
  else if (c.op === 'send') await unsent.send(c.id, c.text, { voice: c.voice === true, replySeq: c.replySeq })
  else if (c.op === 'unsent') await unsent.act(c.id, c.n, c.key)
  else if (c.op === 'group-menu') await openGroupMenu(c.id, c.what)
  else if (c.op === 'group-decide') await decideCard(c.id, c.cardId, c.approve === true)
  else if (c.op === 'group-card-submit') await submitCard(c.id, c.reqId, c.submit === true)
  else if (c.op === 'group-card-skip') skipCard(c.id, c.reqId)
  else if (c.op === 'room-retry') { if (isRoomChat(c.id)) await retryRoom(c.id) }
  else if (c.op === 'nudge') { if (!isRoomChat(c.id)) await core.nudge(c.id) }
  else if (c.op === 'bar-record') addBarRecord({ friendId: c.id, text: c.text, rid: c.rid, look: c.look })
  else if (c.op === 'ask-quiet') { if (c.on === true) askQuiet.start(c.id, c.ask); else askQuiet.end(c.id) }
  else if (c.op === 'op-going') { opShare.hear(c.going); sync() }
  else if (c.op === 'forget') { core.forgetFriend({ id: c.id }); unsent.clear(c.id) }
  else if (c.op === 'attach') { const sent = leftFiles.arrived(c.id, c.left); await sendAttachTo(c.id, c.photo, c.caption, r => { if (c.token) emit('asn:attach-done', { id: c.id, token: c.token, ...r }) }); void sent() }
  else if (c.op === 'mine-view') emit('asn:mine-view', { node: c.node, ok: await mineViewApi.available(c.node).catch(e => { console.info('[ASN] mine-view check failed', String(e?.message ?? e)); return null }) })
  else if (c.op === 'viewed-stop') { if (typeof c.id === 'string' && c.id) await stopBeingViewed(c.id) }
  else if (c.op === 'open-chat') { if (typeof c.id === 'string' && core.friends.has(c.id)) await openChat(c.id) }
  else if (c.op === 'remote-update') { if (typeof c.node === 'string' && c.node) await remoteFlow.request(c.node) }
  else if (c.op === 'remote-update-look') await remoteFlow.look()
  else if (c.op === 'older') { const r = await loadOlder(c.id, Number.isInteger(c.toSeq) ? { toSeq: c.toSeq } : c.trim === true ? { trim: true } : undefined); emit('asn:older', { id: c.id, toSeq: c.toSeq, ...r }) }
})
await core.hub.ready()
export const sendMsg = async (id, text, opts) => { await unsent.send(id, text, opts) }
export const actUnsent = (id, n, key) => unsent.act(id, n, key)
export const nudgeTo = id => (isRoomChat(id) ? undefined : core.nudge(id))
export const addBarRecord = e => {
  if (isRoomChat(e?.friendId)) return false
  const to = pendingRecords.movedTo(e?.friendId)
  if (to) return core.addBarRecord(to, e?.text, e?.rid, e?.look)
  if (pendingRows.value.some(p => p.id === e?.friendId)) { pendingRecords.hold(e.friendId, { text: e?.text, rid: e?.rid, look: e?.look }); return true }
  return core.addBarRecord(e?.friendId, e?.text, e?.rid, e?.look)
}
const attachOne = createSendAttachTo({ hub, getCore: () => core, afterRoomPost: pushLog })
export const sendAttachTo = async (id, item, caption, done) => {
  const r = await attachOne(id, item, caption, done)
  if (isRoomChat(id) && r?.ok === false) { hub.noteFail(roomIdOf(id), 'send_failed', r.line); pushLog(id) }
  return r
}
export const activateTab = id => { if (id !== ui.active && heldForKey(() => activateTab(id))) return; ui.active = id; if (id === panelTabId('setting') && ui.panel.setting === 'devices') { void replacePace.wake(); void launchersPace.wake() }; core.markRead(id); sync(); if (isRoomChat(id) && openedRooms.has(id)) { void hub.read(roomIdOf(id)).then(() => { pushLog(id); sync() }); void hub.loadCards(roomIdOf(id), 'activateTab') } }
export const closeOneChatTab = id => { if (id === ui.active && heldForKey(() => closeOneChatTab(id))) return; Object.assign(ui, closeChatTab(ui, id)); readActive(); sync() }
export const applyChatTabClose = patch => { if ((patch.active ?? ui.active) !== ui.active && heldForKey(() => applyChatTabClose(patch))) return; Object.assign(ui, patch); readActive(); sync() }

const keepSize = mode => { sizes[mode] = normalizeSize(winSizeAt(winSize(), uiScale.value), mode, sizes[mode]) }
export async function setMode(to) {
  to = modeHere(to)
  const from = ui.mode
  if (to === from || switching) return
  switching = true
  try {
    keepSize(from)
    const closed = from === 'split' ? await windowApi.closeChats() : []
    const closedPanels = from === 'split' ? (await windowApi.closeAllPanels()).filter(k => PANEL_KINDS.includes(k)) : []
    const { chats: chatTabs, panels: panelTabs } = splitTabs(withoutNoticeTabs(ui.tabs))
    const plan = switchMode(from, to, { tabs: chatTabs, active: isPanelTab(ui.active) || ui.active === NOTICE_TAB ? '' : ui.active, windowIds: withoutNoticeTabs(closed) })
    ui.mode = to
    ui.tabs = orderTabs([...plan.tabs, ...closedPanels.map(panelTabId)], ui.pinnedChat); ui.active = plan.active || ui.tabs.at(-1) || ''
    await windowApi.mainLayout(to === 'merged', sizes[to].w, sizes[to].h, false)
    readActive()
    for (const id of plan.openWindows) await openChat(id)
    if (to === 'split') for (const kind of panelTabs) await openPanel(kind, ui.panel[kind])
    for (const id of plan.tabs) pushLog(id)
    sync()
  } finally { switching = false }
}
let sizeTimer = null
window.addEventListener('resize', () => {
  clearTimeout(sizeTimer)
  sizeTimer = setTimeout(() => { if (!switching) keepSize(ui.mode) }, 400)
})
await windowApi.mainLayout(ui.mode === 'merged', sizes[ui.mode].w, sizes[ui.mode].h, true)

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
core.on('relay-bell', p => { const j = bellJobs(p); if (j.mail) void core.pull('bell', p?.mail ?? null); if (j.roster) core.refreshRosterSoon(); roomBells.ring(p); if (j.rest) { refreshLaunchersOnBell(); for (const tap of bellTaps) tap() } })
core.on('relay-presence', p => core.setPresence(p))
core.on('relay-pace', p => { core.paced.setPace(p); listPace.set(p) })
core.on('window-spool', () => void core.pull('spool'))
window.addEventListener('focus', () => core.refreshRosterSoon())
core.on('asn:open', c => void openChat(c.cid))
await core.ready()
watch(() => ui.active === panelTabId('setting'), on => { if (on) ui.settingVisits = (ui.settingVisits || 0) + 1 }, { flush: 'sync' })

watch([me, chatPins, chatPinsOwner, projects, projectsOwner, projectOrder, showNowPlaying, notifyPrefs, skin, frame, uiScale, closeTo, autoAddClaude, autoCheck, dims, devPrefs, () => ui.mode, () => ui.dpMode, () => ui.bubble, () => ui.toolbar, () => ui.collapsed, () => ui.pinnedChat, sizes, () => ui.tabs, () => ui.active, () => ui.panel, () => sess.wins, () => sess.panelWins, () => sess.ready], () => { sync(); saveMe() }, { deep: true })
export const saveMe = trailingThrottle(() => { const { nick, ...rest } = me; const f = { ...deviceFieldsToSave(devPrefs), chatPins: chatPins.value, chatPinsOwner: chatPinsOwner.value, projects: projects.value, projectsOwner: projectsOwner.value, projectOrder: projectOrder.value, me: rest, showNowPlaying: showNowPlaying.value, notify: notifyPrefs.value, skin: skin.value, frame: frame.value, uiScale: uiScale.value, closeTo: closeTo.value, autoAddClaude: autoAddClaude.value, autoUpdate: autoCheck.value, ...dimsToSave(dims), winMode: ui.mode, dpMode: ui.dpMode, bubble: ui.bubble, toolbar: ui.toolbar, dpCollapsed: ui.collapsed, pinnedChat: ui.pinnedChat, splitSize: sizes.split, mergedSize: sizes.merged, guideSize: sizes.guide, settingSize: sizes.setting, session: sess.ready ? currentSession() : sess.saved }; void patchWithFallback(meStore, f, () => ({ ...savedMe, ...f })).catch(e => console.warn('[ASN] 設定沒存成', e?.message ?? e)) }, 600)
saveHealth.saveAgain('me', () => saveMe())
addEventListener('pagehide', () => { saveHealth.saveAll(); saveMe.flush() })
watch(() => (caps.tray ? totalUnread(friends.value) : totalUnreadWithRooms(totalUnread(friends.value), hub.st.rooms)), n => { if (caps.tray) void trayApi.setUnread(n).catch(() => {}); else document.title = unreadTitle(tabTitleBase, n) }, { immediate: true })
watch(() => [me.status, me.psm], () => { void trayApi.setPresence(me.status, me.psm ?? '').catch(() => {}) }, { immediate: true })
watchNowPlaying(core.hub, { isOn: () => showNowPlaying.value, setText: t => { nowPlaying.value = t } })
watch(showNowPlaying, on => {
  if (!on) nowPlaying.value = ''
  if (caps.tray) void trayApi.setNowPlaying(on).then(t => { nowPlaying.value = on ? String(t ?? '') : '' }).catch(() => {})
}, { immediate: true })
