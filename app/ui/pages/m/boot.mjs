// 手機版主程式（ui/pages/m/m.js）的啟動前段（#2479 清債，只搬不改）：原本是 m.js 在建立 Vue 應用（createApp）之前的模組頂層——
// 啟動資訊、登入／首次引導的狀態、收信核心（core）、導覽與內頁、下拉重整與滑動手勢的狀態。順序與原本完全一樣（含最前面的平台屬性與記錄安裝）。
// 模組層被重新指派的變數（fgListener、liveCall、memberJump、keyBackGuard、fourthKeepMs、checkFourth）宣告留在這裡，
// setup 裡原本的「x = v」改成呼叫這裡匯出的 setX(v)；其他檔案不能改 import 進來的變數。
// 不 import ui/pages/m/m.js（互相 import 載入會卡住）。
import { AsnCore } from '../../lib/core/core.mjs'
import { pageNetwork, pageScreen } from '../../shells/page-screen.mjs'
import { ATTRS_ANDROID, applyPlatformAttrs } from '../../shells/platform-attrs.mjs'
import { getLocal } from '../../lib/settings/local-prefs.mjs'
import { readUsageBar, writeUsageBar } from '../../lib/usage/usage-pref.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { patchWithFallback } from '../../lib/settings/settings-save.mjs'
import { createPinsSync } from '../../lib/chat/pins-sync.mjs'
import { READ_VISIBLE_POLL_MS } from '../../lib/chat/read-sync.mjs'
import { canStart, errorText, phaseText } from '../../lib/account/login.mjs'
import {
  BANNER_MS, DEFAULT_PREFS, tabNav, UPDATE_CHECK_MS, afterBind, androidBridge, initialNav, initialUpdate,
  installOutcome, normalizePrefs, notifyPlan, openDownloadsOnPhone, savePhotoOnPhone, PULL_TEXT, shouldAutoCheck, lastWords,
  updateCheckErrorText, withAvailable, withFailure, withProgress
} from '../../lib/mobile/mobile.mjs'
import { sharePhoto } from '../../lib/photo/photo-inline.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import { createPushSync } from '../../lib/mobile/mobile-push.mjs'
import { createPhoneSaved } from '../../lib/mobile/mobile-saved.mjs'
import { autoSpeakPlan, createMobileSpeaker } from '../../lib/mobile/mobile-speak.mjs'
import { startCallPoll } from '../../lib/call/call-poll.mjs'
import { ONBOARD_STORE, markOnboarded, planOnboarding } from '../../lib/onboard/onboard.mjs'
import { restoreMobileTab } from '../../lib/chat/session.mjs'
import { normalizeLastChat } from '../../lib/mobile/mobile-ops.mjs'
import { createDeviceSync } from '../../lib/device/device-sync.mjs'
import { deviceFieldsFromSaved, deviceFieldsToSave } from '../../lib/device/device-order.mjs'
import { ARCHIVE_GROUP_KEY, setLocalArchiver } from '../../lib/partner/archive.mjs'
import { NOTICE_ID } from '../../lib/notice/notice.mjs'
import { HOME_TAB, viewedChatId } from '../../lib/mobile/mobile.mjs'
import { applySkin } from '../../lib/settings/skin.mjs'
import { watchAndroidUpdateProgress } from '../../lib/core/progress-events.mjs'
import {
  authApi, bindRustEvents, invoke, mobileAccountApi, mobileOpsApi, mobilePhotoApi, mobilePushApi,
  mobileRelayApi, mobileStateApi, mobileUpdateApi, shellApi, store
} from '../../lib/core/tauri.mjs'
import { createRoomBellGate } from '../../lib/rooms/bell-rooms.mjs'
import { createReloginWatch } from '../../lib/account/relogin-bar.mjs'
import { PAGE_TAB, FOURTH_KEEP_MS, fourthMsLeft, samePage } from '../../lib/mobile/mobile-fourth.mjs'
import { createMobileNav } from '../../lib/mobile/mobile-nav.mjs'
import { alignDeviceName } from '../../lib/device/device-rename.mjs'
import { setDeviceNameOnboard, syncPendingDeviceName } from '../../lib/device/device-rename.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'


