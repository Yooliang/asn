import { resetWhen } from '../../ui/lib/account/account-quota.mjs'
import { AWAITING_DETAIL } from '../../ui/lib/partner/awaiting.mjs'
import { NOTICE_GROUPS } from '../../ui/lib/settings/notice-prefs.mjs'
import { findProbe, loadProbes } from './smoke-registry.mjs'
import { TASKMGR_RESUMING_SID } from './probes/taskmgr.mjs'
import { OK_END_JS, SLEEP_JS } from './smoke-probe-js.mjs'
import { deskMe, settingMe } from './smoke-me.mjs'
import { readMinute, toMinute } from './smoke-roster.mjs'
import { PID, fid } from './smoke-codes.mjs'
const startup = over => ({ node: 'P', window_name: '測試機', old_names: [], error: null, needs_login: false, has_node: true, last_login: null, shot: false, poll_ms: 600000, roster_ms: 600000, version: '0.0.0', ...over })
const PUSH_BY_DEFAULT = ['account_continued', 'app_crash', 'handoff_wait']
const NOTICE_ITEMS = NOTICE_GROUPS.flatMap(g => g.rows).map(r => ({ topic: r.topic, level: PUSH_BY_DEFAULT.includes(r.topic) ? 'push' : 'page' }))

export const fakeTable = ({ signedIn = true, needsLogin = false } = {}) => ({
  startup_info: startup({ needs_login: needsLogin }),
  auth_status: { signed_in: signedIn, email: signedIn ? 'me@example.com' : null },
  logout_partners: { open: 3, busy: 1, pi: 1, outside: 1, other: 1 },
  auth_account_info: signedIn ? { email: 'me@example.com', created: '2026-01-01', node_count: 1, this_node_mine: true, name: '測試者' } : null,
  auth_other_account_auto_get: true,
  quota_widget_prefs: { pinned: false, folded: false },
  quota_widget_view: { signed_in: signedIn, failed: false, view: { read_at: null, rows: [], all: [], briefs: [], more: '', foot: [] } },
  quota_widget_fit: false,
  auth_web_idle_get: 240,
  auth_account_security_get: { keep_photo_location: false, remote_launch: true, mobile_view: true, perm_phone: true, remote_control: false, allow_switch: true, screen_reading: true },
  auth_notice_prefs_get: NOTICE_ITEMS,
  auth_notice_prefs_set: NOTICE_ITEMS,
  store_load: { by: 'name', values: { onboard: JSON.stringify({ done: true }), chats: JSON.stringify({ friends: [], logs: {} }), me: JSON.stringify({}) }, fallback: null },
  store_save: null,
  settings_patch: null,
  relay_list: { members: [] },
  relay_inbox: { mails: [] },
  relay_rooms: { rooms: [] },
  relay_sent_status: { status: [] },
  relay_chat_history: { messages: [] },
  relay_attachment_saved_state: [],   // 存檔位置表（#2746）：沒有任何附件存過；電腦與手機同一個形狀 [{ id, state }]
  relay_attachment_reveal: null,      // 開啟資料夾（電腦版，只帶附件編號）
  relay_attachment_open: null,        // 開啟檔案（電腦版，只帶附件編號；#2746 第二版）
  relay_attachment_saved_record: null,   // 手機存好之後記位置
  relay_launchers: { machines: [] },
  relay_avatar: null,
  local_windows: [],
  frame_native: false,
  shot_supported: false,
  tray_available: false,
  autostart_get: false,
  main_visible: true,
  chat_visible: false,
  window_watched: { by: 'id', values: { undefined: true }, fallback: false },
  main_layout: null,
  invite_pending: null,
  invite_peek: null,
  open_windows: [[], []],
  acct_remote_list: { accounts: [] },
  claude_accounts_list: [],
  claude_account_current: null,
  claude_login_failed: false,
  codex_account_current: null,
  claude_mod_report: null,
  claude_mod_check: null,
  android_launchers: [],
  stt_status: { installed: false },
  tts_voices: { enabled: false, default: '', voices: [] },
  usage_summary: null,
  voice_cfg_get: null,
  launch_prefs_get: null,
  launch_cwd_candidates: [],
  update_remote_status: null,
  win_ctl: null, set_presence: null, device_name_align: { state: 'ok' }, set_tray_unread: null, show_main: null, close_panels: null, close_chats: null, capture_ui_ready: null,
})

