import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const usageDrawerProbeSource = ({ usageDrawer }) => `(async () => {
  const kind = ${JSON.stringify(usageDrawer)};
  try {
  ${SLEEP_JS}
  const until = async f => { for (let i = 0; i < 50; i++) { if (f()) return true; await sleep(100) } return false };
  const shown = e => !!e && e.getClientRects().length > 0;
  const bar = () => [...document.querySelectorAll('.usage-bar')].find(shown);
  if (!await until(() => bar())) return { ok: false, why: '對話頁找不到用量列' };
  bar().click();
  const sheet = () => [...document.querySelectorAll('.usage-sheet')].find(shown);
  if (!await until(() => sheet())) return { ok: false, why: '按用量列沒有升起用量抽屜' };
  await sleep(400);
  const heads = [...sheet().querySelectorAll('.usage-sheet-h')].map(h => h.textContent.replace('？', '').trim());
  if (heads.length !== 3 || !heads[0].startsWith('內容用量') || !heads[1].startsWith('壓縮次數') || !heads[2].startsWith('累積 token')) return { ok: false, why: '抽屜三區標題不對：' + heads.join('／') };
  const text = sheet().textContent;
  const wantLine = kind === 'hot' ? '已用 36.4 萬／40 萬' : kind === 'nonum' ? '已用掉上限的 28%' : '已用 11.2 萬／40 萬';
  if (!text.includes(wantLine)) return { ok: false, why: '內容用量那一行不是「' + wantLine + '」' };
  if (kind === 'hot' && !text.includes('已壓縮 2 次，請交接')) return { ok: false, why: '到交接沒有琥珀句' };
  if (kind === 'nonum' && text.includes('已用 0')) return { ok: false, why: '缺數字不該放 0' };
  if (!text.includes('快取讀取')) return { ok: false, why: '累積 token 沒有「快取讀取」' };
  if (text.includes('校準數字')) return { ok: false, why: '抽屜不該再有校準數字（#2754 拿掉）' };
  const sec = sheet().querySelectorAll('.usage-sec')[2];
  const btn = sec.querySelector('.usage-sheet-since-btn');
  if (!btn) return { ok: false, why: '累積 token 區最後沒有重新起算鈕' };
  const sr = sec.getBoundingClientRect(), br = btn.getBoundingClientRect();
  if (Math.abs(br.left - sr.left) > 1 || Math.abs(br.width - sr.width) > 1) return { ok: false, why: '重新起算鈕要整寬不縮：區左 ' + Math.round(sr.left) + ' 寬 ' + Math.round(sr.width) + '，鈕左 ' + Math.round(br.left) + ' 寬 ' + Math.round(br.width) };
  return { ok: true, why: '用量抽屜三區、已用／上限數字、重新起算整寬不縮、沒有校準' };
  ${CATCH_END_JS}`

export default {
  key: 'usageDrawer',
  kind: '手機用量抽屜檢查',
  source: probe => usageDrawerProbeSource(probe),
  scenarios: [
    { name: 'm-usage-drawer-390', page: 'pages/m/m.html', width: 390, height: 780, state: { signedIn: true, mbar: 'usage' }, ready: '#app.m .m-chat .chatpane', probe: { usageDrawer: 'plain' }, shot: 'm-usage-drawer-390.png' },
    { name: 'm-usage-drawer-hot-390', page: 'pages/m/m.html', width: 390, height: 780, state: { signedIn: true, mbar: 'usageHot' }, ready: '#app.m .m-chat .chatpane', probe: { usageDrawer: 'hot' }, shot: 'm-usage-drawer-hot-390.png' },
    { name: 'm-usage-drawer-nonum-390', page: 'pages/m/m.html', width: 390, height: 780, state: { signedIn: true, mbar: 'usageNoNum' }, ready: '#app.m .m-chat .chatpane', probe: { usageDrawer: 'nonum' }, shot: 'm-usage-drawer-nonum-390.png' },
  ],
}
