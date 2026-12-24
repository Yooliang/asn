// 冒煙測試的假後端回應表與注入頁面的原始碼（自 smoke-lib.mjs 搬出，#2479 清債，只搬不改）。
// 這支不 import smoke-lib.mjs：smoke-lib 會用 export * 把這裡轉出去，互相 import 載入時會卡住。
import { withProbeTables } from './smoke-registry.mjs'
import { LINE_CHAT_MSGS, LINE_GROUP_MSGS, LINE_LOOK_ME } from './smoke-line.mjs'
import { DTERM_ME, DTERM_ME2, DTERM_MEMBERS, DTERM_MEMBERS2, DTERM_NODE, LTERM_ME, LTERM_MEMBERS } from './smoke-desk-term.mjs'
import {
  BAR_MEMBERS, CHAT_MSGS_SAMPLE, CLOUD_BAR_ME, CONTEXT_FULL_MEMBERS, DNOTICE_ASK_MEMBERS, DNOTICE_ME, dnoticeMails, fakeTable, FPMARK_MEMBERS, GJUMP_MEMBERS, GJUMP_MSGS, GROUP_ME,
  GROUP_OFFLINE_LONG_ROOM, GROUP_OFFLINE_MANY_ROOM, GROUP_OFFLINE_ROOM, GROUP_ROOM, MACCT_MEMBERS, MANY_DEVICES, MTERMVIEW_TEXT, mtermviewFrames, PARTNER_ME, PARTNER_MEMBERS,
  PHOTO_ZOOM_FULL, PHOTO_ZOOM_MSGS, PROBES, TASKMGR_ME, TASKMGR_MEMBERS, taskmgrSnapshot, TASKS_SAMPLE, UNREAD_MEMBERS, unreadMails
} from './smoke-fixtures.mjs'
import { ABOUT_ME, ROSTER_ME, ROSTER_SAMPLE, ROSTERS } from './smoke-scenarios.mjs'
import { storeWithMe } from './smoke-me.mjs'
import { withTableCodes } from './smoke-codes.mjs'
import { CALL_LOG_JS } from './smoke-probe-js.mjs'
const setRoster = (t, members, me, extra) => { t.relay_list = { members }; t.store_load = storeWithMe(t, me, extra) }
const setGroupConfirms = (t, me) => { t.relay_group = { by: 'action', values: { group_confirm_list: { confirms: [] } }, fallback: null }; t.store_load = storeWithMe(t, me) }
const markAcked = t => { t.relay_ack = null; t.relay_read_sync = { marks: [] } }
const openLauncher = node => ({ machines: [{ node, online: true, launcher: { profiles: [] } }] })
const remoteViewOn = t => { t.term_view_remote_available = true; t.term_view_remote_start = { id: 'v1', expires_s: Math.floor(Date.now() / 1000) + 600 } }
const remoteViewOff = t => { t.term_view_remote_set = null; t.term_view_remote_stop = null }
export const tableFor = scenario => {
  let t = fakeTable(scenario.state)
  if (scenario.state.onboard) t.store_load = { by: 'name', values: {}, fallback: null }
  if (scenario.state.aboutPage) t.store_load = storeWithMe(t, ABOUT_ME)
  if (scenario.state.devicesPage) t.store_load = storeWithMe(t, ROSTER_ME)
  // #2111 ②：帳號卡的設備列以本機帳號庫為準（本機有這個帳號、且在用，那列才畫成「使用中」）
  if (scenario.state.localAcct) t.claude_accounts_list = [{ email: 'me@example.com', plan: 'claude_max', current: true }]
  if (scenario.state.fpMark === 'desk') {   // 設備頁精簡（#1499）：電腦版
    setRoster(t, FPMARK_MEMBERS.desk, TASKMGR_ME)
    t.relay_launchers = { machines: [{ node: 'M1', platform: 'android', launcher: null }, { node: 'M2', platform: 'android', launcher: null }] }
    t.device_known_list = { peers: [{ node: 'M1', name: '擁有者的手機', fingerprint: '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c', first_seen_ms: 1763000000000 }] }
  }
  if (scenario.state.manyDevices) t.relay_list = { members: MANY_DEVICES }
  if (scenario.state.partnerTab) setRoster(t, scenario.state.contextFull ? CONTEXT_FULL_MEMBERS : PARTNER_MEMBERS, PARTNER_ME)
  if (scenario.state.bar) {
    const cloud = scenario.state.bar.startsWith('cloud')
    setRoster(t, BAR_MEMBERS[scenario.state.bar], cloud ? CLOUD_BAR_ME : PARTNER_ME)
    t.relay_launchers = cloud ? { machines: [] } : openLauncher('P')
    if (scenario.state.bar === 'tasks') t.tasks_query = TASKS_SAMPLE
  }
  if (scenario.state.groupTab) {
    t.relay_rooms = { rooms: [scenario.state.offline ? (scenario.state.manyOffline ? GROUP_OFFLINE_MANY_ROOM : scenario.state.longName ? GROUP_OFFLINE_LONG_ROOM : GROUP_OFFLINE_ROOM) : GROUP_ROOM] }
    t.relay_room_read = { messages: [] }
    setGroupConfirms(t, GROUP_ME)
  }
  if (scenario.state.lineDict) t.__dict = true
  if (scenario.state.lineMsgs) t.relay_chat_history = { messages: LINE_CHAT_MSGS }
  if (scenario.state.lineDesk) t.relay_send_attachment = { id: '00000000-0000-4000-8000-0000000000d1', attachment_id: '00000000-0000-4000-8000-0000000000d2', name: 'photo.webp', bytes: 120 }
  if (scenario.state.updDl) { t.update_check = { version: '0.2.99', notes: '下載中改成直角進度條' }; t.update_install = null }
  if (scenario.state.chatMsgs) t.relay_chat_history = { messages: CHAT_MSGS_SAMPLE }
  if (scenario.state.camera) t.relay_send_attachment = { id: '00000000-0000-4000-8000-0000000000c1', attachment_id: '00000000-0000-4000-8000-0000000000c2', name: 'photo.webp', bytes: 120 }
  if (scenario.state.multiPhoto) { t.relay_send_attachment = { id: '00000000-0000-4000-8000-0000000000b1', attachment_id: '00000000-0000-4000-8000-0000000000b2', name: 'photo.webp', bytes: 120 }; t.__attachSeq = [t.relay_send_attachment, { id: '00000000-0000-4000-8000-0000000000b3', attachment_id: '00000000-0000-4000-8000-0000000000b4', name: 'photo.webp', bytes: 120 }] }
  if (scenario.state.gjump) {
    t.relay_list = { members: GJUMP_MEMBERS }
    t.relay_room_read = { messages: GJUMP_MSGS }; t.android_room_read = { messages: GJUMP_MSGS }
  }
  if (scenario.state.photoMsg) { t.relay_chat_history = { messages: PHOTO_ZOOM_MSGS }; t.relay_attachment_fetch = { name: '貓.webp', mime: 'image/webp', data_url: PHOTO_ZOOM_FULL } }   // 看大圖縮放（#1498）
  if (scenario.state.groupMsgs) { t.relay_room_read = { messages: LINE_GROUP_MSGS }; t.android_room_read = { messages: LINE_GROUP_MSGS } }   // 群組裡放對方、自己、系統提示各一則（LINE 外觀看泡泡）
  if (scenario.state.lookPage) t.store_load = storeWithMe(t, LINE_LOOK_ME)   // 電腦「設定 → 外觀」（存檔的頭像模式／底色是 left／none）
  if (scenario.state.munread) {
    t.relay_list = { members: UNREAD_MEMBERS }
    t.relay_inbox = { messages: unreadMails() }
    t.show_toast = null
    markAcked(t)
  }
  if (scenario.state.roster) t.acct_roster = ROSTERS[scenario.state.roster] ?? ROSTER_SAMPLE
  if (scenario.state.dnotice) {
    t.relay_inbox = { messages: dnoticeMails() }
    markAcked(t)
    t.open_chat = null
    t.show_toast = null   // 新通知會跳右下角提示
    t.store_load = storeWithMe(t, DNOTICE_ME[scenario.state.dnotice])
  }
  if (scenario.state.dnoticeDevices) t.relay_list = { members: MACCT_MEMBERS.two }
  if (scenario.state.dnoticeAsks) t.relay_list = { members: DNOTICE_ASK_MEMBERS }
  if (scenario.state.dtermLocal) {
    setRoster(t, LTERM_MEMBERS, LTERM_ME)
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
    setRoster(t, scenario.state.dtermTabs ? DTERM_MEMBERS2 : DTERM_MEMBERS, scenario.state.dtermTabs ? DTERM_ME2 : DTERM_ME)
    t.update_remote_status = { nodes: [{ id: DTERM_NODE, update: null }] }
    remoteViewOn(t)
    remoteViewOff(t)
    t.term_view_remote_input = null
    t.stt_status = { ready: true }
    t.__emitOn = { term_view_remote_start: scenario.state.dtermColor ? mtermviewFrames('v1', true) : mtermviewFrames('v1') }
  }
  if (scenario.state.taskmgr) {
    t.relay_list = { members: TASKMGR_MEMBERS }
    t.relay_launchers = openLauncher('P')
    t.task_manager_list = taskmgrSnapshot()
    t.term_stop = null
    t.store_load = storeWithMe(t, TASKMGR_ME)
  }
  if (scenario.state.rosterConnecting) t.__hang = ['relay_list', 'relay_inbox']
  if (scenario.state.rosterFail || scenario.state.rosterConnecting) {
    if (scenario.state.rosterFail) { delete t.relay_list; delete t.relay_inbox }
    // 手機要停在「夥伴」分頁才看得到名單的空白說明
    t.store_load = storeWithMe(t, { ...JSON.parse(t.store_load?.values?.me ?? '{}'), navTab: 'list' })
  }
  t = withProbeTables(t, scenario, PROBES)
  // 外觀「現代」（0.2.18）：存檔裡的外觀（電腦 me.skin、手機 me.mobilePrefs.skin）設成 skin，其他存檔照各情境
  if (scenario.state.skin) {
    const me = JSON.parse(t.store_load?.values?.me ?? '{}')
    t.relay_send = t.relay_send ?? { seq: 1 }   // 現代情境的鍵盤檢查會真的送出一則
    t.store_load = storeWithMe(t, { ...me, skin: scenario.state.skin, mobilePrefs: { ...(me.mobilePrefs ?? {}), skin: scenario.state.skin } })
  }
  return withTableCodes(t)   // 後台現在送的名單視窗列與來信都帶夥伴代號（沒寫的補上固定假代號；明寫 null 才是還沒登記好）
}

