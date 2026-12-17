import { OK_END_JS, SLEEP_JS, pollJs } from '../smoke-probe-js.mjs'

const MEMBERS = engine => [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', ...(engine === 'claude' ? {} : { engine }), cwd_label: 'demo' }] }]

export const bgviewProbeSource = ({ engine }) => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 80)}
  const want = ${JSON.stringify({ engine })};
  const bg = want.engine !== 'claude';
  if (!(await wait(() => document.querySelector('.chatpane .actionbar button')))) return { ok: false, why: '按鈕列沒有出現' };
  const entry = () => [...document.querySelectorAll('.chatpane .actionbar button')].find(b => b.getAttribute('aria-disabled') !== 'true' && (b.getAttribute('aria-label') || b.textContent || '').includes('終端'));
  if (bg) {
    await sleep(2500);
    if (entry()) return { ok: false, why: '背景夥伴的按鈕列不該有「終端」：' + (entry().getAttribute('aria-label') || entry().textContent) };
    return { ok: true, why: '' };
  }
  if (!(await wait(entry, 60))) return { ok: false, why: '終端夥伴（對照組）按鈕列沒有「終端」：假後台沒開看畫面？' };
  ${OK_END_JS}`

const scene = (name, engine) => ({
  name, page: 'pages/list/list.html', width: 1100,
  state: { signedIn: true, dterm: true, bgview: engine },
  ready: '#app.win .chatpane .actionbar',
  probe: { bgview: { engine } }, shot: `${name}.png`,
})

export default {
  key: 'bgview',
  kind: '背景夥伴看畫面入口檢查',
  source: probe => bgviewProbeSource(probe.bgview),
  scenarios: [
    scene('list-bg-no-view', 'gemini'),
    scene('list-term-has-view', 'claude'),
  ],
  table: (scenario, t) => {
    const engine = scenario.state?.bgview
    if (!engine) return undefined
    return { relay_list: { members: MEMBERS(engine) } }
  },
}
