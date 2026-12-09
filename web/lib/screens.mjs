// 預覽站有哪些畫面、每個畫面有哪些狀態。title 是看畫面的人看到的字：畫面名稱當小標題，每個狀態寫成「發生了什麼事」。
// state＝冒煙假後台認得的情境旗標；patch＝在那份假資料上再換掉的指令回應；me＝本機存檔要蓋的欄位；steps＝開起來之後要點到哪裡。
// needs＝畫面程式裡要有這個檔才建這一格（功能還沒進目前分支就略過）。
import { PREVIEW_LOGIN_LINK } from './names.mjs'

// 情境名稱：手機與電腦的同一件事要用同一個名字，目錄頁才會把兩邊排在同一格
const SAY = {
  partners: '清單裡有夥伴', unread: '有夥伴傳來未讀訊息', chats: '看最近的對話',
  // 這台電腦一個夥伴也沒有：引導卡列出 Claude、Codex、Gemini、Grok 各自偵測到的結果
  noneBlank: '這台電腦還沒有夥伴：四家 AI 都還沒裝', nonePartial: '這台電腦還沒有夥伴：有的裝好了、有的要登入', noneReady: '這台電腦還沒有夥伴：都就緒，選一個開始', nonePending: '這台電腦還沒有夥伴：正在檢查裝了哪些',
  chat: '和夥伴正常對話', offline: '對方的電腦離線了', group: '在群組裡聊天',
  devices: '想看有哪些設備', device: '查看某台設備的資訊',
  lost: '某帳號需要重新登入', waiting: '已送出，等那台電腦回應', open: '那台電腦接手了，要開啟登入頁', code: '登入後把授權碼貼回來', failed: '重新登入沒有成功', done: '重新登入完成',
  pickDevice: '想新開一位夥伴，先選電腦', pickVendor: '選要用哪一家的 AI', fill: '填這位夥伴的設定',
  look: '想換外觀', accounts: '看登入的 AI 帳號', tasks: '看夥伴正在做的工作', about: '看版本與關於',
  rejected: '無法正常建立：開立被拒絕了',
  opened: '可以正常開立：夥伴剛開啟，等它起來', slow: '無法正常建立：等了超過 1 分鐘還沒起來', term: '無法正常建立：打開終端機看它卡在哪',
}

const PHONE = { page: 'pages/m/m.html', width: 412, height: 800 }
// 桌面一律用「整合（一個視窗）」版面：左清單、右內容在同一窗（也是網頁版之後的樣子）
const DESK = { page: 'pages/list/list.html', width: 900, height: 640, me: { winMode: 'merged' } }

const shot = (base, id, title, state, steps = [], patch = null) => ({ ...base, id, title, state: { signedIn: true, ...state }, steps, patch })

// 冒煙情境沒給、缺了畫面會寫「操作沒有成功」的指令；情境自己有給的以情境為準
export const DEFAULT_TABLE = Object.freeze({ android_known_list: { peers: [] }, device_known_list: { peers: [] } })

const agent = (name, more = {}) => ({ name, status: 'idle', cwd_label: name, ...more })
const OTHER = { id: 'R', name: '書房電腦', agents: [agent('研究', { engine: 'codex' }), agent('備份', { online: false })] }
const PHONE_MEMBERS = [{ id: 'Q', name: '辦公室', agents: [agent('demo'), agent('報表', { status: 'busy' }), agent('審稿', { engine: 'gemini' })] }, OTHER]
const DESK_MEMBERS = [{ id: 'P', agents: [agent('demo'), agent('報表', { status: 'busy' }), agent('審稿', { engine: 'gemini' })] }, OTHER]
const WITH_PARTNERS = { relay_list: { members: DESK_MEMBERS } }
const NO_PARTNERS = { relay_list: { members: [{ id: 'P', name: '測試機', agents: [] }] } }   // 這台還沒有夥伴：開新夥伴的入口在引導卡上

