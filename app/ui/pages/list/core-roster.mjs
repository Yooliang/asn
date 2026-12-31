// list.js 的「登入／名單／告警橫幅、遠端更新、核心、名單與同步、大頭貼、群組」（#2479 清債，只搬不改）：原本在 list.js 第 286～496 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { AsnCore, PHONE_BACKLOG_AFTER_MS } from '../../lib/core/core.mjs'
import { effectiveLook } from '../../lib/settings/skin.mjs'
import { normalizePanelSize } from '../../lib/settings/panels.mjs'
import { loadDims } from '../../lib/roster/dims.mjs'
import { activityRound, withActivity } from '../../lib/roster/activity.mjs'
import { deviceAsn } from '../../lib/device/presence.mjs'
import { remoteUpdateButton } from '../../lib/update/remote-update.mjs'
import { createRemoteUpdateFlow } from '../../lib/update/remote-update-flow.mjs'
import { isPhoneNode, platformOf } from '../../lib/device/node-platform.mjs'
import { createGroupApi } from '../../lib/rooms/groups.mjs'
import { createCardGate, createRoomHub } from '../../lib/rooms/room-hub.mjs'
import { createRoomLeftWatch } from '../../lib/rooms/room-left.mjs'
import { createRoomPollCounter } from '../../lib/rooms/room-poll-counter.mjs'
import { createRoomBellGate } from '../../lib/rooms/bell-rooms.mjs'
import { createPacedQuery, soonerAfterFails, wakeOnForeground } from '../../lib/core/paced-query.mjs'
import { createViewingRefill } from '../../lib/core/foreground-refill.mjs'
import { startForegroundReread } from '../../lib/core/foreground-reread.mjs'
import { pageNetwork, pageScreen, windowScreen } from '../../shells/page-screen.mjs'
import { isRoomChat, roomChatId, roomIdOf, roomPseudoFriend } from '../../lib/mobile/mobile-rooms.mjs'
import { avatarSrc, isAvatarDataUrl, selfAvatarSrc } from '../../lib/avatar/avatar.mjs'
import { modeFor, normalizeLook, normalizeSize, chatShown, isNarrow } from '../../lib/roster/merge.mjs'
import { narrowShell, onDesktopResize } from '../../lib/roster/narrow-shell.mjs'
import { createNarrowBack } from '../../lib/roster/narrow-back.mjs'
import { createNarrowFourth, narrowFourthState } from '../../lib/roster/narrow-fourth.mjs'
import { createNarrowLeaveAsk, narrowLeaveState } from '../../lib/roster/narrow-leave-ask.mjs'
import { createWideKeyLeave } from '../../lib/roster/wide-key-leave.mjs'
import { bindSheetBack } from '../../lib/mobile/sheet-back.mjs'
import { createHangUpOnBack } from '../../lib/mobile/phone-call.mjs'
import { createPostText, createUnsent } from '../../lib/chat/unsent.mjs'
import { normalizeSession, snapshotSession } from '../../lib/chat/session.mjs'
import { closeChatTab, normalizePinned } from '../../lib/roster/ctabs.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import {
  authApi, bindRustEvents, bridgeApi, emit, invoke, linkRetryApi, updateApi
} from '../../lib/core/tauri.mjs'
import { caps, isPhone, isWeb, windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'
import { WEB_SAVE_LIMIT } from '../../lib/web/web-save-limit.mjs'
import { onOtherTabSaved } from '../../lib/web/web-unsent.mjs'
import { browserPage } from '../../shells/web-page.mjs'
import { createRosterFailWatch } from '../../lib/roster/roster-fail-bar.mjs'
import { createSysAlertWatch } from '../../lib/notice/sys-alert-bar.mjs'
import { createPartnerSyncWatch } from '../../lib/partner/partner-sync-bar.mjs'
import { createLinkReplacedWatch } from '../../lib/link/link-replaced.mjs'
import { createKeylessWatch, listedHere } from '../../lib/partner/keyless-watch.mjs'
import { opShare } from '../../lib/partner/op-share.mjs'
import { installNoticeD } from '../../lib/notice/notify-sinks.mjs'
import { LAUNCH_KIND, buildLocalNotices, confirmOf, createLocalNoticeStore, runLocalConfirm } from '../../lib/notice/notice-local.mjs'
import { createLaunchNotice } from '../../lib/launch/launch-notice.mjs'
import { notify, pageResult } from '../../lib/notice/notify.mjs'
import { LOGIN_OUT_URL } from '../../lib/account/login.mjs'
import { createReloginWatch, roomsNoteText, rosterUnreadText } from '../../lib/account/relogin-bar.mjs'
import { NOTICE_CAT_ALL, NOTICE_ID, NOTICE_TAB, noticeInCat, withoutNoticeTabs } from '../../lib/notice/notice.mjs'
import { waitsChoice } from '../../lib/notice/ask-box.mjs'
import { createAskQuiet } from '../../lib/notice/ask-quiet.mjs'
import { withoutAsn } from '../../lib/roster/roster.mjs'
import { activeFriends, archivedFriends } from '../../lib/partner/archive.mjs'
import { createNameKeeper, createRowKeeper } from '../../lib/roster/keep-rows.mjs'
import { watchUpdateProgress } from '../../lib/core/progress-events.mjs'
import { createRemovedCheck, pruneRemoved, withoutRemoved } from '../../lib/device/device-order.mjs'
import { withProgress } from '../../lib/update/update.mjs'
import { forgetOnLeave } from '../../lib/web/web-ledger.mjs'
import { webSession } from '../../lib/web/web-session.mjs'
import { webMineView } from '../../lib/web/web-view.mjs'
import { createDmState, withPairs } from '../../lib/chat/pair-transport.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'
import { chatsStore, devPrefs, devSync, info, installUpdate, listPace, me, refreshReleases, releases, saveHealth, savedMe, setUpd, skin, upd, updateFeed } from './startup-prefs.mjs'

let onSignedIn = () => {}
export function setOnSignedIn(f) { onSignedIn = f }
const reloginWatch = createReloginWatch({ status: () => authApi.status(), hasNode: () => info.has_node === true, reactive, onSignedIn: () => onSignedIn(), onOut: isWeb || info.shot ? null : () => void leaveToLogin() })
export const reloginBar = reloginWatch.st
export const dismissReloginBar = reloginWatch.dismiss
export const dismissNotSaved = reloginWatch.dismissNotSaved
export const goLogin = () => location.replace('../login/login.html')
async function leaveToLogin() {
  await Promise.allSettled([windowApi.closeChats(), windowApi.closeAllPanels()])
  location.replace(LOGIN_OUT_URL)
}
const rosterFailWatch = createRosterFailWatch({ status: () => bridgeApi.status(), retry: () => bridgeApi.retryRoster(), reactive })
export const rosterFail = rosterFailWatch.st
export const retryRoster = () => void rosterFailWatch.retry()
// 自動發佈的告警沒能送到群組的橫幅（#2440）：只有設了群組、而且寄不出去（後台不接受或試了 24 小時放棄）的那台電腦才會看到；做法同上
const sysAlertWatch = createSysAlertWatch({ status: () => bridgeApi.status(), retry: () => bridgeApi.retrySysAlert(), reactive })
export const sysAlert = sysAlertWatch.st
export const retrySysAlert = () => void sysAlertWatch.retry()
// 夥伴資料同步不上的橫幅（#2559）：橋連續同步失敗滿 30 分鐘才會讓 partner_sync_fail 變真；做法同上，只有電腦版有
const partnerSyncWatch = createPartnerSyncWatch({ status: () => bridgeApi.status(), retry: () => bridgeApi.retryPartnerSync(), reactive })
export const partnerSync = partnerSyncWatch.st
export const retryPartnerSync = () => void partnerSyncWatch.retry()
// 舊的內建通道夥伴現在不會出現在名單上（#2479、#2702）：清單由橋定時讀出、放在 bridgeApi.status 的 keyless；只有電腦版有。
// 畫面是「通知」分頁的一則通知（不是橫幅）：按鈕先過確認框，結果用位置 D 的結果提示
const keylessWatch = createKeylessWatch({ status: () => bridgeApi.status(), remove: () => bridgeApi.removeKeyless(), fill: () => bridgeApi.fillKeyless(), roster: () => listedHere(core.snapshot().friends, info.node), reactive })
export const keyless = keylessWatch.st
if (!info.shot) {
  void reloginWatch.start()
  setInterval(() => void reloginWatch.refresh(), 60_000)
}
if (!info.shot && caps.bridge) {
  void rosterFailWatch.refresh()
  void sysAlertWatch.refresh()
  void partnerSyncWatch.refresh()
  void keylessWatch.refresh()
  setInterval(() => void rosterFailWatch.refresh(), 60_000)
  setInterval(() => void sysAlertWatch.refresh(), 60_000)
  setInterval(() => void partnerSyncWatch.refresh(), 60_000)
  setInterval(() => void keylessWatch.refresh(), 60_000)
}
export const localDismiss = createLocalNoticeStore({ reactive })
export const noticeD = installNoticeD({ reactive })
export const askQuiet = createAskQuiet()
let goRosterNow = () => {}
export const setLaunchGoRoster = f => { goRosterNow = f }
export const goRoster = () => goRosterNow()
export const launchUnseen = createLaunchNotice({ reactive, goRoster })
export const localNotices = computed(() => buildLocalNotices({ asks: withoutAsn([...friends.value, ...pendingRows.value]).filter(waitsChoice), quiet: askQuiet.has, launch: launchUnseen.st.pending, keyless, unnumberedList: unnumberedList.value ?? [], nodeNames: nodeNames.value, dismissed: localDismiss.st, notified: noticeD.st.list, friends: friends.value }))
export const localConfirm = ref(null)
export const dismissLocalNotice = row => { localDismiss.dismiss(row); launchUnseen.dismiss(row); if (localConfirm.value?.key === row.key) localConfirm.value = null }
export const askLocalNotice = (row, id) => { if (row.kind === LAUNCH_KIND) { launchUnseen.act(row, id); return } localConfirm.value = { key: row.key, id, ...confirmOf(id, keyless) } }
export const cancelLocalNotice = () => { localConfirm.value = null }
export async function confirmLocalNotice() {
  const c = localConfirm.value
  localConfirm.value = null
  await runLocalConfirm(c, { watch: keylessWatch, keyless, show: (kind, text) => pageResult(text, kind) })
}

const remoteMine = ref({}), remoteErr = reactive({}), remoteUnread = ref(false)
export const remoteFlow = createRemoteUpdateFlow({
  mine: remoteMine, errs: remoteErr, unread: remoteUnread, errorText: plainMessage, isHidden: () => !rosterScreen.visible(), pace: listPace,
  api: { remoteStatus: () => updateApi.remoteStatus(), remoteRequest: node => updateApi.remoteRequest(node) },
})
const refreshRemoteUpd = remoteFlow.refresh
const scheduleRemoteUpd = remoteFlow.schedule
const { relay: transport, remoteView: remoteViewApi, remoteInput: remoteInputApi, forgetLedger, rooms: roomsApi } = transportsFor(caps)
if (isWeb) forgetOnLeave(webSession, forgetLedger)
export { remoteInputApi as deskRemoteInput }
export const mineViewApi = {
  ...remoteViewApi,
  available: async node => await remoteFlow.owns(node) && remoteViewApi.available(node),
  ...(isWeb ? webMineView({ api: remoteViewApi, seen: node => Boolean(asnMap.value[node]) }) : {}),
}
export const remoteBtn = node => remoteUpdateButton({ mine: remoteMine.value, node, version: asnBadge(node)?.version, releases, platform: platformOf(node), self: node === info.node, phone: isPhoneNode(node, { friends: friends.value }), localErr: remoteErr[node], feed: updateFeed.value, local: upd })
export const requestRemoteUpdate = node => (node === info.node ? installUpdate() : remoteFlow.request(node))
export const dims = reactive(loadDims(savedMe))

const pinnedChat = normalizePinned(savedMe.pinnedChat)
export const pane = reactive({ showList: false })
export const modeHere = v => modeFor(v, caps)
export const ui = reactive({ mode: modeHere(savedMe.winMode),...normalizeLook(savedMe), tabs: [], active: '', pinnedChat, panel: { guide: '', setting: '' } })
const viewWidth = () => window.innerWidth
export const win = reactive({ width: viewWidth() })
export const hidesOwnTab = () => (isPhone || isWeb) && !isNarrow({ mode: ui.mode, width: win.width })
window.addEventListener('resize', () => onDesktopResize({ win, pane, mode: ui.mode }, viewWidth()))
const narrowNow = () => narrowShell({ mode: ui.mode, width: win.width, active: ui.active, hasTabs: ui.tabs.length > 0, showList: pane.showList })
export const narrowColumn = () => narrowNow().column
let chatBack = () => false
export const setChatBack = f => { chatBack = f }
export const narrowBack = createNarrowBack({
  history: window.history,
  isNarrow: () => narrowNow().narrow,
  column: () => narrowNow().column,
  hasChat: () => ui.tabs.length > 0,
  showList: () => { pane.showList = true; void Promise.resolve().then(() => narrowBack.whenSettled()).then(() => narrowFourth.comeBack()) },
  showChat: () => { pane.showList = false },
  showChatOf: id => chatBack(id),
  releaseFourth: () => narrowFourth.release(),
  under: () => narrowFourth.under(),
  setSheet: record => { narrowSheetNav.sheet = record }, phone: () => isPhone,
})
window.addEventListener('resize', () => narrowBack.relayout())
export const narrowFourthSt = reactive(narrowFourthState())
export const narrowSetSt = reactive({ acctTab: 'devices' })
export const narrowLeaveSt = reactive(narrowLeaveState())
export const narrowSheetNav = reactive({ sheet: '' })
const narrowLeaveBack = bindSheetBack({ record: 'narrow-leave', nav: narrowSheetNav, push: record => pushNarrowSheet(record), gate: { busy: () => narrowSheetGate.busy(), whenSettled: () => narrowSheetGate.whenSettled() }, isOpen: () => narrowLeaveSt.open, onBack: () => narrowLeave.finish() })
export const narrowLeave = createNarrowLeaveAsk({ st: narrowLeaveSt, open: narrowLeaveBack.open })
export const narrowFourth = createNarrowFourth({
  guard: narrowLeave,
  history: window.history,
  st: narrowFourthSt,
  isNarrow: () => narrowNow().narrow,
  column: () => narrowNow().column,
  showList: () => { pane.showList = true },
  phone: () => isPhone,
  caps,
})
export const enterChatPane = () => {
  if (!narrowFourthSt.viewing) { narrowBack.enter(); return }
  if (!narrowFourth.leave({ run: narrowBack.enter, returning: true })) void narrowFourth.whenSettled().then(enterChatPane)
}
export const narrowSheetGate = {
  busy: () => narrowBack.busy() || narrowFourth.busy(),
  whenSettled: () => Promise.all([narrowBack.whenSettled(), narrowFourth.whenSettled()]).then(() => {}),
}
export const pushNarrowSheet = record => narrowBack.pushSheet(record)
export const narrowHangUpOnBack = createHangUpOnBack({ history: window.history, blocked: () => narrowSheetNav.sheet !== '' || narrowSheetGate.busy(), ensureRecord: () => narrowBack.hold(), restores: () => narrowNow().narrow })
const wideKeyOnBack = createHangUpOnBack({ history: window.history, blocked: () => narrowSheetNav.sheet !== '' || narrowSheetGate.busy(), ensureRecord: () => narrowBack.hold(), restores: () => narrowNow().narrow })
export const heldForKey = createWideKeyLeave({ watch, leave: narrowLeave, st: narrowLeaveSt, nav: narrowSheetNav, hold: wideKeyOnBack.hold, isWide: () => isPhone && !narrowNow().narrow })
window.addEventListener('popstate', e => { if (wideKeyOnBack.swallow()) e.stopImmediatePropagation() })
window.addEventListener('popstate', e => { if (narrowHangUpOnBack.swallow()) e.stopImmediatePropagation() })
window.addEventListener('popstate', e => { narrowBack.onPop(e.state); narrowFourth.onPop(e.state) })
export const lookNow = computed(() => effectiveLook(skin.value, { dpMode: ui.dpMode, bubble: ui.bubble }))
export const sizes = reactive({ split: normalizeSize(savedMe.splitSize, 'split'), merged: normalizeSize(savedMe.mergedSize, 'merged'), guide: normalizePanelSize(savedMe.guideSize), setting: normalizePanelSize(savedMe.settingSize) })
export const sess = reactive({ saved: normalizeSession(savedMe.session), ready: false, wins: [], panelWins: [] })
export const currentSession = () => snapshotSession({ tabs: withoutNoticeTabs(ui.tabs), active: withoutNoticeTabs([ui.active])[0] ?? '', panel: ui.panel, windows: sess.wins, panelWindows: sess.panelWins }, id => core.friends.get(id))
export async function pollOpenWindows() {
  if (!sess.ready || ui.mode !== 'split') { if (sess.wins.length || sess.panelWins.length) { sess.wins = []; sess.panelWins = [] } ; return }
  try {
    const [chats, panels] = await windowApi.openWindows()
    if (JSON.stringify(chats) !== JSON.stringify(sess.wins)) sess.wins = chats
    if (JSON.stringify(panels) !== JSON.stringify(sess.panelWins)) sess.panelWins = panels
  } catch (e) { console.warn('[ASN] open windows unknown, kept the last list', String(e?.message ?? e)) }
}

let railTabNow = () => ''
export function setRailTabNow(f) { railTabNow = f }
export const noticeView = reactive({ cat: NOTICE_CAT_ALL, sel: '' })
const noticeListed = m => noticeInCat(noticeView.cat, m.kind)
export const readListedNotices = () => core.markRead(NOTICE_ID, noticeView.cat === NOTICE_CAT_ALL ? undefined : noticeListed)
const coveredByList = () => narrowColumn() === 'list'
const noticeOnScreen = () => railTabNow() === 'notice' || (ui.mode === 'merged' && ui.active === NOTICE_TAB && !coveredByList())
const chatSeenBy = (mainSeen, chatSeen) => async (id, kind) => (id === NOTICE_ID && noticeOnScreen() && noticeListed({ kind }) ? Boolean(await mainSeen()) : chatShown(ui, id, { mainVisible: mainSeen, chatVisible: chatSeen, listOnly: coveredByList }))
const chatShownId = chatSeenBy(() => windowApi.mainVisible(), id => windowApi.chatVisible(id))
const chatWatchedId = chatSeenBy(() => windowApi.mainWatched(), id => windowApi.chatWatched(id))
const rosterScreen = windowScreen({ ...pageScreen, visible: () => true }, async () => (await windowApi.mainVisible()) !== false || sess.wins.length > 0 || sess.panelWins.length > 0)
export const rosterShown = () => rosterScreen.visible()
export const phoneRest = { pushed: () => false }
export const dm = createDmState()
export const core = new AsnCore({
  transport: withPairs(transport, { dm }), store: saveHealth.watchStore('chats', chatsStore), selfNode: info.node, windowName: info.window_name,
  isChatVisible: chatShownId, isChatWatched: chatWatchedId, isActive: () => rosterScreen.visible(), screen: rosterScreen, network: pageNetwork, listPace, mailRests: caps.push ? () => phoneRest.pushed() : null,
  aliases: info.old_names, removedNodes: () => devPrefs.deviceRemoved,
  pollMs: info.poll_ms, rosterMs: info.roster_ms, backlogAfterMs: PHONE_BACKLOG_AFTER_MS,
  log: m => console.info('[ASN]', m), ...(isWeb ? { saveLimit: WEB_SAVE_LIMIT } : {}),
})
saveHealth.saveAgain('chats', () => core.flush())
bindRustEvents(core.hub)
if (!info.shot) reloginWatch.attach(core.hub)
const linkReplacedWatch = createLinkReplacedWatch({ read: linkRetryApi.replaced, retry: linkRetryApi.retry, reactive })
export const linkReplaced = linkReplacedWatch.st
export const retryLink = () => void linkReplacedWatch.retry()
if (!info.shot && !isWeb) void linkReplacedWatch.start(core.hub)
if (!info.shot) watchUpdateProgress(core.hub, { getUpd: () => upd, setUpd, withProgress })
if (!info.shot) {
  void refreshRemoteUpd().then(scheduleRemoteUpd)
  rosterScreen.onVisibility(() => {
    if (rosterScreen.visible()) void refreshRemoteUpd().then(scheduleRemoteUpd)
    else scheduleRemoteUpd()
  })
  const askRemoteUpd = () => { if (rosterScreen.visible()) void remoteFlow.look() }
  listPace.onTurn(() => { if (listPace.resuming()) askRemoteUpd() })
  listPace.onChanged('remote_update', askRemoteUpd)
}

const roomLeft = createRoomLeftWatch({
  gone: ({ id, name, here }) => {
    const was = ui.active
    openedRooms.delete(roomChatId(id))
    Object.assign(ui, closeChatTab(ui, roomChatId(id)))
    if (ui.active !== was) readActive()
    if (!here) notify('room_left', { room: name })
  },
})
export const groupApi = roomLeft.api(createGroupApi(invoke))
const roomPollCounter = createRoomPollCounter()
export const hub = createRoomHub({ counter: roomPollCounter, invoke, groupApi, selfNode: info.node, windowName: info.window_name, roomApi: roomsApi, photos: true, reactive, visible: rid => chatShownId(roomChatId(rid)), watched: rid => chatWatchedId(roomChatId(rid)), onRooms: r => { reloginWatch.noteRooms(r); roomLeft.note(r); dm.note(r) }, onFail: e => reloginWatch.noteError(e) })
export const roomRows = computed(() => hub.rows())
export const roomsNote = computed(() => roomsNoteText(hub.st))
const keepRooms = createRowKeeper()
export const roomFriends = computed(() => keepRooms(roomRows.value.map(r => ({ ...roomPseudoFriend(r), unread: r.unread }))))
export const openedRooms = new Set()
export const readIfWatched = async (id, watched = chatWatchedId(id)) => {
  try { if (await watched) readNow(id) } catch (e) { console.warn('[ASN] chat focus unknown, left unread', String(e?.message ?? e)) }
}
export const readNow = id => {
  if (id === NOTICE_TAB) readListedNotices()
  else core.markRead(id)
  if (openedRooms.has(id)) void hub.read(roomIdOf(id), { mark: true }).then(() => { pushLog(id); sync() })
}
export const readActive = () => { if (!coveredByList() && ui.active && document.hasFocus()) readNow(ui.active) }
watch(coveredByList, readActive)
window.addEventListener('focus', readActive)
export const rosterUnread = ref(false)
export const rosterMiss = ref('')
export const rosterBusy = ref(false)
const rosterWhy = ref('')
export const rosterGap = computed(() => (rosterReady.value ? null : rosterBusy.value || !rosterUnread.value ? { kind: 'busy', text: '' } : { kind: 'unreadable', text: rosterWhy.value }))
export async function rosterRetry() {
  if (rosterBusy.value) return
  rosterBusy.value = true
  try { await core.refreshRoster() } finally { rosterBusy.value = false }
}

const keepFriends = createRowKeeper()
const keepNames = createNameKeeper()
export const friends = ref([])
const friendNames = computed(() => keepNames(friends.value))
export const paneNames = f => (f.pending || f.entryKind === 'process' ? friends.value : friendNames.value)
const checkRemoved = createRemovedCheck({
  prefs: devPrefs, asked: () => core.listAsked, answered: () => core.listAnswered, latest: () => devSync.pull(),
  stillOff: keys => pruneRemoved(keys, friends.value, { selfNode: info.node, asn: asnMap.value, cloudOnline: cloudOnline.value }),
})
watch([() => friends.value, () => devPrefs.deviceRemoved], () => void checkRemoved())
export const keptDevices = list => withoutRemoved(list, devPrefs.deviceRemoved, { selfNode: info.node })
export function chatOnList() {
  const rows = keptDevices(friends.value)
  const here = new Set([...activeFriends(rows), ...archivedFriends(rows), ...roomFriends.value].map(f => f.id))
  return chat => here.has(chat)
}
export function chatGone() {
  if (conn.value !== 'on' || !core.listRead || !hub.st.loaded || hub.st.err || !hub.st.signed) return null
  const here = new Set([...friends.value, ...roomFriends.value].map(f => f.id))
  return chat => !here.has(chat) && !core.archivedKeys.has(chat.split('/')[1])
}
export const nodeOrder = ref([])
export const asnBadge = node => deviceAsn(asnMap.value[node])
export const nodeFacts = ref({})
export const nodeNames = ref({})
export const realNames = ref({})
export const nodeKinds = ref({})
export const asnMap = ref({})
export const asnLastMap = ref({})
export const cloudStateMap = ref({})
export const cloudOnline = ref([])
export const conn = ref('connecting')
export const rosterReady = ref(false)
export const connWhy = ref('')
export const usageShare = ref({ accounts: {}, compactLimit: null })
export const unnumberedList = ref(null)
export const beingViewed = ref([])
export const pendingRows = ref([])
let piModelsNow = () => ({})
export function setPiModelsNow(f) { piModelsNow = f }
export const sync = () => {
  const s = core.snapshot()
  friends.value = keepFriends(s.friends)
  nodeOrder.value = s.nodeOrder
  asnMap.value = s.asn ?? {}; asnLastMap.value = s.asnLast ?? {}; cloudOnline.value = s.cloudOnline ?? []; cloudStateMap.value = s.cloudState ?? {}
  nodeNames.value = s.nodeNames ?? {}
  realNames.value = s.realNames ?? {}
  nodeFacts.value = s.nodeFacts ?? {}
  nodeKinds.value = s.nodeKinds ?? {}
  conn.value = s.conn
  rosterReady.value = core.rosterLoaded === true
  rosterUnread.value = core.listFailed === true && core.rosterLoaded !== true
  rosterWhy.value = rosterUnread.value ? rosterUnreadText(core.listFailWhy) : ''
  rosterMiss.value = core.inboxOk ? rosterWhy.value : ''
  connWhy.value = s.connWhy ?? ''
  unnumberedList.value = core.rosterLoaded === true ? (s.unnumberedList ?? []) : null
  localDismiss.prune({ keyless: keyless.loaded ? keyless : null, numberedList: core.rosterLoaded === true ? s.friends.filter(f => f.partnerId && f.status !== 'offline').map(f => ({ node: f.node, name: f.agent })) : null, unnumberedList: core.rosterLoaded === true ? (s.unnumberedList ?? []) : null })
  launchUnseen.roster(s.friends)
  emit('asn:state', { ...s, friends: [...s.friends, ...roomFriends.value, ...pendingRows.value], me: { ...me }, ui: { dpMode: lookNow.value.dpMode, bubble: lookNow.value.bubble, toolbar: ui.toolbar, collapsed: ui.collapsed }, usageAccounts: usageShare.value.accounts, compactLimit: usageShare.value.compactLimit, signedIn: reloginBar.signedIn, piModels: piModelsNow(), roomsRead: hub.st.loaded && !hub.st.late, roomsFail: hub.st.err || hub.st.late, opsGoing: opShare.list(), beingViewed: beingViewed.value })
}
let activityPrev = new Map()
export const activityTick = ref(0)
function refreshActivity() { activityPrev = activityRound(friends.value, { logOf: id => core.viewOf(id) ?? [], prev: activityPrev }); activityTick.value++ }
export const friendsAct = computed(() => { void activityTick.value; return withActivity(friends.value, activityPrev) })
watch(friends, refreshActivity)
setInterval(refreshActivity, 30_000)
export const logs = reactive({})
export const wideLogs = reactive({})
export const unsent = createUnsent({
  post: createPostText({ hub, getCore: () => core }),
  changed: id => { pushLog(id); core.saveSoon() },
})
core.unsent = unsent
if (isWeb) browserPage().onStorage(onOtherTabSaved({ unsent, load: chatsStore.load }))
export const pushLog = id => {
  const room = isRoomChat(id)
  const wide = room ? hub.view(roomIdOf(id)) : core.viewOf(id)
  const l = room || id === NOTICE_ID ? wide : core.paneViewOf(id)
  const left = unsent.rows(id, wide)
  logs[id] = [...l, ...left]; wideLogs[id] = wide; emit('asn:log', { id, log: [...wide, ...left], unread: room && !hub.st.logs[roomIdOf(id)] })
  if (room) emit('asn:room', { id, cards: hub.st.cards[roomIdOf(id)] ?? [], note: hub.st.note, unreadable: hub.st.readErr[roomIdOf(id)] ?? '', cardView: hub.cardViewOf(roomIdOf(id)) })
}
if (!info.shot) startForegroundReread({ screen: pageScreen, relogin: reloginWatch, releases, loadReleases: refreshReleases, syncReads: () => core.syncReads(), readPoll: isPhone, resuming: () => listPace.resuming() })
listPace.onChanged('reads', () => void core.syncReads())
const refillViewing = createViewingRefill({
  active: () => ui.active, covered: coveredByList, narrow: () => narrowNow().narrow,
  markRead: id => (id === NOTICE_ID ? readListedNotices() : core.markRead(id)), syncHistory: id => core.syncHistory(id), syncReads: () => core.syncReads(),
  readRoom: plan => hub.read(roomIdOf(plan.id)).then(() => { pushLog(plan.id); sync() }),
  pushLog, noticeId: NOTICE_ID,
})
if (!info.shot) wakeOnForeground(pageScreen, [refillViewing])
hub.whenReadAgain(rid => { pushLog(roomChatId(rid)); sync() })
const roomBack = async (id, seq) => { const r = await hub.loadBack(roomIdOf(id), seq); pushLog(id); return r }
const roomOlder = async id => { const r = await hub.loadOlder(roomIdOf(id)); if (r.added) pushLog(id); return r }
export const loadOlder = (id, opts) => (opts?.trim ? Promise.resolve({ more: true, added: 0, trimmed: !isRoomChat(id) && core.trimOlder(id) }) : isRoomChat(id) ? (Number.isInteger(opts?.toSeq) ? roomBack(id, opts.toSeq) : roomOlder(id)) : core.loadOlder(id))
export const tabFriend = id => friends.value.find(f => f.id === id) ?? roomFriends.value.find(f => f.id === id) ?? pendingRows.value.find(f => f.id === id)

export const avatars = ref({})
core.on('avatars', () => {
  avatars.value = core.avatarMap(); emit('asn:avatars', avatars.value)
  const mine = avatars.value[info.node]
  if (isAvatarDataUrl(mine) && mine !== lastSyncedAvatar) { lastSyncedAvatar = mine; void authApi.setLastAvatar(mine).catch(() => {}) }
})
let lastSyncedAvatar = ''
export function setLastSyncedAvatar(v) { lastSyncedAvatar = v }
export const avOf = f => avatarSrc(f, { avatars: avatars.value })
export const meAv = computed(() => selfAvatarSrc({ selfNode: info.node, windowName: info.window_name, avatars: avatars.value }))

core.on('state', sync)
core.on('log', pushLog)
const cardGate = createCardGate({ counter: roomPollCounter })
export const roomBells = createRoomBellGate({ refresh: () => refreshRooms('bell'), take: rooms => void takeRooms(rooms), counter: roomPollCounter })
export const roomsPace = createPacedQuery({ run: () => refreshRooms('timer'), shown: async () => { await rosterScreen.refresh(); return rosterScreen.visible() }, shownMs: async () => { const ms = roomFails > 0 ? 60_000 : listPace.ms(60_000); return ms > 60_000 && (hub.anyUnread() || await hub.awaitingReads()) ? 60_000 : soonerAfterFails(roomFails, ms) }, hiddenMs: () => listPace.hidden(hub.anyUnread() ? 60_000 : listPace.floor(5 * 60_000)) })
listPace.onTurn(() => void roomsPace.wake(true))
listPace.onChanged('rooms', () => void roomsPace.wake(true))
let roomFails = 0
export async function refreshRooms(why = 'other') {
  roomsPace.mark()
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
  roomFails = hub.missed([...openedRooms].map(roomIdOf)) ? roomFails + 1 : 0
  sync()
}
async function takeRooms(rooms) {
  const whole = await hub.take(rooms, ids => { for (const id of ids.map(roomChatId)) if (openedRooms.has(id)) pushLog(id); sync() })
  const unloaded = rooms.some(({ room }) => openedRooms.has(roomChatId(room)) && !hub.st.logs[room])
  if (!whole || unloaded) roomBells.pull()
}
