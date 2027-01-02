import { shownPhotos } from '../photo/photo.mjs'
import { plainNetwork } from '../notice/plain-errors.mjs'
import { isSuspended, suspendedError } from '../notice/suspended.mjs'
import { createWindowHub as makeWindowHub } from './event-hub.mjs'
import { host, makeHost, isInjected } from './host.mjs'
const loadedHost = makeHost()
const H = () => (isInjected() ? host : loadedHost)

// 出口失敗寫記錄（#2106）：只記指令名與原文（限長），不記 args（可能含信件內容、路徑、金鑰）。
// 同一指令＋同一原文 60 秒內只記一行：輪詢類指令（收信、視窗狀態、終端狀態）失敗時會每幾秒重來，不去重 ui.log 會被洗掉。
// ui_log 自己不記：它失敗→記一行→排進佇列→再呼叫 ui_log 失敗，會繞圈。
export const INVOKE_LOG_TEXT_MAX = 300
export const INVOKE_LOG_DEDUP_MS = 60000
const INVOKE_LOG_SKIP = new Set(['ui_log'])
const recentFail = new Map()
const logFail = (cmd, msg) => {
  try {
    if (INVOKE_LOG_SKIP.has(cmd)) return
    const text = String(msg).replace(/\s+/g, ' ').trim().slice(0, INVOKE_LOG_TEXT_MAX)
    const key = `${cmd}\n${text}`
    const now = Date.now()
    const last = recentFail.get(key)
    if (last !== undefined && Math.abs(now - last) < INVOKE_LOG_DEDUP_MS) return
    if (recentFail.size >= 200) for (const [k, t] of recentFail) if (now - t >= INVOKE_LOG_DEDUP_MS) recentFail.delete(k)
    if (recentFail.size >= 200) recentFail.clear()
    recentFail.set(key, now)
    console.warn('[ASN]', `invoke 失敗：${cmd} ${text}`)
  } catch { /* 記錄本身出錯不能影響呼叫端 */ }
}
export const invoke = async (cmd, args) => {
  try { return await H().invoke(cmd, args) } catch (e) {
    const msg = typeof e === 'string' ? e : (e?.message ?? String(e))
    logFail(cmd, msg)
    if (isSuspended(msg)) throw suspendedError()
    const m = /^\s*\[(settings|report|rename|auth|stt|web):([a-z_]+)\]\s*/.exec(msg)
    const err = new Error(plainNetwork(m ? msg.slice(m[0].length) : msg))
    if (m) err.code = `${m[1]}:${m[2]}`
    throw err
  }
}
// 開外部連結：沒有 Tauri（純網頁、測試）就什麼都不做，回 undefined（維持 chatpane 以前的 ?. 行為）
export const openLink = url => (H().available ? invoke('open_link', { url }) : undefined)
export const listen = (evt, fn) => H().listen(evt, fn)
const hubListen = (evt, fn, own) => (own && H().listenOwn ? H().listenOwn(evt, fn) : listen(evt, fn))
export const emit = (evt, payload) => H().emit(evt, payload)
export const ctl = op => invoke('win_ctl', { op })
const hubTransport = () => ({ listen: hubListen, emit, emitTo:(label, evt, payload) => H().emitTo(label, evt, payload) })
export const createWindowHub = () => makeWindowHub({ ...hubTransport(), log: m => console.info('[ASN]', m), warn: m => console.warn('[ASN]', m) })
export const bindRustEvents = hub => hub.attachRust(hubTransport().listen)
if (H().hasEvent) createWindowHub().subscribe('attach-cache-cleared', () => shownPhotos.clear())

export const makeRelayApi = (call = invoke) => ({
  list: () => call('relay_list'),
  inbox: () => call('relay_inbox'),
  ack: ids => call('relay_ack', { ids }),
  send: payload => call('relay_send', { payload }),
  history: (node, agent, partnerId, before, limit, held) => call('relay_chat_history', { node, agent: agent || null, partnerId: partnerId || null, before: before || null, limit: limit || null, ...(held ? { held } : {}) }),
  sentStatus: ids => call('relay_sent_status', { ids }).then(r => r?.status ?? []),
  readSync: body => call('relay_read_sync', { body }),
  avatar: node => call('relay_avatar', { node }),
  partnerAvatar: partner => call('relay_partner_avatar', { partner }),
  doingWatch: req => call('partner_doing_watch', req),
  setAvatar: avatar => call('relay_set_avatar', { avatar }),
  sendAttachment: payload => call('relay_send_attachment', { payload }),
  rooms: () => call('relay_rooms'),
  pair: (action, body) => call('relay_pair', { action, body }),
})
export const relayApi = makeRelayApi()

export const mailTransport = {
  ...relayApi,
  localWindows: () => invoke('local_windows'),
}

