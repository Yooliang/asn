import { SINGLE_PANE_BELOW } from '../../app/ui/lib/roster/merge.mjs'
import { EMPTY_CHAT_TEXT } from '../../app/ui/lib/mobile/mobile-ops.mjs'
import { liffPath } from '../../app/ui/lib/liff/liff-route.mjs'
import { LIFF_DEMO_ENTRY } from './liff-page.mjs'

const SAY = {
  partners: '清單裡有夥伴', unread: '有夥伴傳來未讀訊息', chats: '看最近的對話',
  // 這台電腦一個夥伴也沒有：引導卡列出 Claude、Codex、Gemini、Grok 各自偵測到的結果
  noneBlank: '這台電腦還沒有夥伴：四家 AI 都還沒裝', nonePartial: '這台電腦還沒有夥伴：有的裝好了、有的要登入', noneReady: '這台電腦還沒有夥伴：都就緒，選一個開始', nonePending: '這台電腦還沒有夥伴：正在檢查裝了哪些',
  chat: '和夥伴正常對話', offline: '對方的電腦離線了', group: '在群組裡聊天',
  devices: '想看有哪些設備', device: '查看某台設備的資訊', deviceSelf: '查看這台電腦自己的設備資訊', auth: '查看這台設備登入了哪些 AI 帳號',
  lost: '某帳號需要重新登入', waiting: '已送出，等那台電腦回應', open: '那台電腦接手了，登入要在手機上完成', failed: '重新登入沒有成功', done: '重新登入完成',
  pickDevice: '想新開一位夥伴，先選電腦', pickVendor: '選要用哪一家的 AI', fill: '填這位夥伴的設定',
  look: '想換外觀', accounts: '看登入的 AI 帳號', tasks: '看夥伴正在做的工作', about: '看版本與關於',
  rejected: '無法正常建立：開立被拒絕了',
  invite: '邀請別人加入群組：先定好給對方幾張詢問卡、執行卡', cardSubmit: 'AI 想動手，請你送出執行卡', collab: '別人用你的 AI：預設給幾張卡、誰的卡用完了',
  members: '成員與設定：看成員、移出別人、改自己邀的人的身分備註',
  stuckTrust: '別台的夥伴在等你按信任這個資料夾', stuckLogin: '別台的夥伴要先登入', stuckUnknown: '別台的夥伴停在一個看不出來的畫面',
  webView: '網頁版：看辦公室電腦上這位夥伴的畫面', webType: '網頁版：看著那台的畫面直接打字', webViewOld: '網頁版：瀏覽器太舊，「終端」變灰，按了說明要更新',
  liffList: '協作群組清單：有一個已移出的群組', liffRoom: '從推播的群組網址打開對話', liffNoCard: 'AI 想動手，但執行卡用完了', liffInvite: '收到邀請，打開加入群組頁', liffGone: '網址失效或已被移出：無法使用',
  opened: '可以正常開立：夥伴剛開啟，等它起來', slow: '無法正常建立：等了超過 1 分鐘還沒起來', term: '無法正常建立：打開終端機看它卡在哪',
}

// 一律用「整合（一個視窗）」版面：左清單、右內容在同一窗（也是網頁版之後的樣子）
const DESK = { page: 'pages/list/list.html', width: 900, height: 640, me: { winMode: 'merged' } }
export const VIEWS = Object.freeze([{ key: 'desk', label: '桌面' }, { key: 'phone', label: '手機', width: 390, height: 800 }])

const shot = (base, id, title, state, steps = [], patch = null) => ({ ...base, id, title, state: { signedIn: true, ...state }, steps, patch })

const narrow = (...steps) => steps.map(s => ({ ...s, below: SINGLE_PANE_BELOW }))
const wide = (...steps) => steps.map(s => ({ ...s, from: SINGLE_PANE_BELOW }))
const CHAT = [{ wait: '.actionbar, .m-back' }]
const inSetting = (title, ready) => [{ wait: ready }, ...narrow({ click: '.ttab-settings, .m-tabs [data-tab="me"]' }, { click: '.m-row-btn', text: title }), { wait: ready }]

const WEB_SESSIONS = { sessions: [
  { node: 'w_demo0001', browser: 'Chrome（Windows）', last_seen_at: '2026-12-21T11:59:00Z', signed_out_at: null, current: true },
  { node: 'w_demo0002', browser: 'Safari（iPhone）', last_seen_at: '2026-12-21T08:30:00Z', signed_out_at: null, current: false },
] }
export const DEFAULT_TABLE = Object.freeze({ android_known_list: { peers: [] }, device_known_list: { peers: [] }, relay_device_web_sessions: WEB_SESSIONS, auth_web_idle_get: 240 })