// 注入頁面的腳本（在任何頁面程式之前執行）：假 Tauri
export const injectSource = table => `(() => {
  const T = ${JSON.stringify(table)};
  const missing = (globalThis.__smokeMissing = []);
  try { localStorage.removeItem('asnRosterCache') } catch (e) {}
  try { localStorage.getItem('asnLang') || localStorage.setItem('asnLang', T.__lang ?? 'zh-Hant') } catch (e) {}
  if (T.__agentInstallUi) globalThis.__smokeAgentInstallUi = true;
  if (T.__fastPoll) { const si = globalThis.setInterval.bind(globalThis); globalThis.setInterval = (fn, ms, ...rest) => si(fn, ms === 15000 ? T.__fastPoll : ms, ...rest) }
  if (T.__launchInstallBtn) globalThis.__smokeLaunchInstallBtn = true;
  if (T.__phoneShell) globalThis.AsnAndroid = Object.assign(globalThis.AsnAndroid || {}, { vibrate() {} });
  if (T.__dict) globalThis.AsnAndroid = Object.assign(globalThis.AsnAndroid || {}, { vibrate() {}, callAvailable: () => true, callMicState: () => 'ask', callRequestMic() { (globalThis.__smokeDict ||= []).push('ask') }, callListen() { (globalThis.__smokeDict ||= []).push('listen') }, callStopListen() {}, callEnd() {}, callSpeak() {}, callStopSpeak() {} });
  // 念出訊息（#2304）：表裡的 __speak＝true 就給一個假的念出外殼（念與停都記在 __smokeSpeak），手機對方的每則訊息才有喇叭鈕
  if (T.__speak) globalThis.AsnAndroid = Object.assign(globalThis.AsnAndroid || {}, { vibrate() {}, readAvailable: () => true, readSpeak(id, text, voice) { (globalThis.__smokeSpeak ||= []).push({ id, text, voice }) }, readStop() { (globalThis.__smokeSpeak ||= []).push('stop') }, readVoices: () => JSON.stringify({ voices: [], langs: [] }) });
  const tv = T.__tvLive ? (globalThis.__smokeTv = { paused: false, timer: 0, seq: 0, sent: 0, id: 7 }) : null;
  const tvSend = () => {
    tv.seq++; tv.sent++;
    const payload = { view_id: tv.id, seq: tv.seq, text: T.__tvLive.text + String.fromCharCode(13, 10) + '  更新 ' + tv.seq, meta: { cursor_x: 2, cursor_y: 3, cols: 120, rows: 40 } };
    for (const fn of ((globalThis.__smokeListeners || {})['term-view-frame'] || [])) fn({ event: 'term-view-frame', payload });
  };
  const around = (globalThis.__smokeAround = []);
  const baseInvoke = async (cmd, args) => {
      if (T.__only && cmd.indexOf('plugin:') !== 0 && T.__only.indexOf(cmd) < 0) { missing.push(cmd); throw 'Command ' + cmd + ' not found' }
      if (T.__fail &&Object.prototype.hasOwnProperty.call(T.__fail, cmd)) { ${CALL_LOG_JS} throw T.__fail[cmd] }   // 後台回錯誤（#1763 T3）：表裡的 __fail[指令]＝錯誤文字
      if (T.__hang && T.__hang.indexOf(cmd) >= 0) { ${CALL_LOG_JS} return new Promise(() => {}) }   // 讀取中的畫面（#1763 T3）：這個指令永遠不回
      if (!Object.prototype.hasOwnProperty.call(T, cmd)) { missing.push(cmd); throw 'command ' + cmd + ' not found' }
      ${CALL_LOG_JS}
      if (Array.isArray(T.__hang) && T.__hang.includes(cmd)) return new Promise(() => {});   // 一直不回：核心停在連線中
      // 本機終端的假後台（__tvLive）：開了就每 100 毫秒推一幅，paused 時不推、恢復時補推一幅；__smokeTv.sent＝一共推了幾幅
      if (tv) {
        if (cmd === 'term_view_open') { clearInterval(tv.timer); tv.timer = setInterval(() => { if (!tv.paused) tvSend() }, 100); setTimeout(tvSend, 50); return tv.id }
        if (cmd === 'term_view_close') { clearInterval(tv.timer); return null }
        if (cmd === 'term_view_set') { const was = tv.paused; tv.paused = !!(args && args.paused); if (was && !tv.paused) tvSend(); return null }
      }
      if (cmd === 'relay_send_attachment' && Array.isArray(T.__attachSeq)) { const i = globalThis.__smokeAttachSends = (globalThis.__smokeAttachSends || 0) + 1; return JSON.parse(JSON.stringify(T.__attachSeq[Math.min(i, T.__attachSeq.length) - 1])) }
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
  };
  globalThis.__TAURI__ = {
    // 事件：listen 記下回呼；表裡的 __emitOn[指令] 在那個指令被呼叫後依序推事件（例如看別台終端的假畫面幀）。回呼收到的是 { payload }，和真的 Tauri 一樣
    event: {
      listen: async (evt, fn) => { const ls = (globalThis.__smokeListeners ||= {}); (ls[evt] ||= []).push(fn); return () => { ls[evt] = (ls[evt] || []).filter(f => f !== fn) } },
      emit: async () => {},
    },
    window: { getCurrentWindow: () => ({ startResizeDragging() {}, label: 'smoke' }) },
    core: { invoke: (cmd, args) => around.reduce((next, run) => (c, a) => run(c, a, next), baseInvoke)(cmd, args) },
  };
})();`