applyPlatformAttrs(document.documentElement, ATTRS_ANDROID)   // data-input／data-layout（#1763 F2）；目前沒有樣式用到
import { buildLocalNotices, createLocalNoticeStore } from '../../lib/notice/notice-local.mjs'
const { createApp, reactive, ref, computed, watch } = Vue
let fgListener = null   // 版本紀錄的重讀（#1501）掛在這裡：外殼的前景事件與 visibilitychange 都會走到 tellFg，不另掛一套監聽
export function setFgListener(v) { fgListener = v }
const FG_RENEW_MS = 30_000   // 前景續命間隔（#1281）；Rust 端前景告知 90 秒過期（FG_TTL_MS）
// 手機的 [ASN] 記錄也寫進 App 自己資料夾的 ui.log（#2129 ①，規則同電腦版）；越早裝越好，啟動過程的失敗也記得到
installUiLog({ source: 'mobile' })
export const CONN_LABEL = { connecting: '連線中…', on: '已連線', off: '連線中斷，重試中' }
export const bridge = androidBridge(window)
// 推播（#797）：App 關著也要響。權杖由外殼向 Firebase 取、經這裡交給 Rust；沒有 Firebase 的建置 state 是 unavailable，什麼都不做
export const pushSt = reactive({ state: bridge?.push?.state() ?? 'unavailable' })   // 通知權限的狀態（設定頁「App 關著時也通知我」那一列看這個）
const refreshPushSt = () => { pushSt.state = bridge?.push?.state() ?? 'unavailable' }
export const push = bridge?.push ? createPushSync({ native: bridge.push, register: token => mobilePushApi.register(token), unregister: () => mobilePushApi.unregister(), enabled: () => prefs.push !== false, onChange: refreshPushSt, log: m => console.info('[ASN]', m) }).start() : null
// 偽通話（#99）：用手機內建的語音辨識與念出（外殼 CallVoice.kt）。外殼沒有、或這支手機沒有辨識服務就沒有通話鈕
export const callOn = ref(false)   // 現在有沒有通話（通話中每 2 秒多收一次信）
let liveCall = null
export function setLiveCall(v) { liveCall = v; return v }

// 手機只用得到這幾個 Rust 指令（金鑰與權杖都在 Rust 端，這裡拿不到）
const transport = mobileRelayApi   // 指令名與參數形狀在 lib/core/tauri.mjs（mobileRelayApi）
// 管理夥伴視窗（⋯ 選單）：手機只下指令，視窗在那台電腦上；要本人簽章（Rust 端沒憑證就不送）
export const opsTransport = mobileOpsApi   // android_partner_*（lib/core/tauri.mjs）
// 替電腦切換 Claude 帳號（設備卡的按鈕）：手機只下指令；要本人簽章（Rust 端沒憑證就不送）。清單只有 email、方案、是否使用中
export const acctTransport = {   // 指令名與參數形狀在 lib/core/tauri.mjs（mobileAccountApi，#2106 ⑬）
  acctList: node => mobileAccountApi.list(node),
  acctSwitch: (node, email) => mobileAccountApi.switchTo(node, email),
  acctStatus: ids => mobileAccountApi.status(ids),
  acctRoster: () => mobileAccountApi.roster(),   // 帳號列表（#374）：跟電腦版同一個後台動作
}
// 存檔位置（#2746）：存好時外殼回「給人看的位置＋系統下載清單裡那個項目的位址」，位址由 createPhoneSaved 暫放、記進 Rust 的存檔位置表；
// 顯示附件時批次問外殼「這幾個項目還在不在」（gone → 回到下載鈕、查不準 → 維持上一次的樣子、沒有位址的舊記錄 → 當作還在）。對話區只看得到位置字串與結果，不知道位址
const phoneSaved = createPhoneSaved({
  api: mobilePhotoApi,
  exportSaved: path => savePhotoOnPhone(path, bridge),
  stillThere: uris => bridge?.exportedStillThere(uris) ?? null,
  log: m => console.info('[ASN]', m),
})
// 照片放大與收到的檔案：另存＝存進 App 私有資料夾，再請外殼複製到「下載/ASN」
export const photoApi = {
  fetch: (id, expiresAt = null) => mobilePhotoApi.fetch(id, expiresAt),
  save: phoneSaved.save,   // 回給人看的位置字串
  reveal: async () => openDownloadsOnPhone(bridge),   // 手機開的是系統的「下載」清單，不是那個檔案本身，所以不管哪個附件編號都一樣開（項目搬到別的資料夾仍在，一樣是開「下載」清單）；打不開會丟白話錯誤，由對話區底部那一條顯示（#2751）
  savedState: phoneSaved.savedState,   // Rust 的記錄＋外殼對項目位址的確認：here／moved／unknown（can_open 一律 false）
  savedRecord: phoneSaved.savedRecord,   // 存檔成功、外殼也匯出之後，連同暫放的項目位址一起記下
  share: (id, name) => sharePhoto({ fetchFull: i => mobilePhotoApi.fetch(i, null), id, name }),   // 「分享」：交給系統的分享面板（#1911）
}