const agent = (name, more = {}) => ({ name, status: 'idle', cwd_label: name, ...more })
const OTHER = { id: 'R', name: '書房電腦', agents: [agent('研究', { engine: 'codex' }), agent('備份', { online: false })] }
const DESK_MEMBERS = [{ id: 'P', agents: [agent('demo'), agent('報表', { status: 'busy' }), agent('審稿', { engine: 'gemini' })] }, OTHER]
const WITH_PARTNERS = { relay_list: { members: DESK_MEMBERS } }
const NO_PARTNERS = { relay_list: { members: [{ id: 'P', name: '測試機', agents: [] }] } }

const DLG = ':is(.dlg-back, .m-ops) .partner-dlg'
const D_LAUNCH = [{ click: '.ttab-partners, .m-tabs [data-tab="list"]' }, { click: '.ng-card .ng-row[data-vendor="claude"] button' }, { wait: `${DLG} .lst-steps` }]
const NEXT = { click: `${DLG} .partner-actions .asn-btn.lv-primary`, text: '下一步' }
const OPENING = [...D_LAUNCH, NEXT, { click: `${DLG} .partner-actions .asn-btn.lv-primary`, text: '開始' }, { click: '.buddy.pending' }, { wait: '.open-wait .asn-btn' }]
const SLOW = [...OPENING, { advance: 61_000 }, { wait: '.open-wait', text: '超過 1 分鐘' }]
const TERM_TEXT = ['', ' Claude Code', '', ' 要信任這個資料夾嗎？', ' D:/work', '', ' > 1. 是，信任並繼續', '   2. 否，離開'].join('\r\n')
const OPENING_TABLE = {
  ...NO_PARTNERS,
  term_view_pane: { id: 7, name: 'demo', since_ms: null },
  launch_prefs_set: null,
  term_view_open: 7, term_view_close: null, term_view_set: null, term_view_input: null, term_view_history: null,
  __emitOn: { term_view_open: [{ event: 'term-view-frame', payload: { view_id: 7, seq: 1, text: TERM_TEXT, meta: { cursor_x: 3, cursor_y: 6, cols: 80, rows: 24 } } }] },
}
const opening = (id, title, steps) => ({ ...shot(DESK, id, title, { dlaunch: true }, steps, OPENING_TABLE), sketch: true })

const OFFICE = { id: 'Q', name: '辦公室', agents: [agent('demo')] }
const OFFICE_LAUNCHER = { node: 'Q', online: true, platform: 'windows', launcher: { profiles: [{ id: 'claude', label: 'Claude', engine: 'claude', mode: 'window' }], cwd_allow: ['D:/work'] } }
const PHONE_LAUNCHERS = ['M1', 'M2'].map(node => ({ node, platform: 'android', launcher: null }))
const OFFICE_OPEN = [
  { click: '.ttab-partners, .m-tabs [data-tab="list"]' },
  { click: '.search-plus, .search-ic.plus-btn, .m-icon-btn[aria-label="新增"]' },
  ...wide({ click: '.launch-picker button', text: '新增夥伴' }),
  ...narrow({ click: '.m-plus-menu button', text: '開新夥伴' }),
  { wait: `${DLG} .lst-steps` },
  { click: `${DLG} .pdevice[data-node="Q"]` },
  NEXT, NEXT,
  { click: `${DLG} .partner-actions .asn-btn.lv-primary`, text: '開始' },
]
const stuckTable = code => ({
  relay_list: { members: [{ id: 'P', name: '測試機', agents: [] }, OFFICE] },
  relay_launchers: { machines: [OFFICE_LAUNCHER], launches: [{ id: 'L1', status: 'unconfirmed', stuck_code: code }] },
  relay_launch: { id: 'L1' },
  update_remote_status: { nodes: [{ id: 'Q', update: null }] },
  term_view_remote_available: true,
})
const stuck = (id, title, code) => ({ ...shot(DESK, id, title, { dlaunch: true }, [...OFFICE_OPEN, { wait: `${DLG} .partner-actions button`, text: '看畫面' }], stuckTable(code)), sketch: true })