export const desktopExtras = {
  taskManagerList: () => invoke('task_manager_list'),
  taskManagerRestartAsn: () => invoke('task_manager_restart_asn'),
  taskManagerRestartMux: (confirmed = false) => invoke('task_manager_restart_mux', { confirmed }),
  partnerRepo: partnerId => invoke('partner_repo', { partnerId }),
  partnerCommandsLocal: partnerId => invoke('partner_commands_local', { partnerId }),
  partnerOp: body => invoke('relay_partner_op', { body }),
  selfWindowDefault: taken => invoke('self_window_default', { taken }),
  selfWindowRegister: req => invoke('self_window_register', req),
  partnerOps: ids => invoke('relay_partner_ops', { ids }),
  partnerArchive: body => invoke('relay_partner_archive', { body }),
  partnerUsageSince: body => invoke('relay_partner_usage_since', { body }),
  partnerNote: partnerId => invoke('relay_partner_note', { partnerId }),
  authStatus: () => invoke('auth_status'),
  launch: body => invoke('relay_launch', { body }),
  launchers: ids => invoke('relay_launchers', { ids: ids ?? null }),
  launchCancel: id => invoke('relay_launch_cancel', { id }),
  accountSwitch: (vendor, email) => invoke(vendor === 'grok' ? 'grok_account_switch' : vendor === 'codex' ? 'codex_account_switch' : vendor === 'minimax' ? 'minimax_account_switch' : 'claude_account_switch', { email }),
  cliDetect: () => invoke('ai_cli_detect'),
  cliStatus: force => invoke('ai_cli_status', { force: force === true }),
  cliInstall: toolId => invoke('ai_cli_install', { toolId }),
  partnerLaunchLocal: req => invoke('partner_launch_local', { req }),
  termEnvNotice: () => invoke('term_env_notice'),
  partnerAskOffer: (partnerId, lang) => invoke('partner_ask_offer', { partnerId, lang }),
  partnerAskChoose: (partnerId, hash, n) => invoke('partner_ask_choose', { partnerId, hash, n }),
  autoResumeStatus: () => invoke('auto_resume_status'),
  partnerNoticesActive: () => invoke('partner_notices_active'),
  partnerNotices: () => invoke('partner_notices'),
  missedModels: done => invoke('missed_models', { done: done ?? null }),
  termList: () => invoke('term_list'),
  termStatus: req => invoke('term_status', { req }),
  termRead: req => invoke('term_read', { req }),
  termSend: req => invoke('term_send', { req }),
  compactHandoffRequest: partnerId => invoke('compact_handoff_request', { partnerId }),
  termStop: req => invoke('term_stop', { req }),
  termAdoptCandidates: () => invoke('term_adopt_candidates'),
  termAdopt: req => invoke('term_adopt', { req }),
  termAdoptUnlock: req => invoke('term_adopt_unlock', { req }),
  termAnswer: req => invoke('term_answer', { req }),
  modelSwitchQuery: req => invoke('model_switch_query', { req }),
  modelSwitchRun: req => invoke('model_switch_run', { req }),
  claudeTakeoverQuery: req => invoke('claude_takeover_query', { req }),
  claudeTakeoverRun: req => invoke('claude_takeover_run', { req }),
  subagentsQuery: req => invoke('subagents_query', { req }),
  partnerDoing: partnerId => invoke('partner_doing', { partnerId }),
  tasksQuery: req => invoke('tasks_query', { req }),
  launchCwdCandidates: () => invoke('launch_cwd_candidates'),
  launchCwdBrowse: () => invoke('launch_cwd_browse'),
  launchCwdRemove: cwd => invoke('launch_cwd_remove', { cwd }),
  launchCwdAdd: cwd => invoke('launch_cwd_add', { cwd }),
  launchPrefsGet: () => invoke('launch_prefs_get'),
  launchPrefsSet: prefs => invoke('launch_prefs_set', { prefs }),
  piModels: force => invoke('pi_models', { force: force === true }),
  agentModels: ({ vendor, force } = {}) => invoke('agent_models', { vendor: vendor ?? null, force: force === true }),
  piProviders: force => invoke('pi_providers', { force: force === true }),
  piSetupStatus: () => invoke('pi_setup_status'),
  piSetupInstall: () => invoke('pi_setup_install'),
  piSetupRemove: () => invoke('pi_setup_remove'),
}
export const makePhotoApi = (call = invoke) => ({
  fetch: (id, expiresAt = null) => call('relay_attachment_fetch', { id, expiresAt }),
  save: (id, name) => call('relay_attachment_save', { id, name }),
  savedState: ids => call('relay_attachment_saved_state', { ids }),
})
export const photoApi = {
  ...makePhotoApi(),
  reveal: id => invoke('relay_attachment_reveal', { id }),
  open: id => invoke('relay_attachment_open', { id }),
}
export const usageApi = {
  usageGet: partnerId => invoke('usage_get', { partnerId }),
  usageRecalc: partnerId => invoke('usage_recalc', { partnerId }),
}
export const termViewApi = {
  open: ({ id, partnerId }) => invoke('term_view_open', { id: id ?? null, partnerId: partnerId || null }),
  close: viewId => invoke('term_view_close', { viewId }),
  pane: ({ typed, pid }) => invoke('term_view_pane', { typed: typed ?? null, pid: pid ?? null }),
  pause: (viewId, paused) => invoke('term_view_set', { viewId, paused: !!paused }),
  available: partnerId => invoke('term_view_available', { partnerId }),
  state: partnerId => invoke('term_view_state', { partnerId }),
  input: (viewId, data, paste, ime) => invoke('term_view_input', { viewId, data, paste: !!paste, ime: !!ime }),
  history: (viewId, lines) => invoke('term_view_history', { viewId, lines }),
  notices: () => invoke('partner_notices'),
}

export const remoteViewApi = {
  available: node => invoke('term_view_remote_available', { node }),
  start: (toNode, partner, machine) => invoke('term_view_remote_start', { toNode, partner, machine: machine || null }),
  pause: (id, paused) => invoke('term_view_remote_set', { id, paused: !!paused }),
  stop: id => invoke('term_view_remote_stop', { id }),
}