// ---- 手機：設備、重新登入、開新夥伴 ----
const DEVICES = [{ click: '.m-row-btn', text: '設備' }, { wait: '.m-dv-row' }]
const ACCOUNTS = [{ click: '.m-row-btn', text: '帳號' }, { wait: '.m-dv-my .asn-acct[data-status="lost"]' }]
const DRAWER = [...ACCOUNTS, { click: '.m-dv-my .dv-devbtn.st-relogin' }, { wait: '.m-rl' }]
const LOGIN_REQUEST = { id: '11111111-1111-4111-8111-111111111111', node_name: '辦公室', program: 'Claude Code 登入', purpose: '示範', fingerprint: 'c156-67ee', link: PREVIEW_LOGIN_LINK, link_host: 'claude.com', seconds_left: 523 }
const LOGIN_PAGE = [...DRAWER, { override: { android_secret_pending: { requests: [LOGIN_REQUEST] } } }, { wait: '.m-rl[data-step="open"]' }]
const relogin = (id, title, kind, steps) => shot(PHONE, id, title, { mlayout: true, relogin: kind }, steps)
const M_LAUNCH = [{ click: '.m-plus-wrap .m-icon-btn' }, { click: '.m-plus-menu button', text: '開新夥伴' }, { wait: '.m-lch .m-opt' }]

// ---- 電腦：開新夥伴、開啟中 ----
const DLG = '.partner-dlg-back .partner-dlg'
const D_LAUNCH = [{ click: '.ttab-partners' }, { click: '.ng-card .ng-row[data-vendor="claude"] button' }, { wait: `${DLG} .partner-steps` }]
const NEXT = { click: `${DLG} .partner-actions .aero-btn.primary`, text: '下一步' }
const OPENING = [...D_LAUNCH, NEXT, { click: `${DLG} .partner-actions .aero-btn.primary`, text: '開始' }, { click: '.buddy.pending' }, { wait: '.open-wait .aero-btn' }]
const SLOW = [...OPENING, { advance: 61_000 }, { wait: '.open-wait', text: '超過 1 分鐘' }]
const TERM_TEXT = ['', ' Claude Code', '', ' 要信任這個資料夾嗎？', ' D:/work', '', ' > 1. 是，信任並繼續', '   2. 否，離開'].join('\r\n')
const OPENING_TABLE = {
  ...NO_PARTNERS,
  term_view_pane: { id: 7, name: 'demo', since_ms: null },
  launch_prefs_set: null,
  term_view_open: 7, term_view_close: null, term_view_set: null, term_view_input: null, term_view_history: null,
  __emitOn: { term_view_open: [{ event: 'term-view-frame', payload: { view_id: 7, seq: 1, text: TERM_TEXT, meta: { cursor_x: 3, cursor_y: 6, cols: 80, rows: 24 } } }] },
}
// sketch＝示意：畫面程式是真的，但這一格靠假資料與固定步驟湊出來（例如快轉時鐘、假終端），不是真機拍得到的樣子；目錄頁會在名稱後面標「示意」
const opening = (id, title, steps) => ({ ...shot(DESK, id, title, { dlaunch: true }, steps, OPENING_TABLE), sketch: true })

