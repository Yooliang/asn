import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const PHONE = 'M1'

const loginSwitchFailProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  const seen = (sel, text) => [...document.querySelectorAll(sel)].find(e => e.getClientRects().length && (!text || e.innerText.includes(text)));
  const wait = async (sel, text) => { for (let i = 0; i < 80; i++) { const e = seen(sel, text); if (e) return e; await sleep(100) } return null };
  (await wait('.ttab-settings')).click();
  (await wait('.guide-item', '安全性')).click();
  const toggle = await wait('.panel-pane .asn-toggle[aria-label*="擁有者的手機"]');
  if (!toggle) return { ok: false, why: '安全性頁沒有「擁有者的手機」那一列' };
  toggle.click();
  const section = toggle.closest('.asn-sec');
  for (let i = 0; i < 50 && !section.innerText.includes('操作沒有成功'); i++) await sleep(100);
  if (!section.innerText.includes('操作沒有成功，請稍後再試。')) return { ok: false, why: '手機替這台登入切換失敗，那一段沒有說明：' + section.innerText };
  if (toggle.getAttribute('aria-checked') === 'true') return { ok: false, why: '沒改成，開關卻停在開啟' };
  return { ok: true };
  ${CATCH_END_JS}`

export default {
  key: 'loginSwitchFail',
  kind: '手機替這台登入切換失敗時有說明檢查',
  source: () => loginSwitchFailProbeSource(),
  scenarios: [{ name: 'list-login-switch-fail', page: 'pages/list/list.html', width: 1100, height: 800, state: { signedIn: true, partnerTab: true, loginSwitchFail: true }, ready: '#app.win .buddy', probe: { loginSwitchFail: true }, shot: 'list-login-switch-fail.png' }],
  table: (scenario, t) => (scenario.state?.loginSwitchFail
    ? {
        relay_list: { members: [...t.relay_list.members, { id: PHONE, name: '擁有者的手機', kind: 'phone', platform: 'android', agents: [] }] },
        relay_launchers: { machines: [{ node: PHONE, platform: 'android', launcher: null }] },
        device_known_list: { peers: [{ node: PHONE, name: '擁有者的手機', fingerprint: '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c', first_seen_ms: 1763000000000, login_ok: false }] },
        __fail: { device_known_login_ok: 'boom' },
      }
    : undefined),
}