// 別台打字（0.2.10）：和看畫面分開。開始時直接發起（0.2.33 起那台不再跳確認框）；字在 Rust 端編號、加密、補送
export const remoteInputApi = {
  start: (toNode, partner, machine) => invoke('term_view_remote_start', { toNode, partner, machine: machine || null, scope: 'input' }),
  send: (id, data, paste) => invoke('term_view_remote_input', { id, data, paste: !!paste }),
  pause: (id, paused) => invoke('term_view_remote_set', { id, paused: !!paused }),
  stop: id => invoke('term_view_remote_stop', { id }),
}

export const shotApi = {
  supported: () => invoke('shot_supported').catch(() => false),
  capture: async () => {
    const r = await invoke('shot_begin')
    const bytes = r instanceof ArrayBuffer ? new Uint8Array(r) : Array.isArray(r) ? Uint8Array.from(r) : new Uint8Array(0)
    return bytes.length ? new Blob([bytes], { type: 'image/png' }) : null
  },
}
const accountThen = async (key, on, after) => { await invoke('auth_account_security_set', { key, on }); return after() }
export const webPinApi = Object.freeze({
  save: pin => invoke('web_pin_save', { pin }),
  open: pin => invoke('web_pin_open', { pin }),
  forgot: () => invoke('web_pin_forgot'),
})
export const authApi = {
  status: () => invoke('auth_status'),
  login: provider => { shownPhotos.clear(); return invoke('auth_login', { provider }) },
  cancel: () => invoke('auth_cancel'),
  locked: () => invoke('auth_locked'),
  unlock: () => invoke('auth_unlock'),
  logout: (closePartners = false) => { shownPhotos.clear(); return invoke('auth_logout', { closePartners: closePartners === true }) },
  logoutPartners: () => invoke('logout_partners'),
  accountInfo: () => invoke('auth_account_info'),
  setAccountName: name => invoke('auth_account_name_set', { name }),
  getOtherAccountAuto: () => invoke('auth_other_account_auto_get'),
  setOtherAccountAuto: on => invoke('auth_other_account_auto_set', { on }),
  getWebIdle: () => invoke('auth_web_idle_get'),
  setWebIdle: minutes => invoke('auth_web_idle_set', { minutes }),
  getAccountSecurity: () => invoke('auth_account_security_get'),
  setAccountSecurity: (key, on) => invoke('auth_account_security_set', { key, on }),
  getDevicePrefs: () => invoke('auth_device_prefs_get'),
  getNoticePrefs: () => invoke('auth_notice_prefs_get'),
  setNoticePref: (topic, level) => invoke('auth_notice_prefs_set', { topic, level }),
  getChatPins: () => invoke('auth_chat_pins_get'),
  setChatPins: pins => invoke('auth_chat_pins_set', { pins }),
  getProjects: have => invoke('auth_projects_get', { have: have ?? null }),
  setProjects: projects => invoke('auth_projects_set', { projects }),
  setDevicePrefs: prefs => invoke('auth_device_prefs_set', { prefs }),
  bind: opts => invoke('auth_bind', opts),
  setLastAvatar: avatar => invoke('last_login_set_avatar', { avatar }),
}
export const makeDeviceReplaceApi = (call = invoke) => ({
  candidates: () => call('relay_device_replace_candidates'),
  replace: (newNode, oldNode) => call('relay_device_replace', { new: newNode, old: oldNode }),
  dismiss: newNode => call('relay_device_replace_dismiss', { new: newNode }),
})
export const deviceReplaceApi = makeDeviceReplaceApi()
export const makeWebSessionsApi = (call = invoke) => ({
  list: () => call('relay_device_web_sessions'),
  logout: node => call('relay_device_web_logout', { node }),
  logoutAll: () => call('relay_device_web_logout_all'),
  setPin: (pin, old = null, clientId = null) => call('relay_device_web_pin_set', { pin, ...(old === null ? {} : { old }), ...(clientId === null ? {} : { client_id: clientId }) }),
})
export const webSessionsApi = makeWebSessionsApi()
export const cloudApi = {
  create: name => invoke('cloud_agent_create', { name }),
  list: () => invoke('cloud_agent_list'),
  revoke: node => invoke('cloud_agent_revoke', { node }),
  rename: (node, name) => invoke('cloud_agent_rename', { node, name }),
  approve: (code, name, nodeId, bind) => invoke('cloud_agent_approve', { code, name, nodeId: nodeId || null, bind: bind === true }),
  peek: code => invoke('cloud_agent_peek', { code }),
  claim: (code, label, bind, nodeId) => invoke('cloud_agent_claim', { code, label: label || '', vendor: bind?.vendor || null, account: bind?.account || null, nodeId: nodeId || null }),
  channels: node => invoke('cloud_channel_list', { node }),
  invite: (node, channel, label) => invoke('cloud_channel_invite', { node, channel, label }),
}
// 存檔寫入改在背景執行緒跑之後（todo-next-191），兩支同時送出時後端不保證照順序寫完：同一個存檔名一支寫完才送下一支，
// 內容在呼叫當下就轉成文字（之後改了資料不影響這一次）。前一支失敗不擋後一支
const saveChain = new Map()
// 存檔的具名出口（#2162 ⑦）：load／save 沿用 store_load／store_save（整份文字），patch 走 settings_patch（只送變動的頂層欄位，
// 值是 null 代表刪掉該欄，沒提到的欄位後端原樣保留，version 由後端管）。參數 call 預設就是 invoke；測試可以換成假的
export const makeSettingsApi = (call = invoke) => ({
  load: name => call('store_load', { name }),   // → 原文字串或 null（store(name).load 會再 parse）
  save: (name, text) => call('store_save', { name, text }),
  patch: (name, patch) => call('settings_patch', { name, patch }),
})
const settingsStoreApi = makeSettingsApi()
// 同一個存檔名的 save、patch 共用一條排隊（兩支同時送出時後端不保證照順序寫完）；前一支失敗不擋後一支
const queued = (name, run) => {
  const next = (saveChain.get(name) ?? Promise.resolve()).catch(() => {}).then(run)
  saveChain.set(name, next)
  return next
}
export const makeStore = (name, api = settingsStoreApi) => ({
  load: async () => { const s = await api.load(name); try { return s ? JSON.parse(s) : null } catch { return null } },
  save: data => { const text = JSON.stringify(data); return queued(name, () => api.save(name, text)) },
  // 注意：目前所有呼叫都經過 settings-save.mjs 的 patchWithFallback（它先把頂層 undefined 轉成 null）；直接呼叫 patch 的話，頂層 undefined 會被 JSON 拿掉、後端不會刪欄
  patch: fields => { const patch = JSON.parse(JSON.stringify(fields)); return queued(name, () => api.patch(name, patch)) },   // 內容在呼叫當下就複製（之後改了資料不影響這一次）；undefined 的欄位不送
})
export const store = name => makeStore(name)

