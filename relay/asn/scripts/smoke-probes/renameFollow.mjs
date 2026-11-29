// 冒煙探測「同一位夥伴換名字，釘選與最後聊天對象跟著搬」（probe.renameFollow，#2498 H3）。scripts/smoke-probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 名單上有一位夥伴（有夥伴編號）叫「甲」，使用者已把它釘選（手機另一張是最後聊天對象）；名單隨後改成同一個夥伴編號、名字「乙」：
//   m-rename-pin：手機夥伴頁「釘選」那一組要從「甲」變成「乙」（舊程式：釘選留在已經不存在的舊名上，那一組消失）
//   m-rename-last：手機對話分頁（重開後回到的最後聊天對象）要從「甲」變成「乙」（舊程式：變成「從夥伴分頁點一位開始對話」）
//   list-rename-pin：電腦版對話分頁，乙排在最上面並有圖釘徽章
// 做法：包一層假的 Tauri，旗標一翻 relay_list 就回新名字；名單重讀間隔調成 1.5 秒，不用等一分鐘。

const PID = 'p_00000000000000000001'
const NAMES = { before: '甲', after: '乙' }

const membersOf = name => [{ id: 'Q', name: '辦公室', agents: [{ name, status: 'idle', cwd_label: 'w', partner_id: PID }, { name: '小工', status: 'idle', cwd_label: 'work' }] }]

const SOURCE = kind => `(async () => {
  try {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
  const txt = e => (e?.textContent || '').replace(/\\s+/g, ' ').trim();
  const at = el => { const r = el.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] };
  const waitFor = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const kind = ${JSON.stringify(kind)};
  const MEMBERS = ${JSON.stringify(membersOf(NAMES.after))};
  const T = globalThis.__TAURI__.core, inv = T.invoke; let renamed = false;
  T.invoke = async (cmd, args) => (cmd === 'relay_list' && renamed ? { members: MEMBERS } : inv(cmd, args));
  const page = () => document.querySelector('section.m-pg[aria-label="夥伴"]');
  const chatSec = () => document.querySelector('section.m-pg[aria-label="對話"]');
  const deskTab = async () => { const tab = await waitFor(() => [...document.querySelectorAll('.top-tabs .ttab')].find(t => txt(t).startsWith('對話'))); if (tab) { globalThis.__smokeInput(JSON.stringify({ click: at(tab) })); await sleep(600) } return tab };
  const deskRows = () => [...document.querySelectorAll('.chat-list ul > li')].filter(vis);
  const nameOf = li => txt(li.querySelector('.b-nick'));
  const state = () => {
    if (kind === 'm-rename-pin') return [...(page()?.querySelector('.m-pinned')?.querySelectorAll('li .m-buddy') || [])].filter(vis).map(b => txt(b.querySelector('.b-nick'))).join();
    if (kind === 'm-rename-last') { const s = chatSec(); return s?.querySelector('.empty-list') ? '(空白提示)' : txt(s?.querySelector('.m-chat-head, .m-head, header')) + '|' + (s?.textContent.includes('${NAMES.after}') ? '有乙' : (s?.textContent.includes('${NAMES.before}') ? '有甲' : '')) };
    return deskRows().slice(0, 1).map(li => nameOf(li) + (li.querySelector('.pin-dot') ? '(釘)' : '')).join();
  };
  const want = () => kind === 'm-rename-last' ? (state().endsWith('有乙') ? 'ok' : '') : (state() === '${NAMES.after}' || state() === '${NAMES.after}(釘)' ? 'ok' : '');
  if (kind === 'list-rename-pin' && !(await deskTab())) return { ok: false, why: '找不到「對話」分頁' };
  const first = kind === 'm-rename-last' ? () => state().endsWith('有甲') : () => state().startsWith('${NAMES.before}');
  if (!(await waitFor(first))) return { ok: false, why: '改名前，畫面要先顯示「${NAMES.before}」，實際：' + state() };
  renamed = true;
  await waitFor(want, 80);
  await sleep(500);
  if (want() !== 'ok') return { ok: false, why: '名單改成同一位夥伴的新名字「${NAMES.after}」後，釘選／最後聊天對象沒有跟著搬，實際：' + state() };
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: '檢查出錯：' + (e && e.message || e) } }
})()`

const ME_PIN = { id: 'Q/' + NAMES.before, at: 1_763_000_000_000 }
const phone = (name, kind, me) => ({ name, page: 'm.html', state: { signedIn: true, renameFollow: kind, ...me }, ready: '#app.m .m-pager .m-search', probe: { renameFollow: kind }, shot: `${name}.png` })
const desk = name => ({ name, page: 'list.html', width: 900, height: 640, state: { signedIn: true, renameFollow: 'list-rename-pin' }, ready: '#app.win .top-tabs .ttab', probe: { renameFollow: 'list-rename-pin' }, shot: `${name}.png` })

const meOf = kind => {
  if (kind === 'm-rename-last') return { lastChat: 'Q/' + NAMES.before, navTab: 'chats' }
  if (kind === 'list-rename-pin') return { chatPins: { pins: [ME_PIN], unpinned: [], rev: 1 } }
  return { navTab: 'list', mobilePrefs: { chatPins: { pins: [ME_PIN], unpinned: [], rev: 1 } } }
}

export default {
  key: 'renameFollow',
  kind: '改名後釘選與最後聊天對象跟著搬檢查',
  source: probe => SOURCE(probe.renameFollow),
  scenarios: [
    { ...phone('m-rename-pin', 'm-rename-pin', {}) },
    { ...phone('m-rename-last', 'm-rename-last', {}), ready: '#app.m .m-pager' },
    desk('list-rename-pin'),
  ],
  table: (scenario, t) => {
    const kind = scenario.state?.renameFollow
    if (!kind) return undefined
    return {
      relay_list: { members: membersOf(NAMES.before) },
      startup_info: { ...t.startup_info, roster_ms: 1500 },
      store_load: { ...t.store_load, values: { ...t.store_load.values, me: JSON.stringify(meOf(kind)) } },
    }
  },
}
