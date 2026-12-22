import { narrowSettingKeys } from '../../../ui/lib/roster/narrow-settings.mjs'
import { SETTING_CATS, catByKey } from '../../../ui/lib/settings/settings-cats.mjs'
import { SLEEP_JS, VIS_OFFSET_JS } from '../smoke-probe-js.mjs'
import { settingMe, storeWithMe } from '../smoke-me.mjs'
import { phoneAcctList, readMinute, toMinute } from '../smoke-roster.mjs'
import { SET_NARROW_JS, SET_NARROW_W } from '../smoke-set-narrow.mjs'
import { SKIN_NAMES } from '../smoke-skins.mjs'
import { phoneCommands } from './phoneShell.mjs'

export const SET_SKINS = SKIN_NAMES
export const SET_PHONE_KEYS = Object.freeze(narrowSettingKeys({ phone: true }))
export const SET_STATES = ['empty', 'error', 'busy']
export const SET_STATE_MATRIX = { devices: ['empty', 'error'], accounts: ['empty', 'error'] }
export const SET_STATE_GAPS = {
  'devices:busy': '設備頁的清單、已記住的電腦、帳號回報都在背景讀，讀的時候畫面照舊顯示現有清單、沒有讀取中的樣子；讓它們永遠不回，截圖和「有資料」一樣（量過），不是獨立的狀態',
  'accounts:busy': '帳號頁讀額度與帳號庫時沒有讀取中的樣子，畫面和「錯誤」逐像素相同（電腦與手機都量過）：這個頁面把「還沒讀到」和「讀失敗」畫成同一個畫面',
}
export const SET_PHONE_360 = ['look', 'update', 'notify', 'notices', 'about']
const NOTICE_WANT = ['終端服務中斷與接回', '換班接手等太久', '不能調整']
const COLLAB_WANT = ['別人用你的 AI：預設可用額度', '用完了、需要補', '王小姐 · 問「財務」']
const SET_WANT_DESK = {
  me: ['我的名字'], devices: ['運作中', '＋雲端代理'], accounts: ['Claude'], advanced: ['Claude', '換帳號、交接、提示、外掛', '與 ASN 互通'], look: ['復古 Aero', '清新 Bubble', '分組依'], notify: ['通知聲音', '念出訊息的聲音', '語音辨識模型'], notices: NOTICE_WANT,
  collab: COLLAB_WANT, window: ['關閉視窗時'], launch: ['別的設備一小時最多替這台開'], usage: ['重新整理'], update: ['自動檢查更新'], about: ['隱私權政策'],
}
const SET_WANT_PHONE = { collab: COLLAB_WANT, me: ['我的名字'], devices: ['運作中', '＋雲端代理', '阿白'],accounts: ['Claude'], advanced: ['Claude', '換帳號、交接、提示、外掛', '與 ASN 互通'], look: ['復古 Aero', '現代 Flat', '清新 Bubble'], notify: ['收到新訊息時輕輕震一下', '念出訊息的聲音', '收到新訊息自動念', '語音輸入的語言'], notices: NOTICE_WANT, update: ['版本紀錄'], about: ['隱私權政策'] }
const SET_WANT_STATE = {
  'desk:devices': { empty: ['運作中'], error: ['運作中'] },
  'desk:accounts': { empty: ['還沒有帳號', '＋一般設備', '＋雲端代理'], error: ['現在讀不到帳號列表'] },
  'phone:devices': { empty: ['運作中'], error: ['運作中', '連線逾時，請稍後再試'] },
  'phone:accounts': { empty: ['帳號'], error: ['現在讀不到帳號列表'] },
}
const setScenario = ({ name, mode, cat, skin, width, fx, narrow, flow }) => {
  const desk = mode === 'desk'
  const title = desk ? SETTING_CATS.find(c => c.key === cat).title : catByKey(cat).title
  const want = (fx ? SET_WANT_STATE[`${mode}:${cat}`]?.[fx] ?? [] : (desk ? SET_WANT_DESK : SET_WANT_PHONE)[cat]).filter(w => !(narrow && cat === 'look' && w === '分組依'))
  return {
    name, page: 'pages/list/list.html', ...(desk ? { width: width ?? 900, height: 640 } : { width: width ?? 412, phone: true }),
    state: { signedIn: true, ...(skin && skin !== 'aero' ? { skin } : {}), setPage: { mode, cat, fx: fx ?? 'data' } },
    ready: desk ? (cat === 'devices' ? '#app.win .panel-pane .dv-set' : '#app.win .panel-pane .panel-h') : '#app.win .list-pane .m-set-list .m-row-btn',
    probe: { setPage: true, skin: skin ?? 'aero', ...(narrow ? { narrow: true } : {}), ...(flow ? { flow } : {}), mode, key: cat, heading: desk ? `設定：${title}` : title, want, row: title, settle: fx ? 1500 : 600 },
    shot: `${name}.png`,
  }
}
export const SET_SCENARIOS = Object.freeze([
  ...SETTING_CATS.flatMap(c => SET_SKINS.map(skin => setScenario({ name: `list-set-${c.key}-${skin}`, mode: 'desk', cat: c.key, skin }))),
  ...SET_PHONE_KEYS.flatMap(k => SET_SKINS.map(skin => setScenario({ name: `m-set-${k}-${skin}`, mode: 'phone', cat: k, skin, width: 412 }))),
  ...SET_PHONE_360.map(k => setScenario({ name: `m-set-${k}-360`, mode: 'phone', cat: k, skin: 'aero', width: 360 })),
  ...Object.entries(SET_STATE_MATRIX).flatMap(([k, fxs]) => fxs.flatMap(fx => [
    ...(SETTING_CATS.some(c => c.key === k) ? [setScenario({ name: `list-set-${k}-${fx}`, mode: 'desk', cat: k, skin: 'aero', fx })] : []),
    setScenario({ name: `m-set-${k}-${fx}`, mode: 'phone', cat: k, skin: 'aero', width: 412, fx }),
  ])),
  ...SETTING_CATS.flatMap(c => SET_SKINS.map(skin => setScenario({ name: `list-set-narrow-${c.key}-${skin}`, mode: 'desk', cat: c.key, skin, width: SET_NARROW_W, narrow: true }))),
  setScenario({ name: 'm-set-devices-add-agent', mode: 'phone', cat: 'devices', skin: 'aero', width: 412, flow: 'add-agent' }),
])

