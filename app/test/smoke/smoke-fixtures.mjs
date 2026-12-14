// 冒煙測試的假資料（自 smoke-lib.mjs 搬出，#2479 清債，只搬不改）：假回應表、各探測的參數、假名冊、通知與終端畫面樣本。
// 這支不 import smoke-lib.mjs：smoke-lib 會用 export * 把這裡轉出去，互相 import 載入時會卡住。
import { resetWhen } from '../../ui/lib/account/account-quota.mjs'
import { findProbe, loadProbes } from './smoke-registry.mjs'
import { LEGACY_SENDERS } from './probes/mnoticeLegacy.mjs'
import { TASKMGR_RESUMING_SID } from './probes/taskmgr.mjs'
import { OK_END_JS, SLEEP_JS } from './smoke-probe-js.mjs'
import { deskMe, settingMe } from './smoke-me.mjs'
import { cloudAcctList, officeMember, officeNode, phoneAcctList, readMinute, toMinute } from './smoke-roster.mjs'
import { PID, fid } from './smoke-codes.mjs'
// ---- 假狀態：沿用真機會回的欄位 ----
const startup = over => ({ node: 'P', window_name: '測試機', old_names: [], error: null, needs_login: false, can_skip_login: true, last_login: null, shot: false, poll_ms: 600000, roster_ms: 600000, version: '0.0.0', ...over })

// 每個值都要能 JSON 序列化（會整包注入頁面）。{ by: 'name', values, fallback } 代表依參數 name 挑值。
export const fakeTable = ({ signedIn = true, needsLogin = false } = {}) => ({
  startup_info: startup({ needs_login: needsLogin }),
  auth_status: { signed_in: signedIn, email: signedIn ? 'me@example.com' : null },
  auth_account_info: signedIn ? { email: 'me@example.com', created: '2026-01-01', node_count: 1, this_node_mine: true, name: '測試者' } : null,
  auth_other_account_auto_get: true,   // 換帳號後自動選繼續（進階設定 → Claude；預設開）
  store_load: { by: 'name', values: { onboard: JSON.stringify({ done: true }), chats: JSON.stringify({ friends: [], logs: {} }), me: JSON.stringify({}) }, fallback: null },
  store_save: null,
  settings_patch: null,   // 個人設定與引導改走欄位級 patch（#2162 ⑦）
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
  main_layout: null,
  invite_pending: null,
  invite_peek: null,
  open_windows: [],
  acct_remote_list: { accounts: [] },
  claude_accounts_list: [],
  claude_account_current: null,
  claude_login_failed: false,
  codex_account_current: null,
  claude_mod_report: null,
  claude_mod_check: null,
  android_launchers: [],
  stt_status: { installed: false },
  tts_voices: [],
  usage_summary: null,
  voice_cfg_get: null,
  launch_prefs_get: null,
  launch_cwd_candidates: [],
  update_remote_status: null,
  win_ctl: null, set_presence: null, device_name_align: { state: 'ok' }, set_tray_unread: null, show_main: null, close_panels: null, close_chats: null, capture_ui_ready: null,
  // 故意沒放的指令（例如 ai_cli_detect）：呼叫會被拒絕，模擬真機沒註冊它的情況
})

