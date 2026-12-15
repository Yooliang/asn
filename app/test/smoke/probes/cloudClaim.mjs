import { CATCH_END_JS, SLEEP_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

export const cloudClaimProbeSource = ({ cloudClaim, short = false }) => `(async () => {
  const short = ${JSON.stringify(short)};
  try {
  ${SLEEP_JS}
  const phone = ${JSON.stringify(cloudClaim === 'phone' || cloudClaim === 'paired-long' || cloudClaim === 'paired-offline')}, narrow = ${JSON.stringify(cloudClaim === 'narrow')}, pairedLong = ${JSON.stringify(cloudClaim === 'paired-long')}, pairedOffline = ${JSON.stringify(cloudClaim === 'paired-offline')};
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
  if (pairedLong) {
    const nameEl = () => [...document.querySelectorAll('.asn-acct-cloudname')].find(shown);
    if (!await until(() => nameEl())) return { ok: false, why: '已配對雲端列沒有名字' };
    const row = nameEl().closest('.asn-acct-cloud'), dot = row.querySelector('.asn-acct-clouddot');
    if (!nameEl().textContent.includes('名字很長')) return { ok: false, why: '已配對名字不是長名字情境：' + nameEl().textContent.trim() };
    if (nameEl().scrollWidth <= nameEl().clientWidth + 1) return { ok: false, why: '長名字沒有收成省略號（情境名字不夠長）' };
    if (row.querySelector('.asn-acct-cloudpair')) return { ok: false, why: '已配對還顯示配對鈕' };
    if (!dot || dot.getAttribute('aria-label') !== '已連線') return { ok: false, why: '已配對狀態圓點不對：' + (dot?.getAttribute('aria-label') ?? '無') };
    const card = row.closest('.asn-acct'), q = card.querySelector('.asn-acct-quota').getBoundingClientRect(), d = card.querySelector('.asn-acct-devs').getBoundingClientRect();
    if (d.top < q.bottom - 1) return { ok: false, why: '360 寬帳號卡沒有上下排' };
    return { ok: true, why: '已配對長名字收成省略號、標題完整、上下排' };
  }
  if (pairedOffline) {
    const stateEl = () => [...document.querySelectorAll('.asn-acct-clouddot')].find(e => shown(e) && e.getAttribute('aria-label') === '已配對，目前離線');
    if (!await until(() => stateEl())) return { ok: false, why: '離線雲端列沒有「已配對，目前離線」圓點' };
    const row = stateEl().closest('.asn-acct-cloud'), btn = row.querySelector('.asn-acct-cloudpartners'), title = row.querySelector('.asn-acct-cloudname');
    if (!btn || btn.textContent.trim() !== '加入夥伴') return { ok: false, why: '離線雲端列沒有「加入夥伴」鈕' };
    let last = null, still = 0;
    for (let i = 0; i < 50 && still < 3; i++) {
      const b = btn.getBoundingClientRect(), at = b.left + ',' + b.top;
      still = at === last ? still + 1 : 0;
      last = at;
      if (still < 3) await sleep(100);
    }
    if (still < 3) return { ok: false, why: '帳號頁滑入一直沒停下來，量不到離線雲端列' };
    const rr = row.getBoundingClientRect(), sr = stateEl().getBoundingClientRect(), br = btn.getBoundingClientRect(), tr = title.getBoundingClientRect();
    const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    if (overlap(sr, br)) return { ok: false, why: '離線標籤和加入夥伴鈕疊在一起（標籤 ' + Math.round(sr.left) + ',' + Math.round(sr.top) + ' ' + Math.round(sr.width) + 'x' + Math.round(sr.height) + '；鈕 ' + Math.round(br.left) + ',' + Math.round(br.top) + ' ' + Math.round(br.width) + 'x' + Math.round(br.height) + '）' };
    if (overlap(tr, br)) return { ok: false, why: '雲端標題和加入夥伴鈕疊在一起' };
    for (const [what, r] of [['離線標籤', sr], ['加入夥伴鈕', br], ['雲端標題', tr]]) {
      if (r.left < rr.left - 0.5 || r.right > rr.right + 0.5 || r.top < rr.top - 0.5 || r.bottom > rr.bottom + 0.5) return { ok: false, why: what + '超出雲端列' };
      if (r.right > innerWidth + 0.5 || r.left < -0.5) return { ok: false, why: what + '超出畫面寬' };
    }
    return { ok: true, why: '離線標籤與加入夥伴鈕不重疊、都在雲端列內' };
  }
  const pairBtn = () => [...document.querySelectorAll('.asn-acct-cloudpair')].find(shown);
  const bodies = () => document.querySelectorAll('.cc-body').length;
  if (!await until(() => pairBtn())) return { ok: false, why: '帳號卡雲端格沒有「配對」鈕' };
  const cloudRow = pairBtn().closest('.asn-acct-cloud'), title = cloudRow.querySelector('.asn-acct-cloudtitle'), state = cloudRow.querySelector('.asn-acct-cloudstate');
  if (!title || !state) return { ok: false, why: '雲端列少了名稱或狀態小標籤' };
  const rr = cloudRow.getBoundingClientRect(), br = pairBtn().getBoundingClientRect(), tr = title.getBoundingClientRect(), sr = state.getBoundingClientRect();
  if (Math.abs(sr.top - tr.top) > 4 || sr.left < tr.right - 1) return { ok: false, why: '雲端列狀態小標籤不在名稱右邊同一行' };
  if (title.scrollWidth > title.clientWidth + 1) return { ok: false, why: '雲端列標題被省略號截掉：' + title.textContent.trim() + '（內容寬 ' + title.scrollWidth + '、框寬 ' + title.clientWidth + '）' };
  if (innerWidth <= 360) { const card = cloudRow.closest('.asn-acct'), q = card.querySelector('.asn-acct-quota').getBoundingClientRect(), d = card.querySelector('.asn-acct-devs').getBoundingClientRect(); if (d.top < q.bottom - 1) return { ok: false, why: '360 寬帳號卡沒有上下排（圓圈在上、設備列在下）' }; }
  if (br.top < rr.top - 1 || br.bottom > rr.bottom + 1 || Math.abs(br.right - rr.right) > 1) return { ok: false, why: '配對鈕沒有靠右留在雲端列同一行' };
  const sw = [...cloudRow.closest('.asn-acct').querySelectorAll('.dv-devbtn')].find(shown);
  if (sw && Math.abs(sw.getBoundingClientRect().width - br.width) > 1) return { ok: false, why: '配對鈕與切換鈕寬度不同' };
  pairBtn().click();
  if (!phone) {
    const page = () => [...document.querySelectorAll('.ad-page[data-add="agent"]')].find(shown);
    if (!await until(() => page())) return { ok: false, why: '按「配對」沒有到「雲端代理」那一頁' };
    if (!page().textContent.includes('配對到帳號')) return { ok: false, why: '雲端代理頁沒寫要配對到哪個帳號' };
    if (bodies()) return { ok: false, why: '電腦版不該再出現配對框' };
    const next = page().querySelector('.ad-next'), cancel = page().querySelector('.ad-cancel');
    if (!next || !cancel) return { ok: false, why: '雲端代理頁少了「下一步」或「取消」' };
    cancel.click();
    if (!await until(() => pairBtn())) return { ok: false, why: '按「取消」沒有回到帳號頁' };
    return { ok: true, why: '按「配對」到雲端代理頁、寫明帳號，取消回帳號頁' };
  }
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
    { name: 'm-cloud-claim-390', page: 'pages/m/m.html', width: 390, height: 844, state: { signedIn: true, mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'phone' } },
    { name: 'm-cloud-paired-long-360', page: 'pages/m/m.html', width: 360, height: 640, state: { signedIn: true, mcloudLong: true }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-long' }, shot: 'm-cloud-paired-long-360.png' },
    { name: 'm-cloud-paired-offline-360', page: 'pages/m/m.html', width: 360, height: 640, state: { signedIn: true, mcloudOffline: true }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'm-cloud-paired-offline-390', page: 'pages/m/m.html', width: 390, height: 844, state: { signedIn: true, mcloudOffline: true }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'm-cloud-paired-offline-360-modern', page: 'pages/m/m.html', width: 360, height: 640, state: { signedIn: true, mcloudOffline: true, skin: 'modern' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'm-cloud-paired-offline-360-line', page: 'pages/m/m.html', width: 360, height: 640, state: { signedIn: true, mcloudOffline: true, skin: 'line' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'm-cloud-paired-offline-280', page: 'pages/m/m.html', width: 280, height: 640, state: { signedIn: true, mcloudOffline: true }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'm-cloud-paired-offline-280-modern', page: 'pages/m/m.html', width: 280, height: 640, state: { signedIn: true, mcloudOffline: true, skin: 'modern' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'm-cloud-paired-offline-280-line', page: 'pages/m/m.html', width: 280, height: 640, state: { signedIn: true, mcloudOffline: true, skin: 'line' }, ready: '#app.m .m-row-btn', probe: { cloudClaim: 'paired-offline' } },
    { name: 'list-cloud-claim-narrow', page: 'pages/list/list.html', width: 420, height: 800, state: DESK, ready: '#app.win', probe: { cloudClaim: 'narrow' } },
    { name: 'list-cloud-claim-wide', page: 'pages/list/list.html', width: 1100, height: 800, state: DESK, ready: '#app.win .dv-my .asn-acct', probe: { cloudClaim: 'wide' } },
  ],
}
