import { PID, fid } from '../smoke-codes.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { SLEEP_JS, VIS_OFFSET_JS } from '../smoke-probe-js.mjs'
import { STUCK_SCREENS } from '../../../ui/lib/launch/stuck-screens.mjs'
import { SCREEN_STATUS, stuckNote } from '../../../ui/lib/partner/partner-status.mjs'

const NODE = 'P'
const MIN = 60_000
export const ASKING = STUCK_SCREENS.find(s => s.code === 'permission').label
const agent = (name, status, more = {}) => ({ name, status, cwd_label: 'asn', engine: 'claude', partner_id: PID(NODE, name), state_source: 'claude-plugin', ...more })

export const SIX_SCENES = Object.freeze([
  { scene: '有進度', name: '阿進', status: 'busy', note: SCREEN_STATUS.busy.note, hand: false, entry: now => agent('阿進', 'busy', { progress_at: now - 2 * MIN }) },
  { scene: '久無進度', name: '阿停', status: 'maybe_stuck', note: SCREEN_STATUS.maybe_stuck.note, hand: false, entry: now => agent('阿停', 'busy', { progress_at: now - 14 * MIN }) },
  { scene: '等核准', name: '阿等', status: 'away', note: SCREEN_STATUS.away.note, hand: true, entry: () => agent('阿等', 'busy', { detail: ASKING }) },
  { scene: '讀取失敗', name: '阿讀', status: 'unknown', note: SCREEN_STATUS.unknown.note, hand: false, entry: now => agent('阿讀', 'unknown', { progress_at: now - 14 * MIN }) },
  { scene: '離線', name: '阿離', status: 'offline', note: SCREEN_STATUS.offline.note, hand: false, entry: () => ({ ...agent('阿離', 'offline'), online: false, cwd_label: null }) },
])

export const sixMembers = now => {
  const rows = SIX_SCENES.map(s => s.entry(now))
  return [{ id: NODE, name: '測試機', agents: rows.filter(a => a.online !== false), offline_agents: rows.filter(a => a.online === false) }]
}

const WANT = SIX_SCENES.map(({ scene, name, note, hand }) => ({ scene, name, note, hand }))

export const sixScenesProbeSource = ({ sixScenes }) => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  const want = ${JSON.stringify(WANT)}, W = window.innerWidth;
  const rowOf = name => [...document.querySelectorAll('#app.win .list-pane .buddy, #app.win .list .buddy')].filter(vis).find(r => r.querySelector('.b-nick')?.textContent.trim() === name);
  let gone = want;
  for (let i = 0; i < 80 && gone.length; i++) { gone = want.filter(w => !rowOf(w.name)); if (gone.length) await sleep(100) }
  if (gone.length) return { ok: false, why: '寬 ' + W + '：名單上找不到 ' + gone.map(w => w.scene).join('、') };
  for (const w of want) {
    const row = rowOf(w.name), note = (row.querySelector('.b-st')?.textContent ?? '').trim(), hand = !!row.querySelector('.asn-waithand');
    if (note !== (w.note ? '(' + w.note + ')' : '') && note !== w.note) return { ok: false, why: w.scene + '：狀態字是「' + note + '」，要「' + w.note + '」' };
    if (hand !== w.hand) return { ok: false, why: w.scene + '：' + (w.hand ? '沒有舉手' : '不該舉手') };
    const r = row.getBoundingClientRect();
    if (r.right > W + 0.5 || r.left < -0.5) return { ok: false, why: w.scene + '：那一列超出視窗' };
  }
  if (${JSON.stringify(sixScenes)} === 'open') {
    let seen = '';
    for (let i = 0; i < 60 && !seen.includes(${JSON.stringify(stuckNote)}); i++) { seen = [...document.querySelectorAll('.chatpane')].filter(vis).map(e => e.textContent).join(' '); await sleep(100) }
    if (!seen.includes(${JSON.stringify(stuckNote)})) return { ok: false, why: '打開久無進度的夥伴，標題下沒有說明' };
  }
  return { ok: true, why: '寬 ' + W + '：五位夥伴同時在名單上，各顯示各的狀態' };
} catch (e) { return { ok: false, why: '探測丟出例外：' + (e && e.message) } } })()`

const ME = { open: deskMe({ tabs: [fid(NODE, '阿停')] }), list: { winMode: 'merged', navTab: 'list' } }
const scene = (kind, size) => ({ name: `list-six-scenes-${size.width}`, page: 'pages/list/list.html', ...size, state: { signedIn: true, sixScenes: kind }, ready: '#app.win .buddy', probe: { sixScenes: kind }, shot: `list-six-scenes-${size.width}.png` })

export default {
  key: 'sixScenes',
  kind: '六種夥伴狀態同時在名單上',
  source: probe => sixScenesProbeSource(probe),
  scenarios: [scene('open', { width: 1100, height: 720 }), scene('list', { width: 390, height: 780 })],
  table: (scenario, t) => (scenario.state?.sixScenes ? { relay_list: { members: sixMembers(Date.now()) }, store_load: storeWithMe(t, ME[scenario.state.sixScenes]) } : undefined),
}