const desk = (id, name, agent) => ({ id, name, agents: [{ name: agent, status: 'idle', cwd_label: agent }] })
const DESK_MEMBERS = [desk('Q', '辦公室', 'demo'), desk('M1', '擁有者的手機', 'm1'), desk('M2', '舊手機', 'm2')]
const PHONE_MEMBERS = [desk('Q', '辦公室', 'demo'), desk('R', '書房電腦', 'demo')]
const FP = '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c'
const claudeAcct = (account, plan, node, left5, leftWeek, now) => {
  const read = readMinute(now)
  return { vendor: 'claude', account, plan, shared: true, seen_at: read, seen_node: node, nodes: [{ node, current: true, reported_at: read }],
    windows: [{ name: 'five_hour', left_pct: left5, resets_at: toMinute(now + 3 * 3600_000), read_at: read, read_node: node }, { name: 'weekly', left_pct: leftWeek, resets_at: toMinute(now + 3 * 24 * 3600_000), read_at: read, read_node: node }] }
}
const roster = (now, accounts) => ({ now: toMinute(now), accounts })
const cloudNodes = now => ({ nodes: [
  { id: 'C1', name: '阿白', last_seen_at: new Date(now - 60_000).toISOString(), online: true },
  { id: 'C2', name: '虛擬機', last_seen_at: new Date(now - 5 * 3600_000).toISOString(), online: false },
  { id: 'C3', name: '新代理', last_seen_at: null, online: false },
] })
const FAIL_TEXT = '連線逾時，請稍後再試'
const collabTable = now => ({
  group_card_empty_list: {
    defaults: { ask: 10, exec: 3 },
    rows: [
      { member: '~u:00000000-0000-4000-8000-000000000001', name: '王小姐', ai_name: '財務', partner_id: 'p_00000000000000000001', ask: 2, exec: 0, empty: ['exec'], empty_at: new Date(now - 600000).toISOString(), room: 'g1' },
      { member: '~u:00000000-0000-4000-8000-000000000002', name: '林經理', ai_name: '網站夥伴', partner_id: 'p_00000000000000000002', ask: 0, exec: 1, empty: ['ask'], empty_at: new Date(now - 86400000).toISOString(), room: 'g1' },
    ],
  },
  group_card_find: { people: [] },
  group_card_default_set: { ask: 10, exec: 3 },
  group_card_grant: { remaining: 3 },
})
const failing = cmds => ({ __fail: Object.fromEntries(cmds.map(c => [c, FAIL_TEXT])) })

