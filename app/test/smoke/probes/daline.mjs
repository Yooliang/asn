// 冒煙探測「設備詳情沒有帳號，允許別台切換帳號在連線安全」（probe.daline，#1860 PR-C；原本檢查 #2111 ⑦ 的設備頁帳號行）。
// test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）。不帶截圖（不動 ui-shots-diff 的基準）。
// 電腦：設定「設備」→ 這台的「詳情」：沒有「帳號」分頁、沒有帳號行；「連線安全」裡有「允許別台設備替這台切換帳號」，勾選能點
// 手機：設定「設備」→ 辦公室的「詳情」：沒有「帳號」分頁、沒有帳號行
// 帳號只在設定的「帳號」頁；帳號頁卡片與重新登入由 reloginrow、relogin、drelogin 探針各自檢查。
// 全部用真的點擊（__smokeInput）。探測原始碼是字串，裡面不寫反斜線
import { AT_JS, CATCH_END_JS, NO_SET_DEVICES_GUARD_JS, SLEEP_JS, TAP_DETAIL_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'
import { settingMe, storeWithMe } from '../smoke-me.mjs'

export const dalineProbeSource = ({ daline }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(400)}
  const tap = async el => { el.scrollIntoView({ block: 'center' }); await sleep(150); await real({ click: at(el) }) };
  ${pollJs('wait', 80)}
  const mobile = ${JSON.stringify(daline)} === 'mobile';
  let page;
  if (mobile) {
    const set = await wait(() => [...document.querySelectorAll('.m-row-btn')].find(b => vis(b) && b.textContent.includes('設備')));
    ${NO_SET_DEVICES_GUARD_JS}
    await tap(set);
    const row = await wait(() => [...document.querySelectorAll('.m-dv-row')].find(r => vis(r) && (r.querySelector('.m-dv-rn b')?.textContent ?? '').trim() === '辦公室'));
    if (!row) return { ok: false, why: '設備列表裡找不到辦公室' };
    ${TAP_DETAIL_JS}
    page = await wait(() => [...document.querySelectorAll('.m-dv-info')].find(vis));
    if (!page) return { ok: false, why: '點了詳情，沒有進到詳情內容' };
    if ([...document.querySelectorAll('.m-dv-subbtn, [data-sub]')].some(vis)) return { ok: false, why: '手機詳情不該再有「詳情｜帳號」分頁' };
    if ([...document.querySelectorAll('.asn-aline, .m-dv-vendor')].some(vis)) return { ok: false, why: '手機詳情不該再有帳號行或廠商卡片' };
    return { ok: true, why: '手機：詳情只有詳情，沒有帳號分頁、帳號行' };
  }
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
  const sw = [...safety.querySelectorAll('[role="switch"]')].find(b => b.getAttribute('aria-label') === '允許別台設備替這台切換帳號');
  if (!sw) return { ok: false, why: '「連線安全」裡沒有「允許別台設備替這台切換帳號」的開關：' + safety.textContent.trim().slice(0, 120) };
  if (sw.disabled) return { ok: false, why: '「允許別台設備替這台切換帳號」的開關不能按' };
  const before = sw.getAttribute('aria-checked');
  await tap(sw);
  if (!(await wait(() => sw.getAttribute('aria-checked') !== before, 30))) return { ok: false, why: '點了「允許別台設備替這台切換帳號」，開關沒有變' };
  await tap(sw);
  if (!(await wait(() => sw.getAttribute('aria-checked') === before, 30))) return { ok: false, why: '再點一次「允許別台設備替這台切換帳號」，開關沒有回到原本的值' };
  return { ok: true, why: '電腦：詳情沒有帳號分頁，「允許別台設備替這台切換帳號」在連線安全' };
  ${CATCH_END_JS}`

const ME_DEVICES = settingMe('devices')

export default {
  key: 'daline',
  kind: '設備詳情沒有帳號、允許切換在連線安全檢查',
  source: probe => dalineProbeSource(probe),
  scenarios: [
    { name: 'list-device-aline', page: 'pages/list/list.html', state: { signedIn: true, roster: 'resets', localAcct: true, daline: 'desktop' }, ready: '#app.win .dv-set', probe: { daline: 'desktop' } },
    { name: 'm-device-aline', page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'android', daline: 'mobile' }, ready: '#app.m .m-row-btn', probe: { daline: 'mobile' } },
  ],
  table: (scenario, t) => {
    const k = scenario.state?.daline
    if (k === 'desktop') return { store_load: storeWithMe(t, ME_DEVICES), acct_remote_allow_set: null }
    if (k === 'mobile') {
      const at = new Date().toISOString().slice(0, 16) + ':00.000Z'
      return { android_acct_list: { by: 'node', values: { Q: { asn_online: true, reported_at: at, accounts: [{ vendor: 'claude', email: 'me@example.com', plan: 'claude_max', current: true }] } }, fallback: null } }
    }
    return undefined
  },
}
