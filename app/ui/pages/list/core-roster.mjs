// list.js 的「登入／名單／告警橫幅、遠端更新、核心、名單與同步、大頭貼、群組」（#2479 清債，只搬不改）：原本在 list.js 第 286～496 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { AsnCore, PHONE_BACKLOG_AFTER_MS } from '../../lib/core/core.mjs'
import { effectiveLook } from '../../lib/settings/skin.mjs'
import { normalizePanelSize } from '../../lib/settings/panels.mjs'
import { loadDims } from '../../lib/roster/dims.mjs'
import { activityRound, withActivity } from '../../lib/roster/activity.mjs'
import { deviceAsn } from '../../lib/device/presence.mjs'
import { behindSiteLatest, LINUX_PLATFORM, remoteUpdateButton, SITE_PLATFORM } from '../../lib/update/remote-update.mjs'
import { createRemoteUpdateFlow } from '../../lib/update/remote-update-flow.mjs'
import { isPhoneNode, platformOf } from '../../lib/device/node-platform.mjs'
import { createGroupApi } from '../../lib/rooms/groups.mjs'
import { createCardGate, createRoomHub } from '../../lib/rooms/room-hub.mjs'
import { createRoomPollCounter } from '../../lib/rooms/room-poll-counter.mjs'
import { createRoomBellGate } from '../../lib/rooms/bell-rooms.mjs'
import { createPacedQuery, wakeOnForeground } from '../../lib/core/paced-query.mjs'
import { createViewingRefill } from '../../lib/core/foreground-refill.mjs'
import { startForegroundReread } from '../../lib/core/foreground-reread.mjs'
import { pageNetwork, pageScreen, windowScreen } from '../../shells/page-screen.mjs'
import { isRoomChat, roomChatId, roomIdOf, roomPseudoFriend } from '../../lib/mobile/mobile-rooms.mjs'
import { avatarSrc, isAvatarDataUrl, selfAvatarSrc } from '../../lib/avatar/avatar.mjs'
import { SINGLE_PANE_BELOW, modeFor, normalizeLook, normalizeSize, chatShown } from '../../lib/roster/merge.mjs'
import { narrowShell, onDesktopResize } from '../../lib/roster/narrow-shell.mjs'
import { createNarrowBack } from '../../lib/roster/narrow-back.mjs'
import { createNarrowFourth, narrowFourthState } from '../../lib/roster/narrow-fourth.mjs'
import { createNarrowLeaveAsk, narrowLeaveState } from '../../lib/roster/narrow-leave-ask.mjs'
import { createWideKeyLeave } from '../../lib/roster/wide-key-leave.mjs'
import { bindSheetBack } from '../../lib/mobile/sheet-back.mjs'
import { createHangUpOnBack } from '../../lib/mobile/phone-call.mjs'
import { normalizeSession, snapshotSession } from '../../lib/chat/session.mjs'
import { normalizePinned } from '../../lib/roster/ctabs.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import {
  authApi, bindRustEvents, bridgeApi, emit, invoke, updateApi, store
} from '../../lib/core/tauri.mjs'
import { caps, isPhone, windowPorts as windowApi } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'
import { createRosterFailWatch } from '../../lib/roster/roster-fail-bar.mjs'
import { createSysAlertWatch } from '../../lib/notice/sys-alert-bar.mjs'
import { createPartnerSyncWatch } from '../../lib/partner/partner-sync-bar.mjs'
import { createKeylessWatch, listedHere } from '../../lib/partner/keyless-watch.mjs'
import { installNoticeD } from '../../lib/notice/notify-sinks.mjs'
import { LAUNCH_KIND, buildLocalNotices, confirmOf, createLocalNoticeStore, runLocalConfirm } from '../../lib/notice/notice-local.mjs'
import { createLaunchNotice } from '../../lib/launch/launch-notice.mjs'
import { pageResult } from '../../lib/notice/notify.mjs'
import { createReloginWatch, roomsNoteText } from '../../lib/account/relogin-bar.mjs'
import { NOTICE_ID, NOTICE_TAB, withoutNoticeTabs } from '../../lib/notice/notice.mjs'
import { waitsChoice } from '../../lib/notice/ask-box.mjs'
import { withoutAsn } from '../../lib/roster/roster.mjs'
import { watchUpdateProgress } from '../../lib/core/progress-events.mjs'
import { pruneRemoved } from '../../lib/device/device-order.mjs'
import { withProgress } from '../../lib/update/update.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'
import { devPrefs, info, me, refreshReleases, releases, savedMe, setUpd, skin, upd } from './startup-prefs.mjs'