// ---------- 具名出口（#2106 ②）：電腦版與手機版都經這裡呼叫後端 ----------
// 參數 call 預設就是上面的 invoke；測試可以換成假的。方法名＝指令的駝峰寫法，參數形狀與以前直接 invoke 時完全相同。
// 語音（念出訊息＋語音輸入）。辨識與金鑰都在 Rust 端
export const makeVoiceApi = (call = invoke) => ({
  ttsSpeak: text => call('tts_speak', { text }),   // → base64 音檔
  sttStatus: () => call('stt_status'),             // → { ready }；辨識引擎與模型下載了沒
  sttTranscribe: (wav, names) => call('stt_transcribe', names?.length ? { wav, names } : { wav }),   // → 辨識出的文字；沒有名字就不帶 names
  sttCancel: () => call('stt_cancel'),             // 請 Rust 端結束正在跑的辨識程式
  sttInstall: () => call('stt_install'),           // 下載辨識引擎與目前選的模型
  ttsVoices: () => call('tts_voices'),             // 設定頁「語音」：→ { enabled, voices, default }
  cfgGet: () => call('voice_cfg_get'),             // 設定頁「語音」：目前存的設定
  cfgSet: cfg => call('voice_cfg_set', { cfg }),   // 存回 Rust 端（驗證在那裡）
})
export const voiceApi = makeVoiceApi()
// 群組（房間）：讀、發言、附件。電腦版與手機版用同一組方法，只差指令名（手機是 android_room_*），由 cmds 帶進來
export const makeRoomApi = (call = invoke, cmds = {}) => {
  const { readCmd = 'relay_room_read', postCmd = 'relay_room_post', attachCmd = 'relay_send_attachment' } = cmds
  return {
    rooms: () => call('relay_rooms'),                    // → { rooms, signed, reason? }
    read: args => call(readCmd, args),                   // { room, agent, since, limit, mark } → { messages, reads, wakes }
    post: body => call(postCmd, { body }),               // body＝{ room, body, from_agent?, reply_to? } → { seq, ... }
    attach: payload => call(attachCmd, { payload }),     // 在群組傳照片或檔案；Rust 端上傳後以本人簽章發言
  }
}
export const roomApi = makeRoomApi()
const nativeRooms = api => ({ ...api, read: ({ held_to, ...args }) => api.read(held_to ? { ...args, heldTo: held_to } : args) })
export const deskRoomApi = nativeRooms(roomApi)
export const mobileRoomApi = nativeRooms(makeRoomApi(invoke, { readCmd: 'android_room_read', postCmd: 'android_room_post' }))
export const makeKnownPeerApi = (call = invoke) => ({
  token: (action, node) => call('android_known_token', { action, node }),
  list: () => call('android_known_list'),
  challenge: node => call('android_known_challenge', { node }),
  answer: (id, pick) => call('android_known_answer', { id, pick }),
  confirm: (id, challenge) => call('android_known_confirm', { id, challenge }),
  forget: (node, challenge) => call('android_known_forget', { node, challenge }),
  restore: (node, challenge) => call('android_known_restore', { node, challenge }),
})
export const fpShowCancel = id => invoke('fp_show_cancel', { id })
export const makeAgentSetupApi = (call = invoke) => ({
  remoteAllowGet: () => call('agent_setup_remote_allow_get'),
  remoteAllowSet: on => call('agent_setup_remote_allow_set', { on }),
  plan: () => call('agent_setup_plan'),
  start: () => call('agent_setup_start', { confirmed: true }),
  cancel: () => call('agent_setup_cancel'),
  cliLogin: toolId => call('ai_cli_login', { toolId }),
})
export const makeRemoteStartApi = (call = invoke) => ({
  available: node => call('term_view_remote_available', { node }),
  start: (toNode, partner, machine) => call('term_view_remote_start', { toNode, partner, machine: machine || null }),
  startView: (toNode, partner, machine, challenge) => call('term_view_remote_start', { toNode, partner, machine: machine || null, challenge }),
  startInput: (toNode, partner, machine, challenge) => call('term_view_remote_start', { toNode, partner, machine: machine || null, scope: 'input', challenge }),
  granted: () => call('term_view_remote_granted'),
})
export const shotOverlayApi = {
  image: index => invoke('shot_image', { index }),
  ready: () => invoke('shot_ready'),
  focus: () => invoke('shot_focus'),
  cancel: () => invoke('shot_cancel'),
  pick: (index, x, y, w, h) => invoke('shot_pick', { index, x, y, w, h }),
}