// ---- 電腦：設定（設備、帳號）與重新登入 ----
// 設定頁的假資料用冒煙「設定頁基準情境」那一份（zSetPage）：設備有辦公室與兩支手機、帳號有已登入的 Claude。
// 這台電腦在那份資料裡沒有夥伴，左邊會一直停在「正在檢查…」的引導卡；這裡給這台兩位夥伴，辦公室也給名字（跟手機的帳號情境同一台）
const SET_MEMBERS = [
  { id: 'P', name: '測試機', agents: [agent('demo'), agent('報表', { status: 'busy' })] },
  { id: 'Q', name: '辦公室', agents: [agent('審稿', { engine: 'gemini' })] },
  { id: 'M1', name: '擁有者的手機', agents: [agent('m1')] },
  { id: 'M2', name: '舊手機', agents: [agent('m2')] },
]
// 這台目前登入的帳號：畫面要的是物件（冒煙設定頁給的是一串文字，帳號頁頂端會寫成「目前登入的 還沒加入帳號庫」）
const NOW_ACCT = { claude_account_current: { email: 'me@example.com', plan: 'max', saved: true } }
const D_SET = cat => ({ setPage: { mode: 'desk', cat, fx: 'data' } })
const D_DEV_ROW = '.dv-set .dv-list .dv-row'
// 設備詳情要看到辦公室的帳號回報（沒有的話詳情會一直轉圈「正在讀取這台的帳號資料」）：疊上冒煙 drelogin 的「別台登入正常」那份
const D_DEVICES = { ...D_SET('devices'), drelogin: 'healthy' }
const D_DEVICES_PATCH = { relay_list: { members: SET_MEMBERS } }
// 重新登入：辦公室回報 Claude 登入失效，帳號頁那一列出現黃色「重新登入」（冒煙 drelogin 的 remote 情境）
const D_BTN = '.dv-my .dv-devbtn.st-relogin'
const D_ASK = '.dv-my .dv-devconfirm[role="alertdialog"]'
const D_PROG = '.dv-my .dv-prog.dv-devconfirm'
const D_SENT = [{ wait: D_BTN }, { click: D_BTN }, { wait: D_ASK }, { click: `${D_ASK} button`, text: '確認重新登入' }, { wait: D_PROG, text: '等這台電腦來取' }]
// 登入完成後畫面會重讀辦公室的帳號回報：換成沒有失效旗標的那份（時間照假時鐘＝建置當下，取 3 分鐘前）
const Q_REPORT_OK = { accounts: [{ vendor: 'claude', email: 'me@example.com', plan: 'max', current: true }], asn_online: true, reported_at: new Date(Math.floor((Date.now() - 3 * 60_000) / 60_000) * 60_000).toISOString() }
const taken = (state, detail = null, more = {}) => ({ override: { setup_remote_status: { nodes: [{ id: 'Q', setup: { state, detail, replaced: null } }] }, ...more } })
const drelogin = (id, title, steps, also = []) => ({ ...shot(DESK, id, title, { drelogin: 'remote' }, steps, { relay_list: { members: SET_MEMBERS.slice(0, 2) }, ...NOW_ACCT }), also })

// ---- 手機：設定（清單頁的「設定」分頁，點一類進去）----
const M_SET = (cat, row, title) => shot(PHONE, cat, title, { setPage: { mode: 'phone', cat, fx: 'data' } }, [{ click: '.m-row-btn', text: row }, { wait: '.m-fourth .m-head .m-title', text: row }])