export const info = reactive(await shellApi.startupInfo())   // 響應式：改設備名後就地更新，不重載頁面
document.title = 'ASN'

export const screen = ref('boot'), fatal = ref('')
export const login = reactive({ phase: 'idle', provider: '', error: '' })
export const onboard = reactive({ steps: [] })   // 首次登入引導要走的步驟（空＝不用）
export const onboardApi = { setAccountName: name => authApi.setAccountName(name), setDeviceName: name => (name === info.window_name ? Promise.resolve() : setDeviceNameOnboard(invoke, store(ONBOARD_STORE), { node: info.node, name, phone: true, base: info.window_name })) }
export const finishOnboard = async () => { await markOnboarded(store(ONBOARD_STORE)).catch(() => {}); location.reload() }
export const loginNote = computed(() => (login.phase === 'waiting' ? `${phaseText('waiting', login.provider)}（瀏覽器登入完會自動回到 ASN；沒有回來的話，請自己切回來。）` : phaseText(login.phase, login.provider)))

async function finishLogin() {
  login.phase = 'setting'
  try {
    const out = await authApi.bind()
    const plan = afterBind(out, bridge)
    if (plan.action === 'relaunch') { bridge.relaunch(); return }
    if (plan.action === 'ask') { login.error = plan.text; login.phase = 'error'; return }
    location.reload()
  } catch (e) { login.error = errorText(e); login.phase = 'error' }
}
export async function startLogin(key) {
  if (!canStart(login.phase)) return
  login.provider = key; login.error = ''; login.phase = 'waiting'
  try { await authApi.login(key) } catch (e) { login.error = errorText(e); login.phase = 'error'; return }
  await finishLogin()
}
export const cancelLogin = () => { void authApi.cancel(); login.phase = 'idle' }
// 「需要重新登入」提醒條（#1764）：和電腦版同一個元件、同一份文字、同一套判斷（lib/account/relogin-bar.mjs）。
// 收到清掉登入的事件、群組列表回報登入失效、後台回 401、App 回到前景時都立刻再查，平常每分鐘也看一次；不能只在開 App 時查一次
export const reloginWatch = createReloginWatch({ status: () => authApi.status(), canSkipLogin: () => info.can_skip_login === true, reactive })
export const reloginBar = reloginWatch.st
export const dismissReloginBar = reloginWatch.dismiss
export const dismissNotSaved = reloginWatch.dismissNotSaved
// 按「登入」走現有的登入畫面（同一組登入鈕）；有金鑰的手機可以按「先不要」回名單
export const goLogin = () => { login.phase = 'idle'; login.error = ''; screen.value = 'login' }
export const backFromLogin = () => { screen.value = 'main' }

