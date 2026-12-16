// list.js 的「分頁、廣告、終端對話、接手、權限」（#2479 清債，只搬不改）：原本在 list.js 第 1466～1758 行。
// 不 import list.js（互相 import 載入會卡住）；前面的段落由各檔 import 進來，後面的段落與主檔再從這裡 import。
import { ADS, normalizeTab, pickAds } from '../../lib/roster/tabs.mjs'
import { pageTabs, withTabDim } from '../../lib/roster/dims.mjs'
import { closeChatTab, openChatTab } from '../../lib/roster/ctabs.mjs'
import {
  TERM_CLOSE_KEY, closeTermRun, termBarBlocked, termCloseTitle, termManageItems, composerView,
  screenText, termFriendId, termFriends, termIdOf, timelineAdd, timelineSet
} from '../../lib/term/term-chat.mjs'
import { createPartnerNoticePoller, noticeStillFor, permissionView } from '../../lib/partner/partner-notice.mjs'
import { createHold } from '../../lib/notice/hold-press.mjs'
import { closeUnlessBusy } from '../../lib/core/dialog.mjs'
import { launchApi, launchSetupApi, localTermApi, partnerNoticeApi } from './ops-transport.mjs'
import { isPhone } from '../../shells/current-shell.mjs'
import { createAutoResumePoller } from '../../lib/launch/auto-resume.mjs'
import {
  UNLOCK_TEXT, adoptRequest, answerRequest, candidateRows, createTermPoller, promptKey, sendConfirmView,
  sendDraftView, sendRequest, sentText, trackHeld, unlockRequest, willSendText
} from '../../lib/term/term-panel.mjs'
import { plainMessage, termRemoteErrorText } from '../../lib/notice/plain-errors.mjs'
import { termRemoteApi, trayApi, shellApi } from '../../lib/core/tauri.mjs'
import { MODEL_CATALOG, pendingFriend, withLaunchId } from '../../lib/partner/partner.mjs'
import { bumpRecentCwd } from '../../lib/launch/launch-prefs.mjs'
import { foregroundOnlyProfile, submitDisplayMode } from '../../lib/partner/partner-launch-ui.mjs'
import { existingPartnerNoticeText, initialMessageDropped, modelNotAppliedNoticeText, sendFirstMessageOrNotice } from '../../lib/partner/partner-launch-notify.mjs'
import { resolveNewTyped, resolveTyped } from '../../lib/partner-id.mjs'
import { piLaunchArgs } from '../../lib/launch/pi-models.mjs'
import { FAIL_PREFIX, MODEL_PICK_ERR, buildLaunchRequest as remoteLaunchRequest, launchProgressView } from '../../lib/mobile/mobile-launch.mjs'
import { cancelLaunch, trackLaunch } from '../../lib/mobile/launch-track.mjs'
import { isFinalLaunch, withReached } from '../../lib/launch/launch-stage.mjs'
import { localLaunchRequest } from '../../lib/launch/auto-run.mjs'
import { deviceNameOf } from '../../lib/device/device-known.mjs'
import { computed, reactive, ref, watch } from './boot.mjs'
import { devPrefs, info, savedMe } from './startup-prefs.mjs'
import {
  cloudOnline, core, dims, enterChatPane, friends, friendsAct, launchUnseen, nodeNames, nodeOrder, roomsPace, setRailTabNow, sync, ui
} from './core-roster.mjs'
import {
  closeLaunchNotice, launchNotice, launchPending, launchPrefs, launchTrack, launchersPace, refreshKnown, remoteLaunchers, replacePace,
  saveLaunchPrefs, showLaunchNotice
} from './launch-state.mjs'
import { listScreen } from './list-screen.mjs'
import { wakeOnForeground } from '../../lib/core/paced-query.mjs'
import {
  closeLaunchPicker, closePartnerDlg, dlgAuto, dlgRemoteLauncher, dlgRow, launchModelPick,
  partnerCanRun, partnerDlg, partnerDisplayDisabled, partnerInTermService, partnerShowDisplay, piChoice, piInfo
} from './partner-dialog.mjs'
import { openChat, setSetRailTab } from './chat-open.mjs'

