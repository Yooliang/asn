import { OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { PID } from '../smoke-codes.mjs'
import { testMachine } from '../smoke-roster.mjs'

export const modelMissedProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  const want = '原本選的 gemini-3.8-pro 沒起來，這次用 gemini-3.8-flash';
  const hits = () => [...document.querySelectorAll('.sys')].filter(e => vis(e) && e.textContent.includes('gemini-3.8-pro'));
  for (let i = 0; i < 200 && !hits().length; i++) await sleep(100);
  await sleep(500);
  const found = hits();
  if (found.length !== 1) return { ok: false, why: '這一句要剛好一次，出現 ' + found.length + ' 次' };
  if (!found[0].textContent.trim().endsWith(want)) return { ok: false, why: '字不對：' + found[0].textContent.trim() };
  if (found[0].classList.contains('nudge')) return { ok: false, why: '要是一般提示' };
  if (found[0].scrollWidth > found[0].clientWidth + 1) return { ok: false, why: '字超出畫面' };
  ${OK_CATCH_END_JS}`

const wide = name => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'acp', modelMissed: true }, ready: '#app.win .actionbar', probe: { modelMissed: true }, shot: `${name}.png` })
const phone = name => ({ name, page: 'pages/list/list.html', width: 390, height: 780, state: { signedIn: true, bar: 'acp', modelMissed: true }, ready: '#app.win .chat-area .compose-main', probe: { modelMissed: true }, shot: `${name}.png` })

export default {
  key: 'modelMissed',
  kind: '選的型號沒起來的提示檢查',
  source: () => modelMissedProbeSource(),
  scenarios: [wide('list-model-missed'), phone('list-model-missed-narrow')],
  table: scenario => (scenario.state?.modelMissed
    ? { relay_list: { members: testMachine([{ name: 'demo', status: 'idle', engine: 'gemini', cwd_label: 'demo' }]) },
        missed_models: [{ key: 'k1', partner_id: PID('P', 'demo'), wanted: 'gemini-3.8-pro', used: 'gemini-3.8-flash' }] }
    : undefined),
}