export const MASK_PROBES = {
  desktop: { steps: [['.actionbar .abtn[aria-label="管理"]', ''], ['.ab-ops button:not(.off)', '詳情']], mask: '.dlg-back', cover: ['.me .me-dp', '.me-info', '.rail', '.list-pane .content', '.tabbar'] },
}
export const PARTNER_MEMBERS = [{ id: 'P', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }]
export const CONTEXT_FULL_MEMBERS = [{ id: 'P', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', context_pct: 92 }] }]
export const MANY_DEVICES = Array.from({ length: 30 }, (_, i) => ({ id: `D${i + 1}`, name: `電腦${i + 1}`, agents: [{ name: `夥伴${i + 1}`, status: 'idle', cwd_label: 'w' }] }))
export const DEVMORE_PROBE = { devMore: true }
export const PHOTO_ZOOM_ID = '00000000-0000-4000-8000-0000000000aa'
export const PHOTO_ZOOM_MSGS = [
  { id: '00000000-0000-4000-8000-000000000011', dir: 'them', body: '〔照片〕貓.webp', created_at: '2026-11-13T01:00:00Z',
    attachments: [{ id: PHOTO_ZOOM_ID, kind: 'image', name: '貓.webp', mime: 'image/webp', bytes: 120000, width: 800, height: 600, thumb: 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', expires_at: '2099-01-01T00:00:00Z' }] },
]
export const PHOTO_ZOOM_FULL = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600'><rect width='800' height='600' fill='%2399bbdd'/><circle cx='400' cy='300' r='200' fill='%23ffcc66'/></svg>"
export const FPMARK_MEMBERS = {
  desk: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }, { id: 'M1', name: '擁有者的手機', agents: [{ name: 'm1', status: 'idle', cwd_label: 'm' }] }, { id: 'M2', name: '舊手機', agents: [{ name: 'm2', status: 'idle', cwd_label: 'm' }] }],
}
export const PARTNER_ME = deskMe({ tabs: [fid('P', 'demo')] })
export const CLOUD_BAR_ME = deskMe({ tabs: [fid('C', 'demo')] })

export const maskProbeSource = ({ steps, mask, cover }) => `(async () => {
  ${SLEEP_JS}
  const find = async (sel, text) => { for (let i = 0; i < 50; i++) { const el = [...document.querySelectorAll(sel)].find(e => !text || e.textContent.includes(text)); if (el) return el; await sleep(100) } return null };
  for (const [sel, text] of ${JSON.stringify(steps)}) {
    const el = await find(sel, text);
    if (!el) return { ok: false, why: '找不到 ' + sel + (text ? '「' + text + '」' : '') };
    el.click(); await sleep(200);
  }
  const back = await find(${JSON.stringify(mask)}, '');
  if (!back) return { ok: false, why: '對話框沒有打開（找不到 ' + ${JSON.stringify(mask)} + '）' };
  const r = back.getBoundingClientRect();
  if (r.left > 0 || r.top > 0 || r.right < innerWidth || r.bottom < innerHeight) return { ok: false, why: '遮罩沒有蓋滿視窗：' + [r.left, r.top, r.right, r.bottom].map(Math.round).join(',') };
  for (const sel of ${JSON.stringify(cover)}) {
    const t = document.querySelector(sel);
    if (!t) return { ok: false, why: '找不到要被蓋住的 ' + sel };
    const b = t.getBoundingClientRect();
    const x = Math.min(b.left + 6, b.right - 1), y = Math.min(b.top + 6, b.bottom - 1);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !back.contains(hit)) return { ok: false, why: sel + ' 沒被遮罩蓋住（點到 ' + (hit ? hit.tagName.toLowerCase() + '.' + String(hit.className).trim().split(/\s+/).join('.') : '空白') + '）' };
  }
  ${OK_END_JS}`

// 固定 6 顆大按鈕（#539）：依序找 .actionbar 裡的 .abtn，比對 data-slot、名稱與反灰；名單與查詢是非同步的，等到一致或逾時（回最後一次的差異）
export const BAR_MEMBERS = {
  // 邀請建的雲端代理（#2871，線上真實形狀，見 MBAR_MEMBERS.cloud）；在另一個節點 C，所以選到的夥伴頁籤用 CLOUD_BAR_ME
  cloud: [{ id: 'C', name: '雲端夥伴', kind: 'other', machine: '雲端代理', agents: [{ name: 'demo', status: 'idle', engine: 'claude', cwd_label: '' }] }],
  cloudOffline: [{ id: 'C', name: '雲端夥伴', kind: 'other', machine: '雲端代理', agents: [{ name: 'demo', status: 'idle', online: false, engine: 'claude', cwd_label: '' }] }],
  claude: [{ id: 'P', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }],
  offline: [{ id: 'P', agents: [{ name: 'demo', status: 'idle', online: false, cwd_label: 'demo' }] }],
  acp: [{ id: 'P', agents: [{ name: 'demo', status: 'idle', engine: 'gemini', cwd_label: 'demo' }] }],
  tasks: [{ id: 'P', agents: [{ name: 'demo', status: 'busy', cwd_label: 'demo', detail: '背景工作 3 件' }] }],
}
export const TASKS_SAMPLE = { ok: true, known: true, count: 3, items: [{ id: 'b1', description: '建置', kind: 'shell' }, { id: 'b2', description: '跑測試', kind: '' }] }
export const BAR_PROBES = {
  claude: { bar: [['call', '通話', false], ['window', '終端', true], ['model', '切換模型', false], ['subs', '子代理', false], ['tasks', '工作項目', true], ['manage', '管理', false]], badge: '' },
  offline: { bar: [['call', '通話', true], ['window', '喚醒', false], ['model', '切換模型', true], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]], wake: true },
  acp: { bar: [['call', '通話', false], ['window', 'ACP 模式', true], ['model', '切換模型', false], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]] },
  claudeMenu: { bar: [['call', '通話', false], ['window', '終端', true], ['model', '切換模型', false], ['subs', '子代理', false], ['tasks', '工作項目', true], ['manage', '管理', false]], manageMenu: { on: ['詳情', '改名', '關閉視窗', '換班接手'] } },
  cloud: { bar: [['call', '通話', false], ['window', '終端', true], ['model', '切換模型', true], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]], manageMenu: { on: ['封存', '邀請成員'], gone: ['詳情', '改名', '關閉視窗', '換班接手'] } },
  cloudOffline: { bar: [['call', '通話', true], ['window', '終端', true], ['model', '切換模型', true], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]], manageMenu: { on: ['封存', '邀請成員'], gone: ['詳情', '改名', '關閉視窗', '換班接手'] } },
  tasks: { bar: [['call', '通話', false], ['window', '終端', true], ['model', '切換模型', false], ['subs', '子代理', false], ['tasks', '工作項目', false], ['manage', '管理', false]], badge: '3', taskItems: ['建置', '跑測試', '還有 1 件沒列出'], header: 'demo' },
}

