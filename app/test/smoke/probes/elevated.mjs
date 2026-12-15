import { BUDDY_ROW_OF_JS, NO_NORMAL_WIN_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { normalWin, testMachine } from '../smoke-roster.mjs'

export const elevatedProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${BUDDY_ROW_OF_JS}
  let admin = null;
  for (let i = 0; i < 80 && !admin?.querySelector('.b-elev'); i++) { admin = rowOf('admin-win'); if (!admin?.querySelector('.b-elev')) await sleep(100) }
  if (!admin) return { ok: false, why: '名單上找不到 admin-win' };
  const badge = admin.querySelector('.b-elev');
  if (!vis(badge)) return { ok: false, why: 'admin-win 沒有「收不到信」標記' };
  if (badge.textContent.trim() !== '收不到信') return { ok: false, why: '標記文字不對：' + badge.textContent.trim() };
  const tip = badge.getAttribute('title') || '';
  if (!tip.includes('系統管理員身分開的') || !tip.includes('重開')) return { ok: false, why: '說明文字不對：' + tip };
  const a = admin.getBoundingClientRect(), b = badge.getBoundingClientRect();
  if (b.right > a.right + 1 || b.left < a.left || b.width < 20) return { ok: false, why: '標記超出列或太窄：列 ' + [a.left, a.right].map(Math.round) + '，標記 ' + [b.left, b.right].map(Math.round) };
  if (badge.scrollWidth > badge.clientWidth + 1) return { ok: false, why: '標記文字被截掉' };
  const normal = rowOf('normal-win');
  ${NO_NORMAL_WIN_GUARD_JS}
  if (normal.querySelector('.b-elev')) return { ok: false, why: '一般視窗不該有標記' };
  ${OK_CATCH_END_JS}`

const members = testMachine([
  { name: 'admin-win', status: 'idle', engine: 'claude', cwd_label: 'demo', elevated: true },
  normalWin(),
])

const desk = (name, skin) => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, elevated: true, ...(skin ? { skin } : {}) }, ready: '#app.win .buddy', probe: { elevated: 'desk' }, shot: `${name}.png` })

export default {
  key: 'elevated',
  kind: '系統管理員視窗「收不到信」標記檢查',
  source: () => elevatedProbeSource(),
  scenarios: [desk('list-elevated'), desk('list-elevated-modern', 'modern')],
  table: scenario => (scenario.state?.elevated
    ? { relay_list: { members: members.map(m => ({ ...m, agents: m.agents.map(({ elevated, ...a }) => a) })) },
        local_windows: [{ name: 'admin-win', status: 'idle', detail: null, context_pct: null, elevated: true }, { name: 'normal-win', status: 'idle', detail: null, context_pct: null }] }
    : undefined),
}