let savedTab = HOME_TAB   // 上次離開時的大分頁（讀存檔後才知道）
export const nav = reactive(initialNav())
// 內頁（#461）：設備與帳號、設定的某一項、使用指引、開新夥伴，暫時佔用第四格（#1429）。null＝沒有；{ page, from, leftAt }（lib/mobile/mobile-fourth.mjs）
export const fourthSt = reactive({ fourth: null })
export const fourthNav = createMobileNav({ history, nav, st: fourthSt, jumpAlive: () => jumpAlive() })
export const lastChat = ref('')   // 最後使用的那一位（對話分頁點進去的那一則；存在手機本機設定，重開 App 仍記得）
// 從群組點成員跳過去（#1515）：記在記憶體裡的 { from（群組）, to（那一位） }。換到這兩位以外的人就作廢，返回鍵不會再把人拉回群組
let memberJump = null
export function setMemberJump(v) { memberJump = v }
watch(lastChat, v => { if (memberJump && v !== memberJump.from && v !== memberJump.to) memberJump = null })
// 從設備詳情點夥伴跳過去（#2983）走同一個記憶體：{ from, to（都是那一位）, page: { tab（進詳情前的分頁）, page（那台的詳情） } }。
// 之後從別處再開對話、或第四格換成別的內頁就作廢（過期收掉不算：返回仍回那台）
// 兩種跳轉都算：記憶體裡那一次還在、而且正看著跳過去的那一位
export const jumpAlive = () => Boolean(memberJump) && lastChat.value === memberJump.to
export const pageJumpActive = () => Boolean(memberJump?.page) && lastChat.value === memberJump.to
export const dropPageJump = () => { if (memberJump?.page) memberJump = null }
watch(() => fourthSt.fourth?.page, p => { if (p && memberJump?.page && !samePage(p, memberJump.page.page)) memberJump = null })
export const me = reactive({ psm: '', status: 'online', nick: info.window_name })
export const prefs = reactive({ ...DEFAULT_PREFS })
// 對話底部顯示用量列（#2708）：預設開，只影響手機，只存在這支手機的本機偏好（不進 prefs，不跟帳號同步）
export const usageBar = ref(readUsageBar())
export const setUsageBar = on => { usageBar.value = on !== false; writeUsageBar(usageBar.value) }
// 念出訊息（#2304）：對話裡的喇叭鈕與「收到新訊息自動念」。外殼（ReadAloud.kt）沒有、或這支手機沒有語音合成就沒有喇叭鈕
export const speaker = bridge?.read ? createMobileSpeaker({ native: bridge.read, voice: () => prefs.voice?.tts_voice ?? '', reactive, log: m => console.info('[ASN]', m) }) : null
export const speakApi = speaker
// 手機的聲音清單與語言（第 2 張的設定頁用）：取不到回空清單並已寫 log
export const readVoices = () => (bridge?.read ? bridge.read.voices() : Promise.resolve({ voices: [], langs: [] }))
export const unnumberedList = ref(null)   // 名單上在線、卻沒有夥伴代號的條目 [{ node, name }]（名單還沒載入前是 null）：沒辦法對話，通知分頁列出是哪幾位、在哪台電腦
export const friends = ref([]), conn = ref('connecting'), nodeOrder = ref([]), nodeFacts = ref({}), nodeNames = ref({})   // nodeNames＝節點 → 後台記的設備名（手機自己沒有夥伴列，名字只在這裡）
export const nodeAsn = ref({})   // 節點 → 正在跑的 ASN（版本、狀態）；設備詳情的版本與在線判斷用（#2983）
// 通知分頁最上面的本機通知（位置 G）：還沒更新的電腦上的夥伴（等級 C，可關；關掉的記錄存在這支手機的本機設定）。舊內建通道夥伴只在電腦版有，手機沒有這條路
export const localDismiss = createLocalNoticeStore({ reactive })
export const localNotices = computed(() => buildLocalNotices({ unnumberedList: unnumberedList.value ?? [], nodeNames: nodeNames.value, dismissed: localDismiss.st }))
export const dismissLocalNotice = row => localDismiss.dismiss(row)
// 設備順序與手動顯示的隱藏設備：存在這支手機自己的設定（asn-me.json 的 deviceOrder／deviceShown／deviceRemoved）當離線快取，有登入就與帳號層同步（lib/device/device-sync.mjs）
export const devPrefs = reactive({ deviceOrder: [], deviceShown: [], deviceRemoved: [], deviceRev: 0, deviceSynced: false })
export const logs = reactive({})
export const avatars = ref({})
export const query = ref(''), collapsed = reactive({ [ARCHIVE_GROUP_KEY]: true })   // 「已封存」群組預設收合
export const banner = ref(null), shake = ref(false), refreshing = ref(false)
// 結果提示走共用的 showResult（ui-kit，電腦同一份；成功 4 秒、失敗 6 秒自己消失）。給只傳「文字（、種類）」的 lib 回呼用，預設成功
export const notifyResult = (text, kind = 'ok') => showResult(kind, text)
// 自動更新（自行安裝版才有；Rust 端與外殼都沒編進 Google Play 版）。測試用的清單網址只收 127.0.0.1（Rust 端再擋一次）
export const upd = reactive(initialUpdate())
export const ownerName = ref('')   // 帳號層的名字（租戶稱呼）
const updTestUrl = (() => getLocal('asnUpdateTestUrl') || null)()
const updArgs = () => (updTestUrl ? { url: updTestUrl } : {})
export async function checkUpdate(manual = false) {
  if (!upd.enabled || upd.checking || upd.phase === 'downloading') return
  upd.checking = true; if (manual) upd.manual = ''
  try {
    const found = await mobileUpdateApi.check(updArgs())
    Object.assign(upd, withAvailable(upd, found), { checked: 'ok' })
    if (manual) upd.manual = found?.available ? `有新版本 ${found.version}。` : '目前已是最新版。'
  } catch (e) { upd.checked = 'error'; if (manual) upd.manual = updateCheckErrorText(e.message) } finally { upd.checking = false }   // 官網連不上、回錯誤一律說「暫時無法檢查更新」，不顯示原始錯誤
}
export async function startUpdate() {
  if (upd.phase === 'downloading') return
  Object.assign(upd, withProgress(upd, { done: 0, total: 0 }), { error: '', hint: '' })
  try {
    const r = await mobileUpdateApi.download(updArgs())   // Rust 端下載並驗 sha256，不符就拒絕
    const out = installOutcome(bridge ? bridge.installApk(r.path) : 'unsupported')
    upd.phase = 'available'; upd.hint = out.hint
  } catch (e) { Object.assign(upd, withFailure(upd, plainMessage(e))) }
}
export let core = null
export const roomsHook = {}   // 群組更新的入口（畫面掛上後才有；門鈴與回到前景用）
export const releasesHook = {}   // 版本紀錄重讀的入口（畫面掛上後才有；跟著 6 小時的更新檢查）
export const roomBells = createRoomBellGate({ refresh: () => void roomsHook.refresh?.() })   // 哪一聲門鈴要重抓群組清單（#2161 B1）
export const lastMap = reactive({})   // 夥伴 id → 最後說的一句話（名單第三行）
export const refreshLast = id => { lastMap[id] = lastWords(core?.logOf(id)) }
export const pushLog = id => { logs[id] = core.viewOf(id) }   // 把某個對話目前的內容放進畫面用的 logs（收到信、切過去、送出後都用）
export let startCore = null
let bannerTimer = null