// 引導／登入視窗的啟動資訊與收尾（#2106 ④）：startup_info 是這個視窗要知道的版本、節點、能不能略過登入等
export const shellApi = {
  startupInfo: () => invoke('startup_info'),
  quitApp: () => invoke('quit_app'),
  showMain: () => invoke('show_main'),                              // --shot 截圖時才用：把主視窗顯示出來
  captureUiReady: tag => invoke('capture_ui_ready', { tag }),       // --shot：畫面畫好的標記
  takeShot: tab => (tab === undefined ? invoke('take_shot') : invoke('take_shot', { tab })),   // --shot：截圖存檔（不給 tab 就不帶參數）
  shotFrontendLog: (level, msg) => invoke('shot_frontend_log', { level, message: String(msg) }),   // --shot：前端錯誤寫進截圖記錄
}
// 電腦主視窗的視窗開關與版面（#2106 ⑧）：對話／面板視窗、主視窗顯示與版面、抖動、提示小窗
export const windowApi = {
  openChat: (id, title) => invoke('open_chat', { id, title }),
  openPanel: (kind, title, w, h) => invoke('open_panel', { kind, title, w, h }),
  closePanels: kind => invoke('close_panels', { kind }),
  closeAllPanels: () => invoke('close_panels'),
  closeChats: () => invoke('close_chats'),
  mainLayout: (merged, w, h, recenter) => invoke('main_layout', { merged, w, h, recenter }),
  shake: (id, main) => invoke('shake', { id, main }),
  showToast: toast => invoke('show_toast', { toast }),
  openWindows: () => invoke('open_windows'),
  mainVisible: () => invoke('main_visible'),
  chatVisible: id => invoke('chat_visible', { id }),
  mainWatched: () => invoke('window_watched'),
  chatWatched: id => invoke('window_watched', { id }),
}
export const claudeModApi = {
  check: () => invoke('claude_mod_check'),
}
// 設備細部頁「重新登入 Claude」：別台走手機同一套請求（mode 'relogin'），本機開官方登入終端（#1645）
export const makeReloginApi = (call = invoke) => ({
  remoteStatus: () => call('setup_remote_status'),                           // → { nodes: [...] }
  remoteRequest: node => call('setup_remote_request', { node, mode: 'relogin' }),
  cliLogin: toolId => call('ai_cli_login', { toolId }),                      // 開登入用的終端機
})

// ---------- 小檔的出口（#2106 ⑤）：參數形狀與以前直接 invoke 時完全相同 ----------
// 密碼輸入小窗（askpass）：絕不記錄輸入內容；出口失敗只記指令名與原文，不記 args
export const askpassApi = {
  info: id => invoke('askpass_info', { id }),
  answer: (id, secret) => invoke('askpass_answer', { id, secret }),   // secret＝輸入的內容或 null（取消）
}
// 安裝進度小窗（ui/pages/setup-progress/setup-progress.js）
export const setupProgressApi = {
  snapshot: () => invoke('setup_progress_snapshot'),
  cancel: () => invoke('agent_setup_cancel'),
}
// 提示小窗（ui/pages/toast/toast.js）
export const toastApi = {
  click: cid => invoke('toast_click', { cid }),
  painted: () => invoke('toast_painted'),
}
// 改名與啟動對齊（device-rename.mjs；phone＝手機走 android_known_rename）。call 可注入
/** 改名要叫的 Rust 命令：手機是 android_known_rename、電腦是 device_rename（兩個命令都送後台並替本機視窗名跟上） */
export const renameCommandOf = phone => (phone === true ? 'android_known_rename' : 'device_rename')
export const makeDeviceNameApi = (call = invoke) => ({
  rename: (phone, node, name) => call(renameCommandOf(phone), { node, name }),
  align: () => call('device_name_align'),
})
// 開記錄檔／記錄資料夾（view-log.mjs）
export const makeLogViewApi = (call = invoke) => ({
  openUiLog: () => call('open_ui_log'),
  openMachineLogDir: () => call('open_machine_log_dir'),   // 前端不能帶路徑參數
  relayLogPaths: () => call('relay_log_paths'),            // → { bridgeLog, machineDir }（只回路徑，通知上「看記錄」用）
})
export const logViewApi = makeLogViewApi()
// 送記錄給開發者（#2129 ②）：範圍 '1h'｜'24h'｜'7d'（沒給＝24 小時）。遮罩在 Rust 端送出那一層做，前端拿到的就是遮過的
// preview → { text, lines, bytes, masked: { email, token, home }, range }；send 收件處沒設定時回白話錯誤，不碰網路
export const makeLogReportApi = (call = invoke) => ({
  preview: range => call('log_report_preview', { range }),
  send: range => call('log_report_send', { range }),
})
export const logReportApi = makeLogReportApi()
// 電腦版設定頁「認得的電腦」（#2106 ⑨）：這台自己的指紋、認得的別台、允許手機替這台登入、忘記。判斷都在 Rust（device_id.rs）
export const makeKnownDeviceApi = (call = invoke) => ({
  ownFingerprint: () => call('device_own_fingerprint'),
  ownFingerprintQr: () => call('device_own_fingerprint_qr'),
  list: () => call('device_known_list'),
  setLoginOk: (node, on) => call('device_known_login_ok', { node, on: !!on }),
  forget: node => call('device_known_forget', { node }),
  restore: node => call('device_known_restore', { node }),
})
export const knownDeviceApi = makeKnownDeviceApi()
export const makeTermRemoteApi = (call = invoke) => ({
  viewedStop: id => call('term_viewed_stop', { id }),
  offerAnswer: req => call('term_remote_offer_answer', { req }),
  offerSend: req => call('term_remote_offer_send', { req }),
  withdraw: id => call('term_remote_withdraw', { id }),
  pending: () => call('term_remote_pending'),
})
export const termRemoteApi = makeTermRemoteApi()
// 開外部網址與邀請（#2106 ⑨）：open_link 只放行 http／https；open_url 開廣告網址；invite_pending 補取啟動前就收到的邀請碼
export const linkApi = {
  openLink: url => invoke('open_link', { url }),
  openUrl: url => invoke('open_url', { url }),
  invitePending: () => invoke('invite_pending'),
}
export const quotaWidgetApi = {
  view: ({ lang, offsetMin, refresh }) => invoke('quota_widget_view', { lang, offsetMin, refresh }),
  prefs: () => invoke('quota_widget_prefs'),
  pin: on => invoke('quota_widget_pin', { on }),
  fold: on => invoke('quota_widget_fold', { on }),
  fit: (w, h) => invoke('quota_widget_fit', { w, h }),
  drag: () => invoke('quota_widget_drag'),
}
export const trayApi = {
  setUnread: n => invoke('set_tray_unread', { n }),
  setPresence: (status, psm) => invoke('set_presence', { status, psm }),
  setNowPlaying: on => invoke('set_now_playing', { on }),
  adsFetch: () => invoke('ads_fetch'),
}
// 群組動作（groups.mjs）：後台的群組操作都走 relay_group，以 action 區分
export const makeGroupActApi = (call = invoke) => ({
  act: (action, body) => call('relay_group', { action, body }),
})
// 登入頁的開機自啟動開關（login-panel.mjs）
export const autostartApi = {
  get: () => invoke('autostart_get'),
  supported: () => invoke('autostart_supported'),
  blocked: () => invoke('autostart_blocked'),   // → 被擋住的原因文字，沒有就空
  note: () => invoke('autostart_note'),   // → 開關旁多提示的一句（不影響能不能開，例如啟動項指向另一份 ASN），沒有就空
  set: on => invoke('autostart_set', { on }),
}
// 用量統計（usage.mjs）
export const makeUsageApi = (call = invoke) => ({
  summary: tzOffsetMin => call('usage_summary', { tzOffsetMin }),
})
// 前端記錄寫進 ui.log（ui-log.mjs）：invoke 出口對 ui_log 特別不記失敗，所以這條失敗不會再繞圈
export const makeUiLogApi = (call = invoke) => ({
  send: lines => call('ui_log', { lines }),
})