export const UNREAD_MEMBERS = [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: '小工', status: 'idle', cwd_label: 'work' }] }]
export const unreadMails = (now = Date.now()) => [
  { id: '00000000-0000-4000-8000-0000000000b1', from_node: 'Q', from_agent: 'demo', body: '第一則', trust: 'member', to_agent: '測試機', created_at: new Date(now - 30 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000b2', from_node: 'Q', from_agent: 'demo', body: '第二則', trust: 'member', to_agent: '測試機', created_at: new Date(now - 20 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000b3', from_node: 'Q', from_agent: '小工', body: '新的一則', trust: 'member', to_agent: '測試機', created_at: new Date(now - 5 * 60_000).toISOString() },
]
export const CHAT_MSGS_SAMPLE = [
  { id: '00000000-0000-4000-8000-000000000001', dir: 'me', body: '幫我看一下 CI 為什麼紅了', created_at: '2026-11-13T01:00:00Z', delivered_at: '2026-11-13T01:00:01Z', acked_at: '2026-11-13T01:00:02Z' },
  { id: '00000000-0000-4000-8000-000000000002', dir: 'them', body: '看過了，是 e2e 那一項在找舊的截圖名稱，改成新的名字就會過。', created_at: '2026-11-13T01:01:00Z' },
  { id: '00000000-0000-4000-8000-000000000003', dir: 'me', body: '好，改完推上來', created_at: '2026-11-13T01:02:00Z', delivered_at: '2026-11-13T01:02:01Z' },
  { id: '00000000-0000-4000-8000-000000000004', dir: 'them', body: '推了，新頭 0531。', created_at: '2026-11-13T01:03:00Z' },
]

export const GROUP_ITEMS = ['邀請成員', '加我的另一個 AI', '成員與設定']
export const GROUP_ROOM = { id: 'g1', name: '測試群', members: [{ member: 'P~測試機', name: '測試機' }], mine: [{ member: 'P~測試機', unread: 0 }], last_seq: 0, created_at: '2026-10-29T00:00:00Z' }
export const GROUP_ME = deskMe({ tabs: ['room:g1'] })
export const GROUP_OFFLINE_ROOM = { ...GROUP_ROOM, members: [
  { key: '~u:me', name: '我', member_kind: 'human', kind: 'owner', mine: true },
  { key: 'P~財務', name: '財務', member_kind: 'ai', kind: 'window', mine: true, engine: 'claude', online: true, partner_id: PID('P', '財務') },
  { key: 'P~審稿', name: '審稿', member_kind: 'ai', kind: 'window', mine: true, engine: 'gemini', online: false, partner_id: PID('P', '審稿') },
  { key: 'x:r2bbbbbb', name: '報表', member_kind: 'ai', kind: 'ai', mine: false, engine: 'gpt', online: false },
] }
// 群組裡點成員跳一對一（#1515）：審稿（P~審稿）在夥伴名單裡、報表（x:…）是別人的 AI 不在。兩人各說一句
export const GJUMP_MEMBERS = [{ id: 'P', name: '測試機', agents: [{ name: '審稿', status: 'offline', cwd_label: 'r' }, { name: '財務', status: 'idle', cwd_label: 'f' }] }]
export const GJUMP_MSGS = [
  { seq: 1, from: 'P~審稿', at: '2026-11-13T01:00:00Z', body: '審稿這邊看完了。', relation: 'mine_ai', from_kind: 'ai', from_name: '審稿' },
  { seq: 2, from: 'x:r2bbbbbb', at: '2026-11-13T01:01:00Z', body: '報表也好了。', relation: 'other', from_kind: 'ai', from_name: '報表' },
]
export const LONG_ROOM_NAME = '這是一個名字很長很長的專案討論群組'
export const GROUP_OFFLINE_LONG_ROOM = { ...GROUP_OFFLINE_ROOM, name: LONG_ROOM_NAME }
export const GROUP_OFFLINE_MANY_ROOM = { ...GROUP_OFFLINE_ROOM, members: [GROUP_OFFLINE_ROOM.members[0], ...Array.from({ length: 24 }, (_, i) => ({ key: `x:r2m${String(i + 1).padStart(5, '0')}`, name: `成員${i + 1}`, member_kind: 'ai', kind: 'ai', mine: false, engine: 'gpt', online: false }))] }
export const GOFFLINE_SCROLL_MANY = { scroll: 'many', count: 24 }
export const GOFFLINE_SCROLL_FEW = { scroll: 'few' }
export const GOFFLINE_WANT = { count: 2, names: ['審稿', '報表'], label: '2 人離線', center: true }
export const GOFFLINE_LONG_WANT = { count: 2, names: ['審稿', '報表'], label: '2 人離線', fit: true }
export const GOFFLINE_LONG_ELL = { ...GOFFLINE_LONG_WANT, ell: true }
export const GOFFLINE_NONE_CENTER = { none: true, center: true }
const CLAUDE_BARS = ['Claude', '72%', '每週', '5 小時', '40%']
const GEMINI_BARS = ['Gemini', '81%', '每週', '5 小時', '55%']
export const QUOTA_PROBES = {
  gemini: { quota: '.dv-my', want: { claude: CLAUDE_BARS, gemini: GEMINI_BARS } },
  geminiEmpty: { quota: '.dv-my', want: { claude: CLAUDE_BARS, gemini: ['Gemini', '開 Gemini 視窗後才讀得到'] } },
}
export const MACCT_MEMBERS = {
  two: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }, { id: 'R', name: '書房電腦', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }],
}
export const TASKMGR_ME = settingMe('devices')
export const TASKMGR_MEMBERS = [{ id: 'P', agents: [
  { name: '阿青', status: 'idle', cwd_label: 'asn' }, { name: '阿藍', status: 'busy', cwd_label: 'asn' },
  { name: '阿橙', status: 'idle', engine: 'pi', cwd_label: 'pi' }, { name: '阿紫', status: 'idle', engine: 'gemini', cwd_label: 'agy' },
] }]
export const taskmgrSnapshot = (now = Date.now()) => ({
  now_ms: now,
  rows: [
    { kind: 'claude', name: '阿青', engine: 'claude', pid: 18420, memory_bytes: 412 * 1024 * 1024, started_ms: now - (3 * 60 + 12) * 60_000, status: 'idle', detail: null, by_asn: true, cwd: 'D:\\work\\asn', session_id: 's1', term_id: null, live: true, inside: null, term: 'mux', mux_pid: 6000 },
    { kind: 'claude', name: '阿青', engine: 'claude', pid: 21096, memory_bytes: 380 * 1024 * 1024, started_ms: now - 41 * 60_000, status: 'idle', detail: null, by_asn: false, cwd: 'D:\\work\\asn', session_id: 's2', term_id: null, live: true, inside: null, mux_pid: null },
    { kind: 'claude', name: '阿藍', engine: 'claude', pid: 3001, memory_bytes: 520 * 1024 * 1024, started_ms: now - 5 * 3600_000, status: 'busy', detail: null, by_asn: true, cwd: 'D:\\work\\asn', session_id: 's3', term_id: null, live: true, inside: null, term: 'native', mux_pid: null },
    // 後台沒給運行位置欄位的舊資料：要落在「不明」
    { kind: 'claude', name: '阿紫', engine: 'claude', pid: 4410, memory_bytes: 520 * 1024 * 1024, started_ms: now - 5 * 3600_000, status: 'busy', detail: null, by_asn: true, cwd: 'D:\\work\\asn', session_id: 's5', term_id: null, live: true, inside: null, mux_pid: null },
    { kind: 'pi', name: '阿橙', engine: 'pi', pid: 4002, memory_bytes: 210 * 1024 * 1024, started_ms: now - 90 * 60_000, status: 'idle', detail: null, by_asn: true, cwd: 'D:\\work', session_id: null, term_id: null, live: true, inside: null, term: 'mux', mux_pid: 6000 },
    { kind: 'resuming', name: '小乙', engine: 'claude', pid: 23100, memory_bytes: 96 * 1024 * 1024, started_ms: now - 8 * 60_000, status: 'stuck', detail: null, by_asn: true, cwd: 'D:\\work', session_id: TASKMGR_RESUMING_SID, term_id: '7', live: true, inside: null, term: 'mux', mux_pid: 6000 },
    { kind: 'process', name: 'pi #5120（前景）', engine: 'pi', pid: 5120, memory_bytes: null, started_ms: null, status: 'running', detail: null, by_asn: null, cwd: '', session_id: null, term_id: null, live: true, inside: null, mux_pid: null },
    { kind: 'mux', name: '終端服務', engine: '', pid: 6000, memory_bytes: 98 * 1024 * 1024, started_ms: now - 2 * 86400_000, status: 'running', detail: null, by_asn: true, cwd: '', session_id: null, term_id: null, live: true, inside: 3, mux_pid: null },
    { kind: 'asn', name: 'ASN', engine: 'asn', pid: 7000, memory_bytes: 310 * 1024 * 1024, started_ms: now - 6 * 3600_000, status: 'running', detail: null, by_asn: true, cwd: '', session_id: null, term_id: null, live: true, inside: null, mux_pid: null },
  ].map(r => (['claude', 'pi', 'acp'].includes(r.kind) ? { ...r, partner_id: PID('P', r.name) } : r)),
  known: [{ partner_id: PID('P', '阿松'), name: '阿松', engine: 'claude', cwd: 'D:\\work' }],
})
export const TASKMGR_PROBES = { taskmgr: { taskmgr: true } }
export const DEVBTN_PROBES = { desktop: { devbtn: 'desktop' } }
export const MPANE_PROBES = { single: { mpane: true, single: true }, double: { mpane: true, single: false } }
export const MPANE_CHAT_PROBES = { single: { mpane: true, chat: true, single: true, folded: true }, wide: { mpane: true, chat: true, single: false, folded: false } }
export const DTABS_PROBE = { dtabs: true }
export const SKIN_PROBE = { skinCheck: true }
export const MENU_ICONS_PROBE = { menuIcons: true }
export const ABOUT_PROBE = { aboutCheck: true }
export const SKIN_KEYS_PROBE = { skinCheck: true, keys: true }
export const PROBES = await loadProbes()
export const probeEntry = probe => findProbe(PROBES, probe)
export const probeKind = probe => { const e = probeEntry(probe); return e ? (typeof e.kind === 'function' ? e.kind(probe) : e.kind) : '遮罩檢查' }
export const probeSource = probe => { const e = probeEntry(probe); return e ? e.source(probe) : maskProbeSource(probe) }