// ---- 從別處搬來的宣告（函式宣告會提升、位置不影響行為；放這裡是為了讓檔案之間的依賴只往前指）----
export async function submitPartnerDlg() {
  partnerDlg.error = ''
  if (!partnerDlg.name.trim() || !partnerDlg.cwd) { partnerDlg.error = '請填名字與工作資料夾'; return }
  if (!partnerCanRun.value) { partnerDlg.error = dlgAuto.value.why || '這個廠牌現在不能開'; return }
  partnerDlg.busy = true
  paintSeq++
  const mode = MODEL_CATALOG.find(m => m.profileId === partnerDlg.profile)?.mode ?? 'window'
  const foregroundOnly = foregroundOnlyProfile(partnerDlg.profile)
  const display = submitDisplayMode({ showChoice: !foregroundOnly && partnerShowDisplay.value, choiceDisabled: partnerDisplayDisabled.value, chosen: partnerDlg.display })
  const pend = pendingFriend({ node: partnerDlg.node, device: partnerDlg.deviceLabel, name: partnerDlg.name.trim(), profileId: dlgAuto.value.profile || partnerDlg.profile, mode, launchDisplay: display, inTermService: partnerInTermService.value })
  launchPending.value = [...launchPending.value, pend]
  const beforeIds = [...core.friends.keys()]
  let existingHit = false
  let noticed = false
  try {
    if (partnerDlg.node === info.node) {
      if (partnerShowDisplay.value && !partnerDisplayDisabled.value) {
        launchPrefs.launchDisplay = display === 'background' ? 'background' : 'foreground'
        void saveLaunchPrefs()
      }
      // 經 pi：一律用 pi 的啟動設定，帶這次查到清單裡的提供者與模型（piLaunchArgs 驗過才送，清單外的不送）
      const viaPi = dlgAuto.value.run === 'pi' ? piLaunchArgs(dlgRow.value?.id, partnerDlg.piModel || piChoice.value.defaultModel, piInfo.models, piInfo.providers) : null
      if (dlgAuto.value.run === 'pi' && !viaPi) throw new Error('pi 的模型清單裡沒有這個模型，請重新選一次')
      const request = localLaunchRequest(dlgAuto.value, { name: partnerDlg.name, cwd: partnerDlg.cwd, display, firstMessage: partnerDlg.firstMessage, foregroundOnly, model: launchModelPick.value, viaPi })
      showPartnerProgress(launchProgressView(null, false))
      const opened = await launchSetupApi.partnerLaunchLocal(request)
      if (typeof opened?.in_term_service === 'boolean') pend.launchInTermService = opened.in_term_service
      if (opened?.existing) {
        existingHit = true
        launchPending.value = launchPending.value.filter(p => p.id !== pend.id)
        showLaunchNotice(existingPartnerNoticeText(partnerDlg.name, opened.reason, initialMessageDropped(opened, request, partnerDlg.firstMessage), opened.model_note, opened.hint))
      } else if (opened?.note || opened?.model_note) {
        noticed = true
        showLaunchNotice(opened.note ? modelNotAppliedNoticeText(partnerDlg.name, opened.model_note, { title: '已改用一般終端', body: opened.note }) : modelNotAppliedNoticeText(partnerDlg.name, opened.model_note))
      }
    } else {
      if (partnerDlg.model && !launchModelPick.value) throw new Error(MODEL_PICK_ERR)
      const body = remoteLaunchRequest({ node: partnerDlg.node, profile: partnerDlg.profile, name: partnerDlg.name, cwd: partnerDlg.cwd, first: partnerDlg.firstMessage, piModel: partnerDlg.piModel }, { run: dlgAuto.value.run, row: dlgRow.value, launcher: dlgRemoteLauncher.value, model: launchModelPick.value })
      if (!body) throw new Error('那台的 pi 模型清單裡沒有這個模型，請重新選一次')
      const r = await launchApi.launch(body)
      if (!r?.id) throw new Error('送出失敗')
      launchPending.value = withLaunchId(launchPending.value, pend.id, r.id)
      launchTrack.value = [...launchTrack.value, { id: r.id, node: partnerDlg.node, name: partnerDlg.name.trim(), profile: partnerDlg.profile, model: body.model ?? '', pendingId: pend.id }]
      showPartnerProgress({ ...launchProgressView(null, false), canCancel: true }, r.id)
      followPartnerLaunch({ id: r.id, node: partnerDlg.node, name: partnerDlg.name.trim(), model: body.model ?? '', canCancel: true, pendingId: pend.id }, launchApi)
    }
    if (partnerDlg.node === info.node) Object.assign(launchPrefs, bumpRecentCwd(launchPrefs, partnerDlg.cwd))
    void saveLaunchPrefs()
    if (partnerDlg.node === info.node) {
      if (existingHit || noticed) closePartnerDlg()
      else {
        showPartnerProgress(launchProgressView({ status: 'ok' }, false))
        followPartnerLaunch({ id: LOCAL_LAUNCH_ID, node: partnerDlg.node, name: partnerDlg.name.trim(), model: '' }, { launchers: async () => ({ launches: [{ id: LOCAL_LAUNCH_ID, status: 'ok' }] }) })
      }
    }
    if (partnerDlg.node === info.node && !foregroundOnly && !existingHit && partnerDlg.firstMessage.trim()) {
      const first = { node: partnerDlg.node, name: partnerDlg.name.trim(), text: partnerDlg.firstMessage.trim() }
      setTimeout(() => {
        const target = resolveNewTyped([...core.friends.values()], first.node, first.name, beforeIds)
        void sendFirstMessageOrNotice({ target, name: first.name, text: first.text, send: (id, text) => core.send(id, text), show: showLaunchNotice })
      }, 8000)
    }
  } catch (e) {
    launchPending.value = launchPending.value.filter(p => p.id !== pend.id)
    if (partnerDlg.progress) showPartnerProgress({ phase: 'failed', text: `${FAIL_PREFIX}${plainMessage(e)}` })
    else partnerDlg.error = plainMessage(e)
    partnerDlg.open = true
  } finally { partnerDlg.busy = false }
}

