import { CATCH_END_JS, SLEEP_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

export const cloudClaimProbeSource = ({ cloudClaim }) => `(async () => {
  try {
  ${SLEEP_JS}
  const phone = ${JSON.stringify(cloudClaim === 'phone')}, narrow = ${JSON.stringify(cloudClaim === 'narrow')};
  const until = async f => { for (let i = 0; i < 50; i++) { if (f()) return true; await sleep(100) } return false };
  const shown = e => e.getClientRects().length > 0;
  if (narrow) {
    const tab = () => [...document.querySelectorAll('button, [role=tab]')].find(b => shown(b) && b.textContent.trim() === '設定');
    if (!await until(() => tab())) return { ok: false, why: '窄版找不到「設定」分頁' };
    tab().click();
  }
  const open = phone || narrow ? '帳號' : '';
  if (phone) {
    const tab = () => [...document.querySelectorAll('button, [role=tab]')].find(b => shown(b) && b.textContent.trim() === '設定');
    if (!await until(() => tab())) return { ok: false, why: '手機找不到「設定」分頁' };
    tab().click();
  }
  ${openSettingRowJs()}
  const pairBtn = () => [...document.querySelectorAll('.asn-acct-cloudpair')].find(shown);
  const bodies = () => document.querySelectorAll('.cc-body').length;
  if (!await until(() => pairBtn())) return { ok: false, why: '帳號卡雲端格沒有「配對」鈕' };
  const cloudRow = pairBtn().closest('.asn-acct-cloud'), title = cloudRow.querySelector('.asn-acct-cloudtitle'), state = cloudRow.querySelector('.asn-acct-cloudstate');
  if (!title || !state) return { ok: false, why: '雲端列少了第一行名稱或第二行狀態小標籤' };
  const rr = cloudRow.getBoundingClientRect(), br = pairBtn().getBoundingClientRect(), tr = title.getBoundingClientRect(), sr = state.getBoundingClientRect();
  if (sr.top < tr.bottom - 1) return { ok: false, why: '雲端列狀態小標籤不在名稱下一行' };
  if (br.top < rr.top - 1 || br.bottom > rr.bottom + 1 || Math.abs(br.right - rr.right) > 1) return { ok: false, why: '配對鈕沒有靠右留在雲端列同一行' };
  const sw = [...cloudRow.closest('.asn-acct').querySelectorAll('.dv-devbtn')].find(shown);
  if (sw && Math.abs(sw.getBoundingClientRect().width - br.width) > 1) return { ok: false, why: '配對鈕與切換鈕寬度不同' };
  pairBtn().click();
  if (!await until(() => bodies() > 0)) return { ok: false, why: '按「配對」沒有出現配對框' };
  await sleep(500);
  if (bodies() !== 1) return { ok: false, why: '配對框應該只有一份，實際 ' + bodies() + ' 份' };
  const panel = document.querySelector('.cc-body').closest('.cc-sheet, .dlg');
  const r = panel.getBoundingClientRect();
  if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) return { ok: false, why: '配對框跑出畫面：左 ' + Math.round(r.left) + ' 上 ' + Math.round(r.top) + ' 大小 ' + Math.round(r.width) + 'x' + Math.round(r.height) };
  if (!panel.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return { ok: false, why: '配對框被別的東西蓋住' };
  if (phone) {
    history.back();
    if (!await until(() => !bodies())) return { ok: false, why: '系統返回鍵關不掉配對抽屜' };
    await sleep(500);
    if (!pairBtn()) return { ok: false, why: '返回鍵應該只關抽屜、留在帳號頁' };
  }
  return { ok: true, why: '配對框只有一份、整個在畫面裡' + (phone ? '、返回鍵關得掉' : '') };
  ${CATCH_END_JS}`

const DESK = { signedIn: true, devicesPage: true, localAcct: true, roster: true }

export default {
  key: 'cloudClaim',
  kind: '雲端配對框檢查',
  source: probe => cloudClaimProbeSource(probe),
  scenarios: [
    { name: 'm-cloud-claim', page: 'pages/m/m.html', width: 360, height: 640, state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'phone' } },
    { name: 'm-cloud-claim-390', page: 'pages/m/m.html', width: 390, height: 844, state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'phone' } },
    { name: 'list-cloud-claim-narrow', page: 'pages/list/list.html', width: 420, height: 800, state: DESK, ready: '#app.win', probe: { cloudClaim: 'narrow' } },
    { name: 'list-cloud-claim-wide', page: 'pages/list/list.html', width: 1100, height: 800, state: DESK, ready: '#app.win .dv-my .asn-acct', probe: { cloudClaim: 'wide' } },
  ],
}