const SET_MEMBERS = [
  { id: 'P', name: '測試機', agents: [agent('demo'), agent('報表', { status: 'busy' })] },
  { id: 'Q', name: '辦公室', agents: [agent('審稿', { engine: 'gemini' })] },
  { id: 'M1', name: '擁有者的手機', agents: [agent('m1')] },
  { id: 'M2', name: '舊手機', agents: [agent('m2')] },
]
// 這台目前登入的帳號：畫面要的是物件（冒煙設定頁給的是一串文字，帳號頁頂端會寫成「目前登入的 還沒加入帳號庫」）
const NOW_ACCT = { claude_account_current: { email: 'me@example.com', plan: 'max', saved: true } }
const D_SET = cat => ({ setPage: { mode: 'desk', cat, fx: 'data' } })
const D_DEV_ROW = '.dv-set .dv-list .dv-row, .m-dv-row'
const D_DEV_BTN = '.dv-set .dv-list .dv-row button, .m-dv-row button'
const D_ACCT = '.dv-my .asn-acct, .m-dv-my .asn-acct'
const D_DEVICES = { ...D_SET('devices'), drelogin: 'healthy' }
export const VERSION_TOKEN = '@asn-version@'
const MEMBERS_WITH_ASN = SET_MEMBERS.map(m => (m.id === 'Q' ? { ...m, asn: [{ window_name: 'asn', version: VERSION_TOKEN, status: 'online' }] } : m))
const D_DEVICES_PATCH = { relay_list: { members: MEMBERS_WITH_ASN } }
const D_BTN = '.dv-my .dv-devbtn.st-relogin, .m-dv-my .dv-devbtn.st-relogin'
const D_ASK = '.dv-my .dv-devconfirm[role="alertdialog"], .m-dv-my [role="alertdialog"]'
const D_ASK_BTN = '.dv-my .dv-devconfirm[role="alertdialog"] button, .m-dv-my [role="alertdialog"] button'
const D_PROG = '.dv-my .dv-prog.dv-devconfirm, .m-dv-my .m-dv-prog'
const D_PROG_ALERT = '.dv-my .dv-prog.dv-devconfirm[role="alert"], .m-dv-my .m-dv-prog[role="alert"]'
const D_SENT = [{ click: D_BTN }, { wait: D_ASK }, { click: D_ASK_BTN, text: '確認重新登入' }, { wait: D_PROG, text: '等這台電腦來取' }]
// 登入完成後畫面會重讀辦公室的帳號回報：換成沒有失效旗標的那份（時間照假時鐘＝建置當下，取 3 分鐘前）
const Q_REPORT_OK = { accounts: [{ vendor: 'claude', email: 'me@example.com', plan: 'max', current: true }], asn_online: true, reported_at: new Date(Math.floor((Date.now() - 3 * 60_000) / 60_000) * 60_000).toISOString() }
const taken = (state, detail = null, more = {}) => ({ override: { setup_remote_status: { nodes: [{ id: 'Q', setup: { state, detail, replaced: null } }] }, ...more } })
const drelogin = (id, title, ...steps) => shot(DESK, id, title, { drelogin: 'remote' }, [...inSetting('帳號', D_BTN), ...steps], { relay_list: { members: SET_MEMBERS.slice(0, 2) }, ...NOW_ACCT })

