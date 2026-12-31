import { plain } from '../../lib/chat/text.mjs'
import { opLineNote, runFor } from '../../lib/mobile/mobile-ops.mjs'
import { closeUnlessBusy } from '../../lib/core/dialog.mjs'
import { focusMenu, openedByKey } from '../../lib/core/menu-keys.mjs'
import { authApi } from '../../lib/core/tauri.mjs'
import { chatBarApi, launchApi, localTermApi, opDialogApi, opsApi, partnerNoticeApi } from './ops-transport.mjs'
import { DISMISS_PENDING_KEY, applyLaunchStuck, dismissPending, resolvePending, settlePending } from '../../lib/partner/partner.mjs'
import { loadEnvNotice } from '../../lib/notice/env-notice.mjs'
import { placeMenu } from '../../lib/roster/menu-place.mjs'
import { createRowPress, rowPressBind } from '../../lib/roster/row-press.mjs'
import { winSize } from '../../lib/core/win-size.mjs'
import { createOpRunner, loadOpsContext, makeOpRun, pageFlights } from '../../lib/partner/partner-ops-ui.mjs'
import { LAUNCH_TRACK_POLL_MS } from '../../lib/launch/launcher-poll.mjs'
import { dialogWatching } from '../../lib/launch/launch-stage.mjs'
import { termUnnamed } from '../../lib/mobile/mobile-launch.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { initialOpsCtx, opNeverWorks, sharedWhy } from '../../lib/partner/partner-ops.mjs'
import { setForgetter } from '../../lib/partner/archive.mjs'
import { NOTE_KEY } from '../../lib/partner/partner-note.mjs'
import {
  collectLaunchFailures, collectLaunchModelUsed, findInvisibleLaunchTimeouts,
  launchFailedNoticeText, shouldActOnLaunchTimeout, termServiceTrustNoticeText
} from '../../lib/partner/partner-launch-notify.mjs'
import { bindSwitchAsk, modelRoute } from '../../lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../lib/launch/model-switchers.mjs'
import {
  barSlots, groupMenuItems, partnerMenuItems
} from '../../lib/chat/actionbar.mjs'
import { arrangeMenu } from '../../lib/partner/partner-menu.mjs'
import { pinMenuItem } from '../../lib/chat/chat-pins.mjs'
import { computed, nextTick, reactive, ref, watch } from './boot.mjs'
import { bridge, chatPins, info, togglePinChat } from './startup-prefs.mjs'
import { asnMap, chatGone, core, friends } from './core-roster.mjs'
import { isRoomChat } from '../../lib/mobile/mobile-rooms.mjs'
import { openProjectPick } from './project-menu.mjs'
import {
  launchPending, launchTrack, launchersLoop, loadLaunchPrefs, loadPiSetup, refreshCliTools,
  showLaunchNotice, showLaunchOkToast
} from './launch-state.mjs'
import { sinceMs } from '../../lib/core/paced-query.mjs'
import {
  closeLaunchPicker, launchPicker, launchPickerEl, launchPickerFrom, launchPickerPos, openPartnerDlg, partnerDlg
} from './partner-dialog.mjs'

export async function openLaunchPicker(e) {
  closeBuddyMenu()
  launchPickerFrom.el = e?.currentTarget ?? null
  const r = e?.currentTarget?.getBoundingClientRect?.()
  const origin = { x: r ? r.right - 4 : (e?.clientX ?? 0), y: r ? r.bottom + 2 : (e?.clientY ?? 0) }
  Object.assign(launchPickerPos, origin)
  launchPicker.value = true
  // 「＋」靠視窗右緣：右邊放不下就往左展開、夾在視窗內（#1531：建立／加入群組只剩這個入口，選單不能有一半在視窗外）
  await nextTick()
  const m = launchPickerEl.value?.getBoundingClientRect()
  if (m && launchPicker.value) Object.assign(launchPickerPos, placeMenu(origin, { w: m.width, h: m.height }, winSize()))
  if (openedByKey(e)) focusMenu(launchPickerEl.value)
}

