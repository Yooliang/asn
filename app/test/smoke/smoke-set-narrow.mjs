// 電腦窄版設定頁的檢查（階段 3b，#3182，總單 #3179）：電腦視窗縮到 360 寬，設定各類「進得去、退得出、不被切字」。
// 接在 zSetPage 探測「這一類畫出來了」之後（probe.narrow 為真時才接）。回傳 { ok: false, why } 就是失敗，都過就接著往下走。
// 做四件事（一類一遍）：
//   1. 進：一次只顯示右邊（名單本身沒露出），設定面板不超出視窗、沒有橫向捲動、沒有被裁掉或被省略號截掉的字。
//   2. 退：按左上「返回名單」，只剩名單，名單也不超出視窗。
//   3. 再進：上方「設定」分頁 → 設定清單裡找到這一類那一列（清單同樣不超出視窗）。
//   4. 點進去：在名單欄開內頁（亮的分頁字是這一類、有內容、不超出視窗），按返回回到設定清單。
// 「超出視窗」看每個元素的框；「被裁」看 overflow 隱藏、內容寬大於框寬；「被省略號截掉」看 text-overflow: ellipsis 的內容寬大於框寬。
// 設定清單每列下面那行摘要本來就是一行省略，清單不算省略號，只看超出視窗與被裁。
// 這一段接在 zSetPage 探測裡，沿用外層已有的 root、heading、key、sleep；不能放進 probes/（那裡每個檔都會被當成一支探測登記）。
import { LIST_SHOWN_JS, NO_SCROLL_JS, SHOWN_JS } from './smoke-probe-js.mjs'

export const SET_NARROW_W = 360