const GROUP_MSGS = [
  { seq: 1, from: 'P~測試機', at: '2026-11-13T01:00:00Z', body: '週報的數字我對過了，要我直接寄給大家嗎？', relation: 'other', from_kind: 'ai' },
  { seq: 2, from: 'me', at: '2026-11-13T01:01:00Z', body: '好，麻煩你', relation: 'mine' },
]
export const DEMO_CARD_REQUEST = Object.freeze({ id: '00000000-0000-4000-8000-0000000000e1', short: '00000000', seq: 2, summary: '把這週的週報整理成一頁，寄給群組裡的每個人', ai: 'P~測試機', ai_name: '測試機', expires_at: '2099-01-01T00:00:00Z', ask: 9, exec: 3 })
export const DEMO_CARD_DEFAULTS = Object.freeze({ ask: 10, exec: 3 })
const GROUP_ACTS = { relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] }, group_card_empty_list: { defaults: DEMO_CARD_DEFAULTS, rows: [] } }, fallback: null } }
const GROUP_CARD = { relay_room_read: { messages: GROUP_MSGS, last_seq: 2, my_card_requests: [DEMO_CARD_REQUEST] }, android_room_read: { messages: GROUP_MSGS, last_seq: 2, my_card_requests: [DEMO_CARD_REQUEST] } }
const groupMenu = text => [...CHAT, { click: '.abtn[data-slot="group"], .mbtn[data-slot="more"], .m-head-more, .m-plate' }, { click: '[role="menuitem"], .m-ops-item', text }]
const GROUP_MENU = groupMenu('邀請成員')
const DEMO_MEMBER_ME = 'x:00000000-0000-4000-8000-0000000000a1'
const DEMO_MEMBER_WANG = 'x:00000000-0000-4000-8000-0000000000a2'
const DEMO_MEMBER_LIN = 'x:00000000-0000-4000-8000-0000000000a3'
const DEMO_MEMBER_ROOM = {
  id: 'g1', name: '測試群', is_host: true, last_seq: 0, created_at: '2026-10-29T00:00:00Z',
  mine: [{ member: DEMO_MEMBER_ME, unread: 0 }],
  members: [
    { key: DEMO_MEMBER_ME, name: '我', label: '我', member_kind: 'human', role: 'owner', mine: true },
    { key: DEMO_MEMBER_WANG, name: '王小姐', label: '王小姐', member_kind: 'human', role: 'member' },
    { key: DEMO_MEMBER_LIN, name: '林經理', label: '林經理', member_kind: 'human', role: 'member' },
    { key: 'P~demo', name: 'demo', label: 'demo', member_kind: 'ai', kind: 'window', mine: true, engine: 'claude', online: true, partner_id: 'p_00000000000000000001' },
    { key: 'Q~審稿', name: '審稿', label: '審稿', member_kind: 'ai', kind: 'window', mine: false, engine: 'gemini', online: true },
  ],
}
const GROUP_MEMBERS = {
  relay_rooms: { rooms: [DEMO_MEMBER_ROOM] },
  relay_group: { by: 'action', values: {
    group_confirm_list: { confirms: [] },
    group_note_list: { notes: [
      { key: DEMO_MEMBER_WANG, name: '王小姐', invited_by_me: true, ai_note: '這位是會計師', cards: [{ partner_id: 'p_00000000000000000001', ai: 'P~demo', name: 'demo', ask: 2, exec: 0 }] },
      { key: DEMO_MEMBER_LIN, name: '林經理', invited_by_me: false, cards: [] },
    ] },
  }, fallback: null },
}
const LIFF = { page: 'pages/liff/liff.html', width: 390, height: 760, skin: 'modern', entry: { from: 'liff.js', to: LIFF_DEMO_ENTRY } }
const LIFF_AT = '2026-12-23T01:00:00Z'
const LIFF_ROOM = {
  id: 'g1', name: '週末讀書會', last_body: '我把這週的重點整理成三段了。', last_from_name: '助理', last_seq: 3, read_seq: 1, last_at: LIFF_AT,
  members: [
    { member: '~u:a', key: '~u:a', name: '阿明', member_kind: 'human', kind: 'human', mine: false, display_label: '阿明' },
    { member: '~u:b', key: '~u:b', name: '阿華', member_kind: 'human', kind: 'human', mine: true, display_label: '阿華' },
    { member: 'P~助理', key: 'P~助理', name: '助理', member_kind: 'ai', kind: 'ai', mine: false, owner_name: '阿明', display_label: '助理 · 阿明的 AI' },
  ],
  mine: [{ member: '~u:b', unread: 2 }],
}
const LIFF_MSGS = [
  { seq: 1, from: '~u:a', at: LIFF_AT, body: '大家好，下週六下午兩點見。', relation: 'other', from_kind: 'human', from_name: '阿明' },
  { seq: 2, from: 'P~助理', at: LIFF_AT, body: '我把這週的重點整理成三段了。', relation: 'other', from_kind: 'ai', from_name: '助理', from_display_label: '助理 · 阿明的 AI' },
  { seq: 3, from: '~u:b', at: LIFF_AT, body: '收到，謝謝', relation: 'mine', from_kind: 'human' },
]
const LIFF_TABLE = {
  relay_rooms: { rooms: [LIFF_ROOM], left_rooms: [{ id: 'g9', name: '舊專案', left_at: '2026-12-20T00:00:00Z' }] },
  relay_room_read: { messages: LIFF_MSGS, my_cards: [{ ai: 'P~助理', name: '助理', ask: 0, exec: 2 }] },
  relay_room_post: { seq: 4 },
  relay_group: { by: 'action', values: { group_invite_preview: { kind: 'room', room_name: '週末讀書會', inviter_name: '阿明', expires_at: '2026-12-31T00:00:00Z' } }, fallback: null },
}
const liffCardTable = exec => ({ ...LIFF_TABLE, relay_room_read: { messages: LIFF_MSGS, my_cards: [{ ai: 'P~助理', name: '助理', ask: 0, exec }], my_card_requests: [{ ...DEMO_CARD_REQUEST, summary: '把三段重點整理成一頁，寄給讀書會的每個人', ai: 'P~助理', ai_name: '助理', exec }] } })
const LIFF_INVITE_CODE = 'Demo1234Invite5678'
const liff = (id, title, route, wait, text = '', table = LIFF_TABLE) => ({ ...shot(LIFF, id, title, {}, [{ wait, text }], table), route })