if (info.needs_login) {
  screen.value = 'login'
  // 已登入、只差替這支手機建節點（上次建立中斷）：不用再登入一次
  const st = await authApi.status().catch(() => null)
  if (!info.can_skip_login && st?.signed_in) void finishLogin()
} else if (info.error) {
  fatal.value = info.error
  screen.value = 'fatal'
} else {
  // 登入後第一次進來：先走首次登入引導（帳號名稱＋設備名稱）；旗標已設、帳號與設備都有名字、取不到帳號資料就直接進名單
  const plan = await planOnboarding({ store: store(ONBOARD_STORE), status: authApi.status, accountInfo: authApi.accountInfo, startup: info })
  if (plan.steps.length) { onboard.steps = plan.steps; screen.value = 'onboard' } else screen.value = 'main'
}

if (screen.value === 'main') {
  const meStore = store('me')
  const saved = (await meStore.load()) ?? {}
  Object.assign(me, { psm: '', status: 'online', ...saved.me, nick: info.window_name })
  Object.assign(devPrefs, deviceFieldsFromSaved(saved))
  const devSync = createDeviceSync({ prefs: devPrefs, api: { get: authApi.getDevicePrefs, set: authApi.setDevicePrefs }, canSync: async () => (await authApi.status().catch(() => null))?.signed_in === true })
  watch(devPrefs, () => devSync.noteLocal(), { deep: true })
  devSync.start()
  Object.assign(prefs, normalizePrefs(saved.mobilePrefs))
  // 對話釘選同步到帳號層（lib/chat/pins-sync.mjs）：有登入才同步，後台 rev 是遞增版本號（寫入要＝現有＋1），衝突時在這裡合併重送；沒登入就只存本機
  const pinsSync = createPinsSync({ getPins: () => prefs.chatPins, setPins: s => { prefs.chatPins = s }, api: { get: authApi.getChatPins, set: authApi.setChatPins }, canSync: async () => (await authApi.status().catch(() => null))?.signed_in === true })
  watch(() => prefs.chatPins, () => pinsSync.noteLocal(), { deep: true })
  pinsSync.start()
  watch(() => prefs.skin, v => applySkin(v), { immediate: true })   // 外觀（lib/settings/skin.mjs）：選了馬上換
  ownerName.value = typeof saved.ownerName === 'string' ? saved.ownerName : ''
  lastChat.value = normalizeLastChat(saved.lastChat)
  // 重開 App 回到上次的大分頁（夥伴／對話／設定／通知，存的是分頁鍵）；上次正在看某一則對話就直接回到那一則
savedTab = restoreMobileTab(saved.navTab)
watch([me, prefs, devPrefs, ownerName, lastChat, () => nav.tab, () => nav.chat], () => { const { nick, ...rest } = me; const f = { ...deviceFieldsToSave(devPrefs), me: rest, mobilePrefs: { ...prefs }, ownerName: ownerName.value, lastChat: lastChat.value, navTab: nav.tab === PAGE_TAB ? fourthSt.fourth?.from || HOME_TAB : nav.tab, navChat: nav.tab === 'chats' && !!nav.chat }; void patchWithFallback(meStore, f, () => ({ ...saved, ...f })) }, { deep: true })
  watch(() => [me.status, me.psm], () => { void mobileStateApi.presence(me.status, me.psm ?? '').catch(() => { /* 出口的 invoke 已記一行並去重，這裡不再多記，避免洗記錄 */ }) }, { immediate: true })
  // #1281：進前景／進背景立刻告知 Rust（在線回報帶 foreground，後台推播只看前景）。外殼在 onStart／onStop 呼叫 window.__asnFgEvent，
  // 再用 visibilitychange 補強；啟動時也告知一次目前狀態（推播喚醒時 Rust 預設在背景）。
  // 前景時每 30 秒再告知一次（續命）：Rust 的前景告知 90 秒就過期，背景時網頁計時器被凍住不會續命，所以「進背景」的告知就算遺失也只會多撐一下
  const tellFg = fg => { void mobileStateApi.foreground(fg).catch(() => { /* 出口的 invoke 已記一行並去重，這裡不再多記，避免洗記錄 */ }); try { fgListener?.(fg === true) } catch {}; if (fg === true) void reloginWatch.onForeground() }   // 回到前景也查一次登入狀態（#1764）
  window.__asnFgEvent = tellFg
  document.addEventListener('visibilitychange', () => tellFg(document.visibilityState === 'visible'))
  tellFg(document.visibilityState === 'visible')
  setInterval(() => { if (document.visibilityState === 'visible') tellFg(true) }, FG_RENEW_MS)
  void reloginWatch.start()

  core = new AsnCore({
    transport, store: store('chats'), selfNode: info.node, windowName: info.window_name,
    isChatVisible: async id => document.visibilityState === 'visible' && viewedChatId({ tab: nav.tab, chat: nav.chat, lastChat: lastChat.value }) === id,   // 正在看的那一位（對話分頁點進去的那位，或通知分頁）才算「看得到」（不算未讀）
    aliases: info.old_names, pollMs: info.poll_ms, rosterMs: info.roster_ms, backlogAfterMs: 5 * 60_000, screen: pageScreen, network: pageNetwork,
    log: m => console.info('[ASN]', m),
  })
  bindRustEvents(core.hub)   // Rust 事件從 core 訂閱（#2038）
  reloginWatch.attach(core.hub)   // 登入被清掉的事件（#2038 PR-3）
  setLocalArchiver((f, a) => core.setLocalArchived(f, a))   // 後台沒有的舊好友封存時改記在本機
  const sync = () => { const s = core.snapshot(); friends.value = s.friends; conn.value = s.conn; unnumberedList.value = core.rosterLoaded === true ? (s.unnumberedList ?? []) : null; localDismiss.prune({ unnumberedList: unnumberedList.value }); nodeOrder.value = s.nodeOrder; nodeNames.value = s.nodeNames ?? {}; nodeFacts.value = s.nodeFacts ?? {}; nodeAsn.value = s.asn ?? {}; for (const f of s.friends) refreshLast(f.id) }
  core.on('state', sync)
  core.on('log', id => { pushLog(id); refreshLast(id) })
  core.on('avatars', () => { avatars.value = core.avatarMap() })
  core.on('notify', n => {
    const plan = notifyPlan(n, { openId: viewedChatId({ tab: nav.tab, chat: nav.chat, lastChat: lastChat.value }), foreground: document.visibilityState === 'visible', prefs })
    if (speaker) {   // 自動念：只念對方的新訊息（歷史、自己發的、背景、通話中都不念；設定預設關）
      const ap = autoSpeakPlan(n, { cfg: prefs.voice, foreground: document.visibilityState === 'visible', calling: callOn.value })
      if (ap.ok) speaker.speakAuto(`auto:${n.friend?.id}:${n.at}`, n.line)
    }
    if (plan.vibrate) { if (bridge) bridge.vibrate(plan.vibrate); else navigator.vibrate?.(plan.vibrate) }
    if (plan.shake) { shake.value = true; setTimeout(() => { shake.value = false }, 700) }
    if (plan.banner) { banner.value = plan.banner; clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { banner.value = null }, plan.banner.ms ?? BANNER_MS) }
  })
  startCallPoll({ anyCall: () => callOn.value, pull: why => core.pull(why) })   // 通話中每 2 秒多收一次信，結束就停
  core.on('relay-bell', p => { void core.pull('bell'); core.refreshRosterSoon(); roomBells.ring(p) })   // #2038 PR-5；Rust 端的門鈴（前景時有效）
  await core.hub.ready()   // #2038 PR-5：舊寫法是 await 門鈴的註冊，等註冊完才往下；這行保住同樣的啟動順序（零行為變化）
  watchAndroidUpdateProgress(core.hub, { upd, withProgress })   // 只有「下載中」才套用（#2038 PR-2）
  upd.enabled = bridge?.selfUpdateEnabled() === true
  setInterval(() => { void releasesHook.refresh?.(); if (shouldAutoCheck(upd, prefs)) void checkUpdate() }, UPDATE_CHECK_MS)
  setInterval(() => { if (document.visibilityState === 'visible') void core.syncReads() }, READ_VISIBLE_POLL_MS)   // 別台讀過的紅點不用等 60 秒才消（#856）
  // 回到前景：立刻拉一次信、更新名單、補正在看的那位的往來記錄
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    void core.pull('resume'); void core.resumeSentStatus(); core.refreshRosterSoon(); void core.syncReads(); void roomsHook.refresh?.(); push?.sync(); refreshPushSt()
    if (nav.tab === 'chats' && lastChat.value) { core.markRead(lastChat.value); void core.syncHistory(lastChat.value) }
    else if (viewedChatId({ tab: nav.tab, chat: nav.chat, lastChat: '' }) === NOTICE_ID) { core.markRead(NOTICE_ID); pushLog(NOTICE_ID) }
  })
  startCore = async () => { void (shouldAutoCheck(upd, prefs) && checkUpdate()); await core.start(); sync(); push?.sync(); void (async () => { await syncPendingDeviceName(invoke, store(ONBOARD_STORE), { info, core, me }, { node: info.node, phone: true, notify: notifyResult }); await alignDeviceName(invoke, { info, core, me }, notifyResult) })() }   // 掛上畫面之後才開始（第一次收信要連網，不能讓畫面空等）
}

