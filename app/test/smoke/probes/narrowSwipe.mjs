import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS, realJs } from '../smoke-probe-js.mjs'

export const narrowSwipeProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  ${realJs(500)}
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .m-chathead .m-back');
  const onList = () => listShown(list()) && !shown(backBtn());
  const onChat = () => !listShown(list()) && shown(backBtn());
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const keyOf = b => ({ list: 'partners', chats: 'chats', me: 'settings', notice: 'notice', page: 'notice' })[b?.getAttribute('data-tab')] || '';
  const topKey = () => keyOf(document.querySelector('.list-pane .m-tabs button.on'));
  const order = [...document.querySelectorAll('.list-pane .m-tabs button[data-tab]')].map(keyOf);
  const shell = document.querySelector('.shell');
  const W = innerWidth;
  const BLOCK = 'input, textarea, select, [contenteditable="true"], .toolbar, .photo-viewer, .picker, .tabbar, [role="menu"], [role="dialog"], .term-view-screen';
  // 在 el 範圍內、離左邊 x 的地方找一個不在「不接手」元素裡的 y
  const free = (el, x) => {
    const r = el.getBoundingClientRect();
    for (let f = 0.3; f <= 0.9; f += 0.05) { const y = Math.round(r.top + r.height * f); const t = document.elementFromPoint(x, y); if (t && !t.closest(BLOCK)) return y }
    return -1;
  };
  const tx = el => new DOMMatrix(getComputedStyle(el).transform).m41;
  if (order.length !== 4 || order.some(k => !k)) return { ok: false, why: '上方分頁列不是四個大分頁：' + JSON.stringify(order) };
  if (!await until(onChat)) return { ok: false, why: '窄視窗一開始應停在對話（有記住的分頁）' };
  backBtn().click();
  if (!await until(onList)) return { ok: false, why: '按標題列返回鈕沒有回到名單' };
  const i0 = order.indexOf(topKey());
  if (i0 !== 0) return { ok: false, why: '名單一開始應停在第一個大分頁（' + order[0] + '），實際是 ' + topKey() };
  const body = list().querySelector('.body'), bar = list().querySelector('.m-tabs');
  const y = free(body, 300);
  if (y < 0) return { ok: false, why: '名單裡找不到可以按的空位' };

  // 一、假觸控拖一小段：只有目前這頁跟著手指走，分頁列不動；退回原位放開不換分頁
  const mk = (type, el, x, yy) => {
    const t = new Touch({ identifier: 7, target: el, clientX: x, clientY: yy });
    const end = type === 'touchend' || type === 'touchcancel';
    return new TouchEvent(type, { bubbles: true, cancelable: true, touches: end ? [] : [t], targetTouches: end ? [] : [t], changedTouches: [t] });
  };
  const el = document.elementFromPoint(300, y);
  el.dispatchEvent(mk('touchstart', el, 300, y));
  let prevented = false;
  for (const x of [290, 280, 270, 260]) { const ev = mk('touchmove', el, x, y); el.dispatchEvent(ev); prevented = prevented || ev.defaultPrevented; await sleep(30) }
  await sleep(60);
  if (!shell.classList.contains('nsw-drag')) return { ok: false, why: '拖動中整個外殼沒有 nsw-drag（目前這頁不會跟著手指）' };
  if (!prevented) return { ok: false, why: '鎖定水平之後沒有攔掉瀏覽器預設的捲動' };
  const moved = tx(list().querySelector('.nsw-pager'));
  if (!(moved < -10 && moved > -30)) return { ok: false, why: '拖了 40px（鎖定前的 20px 不算），並排軌道的位移應約 -20，實際 ' + moved };
  const peek = document.querySelector('.chat-area').getBoundingClientRect();
  if (!(peek.left < W - 10 && peek.left > W - 90)) return { ok: false, why: '拖動時隔壁的對話頁沒有從右邊露出來，左緣 ' + peek.left + '／視窗寬 ' + W };
  const slots = [...document.querySelectorAll('.nsw-pg')].map(el => el.getAttribute('data-page'));
  if (slots.join() !== order.join()) return { ok: false, why: '並排四格順序不對：' + slots.join() };
  if (getComputedStyle(bar).transform !== 'none') return { ok: false, why: '上方的分頁列也跟著動了：' + getComputedStyle(bar).transform };
  el.dispatchEvent(mk('touchmove', el, 300, y)); await sleep(30);
  el.dispatchEvent(mk('touchend', el, 300, y));
  if (!await until(() => !shell.classList.contains('nsw-drag') && Math.abs(tx(list().querySelector('.nsw-pager'))) < 0.5, 20)) return { ok: false, why: '放開沒拖夠之後，軌道沒有彈回原位：' + tx(list().querySelector('.nsw-pager')) };
  if (topKey() !== order[0]) return { ok: false, why: '沒拖夠不該換分頁：' + order[0] + ' → ' + topKey() };

  // #4810 第一頁往右拖一小段放手：接回來的那一頁要留到彈回完才歸位
  const tail = () => tx(list().querySelector('.nsw-pg[data-page="' + order[order.length - 1] + '"]'));
  el.dispatchEvent(mk('touchstart', el, 200, y));
  for (const x of [220, 260, 300]) { el.dispatchEvent(mk('touchmove', el, x, y)); await sleep(30) }
  await sleep(500);
  el.dispatchEvent(mk('touchend', el, 300, y));
  await sleep(60);
  if (topKey() !== order[0]) return { ok: false, why: '往右沒拖夠不該換分頁：' + topKey() };
  if (!(tail() < -10)) return { ok: false, why: '放手彈回途中，接回來的那一頁就被撤走了：位移 ' + tail() };
  if (!await until(() => Math.abs(tail()) < 0.5, 20)) return { ok: false, why: '彈回完之後接回來的那一頁沒有歸位：' + tail() };

  // 二、真的觸控（偵錯協定）：往左滑換到「對話」＝直接進最後那一則、往右滑回「夥伴」
  await real({ gesture: [420, y, -250, 0] });
  if (!await until(() => onChat() && topKey() === 'chats', 60)) return { ok: false, why: '名單欄往左滑到「對話」應直接進最後那一則，實際 ' + (onList() ? '名單' : '對話') + ' ／ ' + topKey() };
  const y1 = free(document.querySelector('.chat-area'), 120);
  if (y1 < 0) return { ok: false, why: '對話欄左側找不到可以滑的空位' };
  await real({ gesture: [120, y1, 250, 0] });
  if (!await until(() => onList() && topKey() === order[0], 60)) return { ok: false, why: '在對話往右滑應回到名單的「' + order[0] + '」，實際 ' + (onList() ? '名單' : '對話') + ' ／ ' + topKey() };
  if (!await until(() => !(history.state && history.state.asnNarrow === 'narrow-chat'))) return { ok: false, why: '滑回名單之後記錄上還留著對話那一筆' };
  await real({ gesture: [120, y, 250, 0] });
  const last = order[order.length - 1];
  if (!await until(() => onList() && topKey() === last, 60)) return { ok: false, why: '第一個大分頁再往右滑應接到最後一個（' + last + '），實際 ' + topKey() };
  await sleep(400);
  const yl = free(body, 300);
  if (yl < 0) return { ok: false, why: '最後一個大分頁裡找不到可以按的空位' };
  await real({ gesture: [420, yl, -250, 0] });
  if (!await until(() => onList() && topKey() === order[0], 60)) return { ok: false, why: '最後一個大分頁再往左滑應接回第一個（' + order[0] + '），實際 ' + topKey() };
  await sleep(400);
  await real({ gesture: [300, y, 15, -120] }); await sleep(300);
  if (topKey() !== order[0]) return { ok: false, why: '垂直滑不該換大分頁：' + topKey() };
  // 左右邊緣 24px 內起手不接手（留給系統的返回手勢；用假觸控，真的從邊緣滑，瀏覽器自己會退回上一頁離開這個頁面）
  for (const x0 of [10, W - 10]) {
    const e2 = document.elementFromPoint(x0, y);
    e2.dispatchEvent(mk('touchstart', e2, x0, y));
    for (const k of [1, 2, 3, 4, 5, 6]) { e2.dispatchEvent(mk('touchmove', e2, x0 + (x0 < W / 2 ? 1 : -1) * 40 * k, y)); await sleep(16) }
    const dragging = shell.classList.contains('nsw-drag');
    e2.dispatchEvent(mk('touchend', e2, x0, y)); await sleep(80);
    if (dragging) return { ok: false, why: '從邊緣 24px 內起手不該接手（x=' + x0 + '）' };
    if (topKey() !== order[0]) return { ok: false, why: '從邊緣 24px 內起手不該換大分頁（x=' + x0 + '）：' + topKey() };
  }

  // 四、從名單點夥伴進對話，在對話欄往左滑：回到名單、換到下一個大分頁，記錄上推過的那一筆也退乾淨
  const buddy = [...document.querySelectorAll('.list-pane .buddy')].find(shown);
  if (!buddy) return { ok: false, why: '名單裡找不到夥伴可以點' };
  buddy.click();
  if (!await until(onChat)) return { ok: false, why: '點夥伴沒有切到對話' };
  const area = document.querySelector('.chat-area');
  const yc = free(area, 420);
  if (yc < 0) return { ok: false, why: '對話欄裡找不到可以滑的空位（都被輸入框、工具列或分頁列蓋住）' };
  if (topKey() !== 'chats') return { ok: false, why: '右邊顯示對話時分頁要亮「對話」，實際 ' + topKey() };
  const after = order[order.indexOf('chats') + 1];
  await real({ gesture: [420, yc, -250, 0] });
  if (!await until(() => onList() && topKey() === after, 60)) return { ok: false, why: '對話欄往左滑應回到名單並換到「對話」的下一個大分頁（' + after + '），實際 ' + (onList() ? '名單' : '對話') + ' ／ ' + topKey() };
  if (!await until(() => !(history.state && history.state.asnNarrow === 'narrow-chat'))) return { ok: false, why: '換回名單之後記錄上還留著對話那一筆' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowSwipe',
  kind: '電腦窄版左右滑動檢查',
  source: () => narrowSwipeProbeSource(),
  scenarios: [
    { name: 'list-narrow-swipe', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .m-chathead .m-back', probe: { narrowSwipe: true }, shot: 'list-narrow-swipe.png' },
  ],
}