const DEMO_OFFICE = { ...OFFICE_LAUNCHER, launcher: { ...OFFICE_LAUNCHER.launcher, launch_model: true, models: [{ vendor: 'claude', status: 'ok', models: [] }] } }
const DEMO_LAUNCHERS = { machines: [DEMO_OFFICE, ...PHONE_LAUNCHERS] }

const VIEW_LINES = ['Claude Code', '', '> 幫我把第三段的日期對一下', '', '● 標題寫週五，內文寫週四，我照內文改成週四了。', '', '╭────────────────────────────────╮', '│ > 輸入訊息                     │', '╰────────────────────────────────╯'].join('\r\n')
const VIEWING = {
  update_remote_status: { nodes: [{ id: 'Q', update: null }] },
  term_view_remote_available: true,
  term_view_remote_start: { id: 'v1', expires_s: Date.parse('2099-01-01T00:00:00Z') / 1000 },
  term_view_remote_set: null, term_view_remote_stop: null,
  __emitOn: { term_view_remote_start: [{ event: 'term-view-remote-frame', payload: { id: 'v1', text: VIEW_LINES, meta: { cursor_x: 4, cursor_y: 7, cols: 80, rows: 24 } } }] },
}
const TYPING = {
  term_view_remote_input: null,
  __emitOn: { ...VIEWING.__emitOn, term_view_remote_input: [{ event: 'term-view-remote-frame', payload: { id: 'v1', text: VIEW_LINES.replace('輸入訊息            ', '好，就改週四        '), meta: { cursor_x: 16, cursor_y: 7, cols: 80, rows: 24 } } }] },
}
const TERM_ENTRY = '.abtn[data-slot="window"], .mbtn[data-slot="term"], .m-head-term, .m-term-switch'
const SAYS = '#app [role="status"], #app [role="alert"]'
const VIEW_OPEN = [{ click: '.ttab-partners, .m-tabs [data-tab="list"]' }, { click: '.buddy', text: '審稿' }, { click: TERM_ENTRY }]
const webView = (id, title, last, patch = {}) => ({ ...shot(DESK, id, title, {}, [...VIEW_OPEN, ...last], { relay_list: { members: [{ ...MEMBERS_WITH_ASN.find(m => m.id === 'Q'), agents: [agent('審稿')] }] }, ...VIEWING, ...patch }), web: true })

export const DEMO = Object.freeze(shot({ ...DESK, me: { ...DESK.me, session: null } }, 'home', '示範', { ...D_SET('accounts'), drelogin: 'healthy', dlaunch: true }, [], { relay_list: { members: MEMBERS_WITH_ASN }, relay_launchers: DEMO_LAUNCHERS, android_launchers: DEMO_LAUNCHERS, update_check: null, auth_account_info: { email: 'me@example.com', created: '2026-01-01', node_count: MEMBERS_WITH_ASN.length, this_node_mine: true, name: '測試者' }, ...NOW_ACCT }))

