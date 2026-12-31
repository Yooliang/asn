// 冒煙探測「電腦版通知頁籤檢查」（probe.dnotice）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { LIST_SHOWN_JS, NO_SCROLL_GUARD_JS, NO_SCROLL_JS, SHOWN_JS, SLEEP_JS, TOP_TABS_ORDER_GUARD_JS } from '../smoke-probe-js.mjs'

export const dnoticeProbeSource = ({ dnotice }) => `(async () => {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const mode = ${JSON.stringify(dnotice)}, W = window.innerWidth;
  ${NO_SCROLL_JS}
  if (mode === 'crowded') {
    const until = async f => { for (let i = 0; i < 60; i++) { if (f()) return true; await sleep(100) } return !!f() };
    const bellHere = () => document.querySelector('.top-tabs .ttab-notice');
    if (!await until(() => !!bellHere())) return { ok: false, why: '上方沒有「通知」分頁' };
    bellHere().click();
    const list = () => document.querySelector('.asn-notice-feed');
    const cards = () => list() ? list().querySelectorAll('.ln-row').length : 0;
    const rows = () => list() ? [...list().querySelectorAll('.nt-row')] : [];
    if (!await until(() => cards() >= 8 && rows().length === 4)) return { ok: false, why: '這個情境要有 8 張本機提醒和 4 則通知，實際 ' + cards() + ' 張、' + rows().length + ' 則' };
    const chips = list().querySelector('.nt-chips'), feed = list().querySelector('ul:not(.ln-list)');
    if (feed.getBoundingClientRect().height + 1 < feed.scrollHeight) return { ok: false, why: '本機提醒一多，通知清單被壓扁：高 ' + Math.round(feed.getBoundingClientRect().height) + '，內容 ' + feed.scrollHeight };
    const atTop = () => Math.abs(chips.getBoundingClientRect().top - list().getBoundingClientRect().top) <= 1;
    if (!atTop()) return { ok: false, why: '分類列不在通知分頁最上面' };
    const box = list().querySelector('.nt-scroll');
    if (!box) return { ok: false, why: '本機提醒和通知沒有放在同一條捲動裡' };
    box.scrollTop = box.scrollHeight; await sleep(150);
    const last = rows().at(-1).getBoundingClientRect(), view = box.getBoundingClientRect();
    if (last.top < view.top - 1 || last.bottom > view.bottom + 1) return { ok: false, why: '捲到底仍看不到最後一則通知' };
    if (!atTop()) return { ok: false, why: '分類列跟著內容捲走了' };
    const chip = t => [...list().querySelectorAll('.nt-chip')].find(e => e.textContent.trim() === t);
    chip('登入').click(); await sleep(200);
    if (cards() !== 0 || rows().length !== 1) return { ok: false, why: '選「登入」應只剩那一類，實際本機提醒 ' + cards() + ' 張、通知 ' + rows().length + ' 則' };
    chip('全部').click(); await sleep(200);
    if (cards() < 8) return { ok: false, why: '選回「全部」本機提醒沒有回來' };
    return noScroll() ? { ok: true, why: '' } : { ok: false, why: '出現橫向捲動' };
  }
  const badge =() => { if (mode === 'narrow') return document.querySelector('.m-tabs button[data-tab="notice"] .red') ? '4' : ''; const c = document.querySelector('.top-tabs .ttab-notice .rtab-count'); return c ? c.textContent.trim() : '' };
  let bell = null;
  for (let i = 0; i < 60 && badge() !== '4'; i++) await sleep(100);
  bell = document.querySelector(mode === 'narrow' ? '.m-tabs button[data-tab="notice"]' : '.top-tabs .ttab-notice');
  if (!bell) return { ok: false, why: '上方沒有「通知」分頁' };
  if (badge() !== '4') return { ok: false, why: '通知頁籤的未讀數應是 4，實際：' + (badge() || '沒有') };
  const tops = [...document.querySelectorAll(mode === 'narrow' ? '.m-tabs button[data-tab]' : '.top-tabs .ttab')].filter(shown).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  const order = tops.map(e => e.querySelector('span').textContent.trim()).join('|');
  ${TOP_TABS_ORDER_GUARD_JS}
  if (tops[3] !== bell) return { ok: false, why: '通知應是上方最後一個分頁（和手機一樣，#1429）' };
  if (document.querySelector('.rail .rtab-notice, .rail .rtab-groups')) return { ok: false, why: '左邊直排頁籤還有通知或群組' };
  if ([...document.querySelectorAll('.content .buddy')].some(b => b.textContent.trim().startsWith('通知'))) return { ok: false, why: '名單裡還有「通知」' };
  bell.click(); await sleep(300);
  if (mode === 'narrow') {
    const list = document.querySelector('.shell > .list-pane');
    const page = () => [...list.querySelectorAll('.content .m-chat')].find(el => !el.closest('.nsw-pg')?.inert) ?? null;
    const bubbles = () => [...page().querySelectorAll('.msg .m-body')];
    for (let i = 0; i < 40 && !(page() && bubbles().length >= 4 && badge() === ''); i++) await sleep(100);
    if (!listShown(list) || !shown(page())) return { ok: false, why: '窄視窗的通知分頁應該是整頁的手機通知頁' };
    if (page().querySelector('.m-head .m-title')?.textContent.trim() !== '通知') return { ok: false, why: '通知頁標題列應寫「通知」' };
    if (document.querySelector('.asn-notice-feed.list, .nt-row, .asn-notice-detail')) return { ok: false, why: '窄視窗不該再有電腦版的通知清單或右邊內容' };
    if (page().querySelector('.nt-chips')) return { ok: false, why: '窄視窗通知頁的分類小籤預設應該收起來' };
    page().querySelector('.m-head .m-notice-filter').click();
    for (let i = 0; i < 40 && !page().querySelector('.nt-chips'); i++) await sleep(50);
    const nChips = [...page().querySelectorAll('.nt-chips .nt-chip')].map(e => e.textContent.trim()).join('／');
    if (nChips !== '全部／卡住／登入／額度／安全／交接／其他') return { ok: false, why: '窄視窗通知頁的分類小籤不對：' + nChips };
    if (page().querySelector('.nt-all')) return { ok: false, why: '窄視窗通知頁已自動標已讀，不該再有「全部標為已讀」' };
    if (bubbles().length !== 4) return { ok: false, why: '通知頁應有 4 則氣泡，實際 ' + bubbles().length };
    if (page().querySelector('.msg .m-body b') || !page().textContent.includes('<b>不認得</b>')) return { ok: false, why: '通知內容沒有用純文字顯示' };
    if (page().querySelector('textarea, .compose-row')) return { ok: false, why: '通知頁不該有輸入列' };
    if (document.getElementById('narrow-phone-css').media !== 'all') return { ok: false, why: '通知頁沒有啟用手機樣式' };
    if (badge() !== '') return { ok: false, why: '看過通知頁後未讀數應清掉，實際：' + badge() };
    if (!noScroll()) return { ok: false, why: '通知頁出現橫向捲動' };
    const goBtn = page().querySelector('.m-notice-go button');
    if (!goBtn) return { ok: false, why: '通知頁底部應有去處按鈕' };
    goBtn.click();
    const host = () => list.querySelector('.nf-host');
    for (let i = 0; i < 40 && !(host() && host().dataset.kind === 'acct' && shown(host())); i++) await sleep(100);
    if (!host() || host().dataset.kind !== 'acct' || !listShown(list)) return { ok: false, why: '按通知的去處鈕應在名單欄打開「設備」內頁' };
    if (document.querySelector('.chat-stack .set-pane, .chat-area .pane-back')) return { ok: false, why: '窄視窗的去處鈕不該打開右邊窗格' };
    if (!noScroll()) return { ok: false, why: '設備內頁出現橫向捲動' };
    host().querySelector('.m-head button[aria-label="返回"]').click();
    for (let i = 0; i < 40 && !(page() && !host()); i++) await sleep(100);
    if (host() || !page() || !shown(page())) return { ok: false, why: '按返回後應回到通知頁' };
    document.querySelector('.m-tabs button[data-tab="list"]').click();
    for (let i = 0; i < 40 && (page() || !listShown(list)); i++) await sleep(100);
    if (page() || !listShown(list)) return { ok: false, why: '換到「夥伴」後通知頁應收起' };
    return noScroll() ? { ok: true, why: '' } : { ok: false, why: '換分頁後出現橫向捲動' };
  }
  const rows = [...document.querySelectorAll('.asn-notice-feed .nt-row')];
  if (rows.length !== 4) return { ok: false, why: '通知清單應有 4 則，實際 ' + rows.length };
  const chips = [...document.querySelectorAll('.asn-notice-feed .nt-chip')].map(e => e.textContent.trim()).join('／');
  if (chips !== '全部／卡住／登入／額度／安全／交接／其他') return { ok: false, why: '分類小籤不對：' + chips };
  const first = rows[0];
  if (!first.textContent.includes('辦公室有新的登入')) return { ok: false, why: '最新的一則不在最上面：' + first.textContent.trim().slice(0, 30) };
  if (first.querySelector('b')) return { ok: false, why: '通知內文被當成 HTML（出現 <b> 元素）' };
  if (!first.textContent.includes('<b>不認得</b>')) return { ok: false, why: '摘要沒有原樣顯示角括號' };
  if (!first.querySelector('.nt-dot')) return { ok: false, why: '未讀的通知沒有紅點' };
  if (document.querySelector('.asn-notice-feed .nt-head, .asn-notice-feed .nt-title')) return { ok: false, why: '通知清單上方不該有「通知」標題（#3044）' };
  const all = document.querySelector('.asn-notice-feed .nt-chips > .nt-all:last-child');
  if (!shown(all)) return { ok: false, why: '分類列最後面找不到「全部標為已讀」' };
  const lastChip = all.previousElementSibling.getBoundingClientRect(), at = all.getBoundingClientRect();
  if (at.top + at.height / 2 < lastChip.top || (at.top < lastChip.bottom && at.left < lastChip.right)) return { ok: false, why: '「全部標為已讀」沒有排在最後一顆分類鈕之後' };
  const chip = t => [...document.querySelectorAll('.asn-notice-feed .nt-chip')].find(e => e.textContent.trim() === t);
  chip('登入').click(); await sleep(200);
  const loginRows = document.querySelectorAll('.asn-notice-feed .nt-row').length;
  if (loginRows !== 1) return { ok: false, why: '「登入」分類應只剩 1 則，實際 ' + loginRows };
  chip('全部').click(); await sleep(200);
  ${NO_SCROLL_GUARD_JS}
  document.querySelector('.asn-notice-feed .nt-row').click(); await sleep(500);
  if (mode === 'split') {
    const calls = (globalThis.__smokeCalls || []).filter(c => c[0] === 'open_chat');
    if (!calls.some(c => c[1] && c[1].id === 'notice:me')) return { ok: false, why: '分離模式點通知應打開「通知」對話視窗' };
    if (document.querySelector('.asn-notice-detail')) return { ok: false, why: '分離模式不該有右邊的通知內容' };
    return noScroll() ? { ok: true, why: '' } : { ok: false, why: '點開後出現橫向捲動' };
  }
  const pane = document.querySelector('.asn-notice-detail');
  if (!shown(pane)) return { ok: false, why: '右邊沒有顯示通知內容' };
  const body = pane.querySelector('.nt-body');
  if (!body || body.querySelector('b') || !body.textContent.includes('<b>不認得</b>')) return { ok: false, why: '通知內容沒有用純文字顯示' };
  if (pane.querySelector('textarea, .compose-row')) return { ok: false, why: '通知內容不該有輸入列' };
  if (document.querySelector('.chat-stack .compose-row')) return { ok: false, why: '通知被開成一般對話分頁' };
  if (badge() !== '3') return { ok: false, why: '點開一則後未讀數應剩 3，實際：' + (badge() || '沒有') };
  return noScroll() ? { ok: true, why: '' } : { ok: false, why: '點開後出現橫向捲動：' + document.documentElement.scrollWidth };
})()`

export default {
  key: 'dnotice',
  kind: '電腦版通知頁籤檢查',
  source: probe => dnoticeProbeSource(probe),
}