const LOCAL_LAUNCH_ID = 'local'
let followSeq = 0
let paintSeq = 0
function showPartnerProgress(view, id = partnerDlg.progress?.id ?? '') {
  const { phase, text, ...rest } = view
  partnerDlg.progress = { ...withReached(partnerDlg.progress, { vphase: phase, text, stopped: false, canCancel: false, cancelling: false, ...rest }), id }
}
function dropCancelledLaunch(id, pendingId) {
  launchTrack.value = launchTrack.value.filter(x => x.id !== id)
  launchPending.value = launchPending.value.filter(x => x.id !== pendingId && x.launchId !== id)
}
function followPartnerLaunch(t, api) {
  const run = ++followSeq
  const paint = paintSeq
  const alive = () => run === followSeq
  const showing = () => alive() && paint === paintSeq && partnerDlg.open && !!partnerDlg.progress
  let stopped = false
  launchUnseen.started()
  void trackLaunch(t, {
    api, friends: () => friends.value, launcherOf: () => remoteLaunchers.value[t.node],
    refreshRoster: () => core.refreshRoster(), alive,
    onUpdate: v => {
      if (showing()) partnerDlg.progress = { ...withReached(partnerDlg.progress, v), id: partnerDlg.progress.id }
      stopped = v.stopped === true
      if (v.vphase === 'cancelled') dropCancelledLaunch(t.id, t.pendingId)
      else if (showing() && isFinalLaunch(v.vphase)) launchTrack.value = launchTrack.value.filter(x => x.id !== t.id)
    },
  }).then(appeared => {
    if (appeared === 'cancelled') return
    if (!appeared) { if (alive()) launchUnseen.gaveUp(t, { stopped, watching: showing(), friends: friends.value }); return }
    if (showing()) partnerDlg.friendId = resolveTyped([...core.friends.values()], t.node, t.name, { live: true })?.id ?? ''
  })
}
async function cancelPartnerLaunch() {
  const progress = partnerDlg.progress
  if (!progress?.id || !progress.canCancel || progress.cancelling) return
  const id = progress.id
  const track = launchTrack.value.find(t => t.id === id)
  const node = track?.node ?? partnerDlg.node
  const name = track?.name ?? partnerDlg.name.trim()
  const pendingId = track?.pendingId
  followSeq++
  const r = await cancelLaunch({ id, node, name, stuck: progress.stuck ?? '', stopped: progress.stopped, vphase: progress.vphase }, {
    api: launchApi, friends: () => friends.value, refreshRoster: () => core.refreshRoster(),
    alive: () => true,
    onUpdate: v => {
      if (partnerDlg.progress?.id === id) partnerDlg.progress = { ...withReached(partnerDlg.progress, v), id }
      if (v.vphase === 'cancelled') dropCancelledLaunch(id, pendingId)
    },
  })
  if ((r === 'refused' || r === 'error') && partnerDlg.progress?.id === id && !partnerDlg.progress.stopped && !isFinalLaunch(partnerDlg.progress.vphase)) {
    void followPartnerLaunch({ id, node, name, model: track?.model ?? '', canCancel: true, pendingId }, launchApi)
  }
}
export function partnerAct(a) {
  if (a === 'cancel') { void cancelPartnerLaunch(); return }
  if (a === 'view') {
    const pendingId = launchTrack.value.find(t => t.id === partnerDlg.progress?.id)?.pendingId
    closePartnerDlg()
    if (pendingId) void openChat(pendingId)
    return
  }
  if (a === 'retry') { followSeq++; Object.assign(partnerDlg, { progress: null, step: 3, error: '' }); return }
  const id = partnerDlg.friendId
  closePartnerDlg()
  if (a === 'chat' && id && core.friends.get(id)) void openChat(id)
}