// ---------- 設定頁的出口（#2106 ⑦）：參數形狀與以前直接 invoke 時完全相同 ----------
// 外框、關閉視窗時、托盤、意外關閉自動重開（guard）、密碼小幫手資訊
export const settingsApi = {
  ...makeSettingsApi(),   // load(name)／save(name, text)／patch(name, fields)：個人設定與引導存檔（#2162 ⑦）
  setFrame: native => invoke('set_frame', { native }),
  setCloseToTray: tray => invoke('set_close_to_tray', { tray }),
  trayAvailable: () => invoke('tray_available'),
  guardGet: () => invoke('guard_get'),
  guardSet: on => invoke('guard_set', { on }),
  guardResume: () => invoke('guard_resume'),
}
export const bridgeApi = {
  status: () => invoke('bridge_status'),
  setRemoteLaunch: on => accountThen('remote_launch', on, () => invoke('bridge_status')),
  setAutoResume: on => invoke('bridge_set_auto_resume', { on }),
  setCompactHandoff: (on, n, quotaPct) => invoke('bridge_set_compact_handoff', { on, n, quotaPct }),
  setTermServer: on => invoke('bridge_set_term_server', { on }),
  retryRoster: () => invoke('bridge_retry_roster'),
  retrySysAlert: () => invoke('bridge_retry_sys_alert'),
  retryPartnerSync: () => invoke('bridge_retry_partner_sync'),
  removeKeyless: () => invoke('bridge_remove_keyless'),
  fillKeyless: () => invoke('bridge_fill_keyless'),
  retryTermFetch: () => invoke('bridge_retry_term_fetch'),
  setPermPhone: on => accountThen('perm_phone', on, () => invoke('bridge_status')),
  setMobileView: on => accountThen('mobile_view', on, () => invoke('bridge_status')),
  setScreenWatch: on => invoke('bridge_set_screen_watch', { on }),
  setStatusNudge: on => invoke('bridge_set_status_nudge', { on }),
  setUnaddressedTo: name => invoke('bridge_set_unaddressed_to', { name }),
  takeover: () => invoke('bridge_takeover', { confirmed: true }),
}
// 自動更新與遠端更新（updater.rs／account.rs）。remoteStatus／remoteRequest 手機版也註冊了，手機直接用這兩個（check／install 只有電腦版）
export const updateApi = {
  check: () => invoke('update_check'),
  install: () => invoke('update_install'),
  remoteStatus: () => invoke('update_remote_status'),
  remoteRequest: node => invoke('update_remote_request', { node }),
}

