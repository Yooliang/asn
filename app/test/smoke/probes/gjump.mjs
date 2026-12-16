import { AT_JS, CHATPANE_FN_JS, OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const WAIT_FRIEND_JS = `for (let i = 0; i < 20 && !isFriend(); i++) await sleep(100);`
const WAIT_GROUP_JS = `for (let i = 0; i < 20 && !isGroup(); i++) await sleep(100);`

export const gjumpProbeSource = ({ gjump }) => `(async () => {
  try {
  const want = ${JSON.stringify(gjump)};
  ${SLEEP_JS}
  const vis = e => e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  ${AT_JS}
  const real = async el => { el.scrollIntoView({ block: 'center' }); await sleep(120); globalThis.__smokeInput(JSON.stringify({ click: at(el) })); await sleep(500) };
  ${CHATPANE_FN_JS}
  const isGroup = () => { const p = pane(); return !!p && [...p.querySelectorAll('.m-body')].some(b => b.textContent.includes('審稿這邊看完了')) };
  const isFriend = () => { const p = pane(); return !!p && !isGroup() && (p.querySelector('.to-line')?.textContent || '').includes('審稿') };
  const spk = (cls, name) => [...(pane()?.querySelectorAll(cls) || [])].find(e => vis(e) && (cls === '.m-av-spk' ? e.closest('.msg')?.textContent.includes(name) : e.textContent.trim() === name));
  for (let i = 0; i < 60 && !isGroup(); i++) await sleep(100);
  if (!isGroup()) return { ok: false, why: '沒有開在群組上' };
  await sleep(300);
  if (want.shotOnly) return { ok: true, why: '' };
  const n1 = spk('.who-name', '審稿');
  if (!n1) return { ok: false, why: '找不到群組訊息上「審稿」的名字' };
  if (n1.getAttribute('role') !== 'button' || !/開啟和 審稿 的對話/.test(n1.getAttribute('aria-label') || '')) return { ok: false, why: '名字沒有 role=button 或 aria-label' };
  await real(n1);
  ${WAIT_FRIEND_JS}
  if (!isFriend()) return { ok: false, why: '點名字沒有跳到跟審稿的一對一' };
  const back = async () => {
    const find = () => [...document.querySelectorAll('.ctab, .room-btn')].find(e => vis(e) && e.textContent.includes('測試群'));
    let tab = find();
    if (!tab) { const t = [...document.querySelectorAll('.ttab-chats')].find(vis); if (t) { await real(t); tab = find() } }
    if (tab) await real(tab);
  };
  await back();
  ${WAIT_GROUP_JS}
  if (!isGroup()) return { ok: false, why: '切回群組分頁失敗' };
  const a1 = spk('.m-av-spk', '審稿');
  if (!a1) return { ok: false, why: '找不到審稿的頭像' };
  await real(a1);
  ${WAIT_FRIEND_JS}
  if (!isFriend()) return { ok: false, why: '點頭像沒有跳到跟審稿的一對一' };
  await back();
  ${WAIT_GROUP_JS}
  if (!isGroup()) return { ok: false, why: '第二次沒回到群組' };
  const n2 = spk('.who-name', '報表');
  if (!n2) return { ok: false, why: '找不到「報表」的名字' };
  await real(n2);
  if (!isGroup()) return { ok: false, why: '點了不在名單的人卻跳走了' };
  if (!(pane()?.textContent || '').includes('不在你的夥伴名單')) return { ok: false, why: '點了不在名單的人沒有說明' };
  if (want.list) {
    const btn = [...document.querySelectorAll('.mbar .mbtn-offline')].find(vis);
    if (!btn) return { ok: false, why: '找不到「N 人離線」' };
    await real(btn);
    const row = [...document.querySelectorAll('.offline-menu .menu-note')].find(e => vis(e) && e.textContent.trim() === '審稿');
    if (!row || row.getAttribute('role') !== 'button') return { ok: false, why: '名單裡的審稿不能點' };
    await real(row);
    ${WAIT_FRIEND_JS}
    if (!isFriend()) return { ok: false, why: '點名單裡的人沒有跳過去' };
    if (document.querySelector('.offline-menu')) return { ok: false, why: '跳過去後名單還開著' };
    await back();
    ${WAIT_GROUP_JS}
    if (!isGroup()) return { ok: false, why: '從名單跳過去後切回沒回到群組（記錄層數不對）' };
  }
  ${OK_CATCH_END_JS}`

export default {
  key: 'gjump',
  kind: '群組點成員跳一對一檢查',
  source: probe => gjumpProbeSource(probe),
}
