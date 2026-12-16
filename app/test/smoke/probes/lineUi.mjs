import { AT_JS, NO_TA_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, chatPaneJs, realFixedJs } from '../smoke-probe-js.mjs'

export const lineUiProbeSource = ({ lineUi }) => `(async () => {
  try {
  const want = ${JSON.stringify(lineUi)};
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${AT_JS}
  ${realFixedJs(350)}
  ${chatPaneJs()}
  await sleep(400);
  if (want.part === 'busy') {
    const pill = [...document.querySelectorAll('.mbar .l-busy')].find(vis);
    if (!pill || pill.textContent.trim() !== '忙碌') return { ok: false, why: '標題列沒有「忙碌」黃色小標籤' };
    if (getComputedStyle(pill).backgroundColor !== 'rgb(255, 213, 74)') return { ok: false, why: '「忙碌」標籤不是黃色：' + getComputedStyle(pill).backgroundColor };
    return { ok: true, why: '' };
  }
  const main = pane.querySelector('.compose-main'), ta = main && main.querySelector('textarea');
  ${NO_TA_GUARD_JS}
  const bar = main.querySelector(':scope > .toolbar');
  if (!vis(bar) || vis(main.querySelector('.lc-more')) || vis(main.querySelector('.mc-plus'))) return { ok: false, why: '電腦版應該是上方按鈕區、沒有「＋」和「＞」' };
  await real({ click: at(ta) });
  await real({ text: '哈囉' });
  if (!vis(bar) || vis(main.querySelector('.lc-more'))) return { ok: false, why: '電腦版打字後按鈕區不該收起來' };
  await real({ key: 'Enter' });
  if (ta.value !== '') return { ok: false, why: '電腦版按 Enter 沒有送出' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'lineUi',
  kind: 'LINE 輸入列與標題列檢查',
  source: probe => lineUiProbeSource(probe),
}