export const PHONE_ACCOUNT_CMDS = Object.freeze({ roster: 'android_acct_roster', remoteList: 'android_acct_list', remoteRequest: 'android_acct_switch', remoteStatus: 'android_acct_status' })
export const makeAccountsApi = (call = invoke, { roster = 'acct_roster', remoteList = 'acct_remote_list', remoteRequest = 'acct_remote_request', remoteStatus = 'acct_remote_status' } = {}) => ({
  roster: () => call(roster),
  ledgerRead: () => call('accounts_ledger_read'),
  ledgerSave: (rev, quota, partners) => call('accounts_ledger_save', { rev, quota, partners }),
  list: () => call('claude_accounts_list'),
  current: () => call('claude_account_current'),
  grokList: () => call('grok_accounts_list'),
  codexCurrent: () => call('codex_account_current'),
  codexList: () => call('codex_accounts_list'),
  minimaxList: () => call('minimax_accounts_list'),
  minimaxName: email => call('minimax_account_name', { email }),
  modReport: () => call('claude_mod_report'),
  modInstall: () => call('claude_mod_check', { again: true }),
  loginFailed: () => call('claude_login_failed'),
  quotaState: () => call('claude_quota_state'),
  save: () => call('claude_account_save'),
  switchTo: email => call('claude_account_switch', { email }),
  remove: email => call('claude_account_delete', { email }),
  undo: () => call('claude_account_undo'),
  grokSwitch: email => call('grok_account_switch', { email }),
  codexSwitch: email => call('codex_account_switch', { email }),
  remoteReport: () => call('acct_remote_report'),
  remoteList: node => call(remoteList, { node }),
  remoteAsk: node => call(remoteList, { node, ask: true }),
  remoteRequest: (node, email, vendor, clientId) => call(remoteRequest, { node, email, vendor, ...(clientId ? { clientId } : {}) }),
  remoteStatus: ids => call(remoteStatus, { ids }),
  remotePending: () => call('acct_remote_pending'),
  remoteApply: (id, confirmed) => call('acct_remote_apply', { id, confirmed }),
  remoteDecline: id => call('acct_remote_decline', { id }),
  allowGet: () => call('acct_remote_allow_get'),
  allowSet: on => call('auth_account_security_set', { key: 'allow_switch', on }).then(() => undefined),
})
export const cliLoginApi = {
  login: toolId => invoke('ai_cli_login', { toolId }),
}

export const applyFrame = native => document.documentElement.classList.toggle('frame-native', native === true)
export async function initFrame(hub = createWindowHub()) {
  try { applyFrame(await invoke('frame_native')) } catch (e) { console.info('[ASN] 問不到外框設定，維持自訂', String(e?.message ?? e)) }
  hub.on('asn:frame', native => applyFrame(native))
  hub.on('asn:ui-scale', pct => uiScaleListeners.forEach(fn => fn(pct)))
  try { await uiScaleApi.apply() } catch (e) { console.info('[ASN] 介面大小套不上', String(e?.message ?? e)) }
  installScaleKeys()
  holdPageOnReloadKeys()
  await hub.ready()
}
const uiScaleListeners = new Set()
export const onUiScale = fn => { uiScaleListeners.add(fn); return () => uiScaleListeners.delete(fn) }
export const uiScaleApi = {
  apply: () => invoke('ui_scale_apply'),
  set: pct => invoke('ui_scale_set', { pct }),
  step: delta => invoke('ui_scale_step', { delta }),
}
export function scaleKeyDelta(e) {
  if (!e || !(e.ctrlKey || e.metaKey) || e.altKey) return null
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return 1
  if (e.key === '-' || e.code === 'NumpadSubtract') return -1
  if (e.key === '0' || e.code === 'Numpad0') return 0
  return null
}
export function installScaleKeys(target = globalThis, step = uiScaleApi.step) {
  target.addEventListener?.('keydown', e => {
    const delta = scaleKeyDelta(e)
    if (delta === null) return
    e.preventDefault()
    void Promise.resolve(step(delta)).catch(err => console.info('[ASN] 介面大小改不了', String(err?.message ?? err)))
  }, true)
}
export function holdPageOnReloadKeys(target = globalThis) {
  target.addEventListener?.('keydown', e => {
    if (e.key === 'F5' || (e.ctrlKey && !e.altKey && e.key?.toLowerCase() === 'r')) e.preventDefault()
  }, true)
}
export const RESIZE_DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
const RESIZE_NAME = { n: 'North', s: 'South', e: 'East', w: 'West', ne: 'NorthEast', nw: 'NorthWest', se: 'SouthEast', sw: 'SouthWest' }
export const resizeFrom = dir => { try { return H().window.startResizeDragging(RESIZE_NAME[dir]) } catch { return undefined } }

export const makeMobileOpsApi = (call = invoke) => ({
  partnerOp: body => call('android_partner_op', { body }),
  partnerOps: ids => call('android_partner_ops', { ids }),
  partnerArchive: body => call('android_partner_archive', { body }),
  partnerUsageSince: body => call('android_partner_usage_since', { body }),
  partnerNote: partnerId => call('android_partner_note', { partnerId }),
})
export const mobileOpsApi = makeMobileOpsApi()
export const makeMobilePhotoApi = (call = invoke) => ({
  ...makePhotoApi(call),
  savedRecord: (id, label, uri) => call('relay_attachment_saved_record', { id, label, uri: uri || null }),
})
export const mobilePhotoApi = makeMobilePhotoApi()
export const makePermAskApi = (call = invoke) => ({
  permReqList: () => call('perm_req_list'),
  permReqDecide: args => call('perm_req_decide', { id: args.id, choiceN: args.choiceN, hash: args.hash }),
  permReqReply: args => call('perm_req_reply', { id: args.id, code: args.code }),
})
export const permAskApi = makePermAskApi()
export const makeMobileAskApi = (call = invoke) => ({
  secretPending: () => call('secret_req_pending'),
  secretReply: (id, secret) => call('secret_req_reply', { id, secret }),
  ...makePermAskApi(call),
  termReqList: () => call('android_term_req_list'),
  termReqDecide: args => call('android_term_req_decide', { id: args.id, decision: args.decision, choiceN: args.choiceN, hash: args.hash }),
})
export const mobileAskApi = makeMobileAskApi()

