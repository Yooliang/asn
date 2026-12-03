// 冒煙測試的假後端回應表與注入頁面的原始碼（自 smoke-lib.mjs 搬出，#2479 清債，只搬不改）。
// 這支不 import smoke-lib.mjs：smoke-lib 會用 export * 把這裡轉出去，互相 import 載入時會卡住。
import { withProbeTables } from './smoke-registry.mjs'
import { LINE_CHAT_MSGS, LINE_GROUP_MSGS, LINE_LOOK_ME } from './smoke-line.mjs'
import { DTERM_ME, DTERM_ME2, DTERM_MEMBERS, DTERM_MEMBERS2, DTERM_NODE, LTERM_ME, LTERM_MEMBERS } from './smoke-desk-term.mjs'
import {
  BAR_MEMBERS, cardsRoster, CHAT_MSGS_SAMPLE, DNOTICE_ME, dnoticeMails, fakeTable, FPMARK_MEMBERS, GJUMP_MEMBERS, GJUMP_MSGS, GROUP_ME,
  GROUP_OFFLINE_LONG_ROOM, GROUP_OFFLINE_ROOM, GROUP_ROOM, layoutAcctList, layoutRoster, legacyChats, legacyMails, legacyMe, legacyMembers,
  LINE_TABLE_MSGS, MACCT_ME, MACCT_MEMBERS, MANY_DEVICES, MBAR_ME, MBAR_MEMBERS, MCLOUD_MEMBERS, mcloudAcctList, MGROUP_ME, MLAUNCH_LAUNCHER, MNOTICE_ME,
  mpermreqRows, MTERMVIEW_TEXT, mtermviewFrames, noselfRoster, noticeMails, PARTNER_ME, PARTNER_MEMBERS, permDangerRows, PHOTO_ZOOM_FULL,
  PHOTO_ZOOM_MSGS, PROBES, TASKMGR_ME, TASKMGR_MEMBERS, taskmgrSnapshot, TASKS_SAMPLE, UNREAD_MEMBERS, unreadMails
} from './smoke-fixtures.mjs'
import { ABOUT_ME, MROSTER_ME, ROSTER_GEMINI, ROSTER_ME, ROSTER_SAMPLE, ROSTERS } from './smoke-scenarios.mjs'
export const tableFor = scenario => {
  let t = fakeTable(scenario.state)
  if (scenario.state.onboard) t.store_load = { by: 'name', values: {}, fallback: null }
  if (scenario.state.aboutPage) t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(ABOUT_ME) } }
  if (scenario.state.devicesPage) t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(ROSTER_ME) } }
  // #2111 ②：帳號卡的設備列以本機帳號庫為準（本機有這個帳號、且在用，那列才畫成「使用中」）
  if (scenario.state.localAcct) t.claude_accounts_list = [{ email: 'me@example.com', plan: 'claude_max', current: true }]
  if (scenario.state.fpMark === 'desk') {   // 設備頁精簡（#1499）：電腦版
    t.relay_list = { members: FPMARK_MEMBERS.desk }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(TASKMGR_ME) } }
    t.relay_launchers = { machines: [{ node: 'M1', platform: 'android', launcher: null }, { node: 'M2', platform: 'android', launcher: null }] }
    t.device_known_list = { peers: [{ node: 'M1', name: '擁有者的手機', fingerprint: '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c', first_seen_ms: 1763000000000 }] }
  }
  if (scenario.state.fpMark === 'phone') {   // 設備頁精簡（#1499）：手機
    t.relay_list = { members: FPMARK_MEMBERS.phone }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MROSTER_ME) } }
    t.android_launchers = { machines: [{ node: 'P', platform: 'android', launcher: null }] }
    t.android_known_list = { peers: [{ node: 'Q', name: '辦公室', confirmed: true, fp: '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c', first_seen_ms: 1763000000000 }, { node: 'R', name: '工作機', confirmed: false, first_seen_ms: 1763000000000 }] }
  }
  if (scenario.state.manyDevices) t.relay_list = { members: MANY_DEVICES }
  if (scenario.state.partnerTab) { t.relay_list = { members: PARTNER_MEMBERS }; t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(PARTNER_ME) } } }
  if (scenario.state.bar) {
    t.relay_list = { members: BAR_MEMBERS[scenario.state.bar] }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(PARTNER_ME) } }
    t.relay_launchers = { machines: [{ node: 'P', online: true, launcher: { profiles: [] } }] }   // 這台開放遠端管理：ACP 的切換模型可按
    t.partner_console_query = { can_toggle: true, visible: true }
    if (scenario.state.bar === 'tasks') t.tasks_query = TASKS_SAMPLE
  }
  if (scenario.state.mbar) {
    t.relay_list = { members: MBAR_MEMBERS[scenario.state.mbar] }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MBAR_ME) } }
    t.android_launchers = { machines: [{ node: 'Q', online: true, launcher: { profiles: [] } }] }   // 那台開放遠端管理：切換模型、管理可按
  }
  if (scenario.state.mgroup) {
    t.relay_rooms = { rooms: [scenario.state.external ? { ...GROUP_ROOM, external: true } : scenario.state.offline ? (scenario.state.longName ? GROUP_OFFLINE_LONG_ROOM : GROUP_OFFLINE_ROOM) : GROUP_ROOM] }
    t.relay_send_attachment = { seq: 1 }
    t.android_room_read = { messages: [] }
    t.relay_group = { by: 'action', values: { group_confirm_list: { confirms: [] } }, fallback: null }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MGROUP_ME) } }
  }
  if (scenario.state.groupTab) {
    t.relay_rooms = { rooms: [scenario.state.offline ? (scenario.state.longName ? GROUP_OFFLINE_LONG_ROOM : GROUP_OFFLINE_ROOM) : GROUP_ROOM] }
    t.relay_room_read = { messages: [] }
    t.relay_group = { by: 'action', values: { group_confirm_list: { confirms: [] } }, fallback: null }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(GROUP_ME) } }
  }
  if (scenario.state.lineDict) t.__dict = true   // LINE 手機（#1536）：有語音輸入的麥克風
  if (scenario.state.lineTable) t.relay_chat_history = { messages: LINE_TABLE_MSGS }   // LINE 手機（#1536）：寬表格與長句
  if (scenario.state.lineMsgs) t.relay_chat_history = { messages: LINE_CHAT_MSGS }   // LINE 外觀（二）：自己、對方連發兩則、自己
  if (scenario.state.lineDesk) t.relay_send_attachment = { id: '00000000-0000-4000-8000-0000000000d1', attachment_id: '00000000-0000-4000-8000-0000000000d2', name: 'photo.webp', bytes: 120 }   // LINE 電腦版（#1527）：按鈕區送圖片回成功
  if (scenario.state.updDl) { t.update_check = { version: '0.2.99', notes: '下載中改成直角進度條' }; t.update_install = null }   // 下載中（#1526）：有新版、按「更新」後一直停在下載中（進度由探測推事件）
  if (scenario.state.chatMsgs) t.relay_chat_history = { messages: CHAT_MSGS_SAMPLE }   // 對話裡放幾則來回的信（看訊息卡片）
  if (scenario.state.camera) t.relay_send_attachment = { id: '00000000-0000-4000-8000-0000000000c1', attachment_id: '00000000-0000-4000-8000-0000000000c2', name: 'photo.webp', bytes: 120 }   // 拍照（#1490）：送出回成功
  if (scenario.state.multiPhoto) t.relay_send_attachment = { id: '00000000-0000-4000-8000-0000000000b1', attachment_id: '00000000-0000-4000-8000-0000000000b2', name: 'photo.webp', bytes: 120 }   // 一次選多張（#1497）：每一張都回寄出成功
  if (scenario.state.gjump) {   // 群組點成員跳一對一（#1515）：夥伴名單有審稿；群組裡審稿、報表各說一句
    t.relay_list = { members: GJUMP_MEMBERS }
    t.relay_room_read = { messages: GJUMP_MSGS }; t.android_room_read = { messages: GJUMP_MSGS }
  }
  if (scenario.state.photoMsg) { t.relay_chat_history = { messages: PHOTO_ZOOM_MSGS }; t.relay_attachment_fetch = { name: '貓.webp', mime: 'image/webp', data_url: PHOTO_ZOOM_FULL } }   // 看大圖縮放（#1498）
  if (scenario.state.groupMsgs) { t.relay_room_read = { messages: LINE_GROUP_MSGS }; t.android_room_read = { messages: LINE_GROUP_MSGS } }   // 群組裡放對方、自己、系統提示各一則（LINE 外觀看泡泡）
  if (scenario.state.lookPage) t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(LINE_LOOK_ME) } }   // 電腦「設定 → 外觀」（存檔的頭像模式／底色是 left／none）
  if (scenario.state.munread) {
    t.relay_list = { members: UNREAD_MEMBERS }
    t.relay_inbox = { messages: unreadMails() }
    t.show_toast = null   // 電腦版收到新信會跳通知
    t.relay_ack = null
    t.relay_read_sync = { marks: [] }
  }
  if (scenario.state.mchatList) t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify({ ...MBAR_ME, navChat: false }) } }   // 上次停在對話清單（不是某一則）
  // 手機開 App 先看「對話」清單（0.2.18）：要從夥伴頁開始的情境（例如點右上角「＋」）用 mtab 指定存檔停在哪一頁
  if (scenario.state.mtab) t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify({ navTab: scenario.state.mtab }) } }
  if (scenario.state.roster) t.acct_roster = ROSTERS[scenario.state.roster] ?? ROSTER_SAMPLE   // 沒放＝後台沒部署（指令被拒），畫面要退回舊的顯示、不出錯
  if (scenario.state.macct) {
    t.relay_list = { members: MACCT_MEMBERS[scenario.state.macct] }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MACCT_ME) } }
    t.android_launchers = { machines: [] }
    t.android_acct_roster = ROSTER_SAMPLE
  }
  if (scenario.state.mlayout) {
    t.relay_list = { members: MACCT_MEMBERS.two }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MROSTER_ME) } }
    t.android_launchers = { machines: [] }
    t.android_acct_roster = layoutRoster()
    t.android_acct_list = layoutAcctList()
  }
  if (scenario.state.mlaunch) {
    t.relay_list = { members: MACCT_MEMBERS.one }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MACCT_ME) } }
    t.android_launchers = { machines: [{ node: 'Q', online: true, launcher: MLAUNCH_LAUNCHER }] }
  }
  if (scenario.state.mnotice) {
    t.relay_list = { members: MACCT_MEMBERS.two }
    t.relay_inbox = { messages: noticeMails() }
    t.relay_ack = null
    t.relay_read_sync = { marks: [] }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MNOTICE_ME[scenario.state.mnotice]) } }
  }
  if (scenario.state.dnotice) {
    t.relay_inbox = { messages: dnoticeMails() }
    t.relay_ack = null
    t.relay_read_sync = { marks: [] }
    t.open_chat = null
    t.show_toast = null   // 新通知會跳右下角提示
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(DNOTICE_ME[scenario.state.dnotice]) } }
  }
  if (scenario.state.mrelease) {
    const rows = v => [{ version: v, date: '', lines: [], platforms: ['官網', 'Play'] }]
    t.site_releases = []
    t.__releasesSeq = [rows('0.0.0'), rows('99.0.0')]
  }
  if (scenario.state.mnoticeLegacy) {
    t.relay_list = { members: legacyMembers() }
    t.relay_inbox = { messages: legacyMails() }
    t.relay_ack = null
    t.relay_read_sync = { marks: [] }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, chats: JSON.stringify(legacyChats()), me: JSON.stringify(legacyMe(scenario.state.mnoticeLegacy)) } }
  }
  if (scenario.state.mtermview) {
    t.relay_list = { members: MBAR_MEMBERS.claude }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MBAR_ME) } }
    t.android_launchers = { machines: [{ node: 'Q', online: true, launcher: { profiles: [] } }] }
    t.term_view_remote_available = true
    t.term_view_remote_start = { id: 'v1', expires_s: Math.floor(Date.now() / 1000) + 600 }
    t.__confirmViewer = scenario.state.mtermview === true || scenario.state.mtermview === 'late' ? 'ok' : scenario.state.mtermview
    if (scenario.state.mtermview === 'late') t.__confirmDelay = 1500
    t.term_view_remote_set = null
    t.term_view_remote_stop = null
    t.__emitOn = { term_view_remote_start: mtermviewFrames('v1') }
  }
  if (scenario.state.dtermLocal) {
    // 電腦版本機終端：夥伴在這台、在共用終端服務裡；假後台依 paused 停推畫面（見 injectSource 的 __tvLive）
    t.relay_list = { members: LTERM_MEMBERS }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(LTERM_ME) } }
    t.term_view_available = true
    t.term_view_open = 7
    t.term_view_close = null
    t.term_view_set = null
    t.term_view_input = null
    t.term_view_history = null
    t.__tvLive = { text: MTERMVIEW_TEXT }
  }
  if (scenario.state.dterm) {
    // 電腦版：開著別台（Q）上夥伴的對話，按鈕列「終端」＝看那台的畫面；那台在本人帳號底下（update_remote_status 有它）
    t.relay_list = { members: scenario.state.dtermTabs ? DTERM_MEMBERS2 : DTERM_MEMBERS }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(scenario.state.dtermTabs ? DTERM_ME2 : DTERM_ME) } }
    t.update_remote_status = { nodes: [{ id: DTERM_NODE, update: null }] }
    t.term_view_remote_available = true
    t.term_view_remote_start = { id: 'v1', expires_s: Math.floor(Date.now() / 1000) + 600 }
    t.term_view_remote_set = null
    t.term_view_remote_stop = null
    t.term_view_remote_input = null
    t.stt_status = { ready: true }   // 語音引擎已就緒：按麥克風會留下語音提示（驗證打字中的警示不被蓋掉）
    t.__emitOn = { term_view_remote_start: scenario.state.dtermColor ? mtermviewFrames('v1', true) : mtermviewFrames('v1') }
  }
  if (scenario.state.mpermreq) {
    t.relay_list = { members: MBAR_MEMBERS.claude }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MBAR_ME) } }
    t.android_perm_req_list = { requests: scenario.state.permKind ? permDangerRows(scenario.state.permKind) : mpermreqRows(), recent: [] }
    if (scenario.state.permKind) t.android_perm_req_decide = { ok: true, status: 'decided' }
  }
  if (scenario.state.mnoself) {
    t.relay_list = { members: MACCT_MEMBERS.two }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MROSTER_ME) } }
    // noplat：後台的設備清單沒有這支手機（平台還沒回報）；android：有，平台是 android
    t.android_launchers = { machines: scenario.state.mnoself === 'android' ? [{ node: 'P', platform: 'android', launcher: null }] : [] }
    t.android_acct_roster = noselfRoster()
    t.android_acct_list = layoutAcctList()
  }
  if (scenario.state.mcloud) {
    t.relay_list = { members: MCLOUD_MEMBERS }
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MROSTER_ME) } }
    t.android_launchers = { machines: scenario.state.mcloud === 'android' ? [{ node: 'P', platform: 'android', launcher: null }] : [] }
    t.android_acct_roster = ROSTER_SAMPLE
    t.android_acct_list = mcloudAcctList()
  }
  if (scenario.state.taskmgr) {
    t.relay_list = { members: TASKMGR_MEMBERS }
    t.relay_launchers = { machines: [{ node: 'P', online: true, launcher: { profiles: [] } }] }   // 這台開放遠端管理：停止才能按
    t.task_manager_list = taskmgrSnapshot()
    t.term_stop = null   // 假後台：停止「接回中」那一列會呼叫它，參數記在 __smokeCalls
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(TASKMGR_ME) } }
  }
  if (scenario.state.mroster) { t.android_acct_roster = scenario.state.mroster === 'cards' ? cardsRoster() : ROSTER_GEMINI; t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(MROSTER_ME) } } }
  // 探測檔自帶的假後台欄位（#1540）：table(scenario, t) 回傳要蓋上去的欄位，沒有就回 undefined
  // 名單讀不到：後台的名單指令不給回應（假後台對沒登記的指令會丟錯），核心判成連不上（#1808）
  if (scenario.state.rosterConnecting) t.__hang = ['relay_list', 'relay_inbox']
  if (scenario.state.rosterFail || scenario.state.rosterConnecting) {
    if (scenario.state.rosterFail) { delete t.relay_list; delete t.relay_inbox }
    // 手機要停在「夥伴」分頁才看得到名單的空白說明
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify({ ...JSON.parse(t.store_load?.values?.me ?? '{}'), navTab: 'list' }) } }
  }
  t = withProbeTables(t, scenario, PROBES)
  // 外觀「現代」（0.2.18）：存檔裡的外觀（電腦 me.skin、手機 me.mobilePrefs.skin）設成 skin，其他存檔照各情境
  if (scenario.state.skin) {
    const me = JSON.parse(t.store_load?.values?.me ?? '{}')
    t.relay_send = t.relay_send ?? { seq: 1 }   // 現代情境的鍵盤檢查會真的送出一則
    t.store_load = { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify({ ...me, skin: scenario.state.skin, mobilePrefs: { ...(me.mobilePrefs ?? {}), skin: scenario.state.skin } }) } }
  }
  return t
}

