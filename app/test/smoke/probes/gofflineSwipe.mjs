import { AT_JS, CATCH_END_JS, SLEEP_JS, pollJs, realJs } from '../smoke-probe-js.mjs'

export const gofflineSwipeProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${AT_JS}
  ${realJs(400)}
  ${pollJs('waitFor', 40)}
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const btn = await waitFor(() => [...document.querySelectorAll('.chat-area .m-chathead .m-offline-btn')].find(vis));
  if (!btn) return { ok: false, why: '窄版群組標頭沒有「N 人離線」' };
  await real({ hold: [...at(btn), 40] });
  const menu = await waitFor(() => [...document.querySelectorAll('.chat-area .m-offline-menu')].find(vis));
  if (!menu) return { ok: false, why: '手指點「N 人離線」沒有打開名單' };
  const rows = [...menu.children];
  if (rows.length < 20) return { ok: false, why: '名單只有 ' + rows.length + ' 列，量不出要捲' };
  const last = rows[rows.length - 1];
  const inView = () => { const r = last.getBoundingClientRect(), b = menu.getBoundingClientRect(); return r.top >= Math.max(b.top, 0) - 1 && r.bottom <= Math.min(b.bottom, innerHeight) + 1 };
  if (inView()) return { ok: false, why: '還沒滑最後一列就看得到，名單不夠長' };
  for (let i = 0; i < 8 && !inView(); i++) {
    const b = menu.getBoundingClientRect();
    const top = Math.max(b.top, 0), bottom = Math.min(b.bottom, innerHeight);
    const x = Math.round((b.left + b.right) / 2), y = Math.round(bottom - 16);
    await real({ gesture: [x, y, 0, -Math.round((bottom - top) * 0.7)] }, 500);
  }
  if (!inView()) { const r = last.getBoundingClientRect(), b = menu.getBoundingClientRect(); return { ok: false, why: '手指往上滑八次，最後一列仍看不到：列上緣 ' + Math.round(r.top) + '、下緣 ' + Math.round(r.bottom) + '、名單下緣 ' + Math.round(b.bottom) + '、視窗高 ' + innerHeight + '、名單捲動 ' + menu.scrollTop } }
  let seen = menu.scrollTop, still = 0;
  await waitFor(() => { still = menu.scrollTop === seen ? still + 1 : 0; seen = menu.scrollTop; return still >= 3 });
  const [x, y] = at(last);
  const hit = document.elementFromPoint(x, y);
  if (!hit || !last.contains(hit)) return { ok: false, why: '最後一列的中心點被別的東西蓋住：' + (hit ? hit.tagName + '.' + hit.className : '無') };
  const note = '捲到最後一列並點到：名單高 ' + Math.round(menu.getBoundingClientRect().height) + '／內容高 ' + menu.scrollHeight + '／捲動 ' + Math.round(menu.scrollTop) + '／視窗高 ' + innerHeight;
  let tapped = 0;
  last.addEventListener('click', () => { tapped++ }, { capture: true });
  await real({ hold: [x, y, 40] });
  if (!(await waitFor(() => tapped, 20))) return { ok: false, why: '手指點最後一列沒有點到它：點的位置 ' + x + ',' + y + '，點之前捲到 ' + Math.round(seen) + '、點之後 ' + Math.round(menu.scrollTop) };
  return { ok: true, why: note };
  ${CATCH_END_JS}`

const scenario = (skin, height, suffix) => ({ name: 'list-group-offline-swipe-' + suffix, page: 'pages/list/list.html', width: 420, height, state: { signedIn: true, groupTab: true, offline: true, manyOffline: true, skin }, ready: '#app.win .chat-area .m-chathead', probe: { gofflineSwipe: true } })

export default {
  key: 'gofflineSwipe',
  kind: '手指滑離線名單到最後一位並點到',
  source: () => gofflineSwipeProbeSource(),
  scenarios: [scenario('modern', 640, 'modern'), scenario('line', 640, 'line'), scenario('modern', 420, 'short-modern')],
}
