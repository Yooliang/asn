import { AT_JS, OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const UPD_DL_TOTAL = Math.round(38.3 * 1048576)

export const updDlProbeSource = (pct, { waitTries = 100 } = {}) => `(async () => {
  try {
  ${SLEEP_JS}
  const vis = e => !!e && e.getClientRects().length > 0;
  ${AT_JS}
  const T = ${UPD_DL_TOTAL}, pct = ${pct}, waitTries = ${waitTries};
  const btnOf = label => [...document.querySelectorAll('.asn-note-banner .asn-note-action button')].find(b => vis(b) && b.textContent.trim() === label) || null;
  const textOf = () => { const note = document.querySelector('.asn-note-banner'); const text = note && note.querySelector('.asn-note-text'); return vis(text) ? text : null };
  let btn = null;
  for (let i = 0; i < 60 && !btn; i++) { btn = btnOf('更新'); if (!btn) await sleep(100) }
  if (!btn) return { ok: false, why: '找不到橫幅上的「更新」' };
  globalThis.__smokeInput(JSON.stringify({ click: at(btn) }));
  let text = null;
  for (let i = 0; i < waitTries && !text; i++) { const t = textOf(); if (t && t.textContent.trim().startsWith('下載中')) text = t; else await sleep(100) }
  if (!text) return { ok: false, why: '按「更新」後等不到下載中的橫幅，目前文字：' + ((textOf() || {}).textContent || '（沒有橫幅文字）').trim() };
  const emit = done => { for (const fn of ((globalThis.__smokeListeners || {})['update-progress'] || [])) fn({ event: 'update-progress', payload: { done, total: T } }) };
  const done = Math.ceil(T * pct / 100);
  const want = '下載中 ' + pct + '%（' + (done / 1048576).toFixed(1) + ' / 38.3 MB）';
  const waitText = async expectedText => { for (let i = 0; i < waitTries; i++) { const t = textOf(); if (t && t.textContent.trim() === expectedText) return true; await sleep(100) } return false };
  const failText = expectedText => { const t = textOf(); return { ok: false, why: '等不到進度文字「' + expectedText + '」，目前是「' + ((t || {}).textContent || '（沒有橫幅文字）').trim() + '」' } };
  if (pct > 1) {
    const first = Math.ceil(T / 100);
    const firstWant = '下載中 1%（' + (first / 1048576).toFixed(1) + ' / 38.3 MB）';
    emit(first);
    if (!await waitText(firstWant)) return failText(firstWant);
  }
  emit(done);
  if (!await waitText(want)) return failText(want);
  text = textOf();
  if (!text) return { ok: false, why: '按「更新」後沒有出現下載中的橫幅' };
  if (text.scrollWidth > text.clientWidth + 1) return { ok: false, why: '進度文字被截掉' };
  if (btnOf('更新')) return { ok: false, why: '下載中不該還有「更新」按鈕' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'updDl',
  has: probe => probe.updDl !== undefined,
  kind: '下載中進度文字檢查',
  source: probe => updDlProbeSource(probe.updDl),
}
