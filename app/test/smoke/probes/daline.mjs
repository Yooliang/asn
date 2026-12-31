import { AT_JS, CATCH_END_JS, SLEEP_JS, TAP_DETAIL_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'
import { settingMe, storeWithMe } from '../smoke-me.mjs'

export const dalineProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(400)}
  const tap = async el => { el.scrollIntoView({ block: 'center' }); await sleep(150); await real({ click: at(el) }) };
  ${pollJs('wait', 80)}
  let page;
  // 本機那一列：第一列、沒有排序把手（畫面上不寫「這台」）；列上只有「詳情」
  const row = await wait(() => [...document.querySelectorAll('.dv-list .dv-row')].find(r => !r.querySelector('.dv-grip')));
  if (!row) return { ok: false, why: '設備列表裡找不到本機那一列' };
  ${TAP_DETAIL_JS}
  page = await wait(() => [...document.querySelectorAll('.m-dv-node')].find(vis));
  if (!page) return { ok: false, why: '點了詳情，沒有進到詳情頁' };
  if ([...page.querySelectorAll('.dv-tabs button')].some(b => b.textContent.trim() === '帳號')) return { ok: false, why: '電腦詳情不該再有「帳號」分頁' };
  if ([...page.querySelectorAll('.asn-aline, .dv-vendors, .dv-accts')].some(vis)) return { ok: false, why: '電腦詳情不該再有帳號行或廠商卡片' };
  const safety = await wait(() => [...page.querySelectorAll('.set-card')].find(c => vis(c) && c.querySelector('.set-h')?.textContent.trim() === '連線安全'));
  if (!safety) return { ok: false, why: '詳情裡沒有「連線安全」' };
  const sw = [...safety.querySelectorAll('[role="switch"]')].find(b => b.getAttribute('aria-label') === '允許別台設備替你的電腦切換帳號');
  if (!sw) return { ok: false, why: '「連線安全」裡沒有「允許別台設備替你的電腦切換帳號」的開關：' + safety.textContent.trim().slice(0, 120) };
  if (sw.disabled) return { ok: false, why: '「允許別台設備替你的電腦切換帳號」的開關不能按' };
  const before = sw.getAttribute('aria-checked');
  await tap(sw);
  if (!(await wait(() => sw.getAttribute('aria-checked') !== before, 30))) return { ok: false, why: '點了「允許別台設備替你的電腦切換帳號」，開關沒有變' };
  await tap(sw);
  if (!(await wait(() => sw.getAttribute('aria-checked') === before, 30))) return { ok: false, why: '再點一次「允許別台設備替你的電腦切換帳號」，開關沒有回到原本的值' };
  return { ok: true, why: '電腦：詳情沒有帳號分頁，「允許別台設備替你的電腦切換帳號」在連線安全' };
  ${CATCH_END_JS}`

const ME_DEVICES = settingMe('devices')

export default {
  key: 'daline',
  kind: '設備詳情沒有帳號、允許切換在連線安全檢查',
  source: () => dalineProbeSource(),
  scenarios: [
    { name: 'list-device-aline', page: 'pages/list/list.html', state: { signedIn: true, roster: 'resets', localAcct: true, daline: 'desktop' }, ready: '#app.win .dv-set', probe: { daline: 'desktop' } },
  ],
  table: (scenario, t) => {
    const k = scenario.state?.daline
    if (k === 'desktop') return { store_load: storeWithMe(t, ME_DEVICES), auth_account_security_set: null }
    return undefined
  },
}
