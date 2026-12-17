import { LTERM_NODE, LTERM_PARTNERS } from '../smoke-desk-term.mjs'
import { SLEEP_JS, VIS_SEL_JS, pollJs } from '../smoke-probe-js.mjs'

const MEMBERS = [{ id: LTERM_NODE, name: '測試機', agents: [{ name: 'demo', status: 'idle', online: false, cwd_label: 'demo', partner_id: LTERM_PARTNERS.demo }] }]

export default {
  key: 'stuckTerm',
  kind: '卡住夥伴的終端入口檢查',
  source: probe => `(async () => {
    ${SLEEP_JS}
    ${pollJs('wait', 40)}
    ${VIS_SEL_JS}
    const term = () => vis('.chatpane .actionbar button').find(b => b.getAttribute('aria-disabled') !== 'true' && (b.getAttribute('aria-label') || b.textContent || '').includes('終端'));
    const note = () => vis('.term-stuck-note, .term-confirm-note')[0];
    if (${JSON.stringify(probe.stuckTerm)} === 'trust') {
      if (!(await wait(term))) return { ok: false, why: '離線但卡在信任資料夾：按鈕列沒有「終端」' };
      if (note()) return { ok: false, why: '工具列下不該再有常駐提示字' };
      return { ok: true };
    }
    await sleep(2500);
    if (term()) return { ok: false, why: '離線、沒有卡住的標記，不該有「終端」' };
    if (note()) return { ok: false, why: '工具列下不該再有常駐提示字' };
    return { ok: true };
  })()`,
  table: scenario => (scenario.probe?.stuckTerm ? {
    relay_list: { members: MEMBERS },
    partner_notices: scenario.probe.stuckTerm === 'trust' ? [{ name: 'demo', code: 'trust' }] : [],
  } : undefined),
  scenarios: [
    { name: 'list-term-stuck-trust', page: 'pages/list/list.html', state: { signedIn: true, dtermLocal: true }, ready: '#app.win .chatpane .actionbar', probe: { stuckTerm: 'trust' }, shot: 'list-term-stuck-trust-1100.png' },
    { name: 'list-term-stuck-none', page: 'pages/list/list.html', state: { signedIn: true, dtermLocal: true }, ready: '#app.win .chatpane .actionbar', probe: { stuckTerm: 'none' }, shot: 'list-term-stuck-none-1100.png' },
  ],
}