export const buddyMenu = ref('')
export const buddyMenuPos = reactive({ x: 0, y: 0 })
export const buddyMenuFriend = ref(null)
let buddyMenuOrigin = { x: 0, y: 0 }
export const buddyMenuEl = ref(null)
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
  if (sinceMs(opsCtxAt, Date.now()) < 15000) return
  opsCtxAt = Date.now()
  const ctx = await loadOpsContext({ authStatus: () => authApi.status(), launchers: ids => launchApi.launchers(ids) })
  Object.assign(opsCtx, ctx)
  if (ctx.signedIn === null || !ctx.loaded) opsCtxAt = 0
}
export const buddyOpsCtx = computed(() => ({ ...opsCtx, friends: friends.value, asn: asnMap.value }))
export const buddyOpItems = computed(() => partnerMenuItems(buddyMenuFriend.value, buddyOpsCtx.value).map(i => ({ ...i, key: i.key.slice(2) })))
export const noteDlg = reactive({ open: false, friend: null })
export const opDlg = reactive({ open: false, op: '', friend: null, item: null, taken: [] })
export function openPartnerOp(it) {
  const f = buddyMenuFriend.value
  if (!f || !it?.ok) return
  closeBuddyMenu()
  if (it.key === 'model' && modelRoute(f, info.node) !== 'op') { Object.assign(modelPick, { open: true, friend: f, busy: false }); return }
  if (it.key === DISMISS_PENDING_KEY && f.pending === true) { launchPending.value = dismissPending(launchPending.value, f.id); return }
  if (it.key === 'archive' || it.key === 'unarchive') { void setArchived(f, it.key === 'archive'); return }
  if (it.key === NOTE_KEY) { Object.assign(noteDlg, { open: true, friend: f }); return }
  Object.assign(opDlg, { open: true, op: it.key, friend: f, item: it, taken: friends.value.filter(x => x && x.node === f.node && x.agent).map(x => String(x.agent)) })
}
export function openPartnerOpFor(friend, key) { buddyMenuFriend.value = friend; openPartnerOp({ key, ok: true, reason: '' }) }
void loadEnvNotice(localTermApi).then(t => { bridge.envNotice = t })
setInterval(() => void loadEnvNotice(localTermApi).then(t => { bridge.envNotice = t }), 10 * 60_000)
setForgetter(f => core.forgetFriend(f))
export function closeOpDlg() { opDlg.open = false }
export function closeNoteDlg() { noteDlg.open = false }
export const opRun = reactive({ runs: {} })
export const opRunner = createOpRunner({ api: opsApi, state: opRun, flights: pageFlights, run: makeOpRun({ onArchived: async r => { if (r.ok) await core.refreshRoster() } }), onRecord: e => { if (!isRoomChat(e.friendId)) core.addBarRecord(e.friendId, e.text, e.rid, e.look) }, onDone: d => onPartnerOpDone({ op: d.op, newName: d.input?.newName, friend: d.friend }) })
async function setArchived(f, archived) {
  await opRunner.start(f, archived ? 'archive' : 'unarchive', {})
}
export const opNoteOf = id => opLineNote(runFor(opRun.runs, id))
export const onOpRun = opRunner.onRun(() => opDlg.friend)
export async function handoverFromCard(friend, e) {
  await refreshOpsCtx()
  if (partnerMenuItems(friend, buddyOpsCtx.value).find(i => i.key === 'p:handover')?.ok) openPartnerOpFor(friend, 'handover')
  else void openBuddyMenu(friend, e)
}
export function launchNewFromOp(e) { closeOpDlg(); openPartnerDlg(e?.node || '') }
export const modelPick = reactive({ open: false, friend: null, busy: false })
export const modelSwitcher = computed(() => modelSwitcherFor(modelPick.friend, { selfNode: info.node, api: opDialogApi, local: chatBarApi }))
export const onModelRun = opRunner.onRun(() => modelPick.friend)
export function closeModelPick() { closeUnlessBusy(modelPick) }
bindSwitchAsk(watch, modelPick, () => friends.value.find(f => f.id === modelPick.friend?.id))
export function onModelRecord(e) { if (e.friendId && !isRoomChat(e.friendId)) core.addBarRecord(e.friendId, e.text, undefined, e.look) }
export const buddySlots = computed(() => {
  const c = buddyMenuFriend.value
  if (!c || !buddyOpItems.value.length || opNeverWorks('model', c, buddyOpsCtx.value)) return null
  const s = barSlots(c, { selfNode: info.node, api: true, ops: buddyOpsCtx.value })
  return { model: s[2] }
})
watch(() => buddyOpItems.value.length, () => { if (buddyMenu.value) void placeBuddyMenu() })
export const buddyMenuView = computed(() => sharedWhy(arrangeMenu([
  ...(buddySlots.value ? [{ key: 'model', ok: buddySlots.value.model.ok, reason: buddySlots.value.model.reason }] : []),
  ...buddyOpItems.value,
], { afterChat: true })))
export const buddyModelItem = computed(() => ({ key: 'model', label: '切換模型', ok: Boolean(buddySlots.value?.model.ok), reason: buddySlots.value?.model.reason ?? '' }))
export const buddyWhyOf = key => buddyMenuView.value.rows.find(r => r.key === key)?.why ?? ''
export function closeBuddyMenu() { buddyMenu.value = ''; buddyMenuFriend.value = null }
export const buddyMenuTitle = computed(() => plain(buddyMenuFriend.value?.nick ?? ''))
export const buddyPin = computed(() => (buddyMenuFriend.value ? pinMenuItem(chatPins.value, buddyMenuFriend.value.id, chatGone()) : { label: '釘選', ok: true, why: '' }))
export function onBuddyMenuPick(act) {
  const c = buddyMenuFriend.value
  closeBuddyMenu()
  if (c) act(c)
}
export function buddyMenuTogglePin() { if (buddyPin.value.ok) onBuddyMenuPick(c => togglePinChat(c.id, chatGone())) }
export function buddyMenuProject() { onBuddyMenuPick(c => openProjectPick(c.id, buddyMenuPos)) }
export const roomMenu = ref(null)
export const roomMenuPos = reactive({ x: 0, y: 0 })
export const roomMenuEl = ref(null)
export const roomMenuItems = computed(() => groupMenuItems({ room: true, guest: roomMenu.value?.guest === true }))
export const roomPin = computed(() => (roomMenu.value ? pinMenuItem(chatPins.value, roomMenu.value.chatId, chatGone()) : { label: '釘選', ok: true, why: '' }))
export function closeRoomMenu() { roomMenu.value = null }
export async function openRoomMenu(room, e) {
  closeBuddyMenu(); closeLaunchPicker()
  const origin = { x: e?.clientX ?? 0, y: e?.clientY ?? 0 }
  Object.assign(roomMenuPos, origin)
  roomMenu.value = { chatId: room.chatId, name: room.name, guest: room.guest === true }
  await nextTick()
  const r = roomMenuEl.value?.getBoundingClientRect()
  if (r) Object.assign(roomMenuPos, placeMenu(origin, { w: r.width, h: r.height }, winSize()))
}
export function roomMenuTogglePin() { if (!roomPin.value.ok) return; const m = roomMenu.value; closeRoomMenu(); if (m) togglePinChat(m.chatId, chatGone()) }
export function roomMenuProject() { const m = roomMenu.value; closeRoomMenu(); if (m) openProjectPick(m.chatId, roomMenuPos) }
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
}
const listRowPress = createRowPress({ onLong: (t, at) => (t.room ? openRoomMenu(t.room, at) : openBuddyMenu(t.friend, at)) })
export const listRowPressOf = t => rowPressBind(listRowPress, t)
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
      for (const row of rows.filter(termUnnamed)) showLaunchNotice({ title: t('launch.term_unnamed_title'), body: row.detail })
      for (const ok of collectLaunchModelUsed(rows, trackSnap)) showLaunchOkToast(ok)
      for (const row of rows) {
        if (row.status === 'ok' || row.status === 'failed') {
          launchTrack.value = launchTrack.value.filter(t => t.id !== row.id)
        }
      }
    } catch { /* 略過 */ }
  }
  const still = resolvePending(launchPending.value, friends.value)
  const now = Date.now()
  for (const p of findInvisibleLaunchTimeouts(launchPending.value, still, now, info.node)) {
    p.trustRestored = true
    void (async () => {
      let watching = false
      try { watching = (await partnerNoticeApi?.partnerNoticesActive()) === true } catch {}
      if (!shouldActOnLaunchTimeout({ watching })) { console.info('[ASN] 啟動逾時但讀畫面在跑，交給它提醒', p.agent); return }
      console.info('[ASN] 讀畫面這次沒在跑，照舊通知', p.agent)
      showLaunchNotice(termServiceTrustNoticeText(p.agent, p.launchProfile))
    })().catch(() => {})
  }
  launchPending.value = still
}
watch(friends, () => settlePending(launchPending, friends.value))
watch(friends, () => opRunner.resume(friends.value), { immediate: true })
void refreshCliTools()
void launchersLoop()
void loadLaunchPrefs()
void loadPiSetup()
setInterval(() => void pollLaunchResults(), LAUNCH_TRACK_POLL_MS)   // 只在有剛開的夥伴要追進度時才查