// 設定頁改「分頁依」：分組若撞到自動換成剩下兩個裡的第一個
export const setTabDim = v => Object.assign(dims, withTabDim(dims, v))
// 這台設備的名字（#1388）：後台的設備名，和別台看到的同一個；名單還沒讀到就先用視窗名
export const selfDeviceName = computed(() => deviceNameOf(info.node, { nodeNames: nodeNames.value, friends: friends.value, fallback: info.window_name }) || info.window_name)
export const pages = computed(() => pageTabs(friendsAct.value, dims.tabDim, { selfNode: info.node, selfName: selfDeviceName.value, nodeNames: nodeNames.value, nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, shown: devPrefs.deviceShown, removed: devPrefs.deviceRemoved, cloudOnline: cloudOnline.value }))

// 起始頁籤：平常是設備維度的本機；--shot 可用設定檔的 shotTab 指定固定頁籤（舊版已拿掉的通知紀錄頁籤或任何不認得的值都忽略）
const startTab = info.shot ? normalizeTab(savedMe.shotTab) : ''
export const shotTab = ref(startTab || (dims.tabDim === 'device' ? info.node : ''))
setSetRailTab(key => { shotTab.value = key })
setRailTabNow(() => shotTab.value)
export const adI = ref(0)
export const ads = ref(isPhone ? [] : ADS)
export const pageFail = reactive({})
const refreshAds = async () => {
  if (isPhone) return
  if (info.shot) return
  try {
    const next = pickAds(await trayApi.adsFetch(), null)
    if (next) { ads.value = next; for (const k of Object.keys(pageFail)) delete pageFail[k]; if (adI.value >= next.length) adI.value = 0 }
  } catch { /* 抓不到就沿用目前的 */ }
}
void refreshAds()
setInterval(() => void refreshAds(), 6 * 3600_000)
// ---------- 終端（電腦版）：清單與「等你回答」的提示框 ----------
// 只列清單與提示框，不渲染終端內容（畫面由 WezTerm 視窗自己顯示）。遇到要使用者授權或選擇的提示：只跳出提示，
// 使用者先選一個選項、再按「送出」才呼叫 term_answer（termConfirm 是唯一呼叫處）；絕不自動代答、沒有預設選項。
export const terms = reactive({ rows: [], open: false, dismissed: {}, selected: 0, busy: false, error: '', note: '' })
export const termPrompt = computed(() => {
  for (const r of terms.rows) {
    if (!r.prompt) continue
    const key = promptKey(r.id, r.prompt)
    if (!terms.dismissed[key]) return { row: r, key, pv: r.prompt }
  }
  return null
})
export const termWill = computed(() => willSendText(termPrompt.value?.pv, terms.selected))
watch(() => termPrompt.value?.key, () => { terms.selected = 0; terms.error = ''; terms.note = '' })
watch(() => termPrompt.value, p => {
  if (!p?.row?.id || !p.pv) return
  const req = answerRequest(p.row.id, p.pv, p.pv.options[0]?.n ?? 1)
  if (!req) return
  void termRemoteApi.offerAnswer(req).catch(e => console.warn('[ASN] 代答沒送出', String(e?.message ?? e)))
}, { immediate: true })
export function termPick(n) { terms.selected = n; terms.error = '' }
export function termDismiss() { const p = termPrompt.value; if (p) terms.dismissed[p.key] = true }
export async function termConfirm(given) {
  const p = given?.row && given?.pv ? given : termPrompt.value
  const req = p ? answerRequest(p.row.id, p.pv, terms.selected) : null
  if (!req || terms.busy) return
  terms.busy = true; terms.error = ''
  try {
    const r = await localTermApi.termAnswer(req)
    terms.note = sentText(r?.keys); terms.selected = 0
    void termPoller?.tickNow()
  } catch (e) { terms.error = termRemoteErrorText(e) } finally { terms.busy = false }
}
// ASN 替使用者往終端送字（#296）：寫文字 → 按「送出」→ 確認框 → 按「確認送出」才呼叫 term_send（termSendConfirm 是唯一呼叫處）。
export const termSend = reactive({ id: '', text: '', enter: true, confirming: false, busy: false, phone: false, entryKey: '', error: '', note: '' })
export const termTimeline = reactive({})   // 終端編號 → 這次開著期間送過什麼（只在記憶體，不存檔、不上傳）
let termSeq = 0
const termEntryAdd = (id, text, status) => { const key = `${Date.now()}-${++termSeq}`; termTimeline[id] = timelineAdd(termTimeline[id], { key, at: Date.now(), text, status }); return key }
const termEntrySet = (id, key, status) => { if (key) termTimeline[id] = timelineSet(termTimeline[id], key, status) }
export const isTermTab = id => Boolean(termIdOf(id))
export const termSendRow = computed(() => terms.rows.find(r => r.id === termSend.id) ?? null)
export const termSendDraft = computed(() => sendDraftView(termSendRow.value, termSend.text))
export const termSendConfirmView = computed(() => (termSend.confirming ? sendConfirmView(termSendRow.value, termSend.text, termSend.enter) : null))
function termSendWithdraw() {   // 本機取消：手機上那筆一起撤回
  if (!termSend.id) return
  void termRemoteApi.withdraw(termSend.id).catch(e => console.warn('[ASN] 撤回手機確認沒成功', String(e?.message ?? e)))
  if (termSend.phone) { termEntrySet(termSend.id, termSend.entryKey, 'withdrawn'); termSend.phone = false; termSend.entryKey = '' }
}
export function termsClose() { termSendWithdraw(); terms.open = false }   // 關整個終端面板（點外面或按「關閉」）：手機上等確認的送字一起撤回
export function termSendOpen(row) { termSendWithdraw(); termSend.id = termSend.id === row.id ? '' : row.id; termSend.text = ''; termSend.confirming = false; termSend.error = ''; termSend.note = '' }
export function termSendAsk() { if (termSendDraft.value.ok) { termSend.confirming = true; termSend.error = '' } }   // 只是跳出確認框，不送、也不傳手機
// 按了「改用手機確認」才把同一份內容傳到手機待確認（#312 接點，與本機確認互斥，誰先按誰算）。這裡不送字
export function termSendPhone() {
  const req = sendRequest(termSendRow.value, termSend.text, termSend.enter)
  if (!req || termSend.phone || termSend.busy) return
  termSend.phone = true; termSend.error = ''
  termRemoteApi.offerSend(req).then(() => {
    if (!termSend.phone || termSend.id !== req.id) { void termRemoteApi.withdraw(req.id).catch(e => console.warn('[ASN] 撤回手機確認沒成功', String(e?.message ?? e))); return }   // 傳的途中已取消或換了終端：後台剛登記的那筆馬上撤掉，不留孤兒
    termSend.entryKey = termEntryAdd(req.id, req.text, 'phone')
    termPhoneWatch()
  }).catch(e => { termSend.phone = false; termSend.error = termRemoteErrorText(e) })
}
// 手機上那筆還在不在：term_remote_pending 是電腦端記著的進行中請求（手機執行完、拒絕、過期都會移除）
async function termPhonePending(id) {
  const list = await termRemoteApi.pending()
  return Array.isArray(list) && list.some(p => p?.kind === 'send' && p?.termId === id)
}
// 手機已處理（確認、拒絕或過期）：收掉確認列，時間軸那筆改成「手機已處理」；字有沒有進去看終端畫面
function termPhoneSettled() {
  termEntrySet(termSend.id, termSend.entryKey, 'handled')
  termSend.phone = false; termSend.entryKey = ''; termSend.confirming = false; termSend.text = ''
  termSend.note = '手機已處理這一筆，請看終端畫面確認字有沒有送進去'
}
let termPhoneTimer = 0
function termPhoneWatch() {
  clearInterval(termPhoneTimer)
  termPhoneTimer = setInterval(async () => {
    if (!termSend.phone || !termSend.id) { clearInterval(termPhoneTimer); termPhoneTimer = 0; return }
    try { if (!(await termPhonePending(termSend.id))) { clearInterval(termPhoneTimer); termPhoneTimer = 0; if (termSend.phone) termPhoneSettled() } } catch { /* 查不到就下一輪再查 */ }
  }, 2000)
}
export function termSendBack() { termSend.confirming = false; termSendWithdraw() }
export async function termSendConfirm() {
  const req = sendRequest(termSendRow.value, termSend.text, termSend.enter)
  if (!req || termSend.busy) return
  if (composerView(termSendRow.value).mode !== 'ready') {   // 確認列出現後終端才忙碌或等你回答：不送，收掉確認列並撤回手機那筆
    termSend.error = composerView(termSendRow.value).reason; termSend.confirming = false; termSendWithdraw(); return
  }
  termSend.busy = true; termSend.error = ''
  try {
    if (termSend.phone) {   // 已傳過手機：先確認手機那筆還在。不在了＝手機已處理，再送會送兩次
      let still = false
      try { still = await termPhonePending(req.id) } catch (e) { termSend.error = '查不到手機那筆的狀態，先不送，請稍後再試'; return }
      if (!still) { termPhoneSettled(); return }
    }
    await localTermApi.termSend(req)
    if (termSend.phone && termSend.entryKey) { termEntrySet(req.id, termSend.entryKey, 'sent') } else termEntryAdd(req.id, req.text, 'sent')   // 本機先確認：手機那筆跟著作廢，同一筆記成已送出
    termSend.phone = false; termSend.entryKey = ''
    termSend.note = '已送出'; termSend.text = ''; termSend.confirming = false
    void termPoller?.tickNow()
  } catch (e) { termEntryAdd(req.id, req.text, 'failed'); termSend.error = termRemoteErrorText(e); termSend.confirming = false } finally { termSend.busy = false }
}
// ---------- 終端放進名單與分頁（#331）：名單上每個終端一列，點開是右邊的分頁，下方輸入框送字 ----------
// 送字、代答仍然只走 termSendConfirm／termConfirm（唯一呼叫處）；分頁只是換了擺放位置。畫面文字用 term_read 只讀，純文字顯示。
export const termPane = reactive({ screen: '' })
const activeTermId = computed(() => termIdOf(ui.active))
export const termPaneRow = computed(() => terms.rows.find(r => r.id === activeTermId.value) ?? null)
export const termPaneActive = computed(() => Boolean(activeTermId.value && termPaneRow.value && ui.tabs.length))
let termScreenTimer = 0
async function termScreenTick(id) {
  try { const r = await localTermApi.termRead({ id, lines: 40 }); if (activeTermId.value === id) termPane.screen = screenText(r) } catch { if (activeTermId.value === id) termPane.screen = '' }
}
watch(activeTermId, id => {
  clearInterval(termScreenTimer); termScreenTimer = 0; termPane.screen = ''
  if (termSend.id && termSend.id !== id) { termSendWithdraw(); termSend.id = ''; termSend.text = ''; termSend.confirming = false; termSend.error = ''; termSend.note = '' }
  if (!id) return
  termSend.id = id
  if (!termPaneRow.value?.adopted) return   // 自己開的窗格用 xterm 看（term-view）；接手來的才讀文字
  void termScreenTick(id)
  termScreenTimer = setInterval(() => void termScreenTick(id), 3000)
}, { immediate: true })
// 終端消失（關掉、解除接手）：它的分頁一起關
watch(() => terms.rows.map(r => r.id).join(','), () => {
  const live = new Set(terms.rows.map(r => r.id))
  for (const t of [...ui.tabs]) if (isTermTab(t) && !live.has(termIdOf(t))) { Object.assign(ui, closeChatTab(ui, t)); delete termTimeline[termIdOf(t)] }
})
export async function openTermTab(id) {
  if (!terms.rows.some(r => r.id === id)) return
  if (ui.mode !== 'merged') { terms.open = true; return }   // 分離模式沒有分頁區：先用舊的終端面板
  Object.assign(ui, openChatTab(ui, termFriendId(id), ui.pinnedChat))
  enterChatPane()   // 窄視窗只顯示一個窗格時：點終端（含「N 個終端等你回答」）就切到右邊
  await shellApi.showMain()
  sync()
}
// 「＋」上的紅點與選單裡的「N 個終端等你回答」（#349）：點了直接打開第一個在等的終端分頁
export const termWaitCount = computed(() => terms.rows.filter(r => r.state === 'waiting_user').length)
export function openWaitingTerm() {
  closeLaunchPicker()
  const r = terms.rows.find(x => x.state === 'waiting_user')
  if (r) void openTermTab(r.id)
}
// 終端分頁上方的功能列（#904）：把終端列組成和夥伴一樣的物件；簡版功能列不向後端查詢，所以 api 給空物件即可
export const termPaneFriend = computed(() => termFriends(termPaneRow.value ? [termPaneRow.value] : [], { selfNode: info.node })[0] ?? null)
export const termBarApi = Object.freeze({})
export const termBarBlockedView = computed(() => termBarBlocked(termPaneRow.value))
export const termBarOps = computed(() => termManageItems(termPaneRow.value))
export const termClose = reactive({ open: false, id: '', title: '', busy: false, error: '' })   // 「管理 → 關閉視窗」的確認框
export function onTermBarOp(key) {
  if (key !== TERM_CLOSE_KEY || !termPaneRow.value || termPaneRow.value.adopted) return
  Object.assign(termClose, { open: true, id: termPaneRow.value.id, title: termCloseTitle(termPaneRow.value), busy: false, error: '' })
}
export function termCloseCancel() { closeUnlessBusy(termClose) }
export async function termCloseConfirm() {
  const row = terms.rows.find(r => r.id === termClose.id)
  if (termClose.busy || !row) { termClose.open = false; return }
  termClose.busy = true; termClose.error = ''
  const r = await closeTermRun(localTermApi, row)
  termClose.busy = false
  if (r.ok) { termClose.open = false; void termPoller?.tickNow() } else termClose.error = r.error
}
export const termRoster =computed(() => termFriends(terms.rows, { selfNode: info.node, device: '' }))
export const termComposer = computed(() => composerView(termPaneRow.value))   // 比終端面板嚴：忙碌或等你回答時輸入區不開放
export const termTabItem = row => (row ? { id: termFriendId(row.id), panel: 'term', term: true, nick: row.title, status: row.tone === 'busy' ? 'busy' : row.tone === 'warn' ? 'away' : 'online', unread: row.state === 'waiting_user' ? 1 : 0 } : null)
export async function termPaneAnswer(n) {   // 分頁裡的選項按鈕：按下就是明確選了第 n 項（沒有預設選項）；仍走 termConfirm
  const row = termPaneRow.value
  if (!row?.prompt) return
  terms.selected = n
  await termConfirm({ row, pv: row.prompt, key: promptKey(row.id, row.prompt) })
}
// 接手使用者自己開的 WezTerm 窗格（#285）：列候選 → 按「接手」→ 預設唯讀；兩個寫入開關各自要使用者逐窗格確認後才開（termAdoptUnlockConfirm 是 term_adopt_unlock 唯一呼叫處）
export const adopt = reactive({ open: false, loading: false, rows: [], error: '', note: '', busy: '', unlockAsk: null })   // 「已允許」不記在這裡，讀 term_list 的 answer_unlocked／send_unlocked
export async function adoptLoad() {
  adopt.open = true; adopt.loading = true; adopt.error = ''; adopt.note = ''
  try { adopt.rows = candidateRows(await localTermApi.termAdoptCandidates()) } catch (e) { adopt.rows = []; adopt.error = String(e?.message ?? e) } finally { adopt.loading = false }
}
export function adoptClose() { adopt.open = false; adopt.unlockAsk = null }
export async function adoptDo(row) {
  const req = adoptRequest(row)
  if (!req || adopt.busy) return
  adopt.busy = row.key; adopt.error = ''; adopt.note = ''
  try {
    await localTermApi.termAdopt(req)
    adopt.note = `已接手 ${row.profile}${row.folder ? `・${row.folder}` : ''}（預設只能看，不能代答或代送）`
    void termPoller?.tickNow()
    adopt.rows = candidateRows(await localTermApi.termAdoptCandidates())
  } catch (e) { adopt.error = String(e?.message ?? e) } finally { adopt.busy = '' }
}
export async function adoptRelease(row) {   // 解除接手：後端只是忘掉它，不結束那個程式
  if (!row?.adopted || adopt.busy) return
  adopt.busy = row.id; adopt.error = ''
  try { await localTermApi.termStop({ id: row.id }); adopt.note = '已解除接手（那個視窗沒有被關掉）'; void termPoller?.tickNow() } catch (e) { adopt.error = String(e?.message ?? e) } finally { adopt.busy = '' }
}
export function adoptUnlockAsk(row, kind) { adopt.unlockAsk = unlockRequest(row, kind) ? { id: row.id, kind, text: UNLOCK_TEXT[kind].ask, title: row.title } : null; adopt.error = '' }
export function adoptUnlockCancel() { adopt.unlockAsk = null }
export async function adoptUnlockConfirm() {
  const a = adopt.unlockAsk
  const req = a ? unlockRequest(terms.rows.find(r => r.id === a.id), a.kind) : null
  if (!req || adopt.busy) return
  adopt.busy = a.id; adopt.error = ''
  try { await localTermApi.termAdoptUnlock(req); adopt.unlockAsk = null; void termPoller?.tickNow() } catch (e) { adopt.error = String(e?.message ?? e); adopt.unlockAsk = null } finally { adopt.busy = '' }
}
// 夥伴停在要本人處理的提示：每種情況提醒一次，提示消失後再出現才會再提醒；舊版後端沒有這個命令就靜默略過
// 權限詢問：讀完整的提示給本人看，按下去時文字變了後端就不送
export const permissionDlg = reactive({ open: false, name: '', partnerId: '', prompt: null, busy: false, error: '' })
export const permissionDlgView = computed(() => permissionView(permissionDlg.prompt, permissionDlg.name))
export function closePermissionDlg() { permissionDlg.open = false }
// 有危險判斷時的「不再詢問」類：按住一秒才送（比照手機）；放開、移開、視窗失焦、框關了或正在送出都取消
export const permHold = createHold({ onDone: n => { void answerPermission(true, n) }, state: reactive({ key: null }) })
watch(() => [permissionDlg.open, permissionDlg.busy, permissionDlg.prompt?.choice_hash], () => permHold.cancel())
window.addEventListener('blur', () => permHold.cancel())
export const permPress = o => { if (!o.hold) void answerPermission(o.kind !== 'deny', o.n) }   // 要按住的，放開時的 click 不算
const permHoldOk = o => o.hold && !o.disabled && !permissionDlg.busy
export function permHoldStart(o) { if (permHoldOk(o)) permHold.start(o.n) }
export function permHoldKey(o, e) { if (permHoldOk(o) && permHold.keyDown(o.n, e)) e.preventDefault() }
async function openPermissionDlg(item) {
  if (permissionDlg.open) return
  // 本人正開著它的終端畫面：不跳框搶按鍵，畫面上會有一行提示。下一輪再問，畫面關了就照常跳
  if (await termRemoteApi.viewActive(item.partner_id).catch(() => false)) return false   // 沒帶夥伴代號、查不到就當沒開著，照常跳框
  // 確認框照夥伴代號認人；提醒沒帶代號（還沒進名單）就不開框，不拿名字猜
  if (!item.partner_id) { console.info('[ASN] 權限詢問沒有夥伴代號，不開確認框', item.name); return }
  try {
    const prompt = await partnerNoticeApi.partnerPermissionPrompt(item.partner_id)
    Object.assign(permissionDlg, { open: true, name: item.name, partnerId: item.partner_id, prompt, busy: false, error: '' })
  } catch (e) { console.info('[ASN] 權限詢問讀不到', item.name, String(e?.message ?? e)) }
}
export async function answerPermission(allow, choice = null) {
  const p = permissionDlg.prompt
  if (!p || permissionDlg.busy) return
  permissionDlg.busy = true; permissionDlg.error = ''
  try {
    // 照原選項按的：帶選項編號和綁定的雜湊；舊流程（外來訊息、舊版後端）照舊只送允許／拒絕
    if (choice !== null) await partnerNoticeApi.partnerPermissionChoose(permissionDlg.partnerId, p.choice_hash, choice)
    else await partnerNoticeApi.partnerPermissionAnswer(permissionDlg.partnerId, p.hash, allow)
    permissionDlg.open = false
  } catch (e) { permissionDlg.error = String(e?.message ?? e) } finally { permissionDlg.busy = false }
}
// 夥伴已經回答了：開著的提醒收掉。權限確認框正在送出時不動，結果由送出那邊處理
function closeGoneNotice(item) {
  if (launchNotice.open && noticeStillFor(item, launchNotice.body)) closeLaunchNotice()
  if ((item.code === 'permission' || item.code === 'held_message') && permissionDlg.open && permissionDlg.name === item.name && !permissionDlg.busy) closePermissionDlg()
}
if (!info.shot) { void refreshKnown(); void replacePace.tick(); setInterval(() => { void refreshKnown(); void replacePace.tick() }, 60_000); wakeOnForeground(listScreen, [replacePace, launchersPace, roomsPace]) }
if (!info.shot && partnerNoticeApi) createPartnerNoticePoller({ fetch: () => partnerNoticeApi.partnerNotices(), show: showLaunchNotice, onItem: openPermissionDlg, onGone: closeGoneNotice }).start()
if (!info.shot && partnerNoticeApi?.autoResumeStatus) createAutoResumePoller({ fetch: () => partnerNoticeApi.autoResumeStatus(), show: showLaunchNotice, log: line => console.info('[ASN]', line) }).start()
// 沒有終端或舊版後端（沒有這幾個命令）時 term_list 會失敗，靜默略過；截圖模式不輪詢
let termSince = {}
const termPoller = info.shot || !localTermApi ? null : createTermPoller({
  transport: localTermApi,
  onUpdate: raw => {
    const t = trackHeld(termSince, raw, Date.now())   // 忙碌／等你回答太久的提示（只有狀態與時間）
    termSince = t.since
    const rows = t.rows
    terms.rows = rows
    const live = new Set(rows.filter(r => r.prompt).map(r => promptKey(r.id, r.prompt)))
    for (const k of Object.keys(terms.dismissed)) if (!live.has(k)) delete terms.dismissed[k]   // 提示消失了就忘掉「我自己處理」，下次同樣的提示再跳
  },
  onError: () => {},
})
