import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const DISK = '這次沒有寫進去，請檢查磁碟空間'
const PHONE = 'M1'

const saveFailProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  const seen = (sel, text) => [...document.querySelectorAll(sel)].find(e => e.getClientRects().length && (!text || e.innerText.includes(text)));
  const wait = async (sel, text) => { for (let i = 0; i < 80; i++) { const e = seen(sel, text); if (e) return e; await sleep(100) } return null };
  const near = async text => { const e = await wait('body', text); return e && e.innerText.includes(text + '：${DISK}') };
  if (!(await near('設定沒有存起來，重新打開 ASN 會回到原本的樣子'))) return { ok: false, why: '設定存不進去，畫面沒有說' };
  const box = await wait('.composer textarea');
  if (!box) return { ok: false, why: '找不到輸入框' };
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, '嗨');
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(100);
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  if (!(await near('最近的對話沒有存在這台設備上，重新打開 ASN 時要從後台重新讀'))) return { ok: false, why: '對話存不進去，畫面沒有說' };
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
  key: 'saveFail',
  kind: '存檔與安全性開關失敗時有說明檢查',
  source: () => saveFailProbeSource(),
  scenarios: [{ name: 'list-save-fail', page: 'pages/list/list.html', width: 1100, height: 800, state: { signedIn: true, partnerTab: true, saveFail: true }, ready: '#app.win .buddy', probe: { saveFail: true }, shot: 'list-save-fail.png' }],
  table: (scenario, t) => (scenario.state?.saveFail
    ? {
        relay_list: { members: [...t.relay_list.members, { id: PHONE, name: '擁有者的手機', kind: 'phone', platform: 'android', agents: [] }] },
        relay_launchers: { machines: [{ node: PHONE, platform: 'android', launcher: null }] },
        device_known_list: { peers: [{ node: PHONE, name: '擁有者的手機', fingerprint: '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c', first_seen_ms: 1763000000000, login_ok: false }] },
        relay_send: { id: '00000000-0000-4000-8000-0000000000f1' },
        __fail: { settings_patch: DISK, store_save: DISK, device_known_login_ok: 'boom' },
      }
    : undefined),
}
