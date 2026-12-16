import { CATCH_END_JS, SLEEP_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

export const cloudClaimProbeSource = ({ cloudClaim }) => `(async () => {
  try {
  ${SLEEP_JS}
  const narrow = ${JSON.stringify(cloudClaim === 'narrow')};
  const until = async f => { for (let i = 0; i < 50; i++) { if (f()) return true; await sleep(100) } return false };
  const shown = e => e.getClientRects().length > 0;
  if (narrow) {
    const tab = () => [...document.querySelectorAll('button, [role=tab]')].find(b => shown(b) && b.textContent.trim() === '設定');
    if (!await until(() => tab())) return { ok: false, why: '窄版找不到「設定」分頁' };
    tab().click();
    await sleep(50);
  }
  const open = narrow ? '帳號' : '';
  ${openSettingRowJs()}
  const pairBtn = () => [...document.querySelectorAll('.asn-acct-cloudpair')].find(shown);
  const bodies = () => document.querySelectorAll('.cc-body').length;
  if (!await until(() => pairBtn())) return { ok: false, why: '帳號卡雲端格沒有「＋雲端代理」鈕' };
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
  const page = () => [...document.querySelectorAll('.ad-page[data-add="agent"]')].find(shown);
  if (!await until(() => page())) return { ok: false, why: '按「＋雲端代理」沒有到「雲端代理」那一頁' };
  if (!page().textContent.includes('配對到帳號')) return { ok: false, why: '雲端代理頁沒寫要配對到哪個帳號' };
  if (bodies()) return { ok: false, why: '電腦版不該再出現配對框' };  const next = page().querySelector('.ad-next'), cancel = page().querySelector('.ad-cancel');
  if (!next || !cancel) return { ok: false, why: '雲端代理頁少了「下一步」或「取消」' };
  cancel.click();
  if (!await until(() => pairBtn())) return { ok: false, why: '按「取消」沒有回到帳號頁' };
  return { ok: true, why: '按「＋雲端代理」到雲端代理頁、寫明帳號，取消回帳號頁' };
  ${CATCH_END_JS}`

const DESK = { signedIn: true, devicesPage: true, localAcct: true, roster: true }

export default {
  key: 'cloudClaim',
  kind: '雲端配對框檢查',
  source: probe => cloudClaimProbeSource(probe),
  scenarios: [
    { name: 'list-cloud-claim-short', page: 'pages/list/list.html', width: 1100, height: 220, state: DESK, ready: '#app.win .dv-my .asn-acct', probe: { cloudClaim: 'wide', short: true } },
    { name: 'list-cloud-claim-narrow', page: 'pages/list/list.html', width: 420, height: 800, state: DESK, ready: '#app.win', probe: { cloudClaim: 'narrow' } },
    { name: 'list-cloud-claim-wide', page: 'pages/list/list.html', width: 1100, height: 800, state: DESK, ready: '#app.win .dv-my .asn-acct', probe: { cloudClaim: 'wide' } },
  ],
}
