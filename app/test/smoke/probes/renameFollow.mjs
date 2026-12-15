import { AT_JS, NAME_OF_JS, OK_CATCH_END_JS, SLEEP_JS, TXT_NULLSAFE_JS, VIS_JS, pollJs } from '../smoke-probe-js.mjs'
import { storeWithMe } from '../smoke-me.mjs'
import { withCodes } from '../smoke-codes.mjs'

const PID = 'p_00000000000000000001'
const NAMES = { before: '甲', after: '乙' }

const membersOf = name => [{ id: 'Q', name: '辦公室', agents: [{ name, status: 'idle', cwd_label: 'w', partner_id: PID }, { name: '小工', status: 'idle', cwd_label: 'work' }] }]

const SOURCE = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${TXT_NULLSAFE_JS}
  ${AT_JS}
  ${pollJs('waitFor', 80)}
  const MEMBERS = ${JSON.stringify(membersOf(NAMES.after).map(withCodes))};
  const T = globalThis.__TAURI__.core, inv = T.invoke; let renamed = false;
  T.invoke = async (cmd, args) => (cmd === 'relay_list' && renamed ? { members: MEMBERS } : inv(cmd, args));
  const deskTab = async () => { const tab = await waitFor(() => [...document.querySelectorAll('.top-tabs .ttab')].find(t => txt(t).startsWith('對話'))); if (tab) { globalThis.__smokeInput(JSON.stringify({ click: at(tab) })); await sleep(600) } return tab };
  const deskRows = () => [...document.querySelectorAll('.chat-list ul > li')].filter(vis);
  ${NAME_OF_JS}
  const state = () => deskRows().slice(0, 1).map(li => nameOf(li) + (li.querySelector('.pin-dot') ? '(釘)' : '')).join();
  const want = () => (state() === '${NAMES.after}' || state() === '${NAMES.after}(釘)' ? 'ok' : '');
  if (!(await deskTab())) return { ok: false, why: '找不到「對話」分頁' };
  const first = () => state().startsWith('${NAMES.before}');
  if (!(await waitFor(first))) return { ok: false, why: '改名前，畫面要先顯示「${NAMES.before}」，實際：' + state() };
  renamed = true;
  await waitFor(want, 80);
  await sleep(500);
  if (want() !== 'ok') return { ok: false, why: '名單改成同一位夥伴的新名字「${NAMES.after}」後，釘選／最後聊天對象沒有跟著搬，實際：' + state() };
  ${OK_CATCH_END_JS}`

const ME_PIN = { id: 'Q/' + PID, at: 1_763_000_000_000 }
const desk = name => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, renameFollow: 'list-rename-pin' }, ready: '#app.win .top-tabs .ttab', probe: { renameFollow: 'list-rename-pin' }, shot: `${name}.png` })

const ME_LOCAL = { chatPins: { pins: [ME_PIN], unpinned: [], rev: 1 } }

export default {
  key: 'renameFollow',
  kind: '改名後釘選與最後聊天對象跟著搬檢查',
  source: () => SOURCE(),
  scenarios: [
    desk('list-rename-pin'),
  ],
  table: (scenario, t) => {
    const kind = scenario.state?.renameFollow
    if (!kind) return undefined
    return {
      relay_list: { members: membersOf(NAMES.before) },
      startup_info: { ...t.startup_info, roster_ms: 1500 },
      store_load: storeWithMe(t, ME_LOCAL),
    }
  },
}