// ---------- 導覽：每往下一層就推一筆瀏覽記錄，系統返回鍵＝上一頁（對話清單層再按才退到背景）；分頁與內頁的規則在 lib/mobile/mobile-nav.mjs ----------
history.replaceState(initialNav(), '')
// 回到上次的大分頁：對話清單那層先放著，再推一筆，系統返回鍵還是回到對話清單
if (savedTab !== HOME_TAB) fourthNav.go(tabNav(savedTab))
// 上次停在對話分頁：對話分頁本身就是最後那一則（#1438），不必再推一層
let keyBackGuard = () => false   // setup 裡接上（雲端代理的金鑰還在畫面上時，返回鍵先問一次）
export function setKeyBackGuard(v) { keyBackGuard = v }
window.addEventListener('popstate', e => {
  if (keyBackGuard()) return
  // 通話中按返回鍵＝掛斷，畫面留在原處（不跳到上一頁）；切頁時程式自己退的記錄不算
  // 跳轉過來的通話：退到的是帶跳轉標記的那一筆，補回去的要帶回記號，左上返回才跟系統返回走同一步（#3009）
  if (callOn.value && !fourthNav.busy()) { void liveCall?.end(); history.pushState(e.state?.jumpFrom && jumpAlive() ? { ...fourthNav.state(), jumpBack: true } : fourthNav.state(), ''); return }
  // 從群組點成員跳過去的一對一（#1515），按返回回到原本的群組：跳之前在群組那一筆記錄記了 jumpFrom／jumpTo。
  // 三個條件都成立才換回群組：不是程式自己在退記錄（切頁、開對話）、記憶體裡的這一次跳轉還有效（沒換過別人）、跟記錄上的標記一致；
  // 標記只用一次：不管有沒有換回，都從記錄上拿掉，之後再退到這一筆不會被錯拉回群組
  const j = e.state && typeof e.state.jumpFrom === 'string' && e.state.jumpFrom ? e.state : null
  if (j) {
    const back = !fourthNav.busy() && memberJump && memberJump.from === j.jumpFrom && memberJump.to === j.jumpTo && lastChat.value === memberJump.to
    const { jumpFrom, jumpTo, ...rest } = j
    history.replaceState(rest, '')
    const page = back ? memberJump.page : null   // 從設備詳情跳過來的（#2983）：回的是那台的詳情（from 就是那一位，下一行不會換人）
    if (back) { memberJump = null; lastChat.value = jumpFrom }
    if (page) { fourthNav.onPop(e.state); if (page.tab !== HOME_TAB) fourthNav.goTab(page.tab); fourthNav.openPage(page.page); return }
  }
  fourthNav.onPop(e.state)
})
export const go = next => fourthNav.go(next)
// 切大分頁（點頁籤、左右滑）：從「夥伴」出去推一筆瀏覽記錄（返回鍵回到夥伴）；其他分頁之間互換不增加記錄；浮層開著時不動
export const goTab = t => fourthNav.goTab(t)
// 內頁離開後的 3 分鐘：切走時排一個計時器到點檢查；App 在背景時計時器可能不跑，回到前景再用絕對時間檢查一次
let fourthTimer = 0
export let fourthKeepMs = () => FOURTH_KEEP_MS   // setup 裡接上：金鑰還在畫面上時較長
export function setFourthKeepMs(v) { fourthKeepMs = v }
let checkFourth = () => fourthNav.check()
export function setCheckFourth(v) { checkFourth = v }
watch(() => fourthSt.fourth?.leftAt, at => {
  clearTimeout(fourthTimer)
  if (at) fourthTimer = setTimeout(() => checkFourth(), Math.min(fourthMsLeft(fourthSt.fourth, Date.now(), fourthKeepMs()), fourthKeepMs()) + 50)
})
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkFourth() })