let onSignedIn = () => {}
export function setOnSignedIn(f) { onSignedIn = f }
const reloginWatch = createReloginWatch({ status: () => authApi.status(), canSkipLogin: () => info.can_skip_login === true, reactive, onSignedIn: () => onSignedIn() })
export const reloginBar = reloginWatch.st
export const dismissReloginBar = reloginWatch.dismiss
export const dismissNotSaved = reloginWatch.dismissNotSaved
export const goLogin = () => location.replace('../login/login.html')
// 名單傳不上去的橫幅（#2504）：橋連續上傳失敗滿 5 分鐘才會讓 bridgeApi.status 的 roster_fail 變真，恢復就變回假。
// 橋沒有主動推事件，所以每分鐘讀一次（跟登入提醒同節奏，各掛一條計時器）；按「重試」才另外短時間追結果（lib/roster/roster-fail-bar.mjs）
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
let goRosterNow = () => {}
export const setLaunchGoRoster = f => { goRosterNow = f }
export const launchUnseen = createLaunchNotice({ reactive, goRoster: () => goRosterNow() })
export const localNotices = computed(() => buildLocalNotices({ asks: withoutAsn([...friends.value, ...pendingRows.value]).filter(waitsChoice), launch: launchUnseen.st.pending, keyless, unnumberedList: unnumberedList.value ?? [], nodeNames: nodeNames.value, dismissed: localDismiss.st, notified: noticeD.st.list }))
export const localConfirm = ref(null)
export const dismissLocalNotice = row => { localDismiss.dismiss(row); launchUnseen.dismiss(row); if (localConfirm.value?.key === row.key) localConfirm.value = null }
export const askLocalNotice = (row, id) => { if (row.kind === LAUNCH_KIND) { launchUnseen.act(row, id); return } localConfirm.value = { key: row.key, id, ...confirmOf(id, keyless) } }
export const cancelLocalNotice = () => { localConfirm.value = null }
export async function confirmLocalNotice() {
  const c = localConfirm.value
  localConfirm.value = null
  await runLocalConfirm(c, { watch: keylessWatch, keyless, show: (kind, text) => pageResult(text, kind) })
}

const remoteMine = ref({}), remoteErr = reactive({})
const remoteFlow = createRemoteUpdateFlow({
  mine: remoteMine, errs: remoteErr, errorText: plainMessage, isHidden: () => !rosterScreen.visible(),
  api: { remoteStatus: () => updateApi.remoteStatus(), remoteRequest: node => updateApi.remoteRequest(node) },
})
const refreshRemoteUpd = remoteFlow.refresh
const scheduleRemoteUpd = remoteFlow.schedule
// 傳輸依這個入口的能力表挑（#3185）：名單收寄信給 AsnCore、看別台畫面、別台打字，都從 transportsFor 取
const { relay: transport, remoteView: remoteViewApi, remoteInput: remoteInputApi, rooms: roomsApi } = transportsFor(caps)
export { remoteInputApi as deskRemoteInput }
// 看別台畫面（#597）：只有本人帳號底下的設備才有入口（兩台不是同一個本人時後台也會擋）
export const mineViewApi = {
  ...remoteViewApi,
  available: async node => {
    if (!Object.keys(remoteMine.value).length) await refreshRemoteUpd()
    return Object.hasOwn(remoteMine.value, node) ? remoteViewApi.available(node) : false
  },
}
// 示範截圖（--shot）不讀版本紀錄：當作官網最新版就是這支程式的版本，示範資料裡的舊版設備照樣標「有新版」
const siteLog = () => (info.shot ? { entries: [{ version: info.version, platforms: [SITE_PLATFORM, LINUX_PLATFORM] }] } : releases)
export const behindLatest = node => behindSiteLatest(asnBadge(node)?.version, siteLog(), platformOf(node))
export const remoteBtn = node => remoteUpdateButton({ mine: remoteMine.value, node, version: asnBadge(node)?.version, releases, platform: platformOf(node), self: node === info.node, phone: isPhoneNode(node, { friends: friends.value }), localErr: remoteErr[node] })
export const requestRemoteUpdate = node => remoteFlow.request(node)
export const dims = reactive(loadDims(savedMe))   // 分頁依（設備／廠商／狀態）與分組依；舊存檔的 groupMode 在這裡轉換

