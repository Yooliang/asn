// 冒煙探測「設備「更多」收起檢查」（probe.devMore）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { AT_JS, CATCH_PROBE_JS, SLEEP_JS, realRetJs } from '../smoke-probe-js.mjs'

export const devMoreProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${realRetJs(350)}
  ${AT_JS}
  let btn = null;
  for (let i = 0; i < 60 && !btn; i++) { btn = document.querySelector('.rail .more-wrap > .rtab'); if (!btn) await sleep(100) }
  if (!btn) return { ok: false, why: '設備多於 6 台，左邊應該有「⋯」' };
  const open = () => !!document.querySelector('.more-pop');
  await real({ click: at(btn) });
  if (!open()) return { ok: false, why: '按「⋯」沒有打開小清單' };
  if (document.querySelectorAll('.more-pop li').length < 1) return { ok: false, why: '小清單是空的' };
  const items = [...document.querySelectorAll('.more-pop li button')];
  for (const b of items) {
    b.scrollIntoView({ block: 'nearest' });
    const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (r.top < 0 || r.bottom > innerHeight || !b.contains(hit)) return { ok: false, why: '小清單裡的「' + b.textContent.trim() + '」被蓋住或超出視窗，按不到（#7170）' };
  }
  // 1. 點旁邊（名單區）
  const pane = document.querySelector('.content');
  const pr = pane.getBoundingClientRect();
  await real({ click: [Math.round(pr.right - 40), Math.round(pr.bottom - 40)] });
  if (open()) return { ok: false, why: '點旁邊，小清單沒有收起來' };
  // 2. 再打開，按 Esc
  await real({ click: at(btn) });
  if (!open()) return { ok: false, why: '第二次按「⋯」沒有打開' };
  await real({ key: 'Escape' });
  if (open()) return { ok: false, why: '按 Esc，小清單沒有收起來' };
  // 拉視窗大小會收起
  await real({ click: at(btn) });
  if (!open()) return { ok: false, why: '拉視窗前沒有打開' };
  window.dispatchEvent(new Event('resize'));
  await sleep(100);
  if (open()) return { ok: false, why: '拉視窗大小，小清單應該收起' };
  // 3. 再打開，點上面的分頁切到「設定」，再切回「夥伴」
  await real({ click: at(btn) });
  if (!open()) return { ok: false, why: '第三次按「⋯」沒有打開' };
  const tabs = [...document.querySelectorAll('.top-tabs .ttab')];
  await real({ click: at(tabs.find(t => t.textContent.trim() === '設定')) });
  await real({ click: at(tabs.find(t => t.textContent.trim() === '夥伴')) });
  if (open()) return { ok: false, why: '切到別的分頁再回來，小清單不該還開著' };
  btn = document.querySelector('.rail .more-wrap > .rtab');   // 切分頁時左邊那排重新畫過，要重新找
  if (!btn) return { ok: false, why: '切回夥伴後找不到「⋯」' };
  // 4. 再打開，按「⋯」本身要收起（原本的開關照舊）；點清單裡的一台會切過去並收起
  await real({ click: at(btn) });
  await real({ click: at(btn) });
  if (open()) return { ok: false, why: '再按一次「⋯」應該收起' };
  await real({ click: at(btn) });
  const item = document.querySelector('.more-pop li button');
  await real({ click: at(item) });
  if (open()) return { ok: false, why: '點清單裡的一台，小清單要收起' };
  if (!btn.classList.contains('on')) return { ok: false, why: '點清單裡的一台，應該切到那台（「⋯」標成目前所在）' };
  return { ok: true, why: '' };
  ${CATCH_PROBE_JS}
})()`

export default {
  key: 'devMore',
  kind: '設備「更多」收起檢查',
  source: () => devMoreProbeSource(),
}