// 設定頁假後台：依 setPage.fx（data｜empty｜error｜busy）換掉設備、帳號、雲端代理三類的資料；其他類不動
// error＝讓那幾個指令回錯誤（表裡的 __fail：呼叫被拒絕、帶一句錯誤文字，畫面走「後台沒回應」那條路）；busy＝讓指令永遠不回（表裡的 __hang）
export const setPageTable = ({ mode, cat, fx }, t, now = Date.now()) => {
  const me = mode === 'desk'
    ? settingMe(cat)
    : { navTab: 'me' }
  const patch = { store_load: storeWithMe(t, me), ...(mode === 'phone' ? { __phoneShell: true, __only: phoneCommands() } : {}) }
  if (cat === 'collab') patch.relay_group = { by: 'action', values: collabTable(now), fallback: null }
  if (cat === 'devices' || cat === 'accounts') {
    if (mode === 'desk') {
      Object.assign(patch, {
        relay_list: { members: DESK_MEMBERS },
        relay_launchers: { machines: [{ node: 'M1', platform: 'android', launcher: null }, { node: 'M2', platform: 'android', launcher: null }] },
        device_known_list: { peers: [{ node: 'M1', name: '擁有者的手機', fingerprint: FP, first_seen_ms: 1763000000000 }] },
        acct_roster: roster(now, [claudeAcct('me@example.com', 'claude_max', 'P', 40, 72, now)]),
        claude_accounts_list: [{ email: 'me@example.com', plan: 'max', current: true }, { email: 'work@example.com', plan: 'pro', current: false }],
        claude_account_current: 'me@example.com',
        cloud_agent_list: cat === 'devices' && fx !== 'empty' ? cloudNodes(now) : { nodes: [] },
      })
      if (fx === 'empty') Object.assign(patch, { relay_list: { members: [] }, relay_launchers: { machines: [] }, device_known_list: { peers: [] }, acct_roster: roster(now, []), claude_accounts_list: [], claude_account_current: null })
      if (fx === 'error') Object.assign(patch, failing(['relay_launchers', 'device_known_list', 'acct_roster', 'claude_accounts_list']))
    } else {
      Object.assign(patch, {
        relay_list: { members: PHONE_MEMBERS },
        android_launchers: { machines: [] },
        android_known_list: { peers: [{ node: 'Q', name: '辦公室', confirmed: true, fp: FP, first_seen_ms: 1763000000000 }, { node: 'R', name: '書房電腦', confirmed: false, first_seen_ms: 1763000000000 }] },
        android_acct_roster: roster(now, [claudeAcct('me@example.com', 'claude_max', 'P', 40, 72, now), claudeAcct('work@example.com', 'claude_pro', 'Q', 64, 50, now)]),
        android_acct_list: phoneAcctList(now),
        cloud_agent_list: cat === 'devices' && fx !== 'empty' ? cloudNodes(now) : { nodes: [] },
      })
      if (fx === 'empty') Object.assign(patch, { relay_list: { members: [] }, android_known_list: { peers: [] }, android_acct_roster: roster(now, []), android_acct_list: { by: 'node', values: {}, fallback: null } })
      if (fx === 'error') Object.assign(patch, failing(['relay_list', 'android_launchers', 'android_known_list', 'android_acct_roster', 'android_acct_list', ...(cat === 'devices' ? ['cloud_agent_list'] : [])]))
    }
  }
  return patch
}

