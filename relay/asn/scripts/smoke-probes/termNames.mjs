// 冒煙探測「視窗現名不合 ASN 命名規則時，畫面一律顯示它之前用過的合規名」（probe.termNames，#2498 H4）。
// scripts/smoke-probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 情境：某視窗現名「my partner」（含空格，不合規則），它之前用過的合規名是「T-甲」。H4 打開後，橋傳給畫面的名單、終端狀態、詳情都用「T-甲」：
//   名單上寫「T-甲」；終端服務對它的狀態是 ok（有終端）→ 聊天頁的「終端」鈕可按、不是灰的；詳情「終端」一列寫「已接上」，不是「沒有接上，重新開一次」。
// 畫面程式沒改，所以這裡只餵「H4 打開後橋會給的資料」，截圖給產品擁有者看；外觀三套（aero 復古、modern 現代、line）× 電腦／手機。
//   電腦：list-term-names-<外觀>-main（名單＋聊天頁終端鈕）、-detail（詳情對話框）
//   手機：m-term-names-<外觀>-list（夥伴頁名單）、-chat（聊天頁終端鈕）、-detail（詳情）
// 假資料形狀：relay_list 的 members／agents、term_view_state 的 { state, reason }、relay_partner_op／relay_partner_ops 的詳情（bridge/partner_ops.rs info 的欄位）。

const NAME = 'T-甲'
const OLD_NAME = 'my partner'

const SOURCE = ({ end, stage }) => `(async () => {
  try {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
  const txt = e => (e?.textContent || '').replace(/\\s+/g, ' ').trim();
  const find = async (sel, text, n = 80) => { for (let i = 0; i < n; i++) { const el = [...document.querySelectorAll(sel)].find(e => vis(e) && (!text || txt(e).includes(text))); if (el) return el; await sleep(100) } return null };
  const NAME = ${JSON.stringify(NAME)}, OLD = ${JSON.stringify(OLD_NAME)}, end = ${JSON.stringify(end)}, stage = ${JSON.stringify(stage)};
  const phone = end === 'phone';
  // 一、名單上寫合規名，不寫現名
  const nick = await find('.b-nick', NAME);
  if (!nick || txt(nick) !== NAME) return { ok: false, why: '名單上找不到「' + NAME + '」' };
  if ([...document.querySelectorAll('.b-nick')].some(e => vis(e) && txt(e).includes(OLD))) return { ok: false, why: '名單上還出現現名「' + OLD + '」' };
  if (stage === 'list') return { ok: true, why: '' };
  // 一之二、電腦版名單會每 2 秒讀一次本機視窗（local_windows）蓋上狀態：Rust 回的是 ASN 用的名字，這一位就不能被標成離線
  const stNote = () => { const row = [...document.querySelectorAll('.b-nick')].find(e => vis(e) && txt(e) === NAME)?.closest('.b-line'); return txt(row?.querySelector('.b-st')) };
  if (!phone) {
    await sleep(2600);
    if (stNote().includes('離線')) return { ok: false, why: '名單把「' + NAME + '」標成離線：' + stNote() };
  }
  // 反例：本機改回現名（Rust 沒換成 ASN 用的名字），名單用 ASN 用的名字對不上，這一位要被標成離線（證明上面那條斷言有牙齒）
  if (stage === 'offline') {
    globalThis.__smokeOverride = { local_windows: [{ name: OLD, status: 'idle', detail: '', context_pct: null, elevated: false }] };
    for (let i = 0; i < 80 && !stNote().includes('離線'); i++) await sleep(100);
    return stNote().includes('離線') ? { ok: true, why: '' } : { ok: false, why: '本機回現名，名單卻沒有把「' + NAME + '」標成離線：' + stNote() };
  }
  // 二、聊天頁上有終端鈕、可按
  const termBtn = await find(phone ? '.m-term-switch, .m-head-term, .mbtn[data-slot="term"]' : '.chatpane .abtn[data-slot="window"], .chatpane .mbtn[data-slot="term"]');
  if (!termBtn) return { ok: false, why: '聊天頁找不到終端鈕' };
  const label = termBtn.getAttribute('aria-label') || txt(termBtn);
  if (!label.includes('終端')) return { ok: false, why: '終端鈕的字不是「終端」：' + label };
  if (termBtn.getAttribute('aria-disabled') === 'true' || termBtn.disabled) return { ok: false, why: '終端鈕是灰的：' + (termBtn.title || label) };
  if (!(phone ? document.querySelector('.m-chat') : document.querySelector('.chatpane'))?.textContent.includes(NAME)) return { ok: false, why: '聊天頁沒有顯示「' + NAME + '」' };
  if (document.body.textContent.includes(OLD)) return { ok: false, why: '畫面上還出現現名「' + OLD + '」' };
  if (stage === 'main' || stage === 'chat') return { ok: true, why: '' };
  // 三、詳情：管理 → 詳情，「終端」一列寫已接上
  const opener = await find(phone ? '.m-head-more, .m-plate' : '.actionbar .abtn[aria-label="管理"], .mbtn[data-slot="more"]');
  if (!opener) return { ok: false, why: '找不到管理夥伴的入口' };
  opener.click();
  const item = await find(phone ? '.m-ops-item:not(.off)' : '.ab-ops button:not(.off)', '詳情');
  if (!item) return { ok: false, why: '管理選單裡找不到能按的「詳情」' };
  item.click();
  const rows = await find('dl', '終端', 150);
  if (!rows) return { ok: false, why: '詳情沒有列出結果' };
  if (!txt(rows).includes('終端') || !txt(rows).includes('已接上')) return { ok: false, why: '詳情的「終端」沒有寫已接上：' + txt(rows).slice(0, 160) };
  if (txt(document.body).includes('重新開一次')) return { ok: false, why: '詳情還叫人重新開一次' };
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: '檢查出錯：' + (e && e.message || e) } }
})()`