export const SCREENS = Object.freeze([
  { id: 'm-list', device: 'phone', title: '清單', states: [
    shot(PHONE, 'partners', SAY.partners, { mtab: 'list' }, [{ wait: '.m-pager .m-search' }], { relay_list: { members: PHONE_MEMBERS } }),
    shot(PHONE, 'unread', SAY.unread, { munread: true, mtab: 'list' }, [{ wait: '.m-unread' }]),
  ] },
  { id: 'm-chat', device: 'phone', title: '對話', states: [
    shot(PHONE, 'online', SAY.chat, { mbar: 'claude', chatMsgs: true }, [{ wait: '.m-chat .chatpane' }]),
    shot(PHONE, 'offline', SAY.offline, { mbar: 'offline', chatMsgs: true }, [{ wait: '.m-chat .chatpane' }]),
    shot(PHONE, 'group', SAY.group, { mgroup: true, groupMsgs: true }, [{ wait: '.m-chat .chatpane' }]),
  ] },
  { id: 'm-device', device: 'phone', title: '設備詳情', states: [
    shot(PHONE, 'list', SAY.devices, { mnoself: 'android' }, DEVICES),
    shot(PHONE, 'detail', SAY.device, { mnoself: 'android' }, [...DEVICES, { click: '.m-dv-row button', text: '詳情', within: ['.m-dv-row', '辦公室'] }, { wait: '.m-dv-info .dvid' }]),
  ] },
  { id: 'm-relogin', device: 'phone', title: '重新登入', states: [
    relogin('accounts', SAY.lost, 'base', ACCOUNTS),
    relogin('waiting', SAY.waiting, 'base', [...DRAWER, { wait: '.m-rl[data-step="prepare"]' }]),
    relogin('open', SAY.open, 'base', LOGIN_PAGE),
    relogin('code', SAY.code, 'base', [...LOGIN_PAGE, { click: '.m-rl-btns button', text: '下一步' }, { wait: '.m-rl[data-step="code"]' }]),
    relogin('failed', SAY.failed, 'failed', [...DRAWER, { wait: '.m-rl[data-step="fail"]' }]),
    relogin('done', SAY.done, 'done', [...DRAWER, { wait: '.m-rl[data-step="ok"]' }]),
  ] },
  { id: 'm-launch', device: 'phone', title: '開新夥伴', states: [
    shot(PHONE, 'device', SAY.pickDevice, { mlaunch: true }, M_LAUNCH),
    { ...shot(PHONE, 'setup', SAY.pickVendor, { mlaunch: true }, [...M_LAUNCH, { click: '.m-lch .m-opt', text: '辦公室' }, { click: '.m-lch .m-btn-big', text: '下一步' }, { wait: '.m-lch fieldset' }]), also: [SAY.fill] },
    // 後端回「只有本人能替電腦開新夥伴」：按「開始」之後頁面上出現白話的錯誤、鈕還在可以再按
    shot(PHONE, 'rejected', SAY.rejected, { mlaunch: true }, [...M_LAUNCH, { click: '.m-lch .m-opt', text: '辦公室' }, { click: '.m-lch .m-btn-big', text: '下一步' }, { wait: '.m-lch fieldset' }, { click: '.m-lch .m-btn-big', text: '開始' }, { wait: '.m-lch .m-err' }], { __fail: { android_launch: 'HTTP 403 forbidden' } }),
  ] },
  { id: 'm-settings', device: 'phone', title: '設定', states: [M_SET('look', '外觀', SAY.look), M_SET('accounts', '帳號', SAY.accounts), M_SET('about', '關於', SAY.about)] },
  { id: 'd-list', device: 'desk', title: '清單', states: [
    // 每一格只表達一件事：沒有夥伴的四格（引導卡）與有夥伴的三格不混在一起。有夥伴的都給這台電腦自己的夥伴，才不會跑出引導卡
    shot(DESK, 'none-blank', SAY.noneBlank, { guideKind: 'blank' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'none-partial', SAY.nonePartial, { guideKind: 'partial' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'none-ready', SAY.noneReady, { guideKind: 'ready' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'none-pending', SAY.nonePending, { guideKind: 'pending' }, [{ wait: '.ng-card' }], NO_PARTNERS),
    shot(DESK, 'partners', SAY.partners, { partnerTab: true, chatMsgs: true }, [{ wait: '.actionbar' }]),
    shot(DESK, 'unread', SAY.unread, { munread: true }, [{ click: '.ttab-partners' }, { wait: '.list .g-head', text: '未讀' }], WITH_PARTNERS),
    shot(DESK, 'chats', SAY.chats, { munread: true }, [{ click: '.ttab-chats' }, { wait: '.buddy' }], WITH_PARTNERS),
  ] },
  { id: 'd-device', device: 'desk', title: '設備詳情', states: [
    shot(DESK, 'list', SAY.devices, D_DEVICES, [{ wait: D_DEV_ROW }], D_DEVICES_PATCH),
    shot(DESK, 'detail', SAY.device, D_DEVICES, [{ wait: D_DEV_ROW }, { click: `${D_DEV_ROW} button`, text: '詳情', within: ['.dv-row', '辦公室'] }, { wait: '.dv-set .dv-tabs' }], D_DEVICES_PATCH),
  ] },
  { id: 'd-relogin', device: 'desk', title: '重新登入', states: [
    drelogin('accounts', SAY.lost, [{ wait: D_BTN }]),
    drelogin('waiting', SAY.waiting, D_SENT),
    // 電腦版不顯示網址：那台接手後只說「網址會送到你的手機，請在手機上打開並貼回授權碼」，手機的「開啟登入頁」「貼授權碼」兩步在這邊是同一個畫面
    drelogin('taken', SAY.open, [...D_SENT, taken('taken'), { wait: D_PROG, text: '登入網址會送到你的手機' }], [SAY.code]),
    drelogin('failed', SAY.failed, [...D_SENT, taken('failed', '這台電腦還沒安裝 Claude Code，重新登入不會替你安裝'), { wait: `${D_PROG}[role="alert"]` }]),
    // 完成後畫面重讀辦公室的帳號回報，失效標記與黃色鈕一起消失（那段「已完成」的說明掛在失效那一列上，所以只看得到帳號恢復正常）
    drelogin('done', SAY.done, [...D_SENT, taken('done', null, { acct_remote_list: Q_REPORT_OK }), { wait: '.dv-my .asn-acct:not([data-status="lost"])' }]),
  ] },
  { id: 'd-chat', device: 'desk', title: '對話', states: [
    shot(DESK, 'online', SAY.chat, { partnerTab: true, chatMsgs: true }, [{ wait: '.actionbar' }]),
    shot(DESK, 'offline', SAY.offline, { bar: 'offline', chatMsgs: true }, [{ wait: '.actionbar' }]),
    shot(DESK, 'group', SAY.group, { groupTab: true, groupMsgs: true }, [{ wait: '.actionbar' }], WITH_PARTNERS),
  ] },
  { id: 'd-launch', device: 'desk', title: '開新夥伴', states: [
    shot(DESK, 'device', SAY.pickDevice, { dlaunch: true }, [...D_LAUNCH, { click: `${DLG} .partner-actions .aero-btn`, text: '上一步' }], NO_PARTNERS),
    shot(DESK, 'vendor', SAY.pickVendor, { dlaunch: true }, D_LAUNCH, NO_PARTNERS),
    shot(DESK, 'setup', SAY.fill, { dlaunch: true }, [...D_LAUNCH, NEXT], NO_PARTNERS),
    // 這台電腦開不起來：按「開始」之後對話框不關、下面出現白話的錯誤
    shot(DESK, 'rejected', SAY.rejected, { dlaunch: true }, [...D_LAUNCH, NEXT, { click: `${DLG} .partner-actions .aero-btn.primary`, text: '開始' }, { wait: `${DLG} .partner-err` }], { ...NO_PARTNERS, __fail: { partner_launch_local: '這個名字已經有一位夥伴在用了，請換一個名字' } }),
  ] },
  { id: 'd-settings', device: 'desk', title: '設定', states: [
    shot(DESK, 'look', SAY.look, { lookPage: true }, [{ wait: '.skin-pick' }], WITH_PARTNERS),
    shot(DESK, 'accounts', SAY.accounts, D_SET('accounts'), [{ wait: '.dv-my .asn-acct' }], { relay_list: { members: SET_MEMBERS }, ...NOW_ACCT }),
    shot({ ...DESK, width: 1100, height: 760 }, 'tasks', SAY.tasks, { taskmgr: true }, [{ click: '.dv-list .dv-row button', text: '詳情' }, { click: '.dv-tabs .dv-tasks' }, { wait: '.tm-tree .tm-node' }]),
    shot(DESK, 'about', SAY.about, { aboutPage: true }, [{ wait: '.settings' }], WITH_PARTNERS),
  ] },
  { id: 'd-opening', device: 'desk', title: '開新夥伴', needs: 'lib/launch/open-wait.mjs', states: [
    opening('new', SAY.opened, OPENING),
    opening('slow', SAY.slow, SLOW),
    opening('term', SAY.term, [...SLOW, { click: '.open-wait .aero-btn', text: '終端' }, { wait: '.open-wait .xterm' }]),
  ] },
])
