import { opPartnerTables } from '../smoke-op-tables.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { FIND_BY_TEXT_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'

const NAME = 'pi #9296'
const MEMBERS = [{ id: 'P', name: '測試機', agents: [{ name: NAME, status: 'running', kind: 'process', engine: 'pi', receivable: false, cwd_label: '', detail: '偵測到，未接管' }] }]

export const adoptAckProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${FIND_BY_TEXT_JS}
  const row = await find('.buddy', ${JSON.stringify(NAME)});
  if (!row) return { ok: false, why: '名單上沒有自己開的 pi 那一列' };
  const at = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.left + 40, clientY: at.top + 10 }));
  const item = await find('.buddy-menu button:not(.off)', '接手');
  if (!item) return { ok: false, why: '右鍵選單沒有能按的「接手」' };
  item.click();
  const box = await find('.dlg input[type=checkbox], .m-ops-panel input[type=checkbox]');
  if (!box) return { ok: false, why: '接手框沒有要勾的方塊' };
  const words = document.createRange();
  words.selectNodeContents([...box.parentElement.childNodes].filter(n => n !== box && n.textContent.trim()).at(-1));
  const first = [...words.getClientRects()].find(r => r.width > 1), b = box.getBoundingClientRect(), dlg = box.closest('.dlg, .m-ops-panel').getBoundingClientRect();
  const say = r => [r.left, r.top, r.right, r.bottom].map(Math.round).join('、');
  if (first.left < b.right || first.top > b.bottom || first.bottom < b.top) return { ok: false, why: '方塊和說明的第一行要在同一行：方塊 ' + say(b) + '；文字 ' + say(first) };
  if (b.width < 10 || Math.abs(b.width - b.height) > 1) return { ok: false, why: '方塊被擠扁了：' + say(b) };
  if (words.getBoundingClientRect().right > dlg.right) return { ok: false, why: '說明超出框外：' + say(words.getBoundingClientRect()) + '；框 ' + say(dlg) };
  ${OK_CATCH_END_JS}`

export default {
  key: 'adoptAck',
  kind: '接手框的勾選方塊和說明同一行檢查',
  source: () => adoptAckProbeSource(),
  table: scenario => (scenario.state?.adoptAck ? { ...opPartnerTables({ id: 'op-1', status: 'pending' }), relay_list: { members: MEMBERS } } : undefined),
  scenarios: SKIN_PAIRS.map(([skin, label]) => ({
    name: `list-adopt-ack-${label}`, page: 'pages/list/list.html', width: 380, height: 720, state: { signedIn: true, partnerTab: true, adoptAck: true, ...(skin ? { skin } : {}) }, ready: '#app.win .buddy', probe: { adoptAck: true }, shot: `list-adopt-ack-${label}.png`,
  })),
}