// 下拉重整的小動畫區（夥伴、對話兩頁各一個）：我們自己的機器人，只用 transform／opacity 動
export const PtrZone = {
  props: { ptr: { type: Object, required: true } },
  setup(props) { return { text: Vue.computed(() => PULL_TEXT[props.ptr.phase]) } },
  template: `<div class="m-ptr" :class="[ptr.phase, { dragging: ptr.dragging }]" :style="{ height: ptr.h + 'px', '--p': ptr.ratio }" role="status" :aria-hidden="ptr.h === 0">
    <svg class="m-ptr-bot" viewBox="140 120 220 250" width="56" height="64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ptrBlue" x1="20%" y1="0%" x2="80%" y2="100%"><stop offset="0%" stop-color="#3b82f6"/><stop offset="100%" stop-color="#1e3a8a"/></linearGradient>
        <linearGradient id="ptrWhite" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#cbd5e1"/></linearGradient>
      </defs>
      <g class="m-ptr-body"><path d="M 180 270 C 180 270, 160 360, 250 360 C 340 360, 320 270, 320 270 Z" fill="url(#ptrBlue)"/><path d="M 190 270 C 190 270, 175 350, 250 350 C 325 350, 310 270, 310 270 Z" fill="url(#ptrWhite)"/><rect x="225" y="300" width="50" height="15" rx="7.5" fill="#f59e0b"/></g>
      <g class="m-ptr-head"><rect x="150" y="130" width="200" height="150" rx="75" fill="url(#ptrBlue)"/><rect x="160" y="140" width="180" height="130" rx="65" fill="url(#ptrWhite)"/><rect x="175" y="155" width="150" height="95" rx="45" fill="#0f172a"/>
        <g class="m-ptr-eyes" stroke="#22d3ee" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M 205 200 L 215 190 L 225 200"/><path d="M 275 200 L 285 190 L 295 200"/></g>
        <path class="m-ptr-smile" d="M 235 215 Q 250 225 265 215" stroke="#22d3ee" stroke-width="7" stroke-linecap="round" fill="none"/></g>
    </svg>
    <span class="m-ptr-tx" v-if="ptr.h > 24">{{ text }}</span>
  </div>`,
}

// 左右滑動切換大分頁的手勢狀態（夥伴／對話／設定／通知的橫向翻頁）
export const sw = reactive({ mode: '', locked: '', x0: 0, y0: 0, t0: 0, dx: 0, shift: 0, width: 360, dragging: false, moving: false })
