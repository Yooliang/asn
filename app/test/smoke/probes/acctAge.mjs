import { SLEEP_JS, VIS_OFFSET_JS } from '../smoke-probe-js.mjs'
import { setPageTable } from './zSetPage.mjs'

export const acctAgeProbeSource = () => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  let ages = [];
  for (let i = 0; i < 80 && !ages.length; i++) { ages = [...document.querySelectorAll('#app.win .asn-acct-age')].filter(vis); if (!ages.length) await sleep(100) }
  if (!ages.length) return { ok: false, why: '帳號卡設備名旁沒有「N 分鐘前」小標，量不到框線' };
  const W = window.innerWidth;
  for (const age of ages) {
    const row = age.closest('.asn-acct-dev'), btn = row.querySelector('.dv-devbtn'), a = age.getBoundingClientRect();
    const at = '寬 ' + W + '「' + age.textContent.trim() + '」';
    if (age.scrollWidth > age.clientWidth + 1) return { ok: false, why: at + '小標的字比框還寬（字寬 ' + age.scrollWidth + '、框寬 ' + age.clientWidth + '），框線被截' };
    if (!btn) return { ok: false, why: at + '那一列沒有鈕' };
    const b = btn.getBoundingClientRect();
    if (a.top < b.bottom && a.bottom > b.top && b.left - a.right < 4) return { ok: false, why: at + '小標右緣貼住按鈕（間距 ' + Math.round(b.left - a.right) + '）' };
    if (a.right > row.getBoundingClientRect().right + 0.5) return { ok: false, why: at + '小標超出設備列' };
  }
  return { ok: true, why: '寬 ' + W + '：' + ages.length + ' 個小標框線完整、不貼按鈕' };
} catch (e) { return { ok: false, why: '探測丟出例外：' + (e && e.message) } } })()`

const scene = width => ({ name: `list-acct-age-${width}`, page: 'pages/list/list.html', width, height: 640, state: { signedIn: true, setPage: { mode: 'desk', cat: 'accounts', fx: 'data' } }, ready: '#app.win .panel-pane .panel-h', probe: { acctAge: true } })

export default {
  key: 'acctAge',
  kind: '窄版帳號卡設備名旁小標',
  source: () => acctAgeProbeSource(),
  scenarios: [scene(360), scene(387), scene(388), scene(412)],
  table: (scenario, t) => (scenario.probe?.acctAge ? setPageTable(scenario.state.setPage, t) : undefined),
}
