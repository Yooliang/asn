import { AT_JS, CATCH_END_JS, SLEEP_JS, pollJs, realJs } from '../smoke-probe-js.mjs'
import { SORT_START_PX } from '../../../ui/lib/core/pointer-sort.mjs'
import { ROW_PRESS_MOVE_PX, ROW_PRESS_MS } from '../../../ui/lib/roster/row-press.mjs'

export const PEN_SORT_DX = Math.floor((SORT_START_PX + ROW_PRESS_MOVE_PX) / 2) + 1
export const PEN_SORT_HOLD_MS = ROW_PRESS_MS + 500

export const penSortProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${AT_JS}
  ${realJs(200)}
  ${pollJs('waitFor', 60)}
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const dx = ${PEN_SORT_DX}, holdMs = ${PEN_SORT_HOLD_MS};
  const tab = await waitFor(() => [...document.querySelectorAll('.ctab[data-tab]')].find(vis));
  if (!tab) return { ok: false, why: '電腦版上方沒有開著的對話分頁' };
  await sleep(300);
  const menuShown = () => [...document.querySelectorAll('.ctab-menu')].some(vis);
  if (menuShown()) return { ok: false, why: '還沒按，分頁選單就已經打開' };
  const order = () => [...document.querySelectorAll('.ctab[data-tab]')].map(e => e.dataset.tab).join(',');
  const before = order();
  const [x, y] = at(tab);
  let dragging = false, menu = false;
  const going = real({ pen: [x, y, x + dx, y, holdMs] }, holdMs + 300);
  const until = Date.now() + holdMs + 200;
  while (Date.now() < until) {
    if (document.querySelector('.ctab.tab-dragging')) dragging = true;
    if (menuShown()) menu = true;
    await sleep(40);
  }
  await going;
  await sleep(200);
  if (menuShown()) menu = true;
  if (!dragging) return { ok: false, why: '觸控筆移動 ' + dx + ' 像素後排序沒有開始（分頁沒標拖曳中），量不到門檻之間的情況' };
  if (menu) return { ok: false, why: '觸控筆拖過排序門檻後停住 ' + holdMs + ' 毫秒，長按選單仍跳出來' };
  if (order() !== before) return { ok: false, why: '只拖過門檻、沒拖到別的分頁，順序卻變了：' + before + ' → ' + order() };
  if (document.querySelector('.ctab.tab-dragging')) return { ok: false, why: '放開觸控筆後分頁仍標著拖曳中' };
  return { ok: true, why: '移動 ' + dx + ' 像素、停 ' + holdMs + ' 毫秒，排序開始、選單沒跳' };
  ${CATCH_END_JS}`

const scenario = (skin, suffix) => ({ name: 'list-pen-sort-hold' + suffix, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, ...(skin ? { skin } : {}) }, ready: '#app.win .actionbar', probe: { penSort: true } })

export default {
  key: 'penSort',
  kind: '觸控筆拖過排序門檻停住不跳長按選單',
  source: () => penSortProbeSource(),
  scenarios: [scenario('', ''), scenario('modern', '-modern')],
}