// ---- #2106 ⑪：手機（m.js）第二批。方法名＝指令的駝峰寫法，參數形狀與以前直接 invoke 時完全相同 ----
// 「在別台電腦安裝並登入 Claude Code」：手機只送請求與查結果，安裝與驗證都在那台電腦；登入走裝置碼（網址與代碼只留在畫面，不進記錄）
export const makeMobileSetupApi = (call = invoke) => ({
  remoteStatus: () => call('setup_remote_status'),   // → { nodes: [...] }
  remoteRequest: (node, relogin) => call('setup_remote_request', relogin === true ? { node, mode: 'relogin' } : { node }),
  deviceRequest: (node, vendor) => call('setup_device_request', { node, vendor }),
  deviceFetch: rid => call('setup_device_fetch', { rid }),
  deviceCancel: rid => call('setup_device_cancel', { rid }),   // 連 Rust 端記著的一次性私鑰一起丟掉
})
export const mobileSetupApi = makeMobileSetupApi()
export const makeAccountAuthApi = (call = invoke) => ({
  supported: () => true,
  nodeState: node => call('setup_node_state', { node }),
  nodeKey: (node, label) => call('setup_node_key_fetch', { node, label: label ?? null }),
  pairClear: node => call('setup_node_pair_clear', { node }),
  deviceRequest: (node, pairCode) => call('setup_device_request', { node, vendor: 'claude', pairCode: pairCode ?? null }),
  deviceFetch: rid => call('setup_device_fetch', { rid }),
  deviceCancel: rid => call('setup_device_cancel', { rid }),
  remoteStatus: () => call('setup_remote_status'),
  remoteRequest: node => call('setup_remote_request', { node, mode: 'relogin' }),
  secretPending: () => call('secret_req_pending'),
  secretReply: (id, secret) => call('secret_req_reply', { id, secret }),
})
export const mobileAccountAuthApi = makeAccountAuthApi()
const unsupportedCall = async () => { throw new Error('unsupported') }
export const makeDesktopAccountAuthApi = (call = invoke) => Object.freeze({
  ...makeAccountAuthApi(call),
  legacy: false,
  remoteRequest: unsupportedCall,
})
export const desktopAccountAuthApi = makeDesktopAccountAuthApi()
export const makeDeskKnownPeerApi = (call = invoke) => ({
  challenge: node => call('device_known_challenge', { node }),
  answer: (id, pick) => call('device_known_answer', { id, pick }),
})
export const makeMobileStateApi = (call = invoke) => ({
  presence: (status, psm) => call('set_presence', { status, psm }),
  foreground: fg => call('set_foreground', { foreground: fg === true }),
  invitePending: () => call('invite_pending'),
  invitePeek: () => call('invite_peek'),
})
export const mobileStateApi = makeMobileStateApi()
export const makeLinkRetryApi = (call = invoke) => ({
  replaced: () => call('link_replaced'),
  retry: () => call('link_retry'),
})
export const linkRetryApi = makeLinkRetryApi()
export const makeMobileLaunchApi = (call = invoke) => ({
  launchers: ids => call('android_launchers', Array.isArray(ids) ? { ids } : {}),
  launch: body => call('android_launch', { body }),
  launchCancel: id => call('android_launch_cancel', { id }),
})
export const mobileLaunchApi = makeMobileLaunchApi()

export const makeMobileModelsApi = () => ({
  agentModels: async () => ({ models: null }),
})
export const mobileModelsApi = makeMobileModelsApi()
export const makeSiteApi = (call = invoke) => ({
  siteReleases: force => call('site_releases', { force: force === true }),
  updateFeed: () => call('update_feed'),
})
export const siteApi = makeSiteApi()
export const makeMobilePushApi = (call = invoke) => ({
  register: token => call('android_push_register', { token }),
  unregister: () => call('android_push_unregister'),
})
export const mobilePushApi = makeMobilePushApi()

export const makeMobileAccountApi = (call = invoke) => ({
  list: node => call('android_acct_list', { node }),
  switchTo: (node, email, vendor = 'claude', clientId) => call('android_acct_switch', { node, email, vendor, ...(clientId ? { clientId } : {}) }),
  status: ids => call('android_acct_status', { ids }),
  cancel: id => call('android_acct_cancel', { id }),
  roster: () => call('android_acct_roster'),
})
export const mobileAccountApi = makeMobileAccountApi()
export const makeQuotaReadersApi = (call = invoke) => ({
  get: () => call('quota_readers_get'),
  set: (source, on) => call('quota_readers_set', { source, on }),
  minimaxAdd: (email, key) => call('quota_minimax_add', { email, key }),
  minimaxRemove: email => call('quota_minimax_remove', { email }),
  shareCreate: (vendor, account) => call('quota_share_create', { vendor, account }),
  shareRevoke: (vendor, account) => call('quota_share_revoke', { vendor, account }),
})
export const makeDeepseekApi = (call = invoke) => ({
  get: () => call('deepseek_balance_get'),
  read: () => call('deepseek_balance_read'),
  saveKey: key => call('deepseek_key_save', { key }),
  removeKey: () => call('deepseek_key_remove'),
})
