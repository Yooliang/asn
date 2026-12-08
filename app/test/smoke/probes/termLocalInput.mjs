// 冒煙探測「本機終端畫面打得到字」（probe.termLocalInput，asn#3005）。由 smoke-registry.mjs 自動收集
//  focus ：按了「終端」、畫面出來之後不用再點，鍵盤焦點就在終端上；方向鍵送得出去。
//  frozen：往上看舊內容（畫面凍住）時打字：要回到最新、看得到按下去之後的畫面，不能送了卻沒反應。
//  back  ：終端開著切到別的分頁再切回來，鍵盤焦點回到終端（輸入框是空的）。
//  draft ：輸入框打到一半切走再切回來，焦點留在輸入框，接著打的字不能直接送進終端。
//  busy  ：畫面還沒出來時人已經點進輸入框打字，終端出現不搶焦點。
import { LTERM_PARTNERS } from '../smoke-desk-term.mjs'
import { CTABS_JS, SLEEP_JS, TERM_ENTRY_JS, VIS_SEL_JS, pollJs } from '../smoke-probe-js.mjs'

const VIEW = 11

export const termLocalInputProbeSource = ({ kind }) => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 60)}
  ${VIS_SEL_JS}
  const bad = why => ({ ok: false, why });
  const screen = () => document.querySelector('.term-view-screen');
  const rows = () => (screen()?.querySelector('.xterm-rows') || {}).textContent || '';
  const typedCalls = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_input');
  const push = (seq, word) => { for (const fn of ((globalThis.__smokeListeners || {})['term-view-frame'] || []).slice()) fn({ event: 'term-view-frame', payload: { view_id: ${VIEW}, seq, text: word, meta: { cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 } } }) };
  const opened = () => (globalThis.__smokeCalls || []).some(c => c[0] === 'term_view_open');
  ${TERM_ENTRY_JS}
  if (!entry) return bad('按鈕列沒有「終端」');
  entry.focus();
  entry.click();
  if (!(await wait(() => opened() && screen()))) return bad('終端開不起來');
  await sleep(200);
  const kind = ${JSON.stringify(kind)};
  // 這個分頁下方的輸入框（xterm 自己那個藏起來的 textarea 不算）
  const compose = () => [...document.querySelectorAll('.chatpane textarea')].find(t => !t.closest('.term-view') && t.getClientRects().length > 0);
  if (kind === 'busy') compose().focus();
  push(1, 'FIRST-SCREEN');
  if (!(await wait(() => rows().includes('FIRST-SCREEN')))) return bad('畫面沒有畫出來');
  await sleep(200);
  // 按鍵送給焦點所在的元素：和真的敲鍵盤一樣，焦點不在終端上就到不了終端
  const press = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, which: 38, bubbles: true, cancelable: true }));
  const where = () => { const a = document.activeElement; return a ? a.tagName + '.' + String(a.className).slice(0, 40) : '（沒有）' };
  if (kind === 'busy') {
    if (document.activeElement !== compose()) return bad('人在輸入框打字，終端出現把焦點搶走了：' + where());
  } else if (kind === 'back' || kind === 'draft') {
    ${CTABS_JS}
    if (tabs().length < 2) return bad('分頁不到兩個：' + tabs().length);
    const first = screen();
    if (kind === 'draft') { const ta = compose(); ta.value = '打到一半'; ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(100); }
    tabs()[1].focus();
    tabs()[1].click();
    if (!(await wait(() => !first.getClientRects().length))) return bad('切到第二個分頁後，第一個終端還在畫面上');
    await sleep(200);
    tabs()[0].focus();
    tabs()[0].click();
    if (!(await wait(() => first.getClientRects().length > 0))) return bad('切不回第一個分頁');
    await sleep(300);
    if (kind === 'back' && !first.contains(document.activeElement)) return bad('切回來後鍵盤焦點不在終端上：' + where());
    if (kind === 'draft' && document.activeElement !== compose()) return bad('輸入框打到一半，切回來焦點卻跑掉了：' + where());
  } else if (kind === 'focus') {
    if (!screen().contains(document.activeElement)) return bad('畫面出來了，鍵盤焦點不在終端上：' + where());
    press();
    if (!(await wait(() => typedCalls().length === 1))) return bad('按了方向鍵沒有送出');
  } else {
    screen().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    if (!(await wait(() => rows().includes('OLDER-LINE')))) return bad('往上捲沒有載到舊內容：' + rows().slice(0, 60));
    push(2, 'AFTER-KEY');
    await sleep(300);
    if (rows().includes('AFTER-KEY')) return bad('看舊內容時畫面應該停住');
    screen().querySelector('textarea').focus();
    press();
    if (!(await wait(() => typedCalls().length === 1))) return bad('按了方向鍵沒有送出');
    if (!(await wait(() => rows().includes('AFTER-KEY')))) return bad('按鍵送出了，畫面還停在舊內容：' + rows().slice(0, 60));
  }
  return { ok: true, why: '' };
})()`

const scenario = kind => ({ name: `list-term-input-${kind}`, page: 'pages/list/list.html', state: { signedIn: true, dtermLocal: true }, ready: '#app.win .chatpane .actionbar', probe: { termLocalInput: { kind } }, shot: `list-term-input-${kind}.png` })

export default {
  key: 'termLocalInput',
  kind: '本機終端畫面打字檢查',
  source: probe => termLocalInputProbeSource(probe.termLocalInput),
  table: s => (s.probe?.termLocalInput ? {
    __tvLive: undefined,   // 畫面全由探測送
    term_view_open: { by: 'partnerId', values: { [LTERM_PARTNERS.demo]: VIEW }, fallback: VIEW },
    term_view_history: { text: Array.from({ length: 30 }, (_, i) => 'OLDER-LINE ' + i).join('\r\n'), meta: { cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 } },
    term_view_input: null,
  } : undefined),
  scenarios: ['focus', 'frozen', 'back', 'draft', 'busy'].map(scenario),
}