const SKINS = [['', 'aero'], ['modern', 'modern'], ['line', 'line']]
const DESK_STAGES = ['main', 'detail', 'offline']
const PHONE_STAGES = ['list', 'chat', 'detail']

const scenarios = []
for (const [skin, label] of SKINS) {
  const s = skin ? { skin } : {}
  for (const stage of DESK_STAGES) {
    scenarios.push({ name: `list-term-names-${label}-${stage}`, page: 'list.html', width: 1100, height: 700, state: { signedIn: true, termNames: { end: 'desk', stage }, ...s }, ready: '#app.win .chatpane .actionbar', probe: { termNames: { end: 'desk', stage } }, shot: `list-term-names-${label}-${stage}.png` })
  }
  for (const stage of PHONE_STAGES) {
    scenarios.push({ name: `m-term-names-${label}-${stage}`, page: 'm.html', state: { signedIn: true, termNames: { end: 'phone', stage }, ...s }, ready: stage === 'list' ? '#app.m .m-pager .m-search' : '#app.m .m-chat .chatpane', probe: { termNames: { end: 'phone', stage } }, shot: `m-term-names-${label}-${stage}.png` })
  }
}

// 詳情回的欄位（bridge/partner_ops.rs info）：pid、model、engine、cwd、started_at（毫秒）、status、opened_by、shell_chain、mod_installed、term_state
const INFO_ROW = {
  id: 'op-1',
  status: 'ok',
  result: { pid: 18420, model: 'opus', engine: 'claude', cwd: 'G:\\Yooliang\\asn', started_at: 1_764_400_000_000, status: 'idle', opened_by: 'asn', shell_chain: ['asn', 'wezterm-mux-server', 'claude'], mod_installed: true, term_state: 'ok' },
}
const DESK_NODE = 'P'   // 假 Tauri 的 startup_info 裡這台的節點代號：夥伴在這台，才走本機看終端
const PHONE_PEER = 'Q'  // 手機：夥伴開在另一台電腦
const agent = { name: NAME, status: 'idle', cwd_label: 'asn', engine: 'claude' }   // 本機現讀只處理 claude 視窗（overlayLocal），反例要靠它
// 電腦版本機視窗現讀（Rust 的 local_windows）：H4 打開後回的是 ASN 用的名字，名單上這一位才對得上、不會被標成離線
const LOCAL_WINDOWS = [{ name: NAME, status: 'idle', detail: '', context_pct: null, elevated: false }]
const ME = {
  desk: { winMode: 'merged', session: { v: 1, tabs: [{ id: `${DESK_NODE}/${NAME}` }], active: { id: `${DESK_NODE}/${NAME}` }, panel: { guide: '', setting: '' }, windows: [], panelWindows: [] } },
  phoneList: { navTab: 'list' },
  phoneChat: { lastChat: `${PHONE_PEER}/${NAME}`, navTab: 'chats' },
}

export default {
  key: 'termNames',
  kind: '現名不合規則時畫面顯示合規名檢查',
  source: probe => SOURCE(probe.termNames),
  scenarios,
  table: (scenario, t) => {
    const cfg = scenario.state?.termNames
    if (!cfg) return undefined
    const common = { relay_partner_op: { id: 'op-1' }, relay_partner_ops: { ops: [INFO_ROW] }, android_partner_op: { id: 'op-1' }, android_partner_ops: { ops: [INFO_ROW] } }
    const me = v => ({ store_load: { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(v) } } })
    if (cfg.end === 'desk') {
      return {
        ...common,
        ...me(ME.desk),
        local_windows: LOCAL_WINDOWS,
        relay_list: { members: [{ id: DESK_NODE, name: '測試機', agents: [agent] }] },
        relay_launchers: { machines: [{ node: DESK_NODE, online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: [] } }] },
        term_view_available: true,
        term_view_state: { state: 'ok', reason: '' },
        term_view_open: 7, term_view_close: null, term_view_set: null, term_view_input: null, term_view_history: null,
      }
    }
    return {
      ...common,
      ...me(cfg.stage === 'list' ? ME.phoneList : ME.phoneChat),
      relay_list: { members: [{ id: PHONE_PEER, name: '辦公室', agents: [agent] }] },
      relay_chat_history: { messages: [] },
      android_launchers: { machines: [{ node: PHONE_PEER, online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: [] } }] },
      term_view_remote_available: true,
      term_view_remote_start: { id: 'v1', expires_s: 4_102_444_800 },
      term_view_remote_set: null, term_view_remote_stop: null, term_view_remote_input: null,
    }
  },
}
