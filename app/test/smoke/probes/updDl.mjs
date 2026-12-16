import { AT_JS, OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const UPD_DL_TOTAL = Math.round(38.3 * 1048576)

export const updDlProbeSource = pct => `(async () => {
  try {
  ${SLEEP_JS}
  const vis = e => !!e && e.getClientRects().length > 0;
  ${AT_JS}
  const T = ${UPD_DL_TOTAL}, pct = ${pct};
  const btnOf = label => [...document.querySelectorAll('.asn-note-banner .asn-note-action button')].find(b => vis(b) && b.textContent.trim() === label) || null;
  let btn = null;
  for (let i = 0; i < 60 && !btn; i++) { btn = btnOf('更新'); if (!btn) await sleep(100) }
  if (!btn) return { ok: false, why: '找不到橫幅上的「更新」' };
  globalThis.__smokeInput(JSON.stringify({ click: at(btn) })); await sleep(300);
  const emit = done => { for (const fn of ((globalThis.__smokeListeners || {})['update-progress'] || [])) fn({ event: 'update-progress', payload: { done, total: T } }) };
  if (pct > 0) { emit(Math.ceil(T / 100)); await sleep(100) }
  const done = Math.ceil(T * pct / 100);
  emit(done); await sleep(500);
  const note = document.querySelector('.asn-note-banner');
  const text = note && note.querySelector('.asn-note-text');
  const want = '下載中 ' + pct + '%（' + (done / 1048576).toFixed(1) + ' / 38.3 MB）';
  if (!vis(text)) return { ok: false, why: '按「更新」後沒有出現下載中的橫幅' };
  if (text.textContent.trim() !== want) return { ok: false, why: '進度文字不對：' + text.textContent.trim() + '（應該是 ' + want + '）' };
  if (text.scrollWidth > text.clientWidth + 1) return { ok: false, why: '進度文字被截掉' };
  if (btnOf('更新')) return { ok: false, why: '下載中不該還有「更新」按鈕' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'updDl',
  has: probe => probe.updDl !== undefined,
  kind: '下載中進度文字檢查',
  source: probe => updDlProbeSource(probe.updDl),
}
