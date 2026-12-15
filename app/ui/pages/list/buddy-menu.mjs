// list.js 的「選單、操作對話框、開新夥伴送出與輪詢」（#2479 清債，只搬不改）：原本在 list.js 第 904～1213 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { plain } from '../../lib/chat/text.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import { opLineNote, runFor } from '../../lib/mobile/mobile-ops.mjs'
import { closeUnlessBusy } from '../../lib/core/dialog.mjs'
import { authApi } from '../../lib/core/tauri.mjs'
import { chatBarApi, launchApi, localTermApi, opsApi, partnerConsoleApi, partnerNoticeApi } from './ops-transport.mjs'
import { DISMISS_PENDING_KEY, applyLaunchStuck, dismissPending, resolvePending } from '../../lib/partner/partner.mjs'
import { loadEnvNotice } from '../../lib/notice/env-notice.mjs'
import {
  BUDDY_CONSOLE_LABEL, CONSOLE_QUERY_TIMEOUT_MS, consoleReq, engineForProfile, withTimeout
} from '../../lib/partner/partner-launch-ui.mjs'
import { placeMenu, placeSubmenu, submenuNext } from '../../lib/roster/menu-place.mjs'
import { createRowPress, rowPressBind } from '../../lib/roster/row-press.mjs'
import { winSize } from '../../lib/core/win-size.mjs'
import { createOpRunner, loadOpsContext } from '../../lib/partner/partner-ops-ui.mjs'
import { LAUNCH_TRACK_POLL_MS } from '../../lib/launch/launcher-poll.mjs'
import { dialogWatching } from '../../lib/launch/launch-stage.mjs'
import { initialOpsCtx, sharedWhy } from '../../lib/partner/partner-ops.mjs'
import { archiveResultText, runArchive, setForgetter } from '../../lib/partner/archive.mjs'
import {
  backgroundRestoreNoticeText, collectLaunchFailures, collectLaunchModelUsed, findBackgroundTimeouts,
  launchFailedNoticeText, shouldRestoreForeground
} from '../../lib/partner/partner-launch-notify.mjs'
import { canOfferModelSwitch, confirmText, copyManualCommand, createModelSwitcher, modelRecord, submitSwitch } from '../../lib/launch/model-switch.mjs'
import {
  WINDOW_LABEL, barSlots, consoleBlock, groupMenuItems, modelViaPartnerOp, partnerMenuItems
} from '../../lib/chat/actionbar.mjs'
import { pinMenuLabel } from '../../lib/chat/chat-pins.mjs'
import { computed, nextTick, reactive, ref, watch } from './boot.mjs'
import { bridge, chatPins, info, togglePinChat } from './startup-prefs.mjs'
import { asnMap, core, friends } from './core-roster.mjs'
import { isRoomChat } from '../../lib/mobile/mobile-rooms.mjs'
import {
  launchPending, launchTrack, launchersLoop, loadLaunchPrefs, loadPiSetup, refreshCliTools,
  showLaunchNotice, showLaunchOkToast
} from './launch-state.mjs'
import {
  closeLaunchPicker, launchPicker, launchPickerEl, launchPickerPos, openPartnerDlg, partnerDlg
} from './partner-dialog.mjs'

// ---- 從別處搬來的宣告（函式宣告會提升、位置不影響行為；放這裡是為了讓檔案之間的依賴只往前指）----
export async function openLaunchPicker(e) {
  closeBuddyMenu()
  const r = e?.currentTarget?.getBoundingClientRect?.()
  const origin = { x: r ? r.right - 4 : (e?.clientX ?? 0), y: r ? r.bottom + 2 : (e?.clientY ?? 0) }
  Object.assign(launchPickerPos, origin)
  launchPicker.value = true
  // 「＋」靠視窗右緣：右邊放不下就往左展開、夾在視窗內（#1531：建立／加入群組只剩這個入口，選單不能有一半在視窗外）
  await nextTick()
  const m = launchPickerEl.value?.getBoundingClientRect()
  if (m && launchPicker.value) Object.assign(launchPickerPos, placeMenu(origin, { w: m.width, h: m.height }, winSize()))
}

