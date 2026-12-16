// 冒煙探測「整合模式窄視窗檢查」（probe.mpane）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { CHAT_PANE_MIN_W, SIDE_OPEN_W } from '../../../ui/lib/roster/merge.mjs'
import { LIST_SHOWN_JS, NO_SCROLL_GUARD_JS, NO_SCROLL_JS, OK_END_JS, Q_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const NO_LIST_CHAT_GUARD_JS = `if (!list || !chat) return { ok: false, why: '找不到名單或對話窗格' };`

// 「兩個窗格並排」＝名單本身與對話都看得到。窄版的對話頁（階段 3a）名單窗格還留著上方四個大分頁，所以名單要看 listShown，不能只看窗格自己
const BOTH_JS = `${LIST_SHOWN_JS}
  const both = listShown(list) && shown(chat);
  // 窄版對話頁：上方的四個大分頁在對話上方、不超出視窗
  const tabsAbove = () => { const t = list.querySelector('.m-tabs'); return !!t && shown(t) && t.querySelectorAll('button[data-tab]').length === 4 && t.getBoundingClientRect().bottom <= chat.getBoundingClientRect().top + 1 && t.getBoundingClientRect().right <= window.innerWidth + 1 };`

export const MPANE_CHAT_MIN = CHAT_PANE_MIN_W   // 跟斷點用同一個常數（200）

const widthSingleJs = single => `const W = window.innerWidth, wantSingle = ${single ? 'true' : 'false'};`
export const mpaneProbeSource = ({ single }) => `(async () => {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${widthSingleJs(single)}
  const list = document.querySelector('.shell > .list-pane'), chat = document.querySelector('.shell > .chat-area');
  ${NO_LIST_CHAT_GUARD_JS}
  ${NO_SCROLL_JS}
  ${NO_SCROLL_GUARD_JS}
  ${BOTH_JS}
  if (wantSingle && both) return { ok: false, why: '寬 ' + W + ' 應該一次只顯示一個窗格，但名單 ' + Math.round(list.getBoundingClientRect().width) + 'px、右邊 ' + Math.round(chat.getBoundingClientRect().width) + 'px 同時顯示' };
  if (!wantSingle && !both) return { ok: false, why: '寬 ' + W + ' 應該左右並排，但只顯示一個窗格' };
  if (wantSingle) {
    if (!listShown(list) || shown(chat)) return { ok: false, why: '單窗格開著設定時應落在名單欄的窄版頁，右窗格不露出' };
    const host = () => list.querySelector('.nf-host');
    for (let i = 0; i < 40 && !host()?.querySelector('.asn-acct'); i++) await sleep(100);
    const first = host()?.querySelector('.asn-acct');
    if (!first || !shown(first) || first.getBoundingClientRect().width < 120) return { ok: false, why: '帳號卡看不到或太窄：' + (first ? Math.round(first.getBoundingClientRect().width) : '不存在') };
    if (list.getBoundingClientRect().right > W + 1 || !noScroll()) return { ok: false, why: '名單單獨顯示時超出視窗寬 ' + W };
    const up = host().querySelector('.m-head button[aria-label="返回"]');
    if (!up) return { ok: false, why: '窄版設定頁沒有返回鈕' };
    up.click(); await sleep(500);
    if (host() || !shown(list.querySelector('.nf-home'))) return { ok: false, why: '窄版設定頁按返回應回到設定清單' };
    const noticeTab = list.querySelector('.m-tabs button[data-tab="notice"]');
    if (!noticeTab) return { ok: false, why: '名單上方找不到「通知」分頁' };
    noticeTab.click(); await sleep(400);
    if (!noticeTab.classList.contains('on')) return { ok: false, why: '點了「通知」分頁，分頁要亮在通知' };
    // 從名單再開一次設定的帳號：在名單欄開內頁、看得到帳號卡
    const gear = list.querySelector('.m-tabs button[data-tab="me"]');
    if (!gear) return { ok: false, why: '名單找不到設定分頁' };
    gear.click(); await sleep(300);
    const acct = [...list.querySelectorAll('.nf-home .m-set-list .m-row-btn')].find(e => e.textContent.includes('帳號'));
    if (!acct) return { ok: false, why: '設定清單找不到帳號' };
    acct.click(); await sleep(700);
    if (!listShown(list) || shown(chat) || !shown(list.querySelector('.nf-host .asn-acct'))) return { ok: false, why: '從名單開帳號後應在名單欄顯示帳號卡' };
    return { ok: true, why: '' };
  }
  if (!shown(chat)) return { ok: false, why: '開著設定時右窗格沒顯示' };
  const cw = chat.getBoundingClientRect().width;
  if (cw < ${MPANE_CHAT_MIN}) return { ok: false, why: '右窗格只有 ' + Math.round(cw) + 'px（至少 ${MPANE_CHAT_MIN}）' };
  const h = document.querySelector('.panel-pane .panel-h');
  if (!h) return { ok: false, why: '找不到設定標題' };
  const lh = parseFloat(getComputedStyle(h).lineHeight) || parseFloat(getComputedStyle(h).fontSize) * 1.3;
  if (h.getBoundingClientRect().height > lh * 2 + 2) return { ok: false, why: '設定標題高 ' + Math.round(h.getBoundingClientRect().height) + 'px，被擠成直排' };
  const card = document.querySelector('.panel-pane .asn-acct');   // #2698：共用的帳號卡元件
  if (!card || !shown(card) || card.getBoundingClientRect().width < 120) return { ok: false, why: '帳號卡看不到或太窄：' + (card ? Math.round(card.getBoundingClientRect().width) : '不存在') };
  ${OK_END_JS}`

export const MPANE_CONV_MIN = 160

export const mpaneChatProbeSource = ({ single, folded }) => `(async () => {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${widthSingleJs(single)}
  const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), w: Math.round(r.width), r: Math.round(r.right) } };
  ${Q_JS}
  let box = null;
  for (let i = 0; i < 40 && !(box = q('.chat-area .compose-main textarea')); i++) await sleep(100);
  await sleep(300);
  const list = q('.shell > .list-pane'), chat = q('.shell > .chat-area');
  const m = { W, list: R(list), chat: R(chat), side: R(q('.chat-area .dp-side')), main: R(q('.chat-area .chatpane-main')), conv: R(q('.chat-area .conv-main')), compose: R(q('.chat-area .compose-main')), ta: R(box), send: R(q('.chat-area .composer .composer-send, .chat-area .composer .aero-btn')), doc: document.documentElement.scrollWidth };
  if (${JSON.stringify(process.env.ASN_MEASURE || '')}) return { ok: false, why: 'MEASURE ' + JSON.stringify(m) };
  ${NO_LIST_CHAT_GUARD_JS}
  if (!box) return { ok: false, why: '右邊沒有輸入框：' + JSON.stringify(m) };
  ${BOTH_JS}
  if (wantSingle && both) return { ok: false, why: '寬 ' + W + ' 應該一次只顯示一個窗格：' + JSON.stringify(m) };
  if (!wantSingle && !both) return { ok: false, why: '寬 ' + W + ' 應該左右並排：' + JSON.stringify(m) };
  if (wantSingle && !tabsAbove()) return { ok: false, why: '寬 ' + W + ' 單窗格顯示對話時，上方要有四個大分頁（在對話上方、不超出視窗）：' + JSON.stringify(m) };
  if (document.documentElement.scrollWidth > W + 1 || document.body.scrollWidth > W + 1) return { ok: false, why: '寬 ' + W + ' 出現橫向捲動：' + JSON.stringify(m) };
  const send = q('.chat-area .composer .composer-send, .chat-area .composer .aero-btn');
  const cr = chat.getBoundingClientRect();
  for (const [name, e] of [['輸入框', box], ['傳送鈕', send]]) {
    if (!shown(e)) return { ok: false, why: name + '看不到：' + JSON.stringify(m) };
    const r = e.getBoundingClientRect();
    if (r.left < cr.left - 1 || r.right > cr.right + 1 || r.right > W + 1) return { ok: false, why: name + '被截掉（超出右窗格 ' + Math.round(cr.left) + '~' + Math.round(cr.right) + '）：' + JSON.stringify(m) };
  }
  if (box.getBoundingClientRect().width < 60) return { ok: false, why: '輸入框只剩 ' + Math.round(box.getBoundingClientRect().width) + 'px：' + JSON.stringify(m) };
  // 大頭貼欄被自動收起（右窗格放不下展開的欄）時展開鈕反灰並寫原因；放得下時照舊可按。單窗格對話是手機長相：有標題列返回鈕、沒有大頭貼欄
  const strip = q('.chat-area .dp-fold-strip'), foldBtn = strip || q('.chat-area .dp-fold-bar');
  if (wantSingle) {
    if (!shown(q('.chat-area .m-chathead .m-back'))) return { ok: false, why: '寬 ' + W + ' 單窗格顯示對話應掛手機標題列（返回鈕）：' + JSON.stringify(m) };
    if (shown(foldBtn)) return { ok: false, why: '寬 ' + W + ' 手機長相沒有大頭貼欄，不該有收合鈕' };
  } else if (!foldBtn) return { ok: false, why: '找不到大頭貼欄的收合鈕' };
  else if (${folded ? 'true' : 'false'}) {
    if (!strip) return { ok: false, why: '寬 ' + W + ' 大頭貼欄應該被自動收起' };
    if (!strip.disabled) return { ok: false, why: '自動收起時展開鈕應該反灰' };
    const cs = getComputedStyle(strip);
    if (!(parseFloat(cs.opacity) < 1) || cs.cursor === 'pointer') return { ok: false, why: '自動收起時展開鈕要看得出反灰：opacity ' + cs.opacity + '、cursor ' + cs.cursor };
    strip.click(); await sleep(300);   // 反灰的鈕按了不能改設定（放寬後的 widen 探測會確認欄恢復展開）
    if (!q('.chat-area .dp-fold-strip')) return { ok: false, why: '點反灰的展開鈕後欄不該展開' };
    if (strip.title !== '視窗太窄，放寬就會恢復' || strip.getAttribute('aria-label') !== '視窗太窄，放寬就會恢復') return { ok: false, why: '展開鈕提示不對：' + strip.title + ' / ' + strip.getAttribute('aria-label') };
  } else {
    if (strip) return { ok: false, why: '寬 ' + W + ' 大頭貼欄不該被收起' };
    const cs = getComputedStyle(foldBtn);
    if (cs.opacity !== '1' || cs.cursor !== 'pointer') return { ok: false, why: '可按的收合鈕 opacity 要 1、cursor 要 pointer：' + cs.opacity + ' / ' + cs.cursor };
    if (foldBtn.disabled || foldBtn.title.includes('視窗太窄')) return { ok: false, why: '放得下時收合鈕應該可按、沒有「視窗太窄」提示：' + foldBtn.title };
  }
  const conv = q('.chat-area .conv-main');
  if (!conv || conv.getBoundingClientRect().width < ${MPANE_CONV_MIN}) return { ok: false, why: '對話區只有 ' + (conv ? Math.round(conv.getBoundingClientRect().width) : 0) + 'px（至少 ${MPANE_CONV_MIN}）：' + JSON.stringify(m) };
  ${OK_END_JS}`

// 放寬視窗後（smoke-ui 把寬度改成 sc.widen 再跑這個）：自動收起沒有寫進設定，所以大頭貼欄要恢復展開、收合鈕可按
export const mpaneWidenProbeSource = () => `(async () => {
  ${SLEEP_JS}
  await sleep(500);
  const side = document.querySelector('.chat-area .dp-side'), bar = document.querySelector('.chat-area .dp-fold-bar');
  if (!side) return { ok: false, why: '找不到大頭貼欄' };
  if (document.querySelector('.chat-area .dp-fold-strip')) return { ok: false, why: '放寬到 ' + window.innerWidth + ' 後大頭貼欄還是收起（自動收起不該寫進設定）' };
  if (Math.round(side.getBoundingClientRect().width) !== ${SIDE_OPEN_W}) return { ok: false, why: '大頭貼欄寬 ' + side.getBoundingClientRect().width + '，應該恢復展開的 ${SIDE_OPEN_W}' };
  if (!bar || bar.disabled) return { ok: false, why: '放寬後收合鈕應該可按' };
  ${OK_END_JS}`

export default {
  key: 'mpane',
  kind: '整合模式窄視窗檢查',
  source: probe => probe.chat ? mpaneChatProbeSource(probe) : mpaneProbeSource(probe),
}