// 視窗模式：分開（每位好友一扇對話視窗）／整合（一個視窗，右邊是對話分頁）。tabs／active 只在整合模式用，不存檔
// 視窗模式、頭像模式（左／右／整合）、文字底色（透明／色彩／自動）三個設定彼此獨立，分離與整合視窗都有效
const pinnedChat = normalizePinned(savedMe.pinnedChat)
// panel＝指引、設定兩個聊天窗目前顯示哪一篇／哪一類（整合模式是右邊的分頁、分離模式是獨立視窗；不存檔）
// 窄視窗只顯示一個窗格時（#1192），使用者按了「返回名單」＝true；從名單開對話或設定就回到 false（切到右邊）。不存檔
export const pane = reactive({ showList: false })
export const modeHere = v => modeFor(v, caps)
export const ui = reactive({ mode: modeHere(savedMe.winMode),...normalizeLook(savedMe), tabs: [], active: '', pinnedChat, panel: { guide: '', setting: '' } })
// 視窗寬度的唯一來源（#3180）：窄版、大頭貼欄自動收起、底部訊息列要不要出，都讀這個，不直接讀 window.innerWidth（守門：narrow-shell.test.mjs）。
// 寬度跨過窄版門檻時，「返回名單」旗標（pane.showList）回到預設、只留選中的夥伴（階段 3a，追蹤單 #3206）；規則在 lib/roster/narrow-shell.mjs 的 resizeState，這裡只接線
const viewWidth = () => (isPhone ? Math.min(window.innerWidth, SINGLE_PANE_BELOW - 1) : window.innerWidth)
export const win = reactive({ width: viewWidth() })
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
  setSheet: record => { narrowSheetNav.sheet = record }, phone: () => isPhone,
})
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
  } catch { /* 取不到就維持上次 */ }
}

// 整合模式：只有「目前分頁」且主視窗開著沒最小化才算看得到；分開模式：那段對話自己的視窗開著沒最小化（1 對 1 與群組共用）
// 「通知」對話正在看：左邊選著通知頁籤，或整合模式右邊開著通知內容分頁（主視窗要看得到）。這時新來的通知等於當場看到，
// 不算未讀、不跳提示（跟以前通知開成對話分頁時一樣，二審）；分離模式照舊看通知對話視窗
let railTabNow = () => ''   // 名單頁籤的 ref 在下面才建立，建立後換成真的
export function setRailTabNow(f) { railTabNow = f }
const coveredByList = () => narrowColumn() === 'list'
const noticeOnScreen = () => railTabNow() === 'notice' || (ui.mode === 'merged' && ui.active === NOTICE_TAB && !coveredByList())
const chatShownId = async id => (id === NOTICE_ID && noticeOnScreen() ? Boolean(await windowApi.mainVisible()) : chatShown(ui, id, { mainVisible: () => windowApi.mainVisible(), chatVisible: cid => windowApi.chatVisible(cid), listOnly: coveredByList }))
// 名單定時查詢看不看得到（#2161）：問視窗本身（縮到系統匣、最小化時網頁的可見狀態不一定會變）；分開模式開著對話、指引或設定視窗也算看得到（它們吃同一份名單）
const rosterScreen = windowScreen({ ...pageScreen, visible: () => true }, async () => (await windowApi.mainVisible()) !== false || sess.wins.length > 0 || sess.panelWins.length > 0)
export const core = new AsnCore({
  transport, store: store('chats'), selfNode: info.node, windowName: info.window_name,
  isChatVisible: chatShownId, isActive: () => rosterScreen.visible(), screen: rosterScreen, network: pageNetwork,
  aliases: info.old_names,
  pollMs: info.poll_ms, rosterMs: info.roster_ms, backlogAfterMs: isPhone ? PHONE_BACKLOG_AFTER_MS : 0,
  log: m => console.info('[ASN]', m),
})
bindRustEvents(core.hub)   // Rust 事件從 core 訂閱（#2038）；橋只在有人訂閱時才向 Tauri 註冊
if (!info.shot) reloginWatch.attach(core.hub)   // 登入被清掉的事件（#2038 PR-3）
if (!info.shot) watchUpdateProgress(core.hub, { getUpd: () => upd, setUpd, withProgress })   // 更新下載進度（#2038 PR-2）
if (!info.shot) {
  void refreshRemoteUpd().then(scheduleRemoteUpd)
  rosterScreen.onVisibility(() => {
    if (rosterScreen.visible()) void refreshRemoteUpd().then(scheduleRemoteUpd)
    else scheduleRemoteUpd()
  })
}