// 遮罩檢查（#536）：steps＝依序點的 [選擇器, 文字]，mask＝遮罩選擇器，cover＝必須被遮罩蓋住的區塊
export const MASK_PROBES = {
  desktop: { steps: [['.actionbar .abtn[aria-label="管理"]', ''], ['.ab-ops button:not(.off)', '詳情']], mask: '.dlg-back', cover: ['.me .me-dp', '.me-info', '.rail', '.list-pane .content', '.tabbar'] },
  mobile: { steps: [['.m-plus-wrap .m-icon-btn', ''], ['.m-plus-menu button', '建立群組']], mask: '.gs-back', cover: ['section[aria-label="夥伴"] .m-head .m-me', '.m-head .m-plus-wrap', 'section[aria-label="夥伴"] .m-search'] },   // 0.2.18：對話分頁也有標頭與搜尋框，指定夥伴頁那一份
}
// 夥伴分頁情境：名單上有一個在線的 Claude 視窗，整合模式開著它的對話分頁（大按鈕區有「管理」）
export const PARTNER_MEMBERS = [{ id: 'P', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }]
// 設備多於 6 台（左邊設備頁籤第 6 格變「⋯」）：8 台別的電腦，各一位在線的夥伴
export const MANY_DEVICES = Array.from({ length: 8 }, (_, i) => ({ id: `D${i + 1}`, name: `電腦${i + 1}`, agents: [{ name: `夥伴${i + 1}`, status: 'idle', cwd_label: 'w' }] }))
// 「⋯」小清單點外面、按 Esc、切分頁都會收起（擁有者 11-12）。用真的滑鼠與按鍵（__smokeInput 由測試程式用偵錯協定送）
export const DEVMORE_PROBE = { devMore: true }
// LINE 手機（#1536）：一則很寬的表格（對方的回覆，markdown）、一句長的文字（看泡泡最大寬度）、自己一句長的
export const LINE_TABLE_MSGS = [
  { id: '00000000-0000-4000-8000-0000000000e1', dir: 'me', body: '幫我整理這週三台電腦的測試結果，列成表格給我看', created_at: '2026-11-15T01:00:00Z', delivered_at: '2026-11-15T01:00:01Z', acked_at: '2026-11-15T01:00:02Z' },
  { id: '00000000-0000-4000-8000-0000000000e2', dir: 'them', body: '整理好了，三台都跑完全套冒煙，下面是每一台的結果和花的時間：', created_at: '2026-11-15T01:01:00Z' },
  { id: '00000000-0000-4000-8000-0000000000e3', dir: 'them', body: ['| 電腦 | 版本 | 情境數 | 通過 | 失敗 | 花費時間 | 備註 |', '|---|---|---|---|---|---|---|', '| 書房電腦 | 0.2.23 | 207 | 207 | 0 | 12 分 30 秒 | 全綠，沒有雜訊 |', '| 臥室電腦 | 0.2.23 | 207 | 206 | 1 | 13 分 05 秒 | 終端計時那張是雜訊 |', '| 客廳電腦 | 0.2.22 | 193 | 193 | 0 | 11 分 48 秒 | 還沒更新到新版 |'].join(String.fromCharCode(10)), created_at: '2026-11-15T01:01:30Z' },
  { id: '00000000-0000-4000-8000-0000000000e4', dir: 'them', body: '好', created_at: '2026-11-15T01:01:40Z' },
]
// 看大圖縮放（#1498）：一則帶照片的信；大圖用 800×600 的 svg（縮圖是 1×1 的 webp）
export const PHOTO_ZOOM_ID = '00000000-0000-4000-8000-0000000000aa'
export const PHOTO_ZOOM_MSGS = [
  { id: '00000000-0000-4000-8000-000000000011', dir: 'them', body: '〔照片〕貓.webp', created_at: '2026-11-13T01:00:00Z',
    attachments: [{ id: PHOTO_ZOOM_ID, kind: 'image', name: '貓.webp', mime: 'image/webp', bytes: 120000, width: 800, height: 600, thumb: 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', expires_at: '2099-01-01T00:00:00Z' }] },
]
export const PHOTO_ZOOM_FULL = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600'><rect width='800' height='600' fill='%2399bbdd'/><circle cx='400' cy='300' r='200' fill='%23ffcc66'/></svg>"
// 設備頁精簡（#1499）：列上只留名字和「電腦／手機・在線／離線」，「已確認／未確認」換成指紋小圖示。
// desk＝電腦版設定的設備頁（兩支手機：一支記住了指紋、一支還沒）；phone＝手機設定的設備頁（兩台電腦：一台確認過、一台還沒，長按看說明）
export const FPMARK_MEMBERS = {
  desk: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }, { id: 'M1', name: '擁有者的手機', agents: [{ name: 'm1', status: 'idle', cwd_label: 'm' }] }, { id: 'M2', name: '舊手機', agents: [{ name: 'm2', status: 'idle', cwd_label: 'm' }] }],
  phone: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }, { id: 'R', name: '書房電腦', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }],
}
export const PARTNER_ME = deskMe({ tabs: [fid('P', 'demo')] })
export const CLOUD_BAR_ME = deskMe({ tabs: [fid('C', 'demo')] })   // 雲端代理那一位（BAR_MEMBERS.cloud、cloudOffline）

// 在頁面內執行（await）：依序點開對話框，再檢查遮罩蓋滿視窗、指定區塊的左上角點下去會落在遮罩上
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
  // #539 之三：外掛回報「背景工作 3 件」（名單上的 detail）
  tasks: [{ id: 'P', agents: [{ name: 'demo', status: 'busy', cwd_label: 'demo', detail: '背景工作 3 件' }] }],
}
// 工作項目列表的假查詢結果（本機 tasks_query）：3 件只列 2 件，畫面要補「還有 1 件沒列出」
export const TASKS_SAMPLE = { ok: true, known: true, count: 3, items: [{ id: 'b1', description: '建置', kind: 'shell' }, { id: 'b2', description: '跑測試', kind: '' }] }
// [data-slot, 名稱, 反灰]
export const BAR_PROBES = {
  claude: { bar: [['call', '通話', false], ['window', '後台隱藏', false], ['model', '切換模型', false], ['subs', '子代理', false], ['tasks', '工作項目', true], ['manage', '管理', false]], badge: '' },
  // #539 收尾：離線時第 2 格是「喚醒」、可按、換喚醒圖示；點了開喚醒對話框；「管理」裡不再有喚醒
  offline: { bar: [['call', '通話', true], ['window', '喚醒', false], ['model', '切換模型', true], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]], wake: true },
  acp: { bar: [['call', '通話', false], ['window', 'ACP 模式', true], ['model', '切換模型', false], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]] },
  // 對照（#2871）：自己電腦上的 Claude 視窗，「管理」選單照樣是可按的詳情、改名、關閉視窗、換班接手（沒變）
  claudeMenu: { bar: [['call', '通話', false], ['window', '後台隱藏', false], ['model', '切換模型', false], ['subs', '子代理', false], ['tasks', '工作項目', true], ['manage', '管理', false]], manageMenu: { on: ['詳情', '改名', '關閉視窗', '換班接手'] } },
  // 邀請建的雲端代理（#2871）：沒有電腦上的視窗，第 2 格不是「喚醒」而是反灰的「前台／後台」，視窗類的按鈕（切換模型、子代理、工作項目）全灰；通話只有在線可按；
  // 「管理」仍可按（裡面留著封存），選單最上面說「雲端代理，沒有視窗可管」，詳情、改名、關閉視窗等全部反灰（原本詳情是可按的、說明寫「這台電腦沒開放遠端管理」）
  cloud: { bar: [['call', '通話', false], ['window', '前台／後台', true], ['model', '切換模型', true], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]], manageMenu: { note: '雲端代理，沒有視窗可管', off: ['詳情', '改名', '關閉視窗', '換班接手', '重開', '移除'] } },
  cloudOffline: { bar: [['call', '通話', true], ['window', '前台／後台', true], ['model', '切換模型', true], ['subs', '子代理', true], ['tasks', '工作項目', true], ['manage', '管理', false]], manageMenu: { note: '雲端代理，沒有視窗可管', off: ['詳情', '改名', '關閉視窗', '換班接手', '重開', '移除'] } },
  // 有背景工作：工作項目可按、徽章 3；按下去列出 2 件＋「還有 1 件」；header 不再有「背景工作 N 件」
  tasks: { bar: [['call', '通話', false], ['window', '後台隱藏', false], ['model', '切換模型', false], ['subs', '子代理', false], ['tasks', '工作項目', false], ['manage', '管理', false]], badge: '3', taskItems: ['建置', '跑測試', '還有 1 件沒列出'], header: 'demo' },
}

