import { CATCH_END_JS, SLEEP_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

export const cloudClaimProbeSource = ({ cloudClaim, short = false }) => `(async () => {
  const short = ${JSON.stringify(short)};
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
  pairBtn().click();
  if (!await until(() => bodies() > 0)) return { ok: false, why: '按「配對」沒有出現配對框' };
  await sleep(500);
  if (bodies() !== 1) return { ok: false, why: '配對框應該只有一份，實際 ' + bodies() + ' 份' };
  const panel = document.querySelector('.cc-body').closest('.cc-sheet, .dlg');
  const r = panel.getBoundingClientRect();
  if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) return { ok: false, why: '配對框跑出畫面：左 ' + Math.round(r.left) + ' 上 ' + Math.round(r.top) + ' 大小 ' + Math.round(r.width) + 'x' + Math.round(r.height) };
  if (!panel.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return { ok: false, why: '配對框被別的東西蓋住' };
  const fits = e => { const b = e.getBoundingClientRect(), p = panel.getBoundingClientRect(); return b.left >= p.left - 1 && b.right <= p.right + 1 && b.top >= p.top - 1 && b.bottom <= p.bottom + 1 };
  const paste = panel.querySelector('.cc-paste'), next = panel.querySelector('.cc-next');
  if (!paste || !next) return { ok: false, why: '打開應該是第一頁：要有要貼的話與「下一步」' };
  const row = () => [...panel.querySelectorAll('.cc-btns button')].map(b => b.getBoundingClientRect());
  const three = list => list.length === 3 && list.every(b => Math.abs(b.width - list[0].width) <= 1 && Math.abs(b.top - list[0].top) <= 1);
  const first = row();
  if (!three(first)) return { ok: false, why: '第一頁底部應該是三顆等寬並排' };
  const main = panel.querySelector('.cc-main');
  const held = () => [...panel.querySelectorAll('.cc-btns button')].every(b => { const c = b.getBoundingClientRect(); return fits(b) && c.bottom <= innerHeight + 1 && c.top >= -1 && b.contains(document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2)) });
  const scrolled = async () => {
    const before = row();
    main.scrollTop = main.scrollHeight;
    await sleep(100);
    return held() && row().every((b, i) => Math.abs(b.top - before[i].top) <= 1);
  };
  if (!held()) return { ok: false, why: '第一頁的按鈕超出配對框或按不到' };
  if (short && main.scrollHeight <= main.clientHeight + 1) return { ok: false, why: '矮畫面情境的內容應該比框高，不然量不到捲動' };
  if (!short && !fits(paste)) return { ok: false, why: '第一頁的內容超出配對框' };
  if (!await scrolled()) return { ok: false, why: '內容捲到底時按鈕應該不動、仍按得到' };
  next.click();
  if (!await until(() => panel.querySelectorAll('.cc-box').length === 8)) return { ok: false, why: '按「下一步」沒有到第二頁' };
  await sleep(300);
  const second = row();
  if (!three(second)) return { ok: false, why: '第二頁底部應該是三顆等寬並排' };
  if (!held()) return { ok: false, why: '第二頁的按鈕超出配對框或按不到' };
  if (!short && ![...panel.querySelectorAll('.cc-box')].every(fits)) return { ok: false, why: '第二頁的輸入格超出配對框' };
  if (!await scrolled()) return { ok: false, why: '第二頁內容捲到底時按鈕應該不動、仍按得到' };
  if (phone && !short && second.some((b, i) => Math.abs(b.left - first[i].left) > 1 || Math.abs(b.top - first[i].top) > 1)) return { ok: false, why: '兩頁的按鈕位置應該不變：第一頁上緣 ' + Math.round(first[0].top) + '，第二頁 ' + Math.round(second[0].top) };
  if (document.activeElement !== panel.querySelector('.cc-box')) return { ok: false, why: '到第二頁焦點應該在第一格' };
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
    { name: 'm-cloud-claim-short', page: 'pages/m/m.html', width: 360, height: 360, state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'phone', short: true } },
    { name: 'list-cloud-claim-short', page: 'pages/list/list.html', width: 1100, height: 220, state: DESK, ready: '#app.win .dv-my .asn-acct', probe: { cloudClaim: 'wide', short: true } },
    { name: 'list-cloud-claim-narrow', page: 'pages/list/list.html', width: 420, height: 800, state: DESK, ready: '#app.win', probe: { cloudClaim: 'narrow' } },
    { name: 'list-cloud-claim-wide', page: 'pages/list/list.html', width: 1100, height: 800, state: DESK, ready: '#app.win .dv-my .asn-acct', probe: { cloudClaim: 'wide' } },
  ],
}