export const SET_NARROW_JS = `
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const W = window.innerWidth;
  ${NO_SCROLL_JS}
  const list = document.querySelector('.shell > .list-pane'), chat = document.querySelector('.shell > .chat-area');
  if (!list || !chat) return { ok: false, why: '找不到名單或對話窗格' };
  const describe = e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + '「' + (e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 14) + '」';
  const cut = (scope, strict) => {
    const curPage = ({ list: 'partners', chats: 'chats', me: 'settings', notice: 'notice', page: 'notice' })[document.querySelector('.list-pane .m-tabs button.on')?.getAttribute('data-tab')] || '';
    for (const e of scope.querySelectorAll('*')) {
      const pg = e.closest?.('.nsw-pg');
      if (curPage && pg && pg.getAttribute('data-page') !== curPage) continue;
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // 四頁並排（#3498 第 3 步）：非目前頁整頁在視窗外、軌道容器（.body／.nsw-pager）本來就 400% 寬，
      // 都不是使用者看得到的裁切；目前頁裡的元素照舊全查（部分露出視窗的也查）。
      if (r.right <= 0 || r.left >= W) continue;
      if (e.classList.contains('nsw-pager')) continue;
      if (r.right > W + 1 || r.left < -1) return '跑出視窗 ' + describe(e) + '（左 ' + Math.round(r.left) + '、右 ' + Math.round(r.right) + '）';
      if (e.classList.contains('body')) continue;
      if (e.scrollWidth <= e.clientWidth + 1) continue;
      if (cs.textOverflow === 'ellipsis') { if (strict) return '字被省略號截掉 ' + describe(e) + '（內容寬 ' + e.scrollWidth + '、框寬 ' + e.clientWidth + '）'; continue }
      if (cs.overflowX === 'hidden' || cs.overflowX === 'clip') return '字被裁掉 ' + describe(e) + '（內容寬 ' + e.scrollWidth + '、框寬 ' + e.clientWidth + '）';
    }
    return '';
  };
  const where = '寬 ' + W + ' 設定「' + key + '」';
  if (listShown(list)) return { ok: false, why: where + '開著時應只顯示右邊（名單不該露出）' };
  if (!noScroll()) return { ok: false, why: where + '出現橫向捲動：' + document.documentElement.scrollWidth };
  const c1 = cut(root, true);
  if (c1) return { ok: false, why: where + '：' + c1 };
  const back = chat.querySelector('button[aria-label="返回名單"]');
  if (!shown(back) || back.disabled) return { ok: false, why: where + '沒有可按的「返回名單」鈕' };
  back.click(); await sleep(400);
  if (!listShown(list) || shown(chat)) return { ok: false, why: where + '按返回名單後應只剩名單' };
  if (!noScroll()) return { ok: false, why: where + '返回名單後出現橫向捲動：' + document.documentElement.scrollWidth };
  const c2 = cut(list, false);
  if (c2) return { ok: false, why: where + '返回後的名單：' + c2 };
  const setTab = list.querySelector('.m-tabs button[data-tab="me"]');
  if (!setTab) return { ok: false, why: where + '名單上方找不到「設定」分頁' };
  setTab.click(); await sleep(400);
  const title = heading.replace(/^設定：/, '');
  const row = [...list.querySelectorAll('.nf-home .m-set-list .m-row-btn')].find(e => (e.querySelector('b')?.textContent ?? '').trim() === title);
  if (!row) return { ok: false, why: where + '：設定清單裡找不到「' + title + '」那一列' };
  if (!noScroll()) return { ok: false, why: where + '設定清單出現橫向捲動：' + document.documentElement.scrollWidth };
  const c3 = cut(list, false);
  if (c3) return { ok: false, why: where + '設定清單：' + c3 };
  row.click(); await sleep(700);
  const host = list.querySelector('.nf-host');
  if (!listShown(list) || shown(chat) || !host || !shown(host)) return { ok: false, why: where + '：從設定清單點進去後應在名單欄開內頁' };
  const lit = (list.querySelector('.m-tabs button.on span')?.textContent ?? '').trim();
  if (lit !== title) return { ok: false, why: where + '：內頁開著時亮的分頁字應是「' + title + '」，實際「' + lit + '」' };
  if (!host.querySelector('.panel-set') || !(host.querySelector('.nf-body')?.textContent ?? '').trim()) return { ok: false, why: where + '：內頁沒有內容' };
  if (key === 'look' && (host.querySelector('.asn-segmented[aria-label="分頁依"], .asn-segmented[aria-label="分組依"]') || /分頁依|分組依/.test(row.textContent))) return { ok: false, why: where + '：窄版名單固定依設備分組，「分頁依／分組依」選單與摘要都不該出現' };
  if (!noScroll()) return { ok: false, why: where + '內頁出現橫向捲動：' + document.documentElement.scrollWidth };
  const c4 = cut(host, false);
  if (c4) return { ok: false, why: where + '內頁：' + c4 };
  const seg = host.querySelector('.m-dv-seg');
  if (seg && seg.getBoundingClientRect().height < 30) return { ok: false, why: where + '內頁：「設備／帳號」切換列被壓扁，高 ' + Math.round(seg.getBoundingClientRect().height) };
  const firstCard = host.querySelector('.panel-set > .m-card:first-child:not(.m-card-av)');
  if (firstCard && getComputedStyle(firstCard).alignItems === 'center') return { ok: false, why: where + '內頁：第一張卡的內容置中了，應靠左撐滿' };
  if (key === 'devices') {
    const more = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情');
    if (!more) return { ok: false, why: where + '內頁：找不到「詳情」' };
    more.click(); await sleep(900);
    const c5 = cut(host, false);
    if (c5) return { ok: false, why: where + '設備詳情：' + c5 };
    if (!host.querySelector('.m-dv-node') || host.textContent.includes('這台是哪一台')) return { ok: false, why: where + '設備詳情：應該是跟手機同一頁' };
    host.querySelector('.m-head button[aria-label="返回"]').click(); await sleep(500);
  }
  host.querySelector('.m-head button[aria-label="返回"]').click(); await sleep(500);
  if (list.querySelector('.nf-host') || !shown(list.querySelector('.nf-home'))) return { ok: false, why: where + '：內頁按返回後應回到設定清單' };
`