// 注入頁面的腳本（在任何頁面程式之前執行）：假 Tauri
export const injectSource = table => `(() => {
  const T = ${JSON.stringify(table)};
  const missing = (globalThis.__smokeMissing = []);
  // 手機看終端的本人確認（PR③ 的外殼）：表裡的 __confirmViewer＝'ok'／'cancel'／'no_lock'；每次確認都記在 __smokeConfirms
  // 語音輸入（#1536）：表裡的 __dict＝true 就給一個假的通話外殼（還沒允許麥克風：按下去先停在準備中，探測用 __asnCallEvent 送「允許」才開始聽；開始聽之後一直停在聆聽中、不回結果），手機輸入列才會有麥克風
  // 冒煙：把「15 秒一次」的計時縮短（#2355 P4：電腦版追別台開窗進度每 15 秒查一次，探測不用真的等）；只在假後台設了 __fastPoll（毫秒）的情境，且只動 15000 這一種間隔
  if (T.__fastPoll) { const si = globalThis.setInterval.bind(globalThis); globalThis.setInterval = (fn, ms, ...rest) => si(fn, ms === 15000 ? T.__fastPoll : ms, ...rest) }
  if (T.__launchInstallBtn) globalThis.__smokeLaunchInstallBtn = true;   // 冒煙：打開 Claude 那一列的「進行安裝／進行更新」旗標（#1548 ⑤；正式版旗標預設關）
  if (T.__dict) globalThis.AsnAndroid = Object.assign(globalThis.AsnAndroid || {}, { vibrate() {}, callAvailable: () => true, callMicState: () => 'ask', callRequestMic() { (globalThis.__smokeDict ||= []).push('ask') }, callListen() { (globalThis.__smokeDict ||= []).push('listen') }, callStopListen() {}, callEnd() {}, callSpeak() {}, callStopSpeak() {} });
  // 念出訊息（#2304）：表裡的 __speak＝true 就給一個假的念出外殼（念與停都記在 __smokeSpeak），手機對方的每則訊息才有喇叭鈕
  if (T.__speak) globalThis.AsnAndroid = Object.assign(globalThis.AsnAndroid || {}, { vibrate() {}, readAvailable: () => true, readSpeak(id, text, voice) { (globalThis.__smokeSpeak ||= []).push({ id, text, voice }) }, readStop() { (globalThis.__smokeSpeak ||= []).push('stop') }, readVoices: () => JSON.stringify({ voices: [], langs: [] }) });
  if (T.__confirmViewer) globalThis.AsnAndroid = { confirmViewer(id) { (globalThis.__smokeConfirms ||= []).push(id); setTimeout(() => globalThis.__asnConfirmViewer && globalThis.__asnConfirmViewer(id, T.__confirmViewer), T.__confirmDelay || 30) } };
  const tv = T.__tvLive ? (globalThis.__smokeTv = { paused: false, timer: 0, seq: 0, sent: 0, id: 7 }) : null;
  const tvSend = () => {
    tv.seq++; tv.sent++;
    const payload = { view_id: tv.id, seq: tv.seq, text: T.__tvLive.text + String.fromCharCode(13, 10) + '  更新 ' + tv.seq, meta: { cursor_x: 2, cursor_y: 3, cols: 120, rows: 40 } };
    for (const fn of ((globalThis.__smokeListeners || {})['term-view-frame'] || [])) fn({ event: 'term-view-frame', payload });
  };
  globalThis.__TAURI__ = {
    // 事件：listen 記下回呼；表裡的 __emitOn[指令] 在那個指令被呼叫後依序推事件（例如看別台終端的假畫面幀）。回呼收到的是 { payload }，和真的 Tauri 一樣
    event: {
      listen: async (evt, fn) => { const ls = (globalThis.__smokeListeners ||= {}); (ls[evt] ||= []).push(fn); return () => { ls[evt] = (ls[evt] || []).filter(f => f !== fn) } },
      emit: async () => {},
    },
    window: { getCurrentWindow: () => ({ startResizeDragging() {}, label: 'smoke' }) },
    core: { invoke: async (cmd, args) => {
      if (T.__fail && Object.prototype.hasOwnProperty.call(T.__fail, cmd)) { (globalThis.__smokeCalls ||= []).push([cmd, args]); throw T.__fail[cmd] }   // 後台回錯誤（#1763 T3）：表裡的 __fail[指令]＝錯誤文字
      if (T.__hang && T.__hang.indexOf(cmd) >= 0) { (globalThis.__smokeCalls ||= []).push([cmd, args]); return new Promise(() => {}) }   // 讀取中的畫面（#1763 T3）：這個指令永遠不回
      if (!Object.prototype.hasOwnProperty.call(T, cmd)) { missing.push(cmd); throw 'command ' + cmd + ' not found' }
      (globalThis.__smokeCalls ||= []).push([cmd, args]);
      if (Array.isArray(T.__hang) && T.__hang.includes(cmd)) return new Promise(() => {});   // 一直不回：核心停在連線中
      // 本機終端的假後台（__tvLive）：開了就每 100 毫秒推一幅，paused 時不推、恢復時補推一幅；__smokeTv.sent＝一共推了幾幅
      if (tv) {
        if (cmd === 'term_view_open') { clearInterval(tv.timer); tv.timer = setInterval(() => { if (!tv.paused) tvSend() }, 100); setTimeout(tvSend, 50); return tv.id }
        if (cmd === 'term_view_close') { clearInterval(tv.timer); return null }
        if (cmd === 'term_view_set') { const was = tv.paused; tv.paused = !!(args && args.paused); if (was && !tv.paused) tvSend(); return null }
      }
      // 版本紀錄（#1501）：表裡的 __releasesSeq 是一串回應，第 n 次讀回第 n 筆（不夠就一直回最後一筆）；__smokeRelReads 記讀了幾次
      if (cmd === 'site_releases' && Array.isArray(T.__releasesSeq)) { const i = globalThis.__smokeRelReads = (globalThis.__smokeRelReads || 0) + 1; return JSON.parse(JSON.stringify(T.__releasesSeq[Math.min(i, T.__releasesSeq.length) - 1])) }
      const ev = T.__emitOn && T.__emitOn[cmd];
      if (Array.isArray(ev)) ev.forEach((e, i) => setTimeout(() => { for (const fn of ((globalThis.__smokeListeners || {})[e.event] || [])) fn({ event: e.event, payload: JSON.parse(JSON.stringify(e.payload)) }) }, 50 * (i + 1)));
      // 探測中途換掉某個指令的回應（例如「剛裝好 Claude，再偵測一次」）：頁面設 globalThis.__smokeOverride = { 指令: 值 }
      if (globalThis.__smokeOverride && Object.prototype.hasOwnProperty.call(globalThis.__smokeOverride, cmd)) return JSON.parse(JSON.stringify(globalThis.__smokeOverride[cmd]));
      const v = T[cmd];
      if (v && typeof v === 'object' && v.by) {
        const k = args && args[v.by], r = Object.prototype.hasOwnProperty.call(v.values, k) ? v.values[k] : v.fallback;
        if (r && r.__hang) return new Promise(() => {});   // 這一筆永遠不回（#1911：圖片一直在下載中）
        if (r && r.__fail) throw r.__fail;                  // 這一筆回錯誤（#1911：圖片沒載入成功）
        return r;
      }
      return v === undefined ? null : JSON.parse(JSON.stringify(v));
    } },
  };
})();`