// 手機對話頁（不放按鈕列）：上方沒有任何按鈕列（手機版、電腦版的都沒有），管理項目都在右上角「⋯」；
// 「⋯」不列永遠用不到的項目（前台／後台、在線的喚醒、一般視窗的重開／移除），喚醒、切換模型排最前；個人訊息照樣顯示「背景工作 N 件」
// 手機自己是節點 P；夥伴開在另一台電腦 Q（手機只能遠端管理）
export const MBAR_ME = { lastChat: fid('Q', 'demo'), navTab: 'chats' }
// #1438：夥伴頁最上面的「未讀」—— demo 兩則（較早）、小工一則（較新）
export const UNREAD_MEMBERS = [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: '小工', status: 'idle', cwd_label: 'work' }] }]
export const unreadMails = (now = Date.now()) => [
  { id: '00000000-0000-4000-8000-0000000000b1', from_node: 'Q', from_agent: 'demo', body: '第一則', trust: 'member', to_agent: '測試機', created_at: new Date(now - 30 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000b2', from_node: 'Q', from_agent: 'demo', body: '第二則', trust: 'member', to_agent: '測試機', created_at: new Date(now - 20 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000b3', from_node: 'Q', from_agent: '小工', body: '新的一則', trust: 'member', to_agent: '測試機', created_at: new Date(now - 5 * 60_000).toISOString() },
]
export const MUNREAD_PROBE = { munread: true }
export const MCHAT_EMPTY_PROBE = { mchatEmpty: true }
// 對話記錄樣本（後台 relay_chat_history 的格式）：一來一回，含一則長一點的
export const CHAT_MSGS_SAMPLE = [
  { id: '00000000-0000-4000-8000-000000000001', dir: 'me', body: '幫我看一下 CI 為什麼紅了', created_at: '2026-11-13T01:00:00Z', delivered_at: '2026-11-13T01:00:01Z', acked_at: '2026-11-13T01:00:02Z' },
  { id: '00000000-0000-4000-8000-000000000002', dir: 'them', body: '看過了，是 e2e 那一項在找舊的截圖名稱，改成新的名字就會過。', created_at: '2026-11-13T01:01:00Z' },
  { id: '00000000-0000-4000-8000-000000000003', dir: 'me', body: '好，改完推上來', created_at: '2026-11-13T01:02:00Z', delivered_at: '2026-11-13T01:02:01Z' },
  { id: '00000000-0000-4000-8000-000000000004', dir: 'them', body: '推了，新頭 0531。', created_at: '2026-11-13T01:03:00Z' },
]
// 邀請建的雲端代理的名單形狀（#2871，線上真實形狀）：節點種類 other、machine 寫死「雲端代理」、視窗引擎是 claude（Claude 雲端）；沒有電腦版 ASN，所以沒有電腦設定
const cloudAgentMember = (id, online) => ({ id, name: '雲端夥伴', kind: 'other', machine: '雲端代理', agents: [{ name: 'demo', status: 'idle', ...(online ? {} : { online: false }), engine: 'claude', cwd_label: '' }] })
export const MBAR_MEMBERS = {
  cloud: [cloudAgentMember('Q', true)],
  cloudOffline: [cloudAgentMember('Q', false)],
  claude: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', detail: '背景工作 3 件' }] }],
  offline: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', online: false, cwd_label: 'demo' }] }],
  acp: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', engine: 'gemini', cwd_label: 'demo' }] }],
  busy: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'busy', cwd_label: 'demo' }] }],
  usage: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', context_pct: 28, context_used: 112000, context_limit: 400000, usage: { compact: 2, compact_limit: 3, total: 66230000, here: 2770000, before: 63460000, sub: 0, cache_read: 96310000, age_s: 40, device: '辦公室' } }] }],
  usageHot: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', context_pct: 91, context_used: 364000, context_limit: 400000, usage: { compact: 2, compact_limit: 3, total: 66230000, here: 2770000, before: 63460000, sub: 0, cache_read: 96310000, age_s: 40, device: '辦公室' } }] }],
  usageNoNum: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', context_pct: 28, usage: { compact: 2, compact_limit: 3, total: 66230000, here: 2770000, before: 63460000, sub: 0, cache_read: 96310000, age_s: 40, device: '辦公室' } }] }],
}
// lead＝「⋯」前幾項的 [名稱, 反灰]；present／absent＝一定要有／不能有的項目；tasks＝標頭要看到的字（選填）；menu:false＝不打開「⋯」（截對話頁本身）；wake＝點第一項（喚醒）要送出
export const MCHAT_PROBES = {
  plain: { mchat: { menu: false, tasks: '背景工作 3 件' } },
  claude: { mchat: { lead: [['切換模型', false], ['詳情', false]], tasks: '背景工作 3 件', absent: ['喚醒', '重開', '移除'] } },
  acp: { mchat: { lead: [['切換模型', false], ['詳情', false]], present: ['重開', '移除'], absent: ['喚醒'] } },
  offlineMenu: { mchat: { lead: [['喚醒', false], ['切換模型', true]], absent: ['重開', '移除'] } },
  // 邀請建的雲端代理（#2871）：沒有電腦上的視窗，「⋯」裡不能有喚醒、切換模型、詳情這些管理項（在線、離線都一樣）
  cloud: { mchat: { absent: ['喚醒', '切換模型', '詳情', '改名', '關閉視窗', '換班接手', '重開', '移除'] } },
  offline: { mchat: { lead: [['喚醒', false], ['切換模型', true]], absent: ['重開', '移除'], wake: true } },
}