export const buddyMenu = ref('')
export const buddyMenuPos = reactive({ x: 0, y: 0 })
export const buddyMenuFriend = ref(null)
let buddyMenuOrigin = { x: 0, y: 0 }
export const buddyMenuEl = ref(null)   // 主選單、二級選單都放在 overflow 容器外面（position:fixed），位置由 lib/roster/menu-place.mjs 算（翻轉、夾在視窗內）
export const buddySubEl = ref(null)
export const buddyModelBtn = ref(null)
export const buddySubPos = reactive({ x: 0, y: 0, ready: false })
async function placeBuddyMenu() {
  await nextTick()
  const r = buddyMenuEl.value?.getBoundingClientRect()
  if (!r) return
  Object.assign(buddyMenuPos, placeMenu(buddyMenuOrigin, { w: r.width, h: r.height }, winSize()))
}
// 夥伴管理（詳情、改名、關閉視窗、換班接手、喚醒）：項目與判斷全部來自 lib/partner/partner-ops.mjs，和手機同一套
const opsCtx = reactive(initialOpsCtx())
let opsCtxAt = 0
export async function refreshOpsCtx() {
  if (Date.now() - opsCtxAt < 15000) return
  opsCtxAt = Date.now()
  const ctx = await loadOpsContext({ authStatus: () => authApi.status(), launchers: ids => launchApi.launchers(ids) })
  Object.assign(opsCtx, ctx)
  if (ctx.signedIn === null || !ctx.loaded) opsCtxAt = 0   // 查詢失敗不要擋住下一次重查
}
// 右鍵選單和對話上方大按鈕／「管理」用同一份項目與反灰規則（#539 第 7 點）：
// 前台／後台（或 ACP 模式）與切換模型＝barSlots 的第 2、3 格；其餘＝partnerMenuItems（key 去掉 p: 前綴）。
// 右鍵沒有大按鈕列，所以第 2 格不換成喚醒（wake:false），喚醒留在右鍵選單裡；對話頁的「管理」則拿掉喚醒（在第 2 格）
export const buddyOpsCtx = computed(() => ({ ...opsCtx, friends: friends.value, asn: asnMap.value }))
export const buddyOpItems = computed(() => partnerMenuItems(buddyMenuFriend.value, buddyOpsCtx.value).map(i => ({ ...i, key: i.key.slice(2) })))
export const opDlg = reactive({ open: false, op: '', friend: null, item: null, taken: [] })
export function openPartnerOp(it) {
  const f = buddyMenuFriend.value
  if (!f || !it?.ok) return
  closeBuddyMenu()
  if (it.key === DISMISS_PENDING_KEY && f.pending === true) { launchPending.value = dismissPending(launchPending.value, f.id); showResult('ok', '已移除這一列；夥伴如果還在跑，出現在名單時會自己回來。', { at: 'list' }); return }
  if (it.key === 'archive' || it.key === 'unarchive') { void setArchived(f, it.key === 'archive'); return }
  Object.assign(opDlg, { open: true, op: it.key, friend: f, item: it, taken: friends.value.filter(x => x && x.node === f.node && x.agent).map(x => String(x.agent)) })
}
export function openPartnerOpFor(friend, key) { buddyMenuFriend.value = friend; openPartnerOp({ key, ok: true, reason: '' }) }
// 封存／取消封存：記在帳號層（後台），立刻重新拉名單；結果用名單上方的一行字說明
// 使用者環境變數裡有看起來像金鑰的變數時的提醒（共用終端服務開著才有；只含變數名字）。查不到、舊版後端沒有這個命令都當沒有
// 顯示在設定頁終端區（settingsState.bridge.envNotice），不再放名單上方（#2425 PR-4）
// 值放在 bridge.envNotice，settingsState 組 bridge 物件時一起交給設定頁（list-bridge-fields 守這條）
void loadEnvNotice(localTermApi).then(t => { bridge.envNotice = t })
setInterval(() => void loadEnvNotice(localTermApi).then(t => { bridge.envNotice = t }), 10 * 60_000)
setForgetter(f => core.forgetFriend(f))
async function setArchived(f, archived) {
  const r = await runArchive(opsApi, f, archived)
  if (r.ok) await core.refreshRoster()
  showResult(r.ok ? 'ok' : 'fail', archiveResultText(f, r), { at: 'list' })
}
export function closeOpDlg() { opDlg.open = false }
// 夥伴操作的進度：對話框送出後收起，進度就地顯示在名單上方的提示列（#1800）；改名完成要讓釘選跟著換位址
export const chatOpenFor = { check: () => false }
export const chatOpenOf = ({ view, paneOnly, active }, id) => view === 'chat' && paneOnly !== 'list' && active === id
export const opRun = reactive({ runs: {} })
export const opRunner = createOpRunner({ api: opsApi, state: opRun, failAt: 'list', announce: f => !chatOpenFor.check(f.id), onRecord: e => { if (!isRoomChat(e.friendId)) core.addBarRecord(e.friendId, e.text, e.rid, e.look) }, onDone: d => onPartnerOpDone({ op: d.op, newName: d.input?.newName, friend: d.friend }) })
export const opNoteOf = id => opLineNote(runFor(opRun.runs, id))
export const onOpRun = opRunner.onRun(() => opDlg.friend)
// 喚醒找不到對話紀錄：關掉操作對話框，改開「新增夥伴」，預選原夥伴所在的電腦
export function launchNewFromOp(e) { closeOpDlg(); openPartnerDlg(e?.node || '') }
// 右鍵選單立刻出現（固定有「開啟對話」）；主控台切換項目先顯示「檢查中…」，查到才可按，逾時／查不到就停用
const buddyConsole = reactive({ state: 'none', visible: true, reason: '' })
// 「切換模型 ▸」：只有本機的 Claude 視窗會出現；查詢逾時或查不到就停用並說明原因（共用 lib/launch/model-switch.mjs，功能列 #40 也用它）
const modelSwitcher = createModelSwitcher({ transport: chatBarApi, log: m => console.info('[ASN]', m) })
export const buddyModel = reactive({ show: false, state: 'none', reason: '', current: '', items: [], open: false, st: null })
function resetBuddyModel() { Object.assign(buddyModel, { show: false, state: 'none', reason: '', current: '', items: [], open: false, st: null }) }
// 第 2、3 格（不是 AI 夥伴就沒有）：Claude 視窗的切換模型帶查詢結果（buddyModel），其他照查詢前的條件
export const buddySlots = computed(() => {
  const c = buddyMenuFriend.value
  if (!c || !buddyOpItems.value.length) return null
  const s = barSlots(c, { selfNode: info.node, api: true, wake: false, console: buddyConsole, ops: buddyOpsCtx.value, modelQuery: buddyModel.show ? buddyModel : null })
  // 右鍵的字固定不隨狀態改（「背景／前台切換」）；ACP 工作者和大按鈕一樣寫「ACP 模式」
  return { window: { ...s[1], label: s[1].label === WINDOW_LABEL.acp ? WINDOW_LABEL.acp : BUDDY_CONSOLE_LABEL }, model: s[2] }
})
export const buddyModelOp = computed(() => modelViaPartnerOp(buddyMenuFriend.value))   // ACP 工作者、pi 視窗：切換模型開對話框（ACP 輸入代號、pi 向 pi 查清單），不用子選單
export const buddySubEnabled = computed(() => Boolean(buddySlots.value?.model.ok) && !buddyModelOp.value && buddyModel.items.length > 0)
let buddySubTimer = null
watch([() => buddyOpItems.value.length, () => buddyConsole.state, () => buddyModel.show], () => { if (buddyMenu.value) void placeBuddyMenu() })
async function placeBuddySub() {
  Object.assign(buddySubPos, { x: 0, y: 0, ready: false })   // 先放回左上角再量：上一次的位置會把「靠右的剩餘寬度」壓窄，量到的寬度就不準
  await nextTick()
  const a = buddyModelBtn.value?.getBoundingClientRect()
  const r = buddySubEl.value?.getBoundingClientRect()
  if (!a || !r) return
  Object.assign(buddySubPos, placeSubmenu(a, { w: r.width, h: r.height }, winSize()), { ready: true })
}
// 二級選單：滑過（或點一下、鍵盤右鍵）在右側彈出，移開／選完／Esc 收起；移開有一點延遲，滑鼠從那一項移到子選單的途中不會收掉
export function subEvent(ev, delay = 0) {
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
export const buddyMenuView = computed(() => sharedWhy([
  ...(buddySlots.value ? [{ key: 'console', ok: buddySlots.value.window.ok, reason: buddySlots.value.window.reason }, { key: 'model', ok: buddySlots.value.model.ok, reason: buddySlots.value.model.reason }] : []),
  ...buddyOpItems.value,
]))
export const buddyModelItem = computed(() => ({ key: 'model', label: '切換模型', ok: Boolean(buddySlots.value?.model.ok), reason: buddySlots.value?.model.reason ?? '' }))
export const buddyWhyOf = key => buddyMenuView.value.rows.find(r => r.key === key)?.why ?? ''
export const buddyModelLabel = computed(() => '切換模型 ▸')
export const buddyModelWhy = computed(() => buddySlots.value?.model.reason ?? '')
export const modelDlg = reactive({ open: false, name: '', friendId: '', target: null, current: '', busy: false, error: '', manual: '', done: '', copied: false, st: null })
export const modelDlgText = computed(() => confirmText(modelDlg.name, modelDlg.current, modelDlg.target?.label ?? '', { ownWindow: Boolean(modelDlg.st?.raw?.ownWindow), viaPlugin: Boolean(modelDlg.st?.raw?.viaPlugin) }))
export function closeModelDlg() { closeUnlessBusy(modelDlg) }
const buddyConsoleState = () => buddyConsole.state
export function closeBuddyMenu() { clearTimeout(buddySubTimer); buddyMenu.value = ''; buddyMenuFriend.value = null; buddyConsole.state = 'none'; resetBuddyModel() }
async function loadBuddyModel(c) {
  buddyModel.state = 'checking'
  const st = await modelSwitcher.query(c.partnerId)
  if (buddyMenuFriend.value?.id !== c.id) return
  Object.assign(buddyModel, { state: st.state, reason: st.reason, current: st.current, items: st.items, st })
}
export function openModelConfirm({ friend, item, st }) {
  Object.assign(modelDlg, { open: true, name: friend.agent || friend.nick, friendId: friend.id, target: item, current: st.current, busy: false, error: '', manual: '', done: '', copied: false, st })
}
export function pickBuddyModel(item) {
  const c = buddyMenuFriend.value
  if (!c || item.disabled || item.checked || !buddyModel.st) return
  openModelConfirm({ friend: c, item, st: buddyModel.st })
  closeBuddyMenu()
}
export async function submitModelDlg() {
  const { friendId, name, st } = modelDlg, targetId = modelDlg.target.id
  await submitSwitch(modelDlg, () => modelSwitcher.run(st, targetId), r => {
    if (friendId && !isRoomChat(friendId)) core.addBarRecord(friendId, modelRecord(name, r).text, undefined, 'event')
  })
}
export const copyModelManual = () => copyManualCommand(modelDlg)
export const buddyMenuTitle = computed(() => plain(buddyMenuFriend.value?.nick ?? ''))   // 右鍵選單最上面：對話名稱
export const buddyPinLabel = computed(() => (buddyMenuFriend.value ? pinMenuLabel(chatPins.value, buddyMenuFriend.value.id) : '釘選'))
// 右鍵選單選了某一項：先記下選單的對象、關掉選單，再對那位做事（沒有對象就只關選單）
export function onBuddyMenuPick(act) {
  const c = buddyMenuFriend.value
  closeBuddyMenu()
  if (c) act(c)
}
export function buddyMenuTogglePin() { onBuddyMenuPick(c => togglePinChat(c.id)) }
// 群組列的右鍵選單（#1479）：名稱、釘選、邀請別人加入／加我的另一個 AI／成員與設定
export const roomMenu = ref(null)
export const roomMenuPos = reactive({ x: 0, y: 0 })
export const roomMenuEl = ref(null)
export const roomMenuItems = computed(() => groupMenuItems({ room: true }))
export const roomPinLabel = computed(() => (roomMenu.value ? pinMenuLabel(chatPins.value, roomMenu.value.chatId) : '釘選'))
export function closeRoomMenu() { roomMenu.value = null }
export async function openRoomMenu(room, e) {
  closeBuddyMenu(); closeLaunchPicker()
  const origin = { x: e?.clientX ?? 0, y: e?.clientY ?? 0 }
  Object.assign(roomMenuPos, origin)
  roomMenu.value = { chatId: room.chatId, name: room.name }
  await nextTick()
  const r = roomMenuEl.value?.getBoundingClientRect()
  if (r) Object.assign(roomMenuPos, placeMenu(origin, { w: r.width, h: r.height }, winSize()))
}
export function roomMenuTogglePin() { const m = roomMenu.value; closeRoomMenu(); if (m) togglePinChat(m.chatId) }
// 夥伴操作完成：對話鍵是夥伴代號，改名不換鍵，釘選與對話紀錄都不用搬，這裡不需要再做什麼
export function onPartnerOpDone() {}
export async function openBuddyMenu(c, e) {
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
  const q = await withTimeout(partnerConsoleApi?.partnerConsoleQuery(consoleReq(c, eng)), CONSOLE_QUERY_TIMEOUT_MS)
  if (buddyMenuFriend.value?.id !== c.id) return
  if (q?.can_toggle ?? q?.canToggle) {
    buddyConsole.state = 'toggle'
    buddyConsole.visible = Boolean(q.visible)
  } else {
    buddyConsole.state = 'none'
    buddyConsole.reason = String(q?.reason || '')
  }
}
const listRowPress = createRowPress({ onLong: (t, at) => (t.room ? openRoomMenu(t.room, at) : openBuddyMenu(t.friend, at)) })
export const listRowPressOf = t => rowPressBind(listRowPress, t)
export async function toggleBuddyConsole() {
  const c = buddyMenuFriend.value
  if (!c || buddyConsole.state !== 'toggle') return
  if (!buddySlots.value?.window.ok) return
  const eng = c.engine || engineForProfile(c.launchProfile || 'claude')
  const nextVis = !buddyConsole.visible
  try {
    const r = await partnerConsoleApi?.partnerConsoleSet({ ...consoleReq(c, eng), visible: nextVis })
    if (r?.ok) buddyConsole.visible = Boolean(r.visible)
  } catch (e) { console.info('[ASN] 主控台切換', e.message) }
  closeBuddyMenu()
}
async function pollLaunchResults() {
  if (launchTrack.value.length) {
    try {
      const ids = launchTrack.value.map(t => t.id)
      const trackSnap = launchTrack.value
      const body = await launchApi.launchers(ids)
      launchPending.value = applyLaunchStuck(launchPending.value, trackSnap, body?.launches ?? [])
      const rows = (body?.launches ?? []).filter(r => launchTrack.value.some(t => t.id === r.id) && !dialogWatching(partnerDlg, r.id))
      for (const fail of collectLaunchFailures(rows, trackSnap)) {
        console.info('[ASN] 開新夥伴失敗', fail.detail)
        showLaunchNotice(launchFailedNoticeText(fail.name, fail.detail))
      }
      // 開好了而且那台回報了實際用的型號：用不打斷操作的右下角提示告訴使用者（沒回報就不講型號，不拿選的值頂替）
      for (const ok of collectLaunchModelUsed(rows, trackSnap)) showLaunchOkToast(ok)
      // 已經有結果（開好或失敗）的追蹤項目從清單拿掉
      for (const row of rows) {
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
      try { watching = (await partnerNoticeApi?.partnerNoticesActive()) === true } catch { /* 查不到當成沒在跑，照舊切前台 */ }
      let alerts = []   // 讀畫面監看目前的判斷結果（名字＋代號）
      if (watching) { try { alerts = await partnerNoticeApi?.partnerNotices() ?? [] } catch { /* 查不到就不切前台 */ } }
      if (!shouldRestoreForeground({ watching, alerts, name: p.agent })) { console.info('[ASN] 背景啟動逾時但後端沒看到信任框，不切前台', p.agent); return }
      if (!watching) console.info('[ASN] 讀畫面這次沒在跑，照舊切前台', p.agent)
      const eng = engineForProfile(p.launchProfile || 'claude')
      let r = null
      try { r = await partnerConsoleApi?.partnerConsoleSet({ engine: eng, name: p.agent, launching: true, visible: true }) } catch (e) { r = { reason: e?.message ?? e } }
      console.info(r?.ok ? '[ASN] 背景啟動卡在「信任此資料夾」，已改為前台顯示' : '[ASN] 背景啟動卡在「信任此資料夾」，沒能改為前台顯示', String(r?.reason ?? ''))
      showLaunchNotice(backgroundRestoreNoticeText(p.agent, r?.ok === true))
    })().catch(() => {})
  }
  launchPending.value = still
}
void refreshCliTools()
void launchersLoop()
void loadLaunchPrefs()
void loadPiSetup()
setInterval(() => void pollLaunchResults(), LAUNCH_TRACK_POLL_MS)   // 只在有剛開的夥伴要追進度時才查
