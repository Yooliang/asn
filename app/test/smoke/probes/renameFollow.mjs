// 冒煙探測「同一位夥伴換名字，釘選與最後聊天對象跟著搬」（probe.renameFollow，#2498 H3）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 名單上有一位夥伴（有夥伴編號）叫「甲」，使用者已把它釘選（手機另一張是最後聊天對象）；名單隨後改成同一個夥伴編號、名字「乙」：
//   m-rename-pin：手機夥伴頁「釘選」那一組要從「甲」變成「乙」（舊程式：釘選留在已經不存在的舊名上，那一組消失）
//   m-rename-last：手機對話分頁（重開後回到的最後聊天對象）要從「甲」變成「乙」（舊程式：變成「從夥伴分頁點一位開始對話」）
//   list-rename-pin：電腦版對話分頁，乙排在最上面並有圖釘徽章
// 做法：包一層假的 Tauri，旗標一翻 relay_list 就回新名字；名單重讀間隔調成 1.5 秒，不用等一分鐘。
import { AT_JS, NAME_OF_JS, OK_CATCH_END_JS, PARTNER_PAGE_JS, SLEEP_JS, TXT_NULLSAFE_JS, VIS_JS, pollJs } from '../smoke-probe-js.mjs'
import { storeWithMe } from '../smoke-me.mjs'
import { withCodes } from '../smoke-codes.mjs'

const PID = 'p_00000000000000000001'
const NAMES = { before: '甲', after: '乙' }

const membersOf = name => [{ id: 'Q', name: '辦公室', agents: [{ name, status: 'idle', cwd_label: 'w', partner_id: PID }, { name: '小工', status: 'idle', cwd_label: 'work' }] }]

const SOURCE = kind => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${TXT_NULLSAFE_JS}
  ${AT_JS}
  ${pollJs('waitFor', 80)}
  const kind = ${JSON.stringify(kind)};
  const MEMBERS = ${JSON.stringify(membersOf(NAMES.after).map(withCodes))};
  const T = globalThis.__TAURI__.core, inv = T.invoke; let renamed = false;
  T.invoke = async (cmd, args) => (cmd === 'relay_list' && renamed ? { members: MEMBERS } : inv(cmd, args));
  ${PARTNER_PAGE_JS}
  const chatSec = () => document.querySelector('section.m-pg[aria-label="對話"]');
  const deskTab = async () => { const tab = await waitFor(() => [...document.querySelectorAll('.top-tabs .ttab')].find(t => txt(t).startsWith('對話'))); if (tab) { globalThis.__smokeInput(JSON.stringify({ click: at(tab) })); await sleep(600) } return tab };
  const deskRows = () => [...document.querySelectorAll('.chat-list ul > li')].filter(vis);
  ${NAME_OF_JS}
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
  ${OK_CATCH_END_JS}`

const ME_PIN = { id: 'Q/' + PID, at: 1_763_000_000_000 }   // 對話鍵＝節點/夥伴代號：改名不換鍵，釘選自然跟著那位夥伴
const phone = (name, kind, me) => ({ name, page: 'pages/m/m.html', state: { signedIn: true, renameFollow: kind, ...me }, ready: '#app.m .m-pager .m-search', probe: { renameFollow: kind }, shot: `${name}.png` })
const desk = name => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, renameFollow: 'list-rename-pin' }, ready: '#app.win .top-tabs .ttab', probe: { renameFollow: 'list-rename-pin' }, shot: `${name}.png` })

const meOf = kind => {
  if (kind === 'm-rename-last') return { lastChat: 'Q/' + PID, navTab: 'chats' }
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
      store_load: storeWithMe(t, meOf(kind)),
    }
  },
}
