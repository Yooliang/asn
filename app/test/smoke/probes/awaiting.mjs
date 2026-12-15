import { BUDDY_ROW_OF_JS, NO_NORMAL_WIN_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { normalWin, testMachine } from '../smoke-roster.mjs'

export const awaitingProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${BUDDY_ROW_OF_JS}
  let row = null;
  for (let i = 0; i < 80 && !row; i++) { row = rowOf('小乙'); if (!row) await sleep(100) }
  if (!row) return { ok: false, why: '名單上找不到「小乙」（等確認的夥伴要用夥伴名顯示）' };
  const note = (row.querySelector('.b-st')?.textContent ?? '').trim();
  if (!note.includes('等你按確認')) return { ok: false, why: '狀態字不對：' + note };
  if (row.textContent.includes('#502') || row.textContent.includes('僅顯示')) return { ok: false, why: '不該露出條目的內部名字或「僅顯示」：' + row.textContent.trim() };
  const normal = rowOf('normal-win');
  ${NO_NORMAL_WIN_GUARD_JS}
  if ((normal.querySelector('.b-st')?.textContent ?? '').includes('等你按確認')) return { ok: false, why: '一般視窗不該有等確認的字' };
  const a = row.getBoundingClientRect(), b = row.querySelector('.b-st').getBoundingClientRect();
  if (b.right > a.right + 1 || b.left < a.left) return { ok: false, why: '狀態字超出列' };
  ${OK_CATCH_END_JS}`

const members = testMachine([
  { name: 'claude · 小乙 #502', status: 'running', engine: 'claude', cwd_label: '', kind: 'process', receivable: false, detail: '視窗開著，但在等你按確認' },
  normalWin(),
])

const desk = (name, skin) => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, awaiting: true, ...(skin ? { skin } : {}) }, ready: '#app.win .buddy', probe: { awaiting: 'desk' }, shot: `${name}.png` })

export default {
  key: 'awaiting',
  kind: '等你按確認的夥伴顯示檢查',
  source: () => awaitingProbeSource(),
  scenarios: [desk('list-awaiting')],
  table: scenario => (scenario.state?.awaiting ? { relay_list: { members } } : undefined),
}