// ---------- 群組（真人好友與群組）：群組在名單的「群組」分頁，點進去在對話分頁（整合）或對話視窗（分開）聊 ----------
// 群組對話用「假夥伴」接上既有的對話窗：id 是 room:<群組代號>。發言、讀取、同意／拒絕都走 Rust 指令並帶本人簽章
export const groupApi = createGroupApi(invoke)
const roomPollCounter = createRoomPollCounter()   // 群組輪詢本機計數（#2161 F3）：每分鐘一行 [ASN] 群組輪詢計數 寫進 ui.log
export const hub = createRoomHub({ counter: roomPollCounter, invoke, groupApi, selfNode: info.node, windowName: info.window_name, roomApi: roomsApi, photos: true, reactive, visible: rid => chatShownId(roomChatId(rid)), onRooms: r => reloginWatch.noteRooms(r), onFail: e => reloginWatch.noteError(e) })   // 只有正在看的群組才標已讀（背景分頁、視窗看不到都不標）
export const roomRows = computed(() => hub.rows())
export const roomsNote = computed(() => roomsNoteText(hub.st))   // 群組清單原位的說明（讀不到、或登入失效只列得出這台的群組）；正常時是空字串
export const roomFriends = computed(() => roomRows.value.map(r => ({ ...roomPseudoFriend(r), unread: r.unread })))
export const openedRooms = new Set()   // 開過的群組對話（整合模式的分頁、分開模式的視窗）：這些要持續讀新訊息
let uncoveredUnwatched = false
const readUncovered = () => {
  const id = ui.active
  if (coveredByList() || !id) return
  uncoveredUnwatched = !document.hasFocus()
  if (uncoveredUnwatched) return
  core.markRead(id === NOTICE_TAB ? NOTICE_ID : id)
  if (openedRooms.has(id)) void hub.read(roomIdOf(id)).then(() => { pushLog(id); sync() })
}
watch(coveredByList, readUncovered)
window.addEventListener('focus', () => { if (uncoveredUnwatched) readUncovered() })
export const rosterUnread = ref(false)

