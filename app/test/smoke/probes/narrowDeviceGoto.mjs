import { LIST_SHOWN_JS, NO_SCROLL_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const source = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const W = window.innerWidth;
  ${NO_SCROLL_JS}
  const list = () => document.querySelector('.shell > .list-pane');
  const page = () => list().querySelector('.content .m-chat');
  const host = () => list().querySelector('.nf-host');
  const detail = () => host() && [...host().querySelectorAll('.m-dv-node')].find(shown);
  const until = async (f, n = 60) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(100) } return !!f() };
  const goBtn = () => page() && [...page().querySelectorAll('.m-notice-go button')].find(b => ['去重新登入', '查看那台電腦'].includes(b.textContent.trim()));
  const authOn = root => !!root && !!root.querySelector('.dv-auth') && shown(root.querySelector('.dv-auth'));
  if (W > 600) {
    const all = q => [...document.querySelectorAll(q)].filter(shown);
    const tab = () => all('button[data-tab="notice"], .rail button, [role="tab"]').find(b => (b.textContent + (b.getAttribute('aria-label') ?? '')).includes('通知'));
    if (!await until(() => !!tab())) return { ok: false, why: '寬版沒有「通知」分頁' };
    tab().click();
    const go = () => all('button').find(b => ['去重新登入', '查看那台電腦'].includes(b.textContent.trim()));
    if (!await until(() => !!go() || !!all('.nt-row, .m-notice-row').length)) return { ok: false, why: '寬版通知清單是空的' };
    if (!go()) all('.nt-row, .m-notice-row').find(r => r.textContent.includes('登入'))?.click();
    if (!await until(() => !!go())) return { ok: false, why: '寬版通知沒有去處鈕：' + all('button').map(b => b.textContent.trim()).join('|').slice(0, 200) };
    go().click();
    if (!await until(() => authOn(document.querySelector('.chat-stack')))) return { ok: false, why: '寬版按去處鈕應停在那台的授權分頁' };
    return { ok: true };
  }
  if (!await until(() => document.querySelector('.list-pane .m-tabs button[data-tab="notice"]'))) return { ok: false, why: '上方沒有「通知」分頁' };
  document.querySelector('.list-pane .m-tabs button[data-tab="notice"]').click();
  if (!await until(() => shown(goBtn()))) return { ok: false, why: '通知頁沒有「去重新登入」或「查看那台電腦」' };
  goBtn().click();
  if (!await until(() => shown(detail()))) return { ok: false, why: '按去處鈕應直接進那一台電腦的細部頁' };
  if (!(detail().getAttribute('aria-label') ?? '').includes('辦公室')) return { ok: false, why: '進到的不是通知說的那一台' };
  if (!await until(() => authOn(detail()))) return { ok: false, why: '那一台的細部頁應停在授權分頁' };
  if (!listShown(list()) || document.querySelector('.chat-stack .set-pane')) return { ok: false, why: '窄視窗不該打開右邊窗格' };
  if (!noScroll()) return { ok: false, why: '那一台的細部頁出現橫向捲動' };
  if (!(host().querySelector('.m-head .m-dv-headtx .m-title')?.textContent ?? '').includes('辦公室')) return { ok: false, why: '返回鈕旁應該寫那一台的名字' };
  if (!host().querySelector('.m-head .m-dv-tag')) return { ok: false, why: '返回鈕旁應該有那一台的狀態標籤' };
  host().querySelector('.m-head button[aria-label="返回"]').click();
  if (!await until(() => shown(host()) && !detail())) return { ok: false, why: '按返回應先回到設備列表' };
  host().querySelector('.m-head button[aria-label="返回"]').click();
  if (!await until(() => !host() && shown(page()))) return { ok: false, why: '再按返回應回到通知頁' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowDeviceGoto',
  kind: '電腦窄版通知直接進那一台檢查',
  source,
  scenarios: [{
    name: 'list-narrow-notice-device', page: 'pages/list/list.html', width: 390, height: 780,
    state: { signedIn: true, dnotice: 'narrow', dnoticeDevices: true }, ready: '#app.win .list-pane .m-tabs button[data-tab="notice"]',
    probe: { narrowDeviceGoto: true }, shot: 'list-narrow-notice-device.png',
  }, {
    name: 'list-wide-notice-device', page: 'pages/list/list.html', width: 900, height: 700,
    state: { signedIn: true, dnotice: 'narrow', dnoticeDevices: true }, ready: '#app.win',
    probe: { narrowDeviceGoto: true }, shot: 'list-wide-notice-device.png',
  }],
}
