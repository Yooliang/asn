import { PID, fid } from '../smoke-codes.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { BUDDY_ROW_OF_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { t as say } from '../../../ui/lib/i18n/t.mjs'
import { SCREEN_STATUS } from '../../../ui/lib/partner/partner-status.mjs'

const CLOUDS = [
  { node: 'Q', name: '小排', resident: false, note: say('partner.on_task') },
  { node: 'R', name: '小駐', resident: true, note: SCREEN_STATUS.offline.note },
  { node: 'S', name: '小舊', note: SCREEN_STATUS.offline.note },
]

export const onTaskMembers = () => CLOUDS.map(({ node, name, resident }) => ({
  id: node, name: `${name}的雲端`, kind: 'cloud', machine: '雲端代理', online: false, agents: [],
  offline_agents: [{ name, status: 'offline', online: false, engine: 'claude', partner_id: PID(node, name) }], ...(resident === undefined ? {} : { resident }),
}))

const WANT = CLOUDS.map(({ name, note }) => ({ name, note }))

export const onTaskProbeSource = kind => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${BUDDY_ROW_OF_JS}
  const want = ${JSON.stringify(WANT)}, W = window.innerWidth, away = want[0].note;
  let gone = want;
  for (let i = 0; i < 80 && gone.length; i++) { gone = want.filter(w => !rowOf(w.name)); if (gone.length) await sleep(100) }
  if (gone.length) return { ok: false, why: '寬 ' + W + '：名單上找不到 ' + gone.map(w => w.name).join('、') };
  for (const w of want) {
    const row = rowOf(w.name), note = (row.querySelector('.b-st')?.textContent ?? '').trim();
    if (note !== '(' + w.note + ')' && note !== w.note) return { ok: false, why: w.name + '：狀態字是「' + note + '」，要「' + w.note + '」' };
    if (!row.className.includes('offline')) return { ok: false, why: w.name + '：不在的夥伴要照離線的淡色' };
    const r = row.getBoundingClientRect();
    if (r.right > W + 0.5 || r.left < -0.5) return { ok: false, why: w.name + '：那一列超出視窗' };
  }
  if (${JSON.stringify(kind)} === 'open') {
    const tab = [...document.querySelectorAll('.ctab')].find(e => (e.getAttribute('aria-label') ?? '').includes(want[0].name));
    if (!(tab?.getAttribute('aria-label') ?? '').includes(away)) return { ok: false, why: '對話分頁沒有寫「' + away + '」' };
  }
  return { ok: true, why: '寬 ' + W + '：不常駐的寫「' + away + '」，常駐的和沒回報過的照舊寫離線' };
} catch (e) { return { ok: false, why: '探測丟出例外：' + (e && e.message) } } })()`

const ME = { open: deskMe({ tabs: [fid('Q', '小排')], extra: { tabDim: 'none', groupDim: 'device' } }), list: { winMode: 'merged', navTab: 'list' } }
const scene = (kind, size) => ({ name: `list-on-task-${size.width}`, page: 'pages/list/list.html', ...size, state: { signedIn: true, onTask: kind }, ready: '#app.win .buddy', probe: { onTask: kind }, shot: `list-on-task-${size.width}.png` })

export default {
  key: 'onTask',
  kind: '不常駐的雲端夥伴離線時寫工作時才在',
  source: ({ onTask }) => onTaskProbeSource(onTask),
  scenarios: [scene('open', { width: 1100, height: 720 }), scene('list', { width: 390, height: 780 })],
  table: (scenario, t) => (scenario.state?.onTask ? { relay_list: { members: onTaskMembers() }, store_load: storeWithMe(t, ME[scenario.state.onTask]) } : undefined),
}
