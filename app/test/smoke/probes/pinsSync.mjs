import { AT_JS, CHAT_LIST_ROWS_JS, NAME_OF_JS, NO_CHAT_TAB_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, TOP_TAB_CHAT_JS, TXT_NULLSAFE_JS, VIS_JS, pollJs } from '../smoke-probe-js.mjs'
import { storeWithMe } from '../smoke-me.mjs'
import { fid } from '../smoke-codes.mjs'

const DESK_SOURCE = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${TXT_NULLSAFE_JS}
  ${AT_JS}
  ${pollJs('waitFor', 80)}
  ${TOP_TAB_CHAT_JS}
  ${NO_CHAT_TAB_GUARD_JS}
  globalThis.__smokeInput(JSON.stringify({ click: at(tab) })); await sleep(600);
  ${CHAT_LIST_ROWS_JS}
  ${NAME_OF_JS}
  const top2 = () => rows().slice(0, 2).map(nameOf);
  if (!(await waitFor(() => top2().length === 2 && top2().join() === 'demo,小工'))) return { ok: false, why: '本機釘 demo、帳號層釘小工，同步後對話分頁最上面要是 demo、小工，實際：' + JSON.stringify(rows().map(nameOf)) };
  const bare = rows().slice(0, 2).filter(li => !li.querySelector('.pin-dot'));
  if (bare.length) return { ok: false, why: '釘選的列沒有圖釘徽章：' + bare.map(nameOf).join('、') };
  ${OK_CATCH_END_JS}`

const MEMBERS = [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: '小工', status: 'idle', cwd_label: 'work' }] }]
const DEMO = fid('Q', 'demo'), WORKER = fid('Q', '小工')
const DESK_LOCAL = { chatPins: { pins: [{ id: DEMO, at: 1_763_000_000_000 }], unpinned: [], rev: 1 } }
const REMOTE = { pins: [{ id: WORKER, at: 1_763_000_100_000 }], unpinned: [], rev: 4, at: 1_763_000_100_000 }
const MERGED = { pins: [{ id: DEMO, at: 1_763_000_000_000 }, { id: WORKER, at: 1_763_000_100_000 }], unpinned: [], rev: 5, at: 1_763_000_200_000 }

const desk = (name, skin) => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, pinsSync: 'desk', ...(skin ? { skin } : {}) }, ready: '#app.win .top-tabs .ttab', probe: { pinsSync: 'desk' }, shot: `${name}.png` })

export default {
  key: 'pinsSync',
  kind: '釘選帳號同步檢查',
  source: () => DESK_SOURCE(),
  scenarios: [desk('list-pins-sync')],
  table: (scenario, t) => (scenario.state?.pinsSync
    ? {
      relay_list: { members: MEMBERS },
      store_load: storeWithMe(t, DESK_LOCAL),
      auth_chat_pins_get: { pins: REMOTE },
      auth_chat_pins_set: { pins: MERGED, stale: false, rate_limited: false },
    }
    : undefined),
}