// 群組分頁（#539 之二）：按鈕列有「群組」，選單是三項（#539 收尾拿掉「輸入邀請碼加入」）；「管理」不再有這些（沒有管理也可以）
export const GROUP_ITEMS = ['邀請別人加入', '加我的另一個 AI', '成員與設定']
export const GROUP_ROOM = { id: 'g1', name: '測試群', members: [{ member: 'P~測試機', name: '測試機' }], mine: [{ member: 'P~測試機', unread: 0 }], last_seq: 0, created_at: '2026-10-29T00:00:00Z' }
export const GROUP_ME = deskMe({ tabs: ['room:g1'] })
// 群組頂端「N 人離線」（#1460）：現代外觀才有。want＝{ count, names }：按鈕出現、人數、點開列名單、Esc 關閉、點外面關閉；want.none＝不該出現（全員在線，或復古外觀被藏起來）
export const GROUP_OFFLINE_ROOM = { ...GROUP_ROOM, members: [
  { key: '~u:me', name: '我', member_kind: 'human', kind: 'owner', mine: true },
  { key: 'P~財務', name: '財務', member_kind: 'ai', kind: 'window', mine: true, engine: 'claude', online: true, partner_id: PID('P', '財務') },   // 自己名下的視窗成員：後台（room_members_view）帶夥伴代號；別人名下的 AI（x:）與真人不帶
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
export const GOFFLINE_WANT = { count: 2, names: ['審稿', '報表'], label: '2 人離線', center: true }
// 長群組名字：按鈕左緣要在名牌右緣之右（不蓋名牌），且整顆按鈕在視窗內
export const GOFFLINE_LONG_WANT = { count: 2, names: ['審稿', '報表'], label: '2 人離線', fit: true }
// 窄視窗／手機：名字放不下，名牌要出現省略號
export const GOFFLINE_LONG_ELL = { ...GOFFLINE_LONG_WANT, ell: true }
// 名牌置中：一對一、沒有離線鈕的群組，名牌中心與 .mbar 中心相差不得超過 4px
export const GOFFLINE_NONE_CENTER = { none: true, center: true }
// 手機群組對話：上方沒有按鈕列，右上角「⋯」打開是群組的三項（邀請、加 AI、成員與設定），沒有「輸入邀請碼加入」
export const MGROUP_ME = { lastChat: 'room:g1', navTab: 'chats' }
// 額度畫面（#374 之三）：「我的帳號」區每個廠牌（data-vendor）的文字要依序含 want 列的每一段；先等 open 指定的入口（手機要從設定點進「帳號」）
// #374 → #2698：左欄圓環放長週期（「72%」、底下寫「每週」）、圓環下方是 5 小時橫條（「5 小時」「40%」）；先認圓環那一段再認橫條那一段。
// absent＝那一組裡不能出現的字
const CLAUDE_BARS = ['Claude', '72%', '每週', '5 小時', '40%']
const GEMINI_BARS = ['Gemini', '81%', '每週', '5 小時', '55%']
export const QUOTA_PROBES = {
  gemini: { quota: '.dv-my', want: { claude: CLAUDE_BARS, gemini: GEMINI_BARS } },
  geminiEmpty: { quota: '.dv-my', want: { claude: CLAUDE_BARS, gemini: ['Gemini', '開 Gemini 視窗後才讀得到'] } },
  mobile: { quota: '.m-dv-my', open: '帳號', want: { claude: CLAUDE_BARS, gemini: GEMINI_BARS } },
}
// 手機「設備與帳號」帳號卡（#374）：每張固定三行（帳號＋右邊固定位置的「使用中」／「切換」、方案、額度）；
// 方案寫 Max 這類、沒有底線；額度兩條各有重置時間；舊資料額度區改淡色（不寫標籤）且不是斜體；頁內沒有第二個返回；說明在最下面
export const MCARDS_PROBE = { mcards: true, open: '帳號' }
// 手機「設備與帳號」返回（修返回鍵退不回設備列表）：從夥伴列表某台設備旁「選項」進來（直接開那台細部）或從設定進來（先看列表），
// 按系統返回鍵一層一層退：細部 → 設備列表 → 收起整頁；兩種進法、一台或多台設備都要。列表＝有 .m-dv-list，細部＝內頁開著但沒有列表
export const MACCT_BACK_PROBE = { macctBack: true }
export const MACCT_ME = { navTab: 'list' }
export const MACCT_MEMBERS = {
  one: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }],
  two: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }, { id: 'R', name: '書房電腦', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }],
}
// 手機設定頁排版（#930）：設定 → 設備／帳號，412、360 寬與大字型（字放大 1.3 倍，模擬手機系統的大字型）各一張。
// 檢查：分頁鈕的字沒被切、每列三行都在列內、「這支手機」的圓點和別列對齊、設備頁沒有額度註腳；
// 帳號頁註腳在、沒有「這台沒有存這個帳號」、切換鈕右緣對齊且字沒被切
export const MLAYOUT_PROBES = {
  devices: { mlayout: true, tab: 'devices', big: false },
  accounts: { mlayout: true, tab: 'accounts', big: false },
  devicesBig: { mlayout: true, tab: 'devices', big: true },
  accountsBig: { mlayout: true, tab: 'accounts', big: true },
}
// 帳號卡片的設備按鈕（擁有者 11-09）：用過這個帳號的每台一顆；使用中＝黃色、選中（aria-pressed）、有勾與「使用中」（不能只靠顏色）、
// 不停用但按了不做事（不發出任何切換指令）；「用在：」一行與「切換到…」按鈕都拿掉；按鈕不超出卡片；手機不能切換自己
// 工作管理員（0.2.21）：設定 → 設備 → 這台電腦 → 工作管理員。兩個同名的阿青（重複）、一般視窗、pi、內建工作者、自己開的前景程式、終端服務、ASN 本體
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
  ].map(r => (['claude', 'pi', 'acp'].includes(r.kind) ? { ...r, partner_id: PID('P', r.name) } : r)),   // 夥伴視窗的列帶夥伴代號（本機端問目錄補上，與名單同一個代號）；重複的兩列是同一位夥伴，代號相同
  known: [{ name: '阿松', engine: 'claude', cwd: 'D:\\work' }],
})
export const TASKMGR_PROBES = { taskmgr: { taskmgr: true } }
export const DEVBTN_PROBES = { desktop: { devbtn: 'desktop' }, mobile: { devbtn: 'mobile', open: '帳號' } }
// 手機設備細部頁（設備 → 點某台電腦）：整個詳情區塊與底下的廠商卡片、關閉鈕、註腳不能互疊、不能超出視窗、卡片不被水平切掉
export const MDEVSHEET_PROBES = { mobile: { mdevsheet: true } }
// #930 帳號永遠不能切到這支手機自己：noplat＝這支手機的平台還沒讀到（設備樹會先把它當成電腦）；android＝讀到了
export const MNOSELF_PROBES = { noplat: { mnoself: 'noplat' }, android: { mnoself: 'android' } }
// 整合模式窄視窗（#1192）：兩個窗格放不下時一次只顯示一個，右窗格開著時要有「返回名單」回到名單；放得下就維持左右並排。
// single=true：這個寬度必須是單窗格；single=false：必須是兩窗格且右邊夠寬。共通：不橫向捲動、標題不直排、帳號卡看得到
export const MPANE_PROBES = { single: { mpane: true, single: true }, double: { mpane: true, single: false } }
// 整合模式窄視窗、右邊開著對話（#1227 後續）：量右窗格各層寬度，輸入框、傳送鈕要完整看得到。
// 左右並排（single=false）時：對話區（.conv-main）至少 CHAT_CONV_MIN 寬、輸入框與傳送鈕在右窗格內、不橫向溢出；
// 單窗格（single=true）時：只顯示右邊，同樣檢查輸入框完整可見。
export const MPANE_CHAT_PROBES = { single: { mpane: true, chat: true, single: true, folded: true }, double: { mpane: true, chat: true, single: false, folded: true }, wide: { mpane: true, chat: true, single: false, folded: false } }
// 手機四個分頁（0.2.18；#1429 改順序與第四格；#1438 對話分頁直接是那一則）：開 App 先看「對話」＝上次那一則（沒有清單）；設定裡打開「關於」，內頁暫時佔第四格（字換成「關於」），
// 切到夥伴、再點第四格回到內頁；分頁列的字與順序和電腦版一樣
export const MTABS_PROBE = { mtabs: true }
// 手機對話頂端左上的「返回」（0.2.21 擁有者拍板加回來）：一對一、群組都有；現代外觀名牌照樣置中、不和返回鈕重疊；按下去切到「夥伴」分頁
export const MCHAT_BACK_PROBE = { mchatBack: true }
export const DTABS_PROBE = { dtabs: true }
// 外觀「現代」（0.2.18）：存檔選了現代，畫面一開就是現代（<html data-skin="modern">、主色變青綠），而且沒有橫向捲動；截圖給人看整體樣子
export const SKIN_PROBE = { skinCheck: true }
// #1461：現代外觀打開電腦的「更多」或手機的「⋯」，每一項前面都有線條圖示（同一個 key 同一個圖）；移除是紅色。探測完選單留著，截圖看得到
export const MENU_ICONS_PROBE = { menuIcons: true }
// 電腦版「關於」區（#1439）：簡介、版本、四個按鈕（官網、版本紀錄、隱私權政策、使用指引）、記錄、出品都在，且不撐破設定窗寬度
export const ABOUT_PROBE = { aboutCheck: true }
export const SKIN_KEYS_PROBE = { skinCheck: true, keys: true }
// 探測登記表（#1540）：每個探測一個檔，放在 test/smoke/probes/，載入時自動收集；情境的 probe 對不到任何登記就是遮罩檢查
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
  // 圓環（每週）＋週重置時間在上、5 小時橫條（占格寬 80%、置中）＋它的重置時間在下
  resets: { quota: '.dv-my', fiveShare: 0.8, want: { claude: ['Claude', '72%', '每週', RESET_WEEK_TEXT, '5 小時', '40%', '約 3 小時後重置'] } },
  passed: { quota: '.dv-my', want: { claude: ['Claude', '72%', '每週'] }, absent: { claude: ['5 小時', '40%'] } },
}
// 手機三行卡片：Claude（claude_max、兩條各有重置時間、使用中）＋ Gemini 一張舊資料（9 小時前讀的）＋ Codex 沒有額度
export function cardsRoster(now = SMOKE_NOW) {
  const r = resetRoster(now)
  const old = toMinute(now - 9 * 3600_000)
  return { ...r, accounts: [...r.accounts,
    { vendor: 'gemini', account: 'me@example.com', plan: 'Google AI Pro', seen_at: old, seen_node: 'P', nodes: [{ node: 'P', current: true, reported_at: old }],
      windows: [{ name: 'five_hour', left_pct: 55, resets_at: toMinute(now + 2 * 3600_000), read_at: old, read_node: 'P' }, { name: 'weekly', left_pct: 81, resets_at: toMinute(now + 4 * 24 * 3600_000), read_at: old, read_node: 'P' }] },
    { vendor: 'codex', account: 'me@example.com', plan: 'plus', windows: [], seen_at: old, seen_node: 'P', nodes: [] }] }
}
// #930 手機設定頁排版：這支手機＋兩台電腦（書房電腦的回報是舊的；#1499 起狀態那一行搬到詳情，列上不再出現）；
// 辦公室有兩個 Claude 帳號、ASN 在線（可以切換）；書房電腦也存了兩個但 ASN 不在線（按鈕停用、左邊有說明字），第 8 點的對齊才看得到
export function layoutRoster(now = SMOKE_NOW) {
  const r = resetRoster(now)
  const read = readMinute(now)
  return { ...r, accounts: [...r.accounts,
    { vendor: 'claude', account: 'work@example.com', plan: 'claude_pro', seen_at: read, seen_node: 'Q', nodes: [{ node: 'Q', current: true, reported_at: read }],
      windows: [{ name: 'five_hour', left_pct: 64, resets_at: toMinute(now + 2 * 3600_000), read_at: read, read_node: 'Q' }, { name: 'weekly', left_pct: 50, resets_at: toMinute(now + 3 * 24 * 3600_000), read_at: read, read_node: 'Q' }] }] }
}
// #930：這支手機也掛著 work@（不是使用中），本機若被當成切換對象就會出現「切換到這支手機」
export function noselfRoster(now = SMOKE_NOW) {
  const r = layoutRoster(now)
  const read = readMinute(now)
  return { ...r, accounts: r.accounts.map(a => (a.account === 'work@example.com' ? { ...a, nodes: [...a.nodes, { node: 'P', current: false, reported_at: read }] } : a)) }
}
export const layoutAcctList = (now = SMOKE_NOW) => phoneAcctList(now)
// 手機設備列的「雲端」標示（#930，0.2.15；#2867 起只標大廠的雲端代理）：一開始沒有任何帳號回報，進設備頁後讀到（不點進任何一台）→ Aegis（只有橋）、虛擬機（橋＋代理）、Grok 雲端、Claude 雲端（雲端代理）各自一列，
// 只有兩個雲端代理種類旁標「雲端」，Aegis、虛擬機是自己的機器、寫「電腦」；實體電腦不標；這支手機一定是「手機」、不標雲端（平台還沒讀到 noplat、讀到 android 兩種都驗）。
// 雲端代理用線上的真實形狀：邀請建的節點，節點 kind 是 other、machine 是「雲端代理」，視窗引擎各家自己回報（Grok 雲端 agent、Claude 雲端 claude）；
// 自己的機器同樣有 claude／agent 引擎的視窗，只差 machine 不是「雲端代理」
export const MCLOUD_MEMBERS = [
  officeMember(),
  { id: 'A', name: '示範 Aegis', kind: 'other', machine: 'Linux 虛擬機', agents: [{ name: '阿綠', status: 'idle', engine: 'agent', cwd_label: '' }] },   // 引擎也是 agent（和 Grok 雲端一樣），只差 machine
  { id: 'J', name: '虛擬機', kind: 'other', machine: 'Linux 虛擬機', agents: [{ name: 'vm-claude', status: 'idle', engine: 'claude', cwd_label: 'vm' }, { name: 'vm-pi', status: 'working', engine: 'pi', cwd_label: 'vm' }] },
  { id: 'G', name: 'Grok 雲端', kind: 'other', machine: '雲端代理', agents: [{ name: 'Grok助手', status: 'idle', engine: 'agent', cwd_label: '' }] },
  { id: 'C', name: 'Claude 雲端', kind: 'other', machine: '雲端代理', agents: [{ name: '雲端Claude', status: 'idle', engine: 'claude', cwd_label: '' }] },
]
export const mcloudAcctList = (now = SMOKE_NOW) => cloudAcctList(now, ['A', 'J', 'G', 'C'])
export const MCLOUD_LONG_NAME = '名字很長很長很長很長的雲端夥伴裝置名稱測試用來量省略號'
export const MCLOUD_LONG_MEMBERS = MCLOUD_MEMBERS.map(m => m.id === 'C' ? { ...m, name: MCLOUD_LONG_NAME } : m)
export const mcloudLongAcctList = (now = SMOKE_NOW) => { const r = mcloudAcctList(now); r.values.C = { ...officeNode(now), asn_online: false, accounts: [{ vendor: 'claude', email: 'me@example.com', plan: 'claude_max', current: true }] }; return r }
export const MCLOUD_OFFLINE_MEMBERS = MCLOUD_MEMBERS.map(m => m.id === 'C' ? { ...m, agents: m.agents.map(a => ({ ...a, online: false })) } : m)
export const MCLOUD_PROBE = { mcloud: true }
// 手機「開新夥伴」第 2 步的廠牌卡（#2354）：夥伴 → ＋ → 開新夥伴 → 選辦公室 → 下一步；412、360 寬與大字型（1.3 倍）各一張。
// 辦公室回報的啟動設定有 Claude、Gemini：卡片只寫名稱，右邊同一行放短標示（Gemini 無終端畫面；Grok、DeepSeek、MiniMax 尚未安裝，反灰不能選）；沒有「運行」。
// 期待的字直接寫死（不從程式算出來，免得跟著程式一起錯）：名稱／標示／可不可選
export const MLAUNCH_LAUNCHER = { profiles: [{ id: 'claude' }, { id: 'gemini' }], cwd_allow: ['D:/work'] }
export const MLAUNCH_CARDS = ['Claude//可', 'Gemini/無終端畫面/可', 'Grok/尚未安裝/灰', 'DeepSeek/尚未安裝/灰', 'MiniMax/尚未安裝/灰']
export const MLAUNCH_PROBES = {
  base: { mlaunch: true, big: false, cards: MLAUNCH_CARDS, selected: 'Claude' },
}
MLAUNCH_PROBES.big = { ...MLAUNCH_PROBES.base, big: true }
// 手機「通知」分頁（#895，PR-H；0.2.18 起是固定的一格，#1429 起在最後）：四個頁籤固定「夥伴／對話／設定／通知」；通知分頁顯示系統通知對話（唯讀）、紅點在通知那一格。
// view: 'tab'＝存檔停在通知，看到通知內容（不會有紅點，因為正在看）；'dot'＝存檔停在設定，通知那一格亮紅點。412、360 寬與大字型（1.3 倍）各一張
export const MNOTICE_ME = { tab: { navTab: 'notice' }, dot: { navTab: 'me' } }
export const noticeMails = (now = Date.now()) => [
  { id: '00000000-0000-4000-8000-0000000000a1', from_node: 'Q', from_agent: '額度通知收發室', kind: 'notice:quota', body: '辦公室：Claude 額度剩 18%，約 2 小時後重置。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 9 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000a2', from_node: 'R', from_agent: 'ASN 通知', kind: 'notice:waiting', body: '書房電腦：夥伴 demo 正在等你確認。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 5 * 60_000).toISOString() },
  { id: '00000000-0000-4000-8000-0000000000a3', from_node: 'Q', from_agent: 'ASN 通知', kind: 'notice:device_key', body: '辦公室：這台的設備金鑰剛換過。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 60_000).toISOString() },
]
// 電腦版「通知」大分頁（方案 A；0.2.18 起是名單上方的大分頁，#1429 起在最後，和手機一樣）：右上角有未讀數；點開是通知清單（分類小籤、新的在前）；名單裡沒有「通知」；
// 通知內文一律純文字（內文夾 <b> 標籤要原樣顯示、不能變成元素）；畫面不能橫向捲動。
// mode：'merged'＝點第一則、右邊顯示內容；'split'＝點第一則改開「通知」對話視窗；'narrow'＝窄視窗只顯示右邊，有「‹ 通知」返回鈕
export const DNOTICE_ME = { merged: { winMode: 'merged' }, split: {}, narrow: { winMode: 'merged' } }
export const dnoticeMails = (now = Date.now()) => [...noticeMails(now), { id: '00000000-0000-4000-8000-0000000000a4', from_node: 'Q', from_agent: 'ASN 通知', kind: 'notice:login', body: '辦公室有新的登入\n登入的設備 <b>不認得</b> 的話請到設定檢查', trust: 'member', to_agent: '測試機', created_at: new Date(now - 30_000).toISOString() }]
export const DNOTICE_PROBES = { merged: { dnotice: 'merged' }, split: { dnotice: 'split' }, narrow: { dnotice: 'narrow' } }
export const MNOTICE_PROBES = {
  tab: { mnotice: true, view: 'tab', big: false },
  dot: { mnotice: true, view: 'dot', big: false },
  tabBig: { mnotice: true, view: 'tab', big: true },
  dotBig: { mnotice: true, view: 'dot', big: true },
}
const LEGACY_NODE = 'Q'
const LEGACY_T = Date.parse('2026-11-05T08:00:00Z')
export const legacyMembers = () => [
  { id: LEGACY_NODE, name: '客廳電腦', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: '小工', status: 'idle', cwd_label: 'work' }] },
  { id: 'R', name: '書房電腦', agents: [{ name: 'alpha', status: 'idle', cwd_label: 'alpha' }] },
]
// 本機存檔只認「節點/夥伴代號」的鍵（舊的「節點/名字」鍵載入時一律忽略），所以這份假存檔也用代號鍵、列上帶 partnerId：
// 這樣「舊版自動長出來的收發室列併進通知」那段合併邏輯才還被驗到
export const legacyChats = () => ({
  friends: LEGACY_SENDERS.map((s, i) => ({ id: fid(LEGACY_NODE, s.agent), node: LEGACY_NODE, partnerId: PID(LEGACY_NODE, s.agent), agent: s.agent, nick: s.agent, psm: '', engine: null, known: true, onRoster: false, lastAt: LEGACY_T + i * 60_000 })),
  logs: Object.fromEntries(LEGACY_SENDERS.map((s, i) => [fid(LEGACY_NODE, s.agent), [{ k: 'them', text: s.text, t: LEGACY_T + i * 60_000, id: `00000000-0000-4000-8000-00000000b0${i}1` }]])),
})
export const legacyMails = (now = Date.now()) => [
  { id: '00000000-0000-4000-8000-00000000c001', from_node: LEGACY_NODE, from_agent: 'ASN 通知', kind: 'notice:device_key', body: '客廳電腦：這台的設備金鑰剛換過。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 120_000).toISOString() },
  { id: '00000000-0000-4000-8000-00000000c002', from_node: LEGACY_NODE, from_agent: 'H-收發室', body: 'H 設備：舊寄件名、沒有類別的新信。', trust: 'member', to_agent: '測試機', created_at: new Date(now - 60_000).toISOString() },
]
export const legacyMe = view => (view === 'lastchat' ? { navTab: 'list', lastChat: fid(LEGACY_NODE, LEGACY_SENDERS[0].agent) } : { navTab: 'list' })
// 手機（Play 版，沒有自動更新）設定分頁的新版紅點（#1501）：啟動讀到的舊清單沒有新版→紅點不亮；清單過期（時鐘撥快 31 分鐘）後外殼告知回前景（__asnFgEvent，外殼真實的介面）→ 重讀到新版→「設定」那一格亮紅點
export const MRELEASE_PROBE = { mrelease: true }

export const MNOTICE_LEGACY_PROBES = { list: { mnoticeLegacy: true, view: 'list' }, lastchat: { mnoticeLegacy: true, view: 'lastchat' } }
// ---- 手機看別台電腦夥伴的終端（PR④，只能看）：對話頁頂端「訊息／終端」切換 ----
// 手機是節點 P，夥伴開在另一台電腦 Q；手機端的 Rust 指令之後才有，這裡用假資料驗畫面
export const MTERMVIEW_PROBES = {
  cursor: { mtermview: true, cursor: true },
  base: { mtermview: true, big: false },
  big: { mtermview: true, big: true },
  cancel: { mtermview: true, gate: 'cancel' },
  noLock: { mtermview: true, gate: 'no_lock' },
  late: { mtermview: true, gate: 'late' },
  // 停在對話畫面截圖：看切換鈕在這排最後面、寫「終端」、沒有選中樣式（擁有者 11-10）
  toggle: { mtermview: true, big: false, stayChat: true },
  // 看終端時輸入框要照樣在最下面（擁有者 11-10）；kb＝鍵盤開著（視窗高度縮小、輸入框取得焦點）
  composer: { mtermview: true, composer: true, kb: false },
  composerKb: { mtermview: true, composer: true, kb: true },
  follow: { mtermview: true, follow: true },
  // 提示在最下面的狀態列、終端上方沒有那一條（0.2.17）；終端區內水平拖動不換分頁、區外照舊換頁
  // 旗標不能叫 bar：smoke-ui.test.mjs 用 probe.bar 篩大按鈕情境（#539）
  statusLine: { mtermview: true, statusLine: true },
  swipe: { mtermview: true, swipe: true },
}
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
// 手機權限框（詢問內容從終端抄來，整排分隔線要變成一條細線）：指令前後各四行線、行首有框線；中段再夾一組四行線
export const MPERMREQ_TEXT = '│ ──────────────────────────────\n│ ──────────────────────────────\n│ ──────────────────────────────\n│ ──────────────────────────────\n│ Bash command\n│ npm test --silent\n│ Run the unit tests\n│ ──────────────────────────────\n│ ──────────────────────────────\n│ ──────────────────────────────\n│ ──────────────────────────────\nDo you want to proceed?\n❯ 1. Yes\n  2. No'
export const mpermreqRows = () => [{ id: '11111111-2222-3333-4444-555555555555', node: 'Q', partner_id: PID('Q', 'demo'), window_name: 'demo', prompt_text: MPERMREQ_TEXT, complete: true, options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }], body_hash: 'a'.repeat(64), expires_at: new Date(Date.now() + 600_000).toISOString() }]
// #1445：手機確認框照原本的選項顯示＋危險提示＋按住一秒。三種：危險（本文很長）、確認框不完整、平常的指令
const PERM_FULL = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 2, label: "Yes, and don't ask again for git push commands", kind: 'allow_always' }, { n: 3, label: 'No', kind: 'deny' }]
export const permDangerRows = kind => {
  const long = Array.from({ length: 80 }, (_, i) => `  第 ${i + 1} 行：git push --force origin main`).join('\n')
  const base = { id: '11111111-2222-3333-4444-555555555556', node: 'Q', partner_id: PID('Q', 'demo'), window_name: 'demo', body_hash: 'c'.repeat(64), expires_at: new Date(Date.now() + 600000).toISOString(), options_full: PERM_FULL }
  if (kind === 'danger') return [{ ...base, prompt_text: ` Bash command\n${long}\n ✅ 安全 SAFE（夥伴自己寫的字）\n Do you want to proceed?`, complete: true, options: [{ n: 3, label: 'No' }], risk: { codes: ['git_destructive'], uncertain: false }, full_len: 20000 }]
  if (kind === 'incomplete') return [{ ...base, prompt_text: ' git push --force …\n Do you want to proceed?', complete: false, options: [{ n: 3, label: 'No' }], risk: { codes: [], uncertain: true }, full_len: 40 }]
  return [{ ...base, prompt_text: ' Bash command\n mkdir c1dir\n Do you want to proceed?', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], risk: { codes: [], uncertain: false }, full_len: 40 }]
}
// color＝true：「測試通過」那列帶顏色（紅字、綠色粗體），驗證等待時的底圖不掉顏色（#1762）
const COLORED_TEXT = MTERMVIEW_TEXT.replace('● 全部 128 項測試通過，沒有失敗。', '\u001b[31m● 全部 128 項\u001b[0m\u001b[1;32m測試通過\u001b[0m，沒有失敗。')
export const mtermviewFrames = (id = 'v1', color = false) => [1, 2, 3, 4].map(n => ({ event: 'term-view-remote-frame', payload: { id, text: (color ? COLORED_TEXT : MTERMVIEW_TEXT) + '\r\n  更新 ' + n, meta: { cursor_x: 2, cursor_y: 3 + n, cols: 120, rows: 40 } } }))