export const friends = ref([])
watch([() => friends.value, () => devPrefs.deviceRemoved], () => { const next = pruneRemoved(devPrefs.deviceRemoved, friends.value, { selfNode: info.node, cloudOnline: cloudOnline.value }); if (next.length !== devPrefs.deviceRemoved.length) devPrefs.deviceRemoved = next }, { deep: true })
export const nodeOrder = ref([])
export const asnBadge = node => deviceAsn(asnMap.value[node])
export const nodeFacts = ref({})   // 節點 → { createdMs, seenMs }（設備詳情辨認區）
export const nodeNames = ref({})   // 節點 → 後台記的設備名（名單每個成員的 name，沒有夥伴的設備也有）
export const asnMap = ref({})   // 節點 → 在線的 ASN 視窗（版本與狀態），名單設備分組標題旁的小綠點用
export const asnLastMap = ref({})
export const cloudOnline = ref([])   // 在線的雲端代理節點（#3147）：設備在線、隱藏、排序用
export const conn = ref('connecting')
export const rosterReady = ref(false)   // 名單讀到過了（新手引導卡要等這個，免得名單還沒到就說這台沒有視窗）
export const connWhy = ref('')   // conn 為 off 時的簡短原因（core.connReason）
// 獨立對話視窗的用量列要用的兩樣東西（#2708）：每位夥伴的帳號信箱（名單視窗查名冊算好）與自動交接次數上限；跟著名單快照一起送，對話視窗不另讀名冊
export const usageShare = ref({ accounts: {}, compactLimit: null })
export const unnumberedList = ref(null)   // 名單上在線、卻沒有夥伴代號的條目 [{ node, name }]（名單還沒載入前是 null）：它們沒辦法對話，通知分頁列出是哪幾位、在哪台電腦
// 別台電腦正連到這台的夥伴終端（Rust 的 term-being-viewed 事件，只有名單視窗訂閱；形狀見 lib/term/term-viewed.mjs）。
// 放在這裡是為了跟著名單快照（asn:state）一起送給獨立對話視窗：對話視窗晚於連線才開時，一開就拿得到目前有誰連著，不用等下一次變動
export const beingViewed = ref([])
export const pendingRows = ref([])   // 開窗中的暫時列（#3113）：chat-open 跟著 launchPending 寫進來；分頁與對話視窗點得進去
export const sync = () => {
  const s = core.snapshot()
  friends.value = s.friends
  nodeOrder.value = s.nodeOrder
  asnMap.value = s.asn ?? {}; asnLastMap.value = s.asnLast ?? {}; cloudOnline.value = s.cloudOnline ?? []
  nodeNames.value = s.nodeNames ?? {}
  nodeFacts.value = s.nodeFacts ?? {}
  conn.value = s.conn
  rosterReady.value = core.rosterLoaded === true
  rosterUnread.value = core.listFailed === true && core.rosterLoaded !== true
  connWhy.value = s.connWhy ?? ''
  unnumberedList.value = core.rosterLoaded === true ? (s.unnumberedList ?? []) : null
  localDismiss.prune({ keyless: keyless.loaded ? keyless : null, unnumberedList: unnumberedList.value })
  launchUnseen.roster(s.friends)
  emit('asn:state', { ...s, friends: [...s.friends, ...roomFriends.value, ...pendingRows.value], me: { ...me }, ui: { dpMode: lookNow.value.dpMode, bubble: lookNow.value.bubble, toolbar: ui.toolbar, collapsed: ui.collapsed }, usageAccounts: usageShare.value.accounts, compactLimit: usageShare.value.compactLimit, signedIn: reloginBar.signedIn, beingViewed: beingViewed.value })
}
let activityPrev = new Map()
export const activityTick = ref(0)
function refreshActivity() { activityPrev = activityRound(friends.value, { logOf: id => core.viewOf(id) ?? [], prev: activityPrev }); activityTick.value++ }
export const friendsAct = computed(() => { void activityTick.value; return withActivity(friends.value, activityPrev) })
watch(friends, refreshActivity)
setInterval(refreshActivity, 30_000)
export const logs = reactive({})
export const wideLogs = reactive({})
export const pushLog = id => {
  const room = isRoomChat(id)
  const wide = room ? hub.view(roomIdOf(id)) : core.viewOf(id)
  const l = room || id === NOTICE_ID ? wide : core.paneViewOf(id)
  logs[id] = l; wideLogs[id] = wide; emit('asn:log', { id, log: wide })
  if (room) emit('asn:room', { id, cards: hub.st.cards[roomIdOf(id)] ?? [], note: hub.st.note })
}
if (!info.shot) startForegroundReread({ screen: pageScreen, relogin: reloginWatch, releases, loadReleases: refreshReleases, syncReads: () => core.syncReads(), readPoll: isPhone })
const refillViewing = createViewingRefill({
  active: () => ui.active, covered: coveredByList, narrow: () => narrowNow().narrow,
  markRead: id => core.markRead(id), syncHistory: id => core.syncHistory(id), syncReads: () => core.syncReads(),
  readRoom: plan => hub.read(roomIdOf(plan.id)).then(() => { pushLog(plan.id); sync() }),
  pushLog, noticeId: NOTICE_ID,
})
if (!info.shot) wakeOnForeground(pageScreen, [refillViewing])
const roomBack = async (id, seq) => { const r = await hub.loadBack(roomIdOf(id), seq); pushLog(id); return r }
export const loadOlder = (id, opts) => (opts?.trim ? Promise.resolve({ more: true, added: 0, trimmed: !isRoomChat(id) && core.trimOlder(id) }) : isRoomChat(id) ? (Number.isInteger(opts?.toSeq) ? roomBack(id, opts.toSeq) : Promise.resolve({ more: false, added: 0 })) : core.loadOlder(id))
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
// 重抓群組列表，並更新開著的群組對話的新訊息與待主持人確認的卡片
const cardGate = createCardGate({ counter: roomPollCounter })
// 哪一聲門鈴要重抓群組清單（#2161 B1）：私信跳過、名單節流、其他照舊
export const roomBells = createRoomBellGate({ refresh: () => void refreshRooms('bell'), counter: roomPollCounter })
// 群組清單定時查詢（#2161）：定時器每分鐘叫 tick；視窗看不到時放慢到 5 分鐘（門鈴漏接時靠它補群組紅點），回到前景補查
export const roomsPace = createPacedQuery({ run: () => refreshRooms('timer'), shown: async () => { await rosterScreen.refresh(); return rosterScreen.visible() }, hiddenMs: 5 * 60_000 })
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
  sync()
}
