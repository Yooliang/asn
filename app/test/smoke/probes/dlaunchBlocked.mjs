import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AT_JS, CATCH_FAIL_END_JS, FAIL_JS, MODEL_CARDS_JS, PARTNER_DLG_JS, SLEEP_JS, TXT_JS, VIS_JS, openLaunchDialogJs, pollMsJs, realJs } from '../smoke-probe-js.mjs'
import { detectTools, listScene } from '../smoke-launch.mjs'

const piText = fs.readFileSync(fileURLToPath(new URL('../../fixtures/pi-list-models-30home.txt', import.meta.url)), 'utf8')
const piRows = piText.split(/\r?\n/).slice(1).map(l => l.trim().split(/\s+/)).filter(c => c.length > 5 && c[0] !== 'minimax').map(c => ({ provider: c[0], model: c[1], thinking: c[4] === 'yes', images: c[5] === 'yes' }))
const WHY = 'pi 沒有列出 minimax 的模型'

const source = () => `(async () => {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollMsJs('waitFor', 60)}
  ${TXT_JS}
  ${PARTNER_DLG_JS}
  ${MODEL_CARDS_JS}
  ${FAIL_JS}
  const nameOf = c => txt(c.querySelector('.asn-choice-lb'));
  try {
    ${openLaunchDialogJs()}
    await sleep(400);
    const last = cards().at(-1);
    if (nameOf(last) !== 'MiniMax') return fail('開不了的那家要排最後：' + cards().map(nameOf).join('、'));
    const why = last.querySelector('.asn-why');
    if (!why || !vis(why) || txt(why) !== ${JSON.stringify(WHY)}) return fail('那一列沒有寫原因：' + txt(last));
    if (!last.disabled || getComputedStyle(last.querySelector('.asn-choice-lb')).opacity === '1') return fail('那一列沒有變灰');
    if (getComputedStyle(last).opacity !== '1' || getComputedStyle(why).opacity !== '1') return fail('原因跟著變淡，看不清楚');
    if (why.getBoundingClientRect().top < last.querySelector('.asn-choice-lb').getBoundingClientRect().bottom - 1) return fail('原因要在名稱下面一行');
    if (last.scrollWidth > last.clientWidth + 1) return fail('那一列的字被切掉');
    const on = () => cards().filter(c => c.className.includes('on')).map(nameOf).join('、');
    const before = on();
    last.click(); await sleep(150);
    if (on() !== before) return fail('點了開不了的那列，選取變了：' + before + ' → ' + on());
    if (dlg().innerText.split(${JSON.stringify(WHY)}).length !== 2) return fail('原因只該在那一列出現一次');
    return { ok: true, why: '' };
  ${CATCH_FAIL_END_JS}`

const scene = (name, skin = '', width) => listScene({ name, state: { signedIn: true, dlaunch: true, dlblocked: true, ...(skin ? { skin } : {}) }, probe: { dlaunchBlocked: true }, shot: true, ...(width ? { width } : {}) })

export default {
  key: 'dlaunchBlocked',
  kind: '電腦版開新夥伴第 2 頁開不了的廠牌檢查',
  source,
  scenarios: [
    scene('list-launch-blocked'),
    scene('list-launch-blocked-modern', 'modern'),
    scene('list-launch-blocked-line', 'line'),
    scene('list-launch-blocked-narrow', '', 420),
  ],
  table: scenario => (scenario.state?.dlblocked
    ? { ai_cli_detect: detectTools(['claude', 'codex', 'agy', 'pi']), pi_models: piRows, pi_providers: ['deepseek', 'minimax'].map(provider => ({ provider, state: 'ready' })) }
    : undefined),
}