export const SCREENS = Object.freeze([
  { id: 'd-list', title: '清單', states: [
    shot(DESK, 'partners', SAY.partners, { partnerTab: true, chatMsgs: true }, [...CHAT, ...narrow({ click: '.m-back' }, { wait: '.buddy' })]),
    shot(DESK, 'unread', SAY.unread, { munread: true }, [{ click: '.ttab-partners, .m-tabs [data-tab="list"]' }, ...wide({ wait: '.list .g-head', text: '未讀' }), ...narrow({ wait: '.list .g-head .unread' })], WITH_PARTNERS),
    shot(DESK, 'none-blank', SAY.noneBlank, { guideKind: 'blank' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'none-partial', SAY.nonePartial, { guideKind: 'partial' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'none-ready', SAY.noneReady, { guideKind: 'ready' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'none-pending', SAY.nonePending, { guideKind: 'pending' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'chats', SAY.chats, { munread: true }, [{ click: '.ttab-chats, .m-tabs [data-tab="chats"]' }, ...wide({ wait: '.buddy' }), ...narrow({ wait: '.empty-list', text: EMPTY_CHAT_TEXT })], WITH_PARTNERS),
  ] },
  { id: 'd-chat', title: '對話', states: [
    shot(DESK, 'online', SAY.chat, { partnerTab: true, chatMsgs: true }, CHAT),
    shot(DESK, 'offline', SAY.offline, { bar: 'offline', chatMsgs: true }, CHAT),
    shot(DESK, 'group', SAY.group, { groupTab: true, groupMsgs: true }, CHAT, WITH_PARTNERS),
  ] },
  { id: 'd-group', title: '群組', states: [
    shot(DESK, 'invite', SAY.invite, { groupTab: true }, [...GROUP_MENU, { click: '.gs-panel .gs-line button', text: '設定' }, { wait: '.gs-panel .gs-askcards' }], { ...WITH_PARTNERS, ...GROUP_ACTS }),
    shot(DESK, 'card', SAY.cardSubmit, { groupTab: true }, [...CHAT, { wait: '.m-card-submit .m-card-summary', text: '週報' }], { ...WITH_PARTNERS, ...GROUP_ACTS, ...GROUP_CARD }),
    shot(DESK, 'members', SAY.members, { groupTab: true }, [...groupMenu('成員與設定'), { wait: '.gs-panel .gs-members', text: '這位是會計師' }], { ...WITH_PARTNERS, ...GROUP_MEMBERS }),
  ] },
  { id: 'd-device', title: '設備詳情', states: [
    shot(DESK, 'list', SAY.devices, D_DEVICES, inSetting('設備', D_DEV_ROW), D_DEVICES_PATCH),
    shot(DESK, 'detail', SAY.device, D_DEVICES, [...inSetting('設備', D_DEV_ROW), { click: D_DEV_BTN, text: '詳情', within: ['.dv-row, .m-dv-row', '辦公室'] }, { wait: '.dv-set .dv-tabs' }], D_DEVICES_PATCH),
    shot({ ...DESK, height: 1400 }, 'self', SAY.deviceSelf, D_DEVICES, [...inSetting('設備', D_DEV_ROW), { click: D_DEV_BTN, text: '詳情', within: ['.dv-row, .m-dv-row', '測試機'] }, { wait: '.dv-set .dv-tabs, .m-dv-node' }], D_DEVICES_PATCH),
    shot(DESK, 'auth', SAY.auth, D_DEVICES, [...inSetting('設備', D_DEV_ROW), { click: D_DEV_BTN, text: '詳情', within: ['.dv-row, .m-dv-row', '辦公室'] }, { wait: '.dv-set .dv-tabs' }, { click: '.dv-tabs .dv-auth-tab' }, { wait: '.dv-auth .dv-acct' }], D_DEVICES_PATCH),
  ] },
  { id: 'd-relogin', title: '重新登入', states: [
    drelogin('accounts', SAY.lost),
    drelogin('waiting', SAY.waiting, ...D_SENT),
    // 電腦版不顯示網址：那台接手後只說「網址會送到你的手機，請在手機上打開並貼回授權碼」，手機的「開啟登入頁」「貼授權碼」兩步在這邊是同一個畫面
    drelogin('taken', SAY.open, ...D_SENT, taken('taken'), { wait: D_PROG, text: '登入網址會送到你的手機' }),
    drelogin('failed', SAY.failed, ...D_SENT, taken('failed', '這台電腦還沒安裝 Claude Code，重新登入不會替你安裝'), { wait: D_PROG_ALERT }),
    // 完成後畫面重讀辦公室的帳號回報，失效標記與黃色鈕一起消失（那段「已完成」的說明掛在失效那一列上，所以只看得到帳號恢復正常）
    drelogin('done', SAY.done, ...D_SENT, taken('done', null, { acct_remote_list: Q_REPORT_OK }), { wait: '.dv-my .asn-acct:not([data-status="lost"]), .m-dv-my .asn-acct:not([data-status="lost"])' }),
  ] },
  { id: 'd-launch', title: '開新夥伴', states: [
    shot(DESK, 'device', SAY.pickDevice, { dlaunch: true }, [...D_LAUNCH, { click: `${DLG} .partner-actions .asn-btn`, text: '上一步' }], NO_PARTNERS),
    shot(DESK, 'vendor', SAY.pickVendor, { dlaunch: true }, D_LAUNCH, NO_PARTNERS),
    shot(DESK, 'setup', SAY.fill, { dlaunch: true }, [...D_LAUNCH, NEXT], NO_PARTNERS),
    shot(DESK, 'rejected', SAY.rejected, { dlaunch: true }, [...D_LAUNCH, NEXT, { click: `${DLG} .partner-actions .asn-btn.lv-primary`, text: '開始' }, { wait: `${DLG} .lst-reason`, text: '這個名字已經有一位夥伴在用了' }], { ...NO_PARTNERS, __fail: { partner_launch_local: '這個名字已經有一位夥伴在用了，請換一個名字' } }),
  ] },
  { id: 'd-settings', title: '設定', states: [
    shot(DESK, 'look', SAY.look, { lookPage: true }, inSetting('外觀', '.skin-pick'), WITH_PARTNERS),
    shot(DESK, 'accounts', SAY.accounts, D_SET('accounts'), inSetting('帳號', D_ACCT), { relay_list: { members: SET_MEMBERS }, ...NOW_ACCT }),
    shot(DESK, 'about', SAY.about, { aboutPage: true }, inSetting('關於', '.settings'), WITH_PARTNERS),
    shot(DESK, 'collab', SAY.collab, D_SET('collab'), inSetting('協作', '.collab-need .launch-cwd-list')),
    shot({ ...DESK, width: 1100, height: 760 }, 'tasks', SAY.tasks, { taskmgr: true }, [...inSetting('設備', D_DEV_BTN), { click: D_DEV_BTN, text: '詳情' }, { click: '.dv-tabs .dv-tasks' }, { wait: '.tm-tree .tm-node' }]),
  ] },
  { id: 'd-view', title: '看別台的畫面', needs: 'lib/web/web-view.mjs', states: [
    webView('watch', SAY.webView, [{ wait: '.term-remote .xterm-screen' }]),
    webView('type', SAY.webType, [{ wait: '.term-remote .xterm-screen' }, { fill: '.composer textarea', value: '好，就改週四' }, { click: '.composer .composer-send' }, { wait: '.term-remote-input .xterm-rows', text: '好，就改週四' }], TYPING),
    webView('old', SAY.webViewOld, [{ wait: SAYS, text: '看不了別台的畫面' }], { term_view_remote_available: false }),
  ] },
  { id: 'liff', title: 'LINE 入口', needs: 'lib/liff/liff-boot.mjs', states: [
    liff('list', SAY.liffList, liffPath({ kind: 'list' }), '.liff-list .liff-left', '已移出'),
    liff('room', SAY.liffRoom, liffPath({ kind: 'room', id: 'g1' }), '.liff-chat', '下週六'),
    liff('card', SAY.cardSubmit, liffPath({ kind: 'room', id: 'g1' }), '.m-card-submit .m-card-summary', '三段重點', liffCardTable(2)),
    liff('nocard', SAY.liffNoCard, liffPath({ kind: 'room', id: 'g1' }), '.m-card-submit', '執行卡用完了', liffCardTable(0)),
    liff('invite', SAY.liffInvite, liffPath({ kind: 'invite', id: LIFF_INVITE_CODE }), '.liff-foot .asn-btn', '加入群組'),
    liff('gone', SAY.liffGone, liffPath({ kind: 'room', id: 'g9' }), '.liff-unusable .asn-status', '無法使用'),
  ] },
  { id: 'd-opening', title: '開新夥伴', needs: 'lib/launch/open-wait.mjs', states: [
    opening('new', SAY.opened, OPENING),
    opening('slow', SAY.slow, SLOW),
    opening('term', SAY.term, [...SLOW, { click: '.open-wait .asn-btn', text: '終端' }, { wait: '.open-wait .xterm' }]),
    stuck('trust', SAY.stuckTrust, 'trust'),
    stuck('login', SAY.stuckLogin, 'login'),
    stuck('unknown', SAY.stuckUnknown, 'unknown'),
  ] },
])
