import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { OK_CATCH_END_JS, SLEEP_JS, pollJs } from '../smoke-probe-js.mjs'

const source = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${pollJs('waitFor', 80)}
  const page = () => document.querySelector('.nsw-pg[data-page="notice"]');
  const at = s => page()?.querySelector(s);
  document.querySelector('.list-pane .m-tabs button[data-tab="notice"]').click();
  if (!await waitFor(() => { const r = at('.m-notice-filter')?.getBoundingClientRect(); return r && r.width > 0 && r.left > 0 && r.right <= innerWidth })) return { ok: false, why: '通知頁標題右邊沒有篩選鈕' };
  await sleep(400);
  const btn = at('.m-notice-filter'), head = at('.m-head').getBoundingClientRect(), r = btn.getBoundingClientRect();
  if (r.width < 44 || r.height < 44) return { ok: false, why: '篩選鈕太小：' + r.width + 'x' + r.height };
  if (head.right - r.right > 24) return { ok: false, why: '篩選鈕不在標題最右邊，離右緣 ' + (head.right - r.right) };
  if (at('.nt-chips')) return { ok: false, why: '篩選那排一開始就出現' };
  const plain = getComputedStyle(btn).backgroundColor;
  btn.click();
  if (!await waitFor(() => at('.nt-chips')?.getBoundingClientRect().height > 0)) return { ok: false, why: '按了篩選鈕，篩選那排沒有出現' };
  const row = at('.nt-chips').getBoundingClientRect();
  if (row.top < head.bottom - 1 || row.right > innerWidth) return { ok: false, why: '篩選那排疊到標題或超出畫面' };
  [...page().querySelectorAll('.nt-chip')].find(b => b.textContent.trim() === '額度').click();
  if (!await waitFor(() => btn.classList.contains('on'))) return { ok: false, why: '選了額度，篩選鈕沒有變成選中' };
  if (getComputedStyle(btn).backgroundColor === plain) return { ok: false, why: '有在篩的時候，篩選鈕的顏色跟平常一樣' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'noticeFilter',
  kind: '手機通知頁篩選鈕檢查',
  source,
  scenarios: SKIN_PAIRS.map(([skin, label]) => ({
    name: `list-390-notice-filter-${label}`, page: 'pages/list/list.html', width: 390, height: 780,
    state: { signedIn: true, dnotice: 'merged', ...(skin ? { skin } : {}) },
    ready: '#app.win .m-tabs button[data-tab="notice"]', probe: { noticeFilter: true }, shot: `list-390-notice-filter-${label}.png`,
  })),
}