// 兩條各自的重置時間（#374）：時間要跟著現在走（畫面用瀏覽器的現在算），所以載入時算一次，探測要找的字用同一個時間算
export const SMOKE_MINUTE_MS = 60_000
export const SMOKE_START_OFFSET_MS = 5_000
export const smokeNowFrom = realNow => Math.floor(realNow / SMOKE_MINUTE_MS) * SMOKE_MINUTE_MS + SMOKE_START_OFFSET_MS
export const SMOKE_NOW = smokeNowFrom(Date.now())
export function resetRoster(now = SMOKE_NOW, { passed = false } = {}) {
  const read = readMinute(now)
  const five = passed ? toMinute(now - 30 * 60_000) : toMinute(now + 3 * 3600_000 + 10 * 60_000)
  const week = toMinute(now + 3 * 24 * 3600_000)
  return {
    now: toMinute(now),
    accounts: [{ vendor: 'claude', account: 'me@example.com', plan: 'claude_max', shared: true, seen_at: read, seen_node: 'P', nodes: [{ node: 'P', current: true, reported_at: read }],
      windows: [{ name: 'five_hour', left_pct: 40, resets_at: five, read_at: read, read_node: 'P' }, { name: 'weekly', left_pct: 72, resets_at: week, read_at: read, read_node: 'P' }] }],
  }
}
const RESET_WEEK_TEXT = resetWhen(resetRoster().accounts[0].windows[1].resets_at, SMOKE_NOW)
export const RESET_PROBES = {
  resets: { quota: '.dv-my', fiveShare: 0.8, want: { claude: ['Claude', '72%', '每週', RESET_WEEK_TEXT, '5 小時', '40%', '約 3 小時 10 分後重置'] } },
  passed: { quota: '.dv-my', want: { claude: ['Claude', '72%', '每週'] }, absent: { claude: ['5 小時', '40%'] } },
}
export const noticeMails = (now = Date.now()) => [
  { id: '00000000-0000-4000-8000-0000000000a1', from_node: 'Q', from_agent: '額度通知收發室', kind: 'notice:quota', body: '辦公室：Claude 額度剩 18%，約 2 小時後重置。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 9 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000a2', from_node: 'R', from_agent: 'ASN 通知', kind: 'notice:waiting', body: '書房電腦：夥伴 demo 正在等你確認。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 5 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000a3', from_node: 'Q', from_agent: 'ASN 通知', kind: 'notice:device_key', body: '辦公室：這台的設備金鑰剛換過。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 60_000).toISOString() },
]
export const DNOTICE_ME = { merged: { winMode: 'merged' }, split: {}, narrow: { winMode: 'merged' } }
export const dnoticeMails = (now = Date.now()) => [...noticeMails(now), { id: '00000000-0000-4000-8000-0000000000a4', from_node: 'Q', from_agent: 'ASN 通知', kind: 'notice:login', body: '辦公室有新的登入\n登入的設備 <b>不認得</b> 的話請到設定檢查', trust: 'member', to_agent: '測試機', created_at: new Date(now - 30_000).toISOString() }]
export const DNOTICE_PROBES = { merged: { dnotice: 'merged' }, split: { dnotice: 'split' }, narrow: { dnotice: 'narrow' }, crowded: { dnotice: 'crowded' } }
export const DNOTICE_ASK_MEMBERS = [{
  id: 'P', name: '測試機',
  agents: ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'].map((n, i) => ({ name: `claude · 夥伴${n} #${101 + i}`, status: 'idle', kind: 'process', receivable: false, detail: AWAITING_DETAIL, cwd_label: 'demo' })),
}]
export const MTERMVIEW_TEXT = [
  'Claude Code v2.1.0  Opus  ~/demo',
  '',
  '> 幫我看一下測試結果',
  '',
  '● 全部 128 項測試通過，沒有失敗。',
  '',
  '╭──────────────────────────────────────────────╮',
  '│ > 輸入訊息                                     │',
  '╰──────────────────────────────────────────────╯',
].join('\r\n')
const COLORED_TEXT = MTERMVIEW_TEXT.replace('● 全部 128 項測試通過，沒有失敗。', '\u001b[31m● 全部 128 項\u001b[0m\u001b[1;32m測試通過\u001b[0m，沒有失敗。')
export const mtermviewFrames = (id = 'v1', color = false) => [1, 2, 3, 4].map(n => ({ event: 'term-view-remote-frame', payload: { id, text: (color ? COLORED_TEXT : MTERMVIEW_TEXT) + '\r\n  更新 ' + n, meta: { cursor_x: 2, cursor_y: 3 + n, cols: 120, rows: 40 } } }))
