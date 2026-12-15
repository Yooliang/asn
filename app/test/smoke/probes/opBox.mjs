import { opPartnerTables } from '../smoke-op-tables.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { FIND_BY_TEXT_JS, NO_OPENER_GUARD_JS, OK_CATCH_END_JS, OPENER_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'

export const opBoxProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${FIND_BY_TEXT_JS}
  ${OPENER_JS}
  ${NO_OPENER_GUARD_JS}
  opener.click();
  const item = await find('.ab-ops button:not(.off)', '詳情');
  if (!item) return { ok: false, why: '管理選單裡找不到能按的「詳情」' };
  item.click();
  const bar = await find('.dlg .partner-actions');
  if (!bar) return { ok: false, why: '查詳情後沒有看到進度框' };
  const btn = await find('.dlg .partner-actions button:last-child');
  if (!btn) return { ok: false, why: '查詳情的框沒有右下角的按鈕' };
  const label = btn.textContent.trim();
  if (label !== '關閉') return { ok: false, why: '右下角按鈕只能寫「關閉」，現在是：' + label };
  ${OK_CATCH_END_JS}`

const scenarios = []
for (const [skin, label] of SKIN_PAIRS) {
  const s = skin ? { skin } : {}
  scenarios.push(
    { name: `list-opbox-${label}`, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, opBox: true, ...s }, ready: '#app.win .actionbar', probe: { opBox: { mode: 'desk' } }, shot: `list-opbox-${label}.png` },
  )
}

export default {
  key: 'opBox',
  kind: '夥伴操作進度框的按鈕檢查',
  source: () => opBoxProbeSource(),
  scenarios,
  table: scenario => (scenario.state?.opBox ? opPartnerTables({ id: 'op-1', status: 'pending' }) : undefined),
}