export const setPageProbeSource = ({ skin = 'aero', mode, key, heading, want = [], row = '', settle = 600, narrow = false, flow = '' }) => `(async () => { try {
  ${SLEEP_JS}
  const skin = ${JSON.stringify(skin)}, mode = ${JSON.stringify(mode)}, key = ${JSON.stringify(key)}, heading = ${JSON.stringify(heading)}, want = ${JSON.stringify(want)}, rowName = ${JSON.stringify(row)};
  ${VIS_OFFSET_JS}
  let root = null;
  if (mode === 'phone') {
    let btn = null;
    for (let i = 0; i < 80 && !btn; i++) { btn = [...document.querySelectorAll('#app.win .list-pane .m-set-list .m-row-btn')].find(b => (b.querySelector('b')?.textContent ?? '').trim() === rowName) || null; if (!btn) await sleep(100) }
    if (!btn) return { ok: false, why: '設定清單裡找不到「' + rowName + '」那一列' };
    btn.click();
    for (let i = 0; i < 80 && !root; i++) {
      const t = [...document.querySelectorAll('#app.win .nf-host .m-head .m-title')].find(vis);
      if (t && t.textContent.trim() === heading) root = t.closest('.nf-host');
      if (!root) await sleep(100);
    }
    if (!root) return { ok: false, why: '內頁標題沒有出現「' + heading + '」：' + [...document.querySelectorAll('#app.win .nf-host .m-title')].map(e => e.textContent.trim()).join('／') };
  } else if (${JSON.stringify(narrow)}) {
    for (let i = 0; i < 80 && !root; i++) {
      const host = document.querySelector('#app.win .list-pane .nf-host');
      const lit = (document.querySelector('#app.win .list-pane .m-tabs button.on span')?.textContent ?? '').trim();
      if (host?.querySelector('.panel-set') && lit === rowName) root = host;
      if (!root) await sleep(100);
    }
    if (!root) return { ok: false, why: '窄版沒有落在「' + rowName + '」那一頁' };
  } else {
    for (let i = 0; i < 80 && !root; i++) {
      // #1864：所有設定分類的頁內標題，在復古外觀都用樣式收起（標題在分頁標籤），元素還在，所以不要求看得見；現代與 LINE 沒有分頁標籤，照舊看得見（下面依外觀斷言）
      const h = document.querySelector('#app.win .panel-pane .panel-h');
      if (h && h.textContent.trim() === heading) root = h.closest('.panel-pane');
      if (!root) await sleep(100);
    }
    if (!root) return { ok: false, why: '分類標題沒有出現「' + heading + '」：' + [...document.querySelectorAll('#app.win .panel-h')].map(e => e.textContent.trim()).join('／') };
  }
  if (mode === 'desk' && !${JSON.stringify(narrow)}) {
    const h = root.querySelector('.panel-h');
    const shown = h ? getComputedStyle(h).display : 'none';
    if (skin === 'aero' && shown !== 'none') return { ok: false, why: '復古外觀「' + key + '」頁內標題應收起（分頁標籤已寫），但 display 是 ' + shown };
    if (skin !== 'aero' && (shown === 'none' || !vis(h))) return { ok: false, why: skin + ' 外觀「' + key + '」頁內標題應看得見（沒有分頁標籤），但被收起了' };
  }
  // 狀態類情境（資料要等假後台回應才畫完）多等一下；每個代表字最多再等 3 秒
  await sleep(${Number(settle) || 0});
  let miss = want;
  for (let i = 0; i < 30 && miss.length; i++) {
    const text = root.textContent;
    miss = want.filter(w => !text.includes(w));
    if (miss.length) await sleep(100);
  }
  if (miss.length) return { ok: false, why: '設定「' + key + '」頁少了：' + miss.join('、') };
  const body = root.textContent.replace(heading, '').replace(/\\s+/g, '');
  if (body.length < 8) return { ok: false, why: '設定「' + key + '」頁幾乎是空的（' + body.length + ' 字）' };
  if (!vis(root) || root.getBoundingClientRect().height < 100) return { ok: false, why: '設定「' + key + '」頁高度不足' };
  ${narrow && mode === 'desk' ? SET_NARROW_JS : ''}
  if (${JSON.stringify(flow)} === 'add-agent') {
    const add = [...root.querySelectorAll('button')].find(b => b.textContent.trim() === '＋雲端代理' && vis(b));
    if (!add) return { ok: false, why: '設備頁找不到「＋雲端代理」鈕' };
    add.click();
    const page = () => [...document.querySelectorAll('.ad-page[data-add="agent"]')].find(vis);
    for (let i = 0; i < 40 && !page()?.querySelector('.ad-next'); i++) await sleep(100);
    const next = page()?.querySelector('.ad-next');
    if (!next || !page().querySelector('.ad-cancel')) return { ok: false, why: '按「＋雲端代理」沒有到新增雲端代理那一頁' };
    if (next.disabled || next.getAttribute('aria-disabled') === 'true') return { ok: false, why: '新增雲端代理那一頁的「下一步」不能按' };
    await sleep(200);
  }
  return { ok: true, why: '' };
} catch (e) { return { ok: false, why: '探測丟出例外：' + (e && e.message) } } })()`

export default {
  key: 'zSetPage',   // 登記表要求 key＝檔名；z 開頭讓它排在所有探測檔最後（見檔頭）。情境的 probe 寫 setPage: true（has 對應）
  has: probe => probe.setPage === true,
  kind: probe => (probe.mode === 'phone' ? '手機設定內頁' : probe.narrow ? '電腦窄版設定頁' : '電腦設定頁') + '檢查（' + probe.key + '）',
  source: probe => setPageProbeSource(probe),
  scenarios: SET_SCENARIOS,
  table: (scenario, t) => (scenario.state.setPage ? setPageTable(scenario.state.setPage, t) : undefined),
}
