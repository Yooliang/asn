// 冒煙探測「本機終端畫面打得到字」（probe.termLocalInput，asn#3005）。由 smoke-registry.mjs 自動收集
//  focus ：按了「終端」、畫面出來之後不用再點，鍵盤焦點就在終端上；方向鍵送得出去。
//  frozen：往上看舊內容（畫面凍住）時打字：要回到最新、看得到按下去之後的畫面，不能送了卻沒反應。
//  back  ：在終端打過字，切到別的分頁再切回來，鍵盤焦點回到終端。
//  watch ：只是看著、沒碰過終端，切回來照舊回輸入框（免得打一句話的字逐個送給夥伴）。
//  draft ：打過終端、後來改在輸入框打字，切回來焦點在輸入框。
//  busy  ：畫面還沒出來時人已經點進輸入框打字，終端出現不搶焦點。
//  menu  ：畫面還沒出來時功能列的選單開著，終端出現不搶焦點。
//  dialog：切回來時有框開著，不把焦點交給終端。
//  repeat：終端自動拿到焦點後，按住不放重複出來的 Enter 不送；自己按的新一下照送。
//  lost  ：畫面斷掉之後切回來，焦點給輸入框，不給已經收掉的終端。
import { LTERM_PARTNERS } from '../smoke-desk-term.mjs'
import { CTABS_JS, SLEEP_JS, TERM_ENTRY_JS, VIS_SEL_JS, pollJs } from '../smoke-probe-js.mjs'

const VIEW = 11
const KINDS = ['focus', 'frozen', 'back', 'watch', 'draft', 'busy', 'menu', 'dialog', 'repeat', 'lost']

export const termLocalInputProbeSource = ({ kind }) => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 60)}
  ${VIS_SEL_JS}
  const kind = ${JSON.stringify(kind)};
  const bad = why => ({ ok: false, why });
  const screen = () => document.querySelector('.term-view-screen');
  const rows = () => (screen()?.querySelector('.xterm-rows') || {}).textContent || '';
  const typedCalls = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_input');
  const send = (name, payload) => { for (const fn of ((globalThis.__smokeListeners || {})[name] || []).slice()) fn({ event: name, payload }) };
  const push = (seq, word) => send('term-view-frame', { view_id: ${VIEW}, seq, text: word, meta: { cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 } });
  const opened = () => (globalThis.__smokeCalls || []).some(c => c[0] === 'term_view_open');
  // 這個分頁下方的輸入框（xterm 自己那個藏起來的 textarea 不算）
  const compose = () => [...document.querySelectorAll('.chatpane textarea')].find(t => !t.closest('.term-view') && t.getClientRects().length > 0);
  // 按鍵送給焦點所在的元素：和真的敲鍵盤一樣，焦點不在終端上就到不了終端
  const key = (name, code, repeat = false) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name, keyCode: code, which: code, repeat, bubbles: true, cancelable: true }));
  const press = () => key('ArrowUp', 38);
  const where = () => { const a = document.activeElement; return a ? a.tagName + '.' + String(a.className).slice(0, 40) : '（沒有）' };
  ${TERM_ENTRY_JS}
  if (!entry) return bad('按鈕列沒有「終端」');
  entry.focus();
  entry.click();
  if (!(await wait(() => opened() && screen()))) return bad('終端開不起來');
  await sleep(200);
  if (kind === 'busy') compose().focus();
  if (kind === 'menu') {
    const trigger = vis('.chatpane .actionbar button[aria-haspopup="true"]')[0];
    if (!trigger) return bad('功能列沒有會開選單的按鈕');
    trigger.click();
    if (!(await wait(() => vis('[role="menu"]').length > 0))) return bad('選單開不起來');
  }
  push(1, 'FIRST-SCREEN');
  if (!(await wait(() => rows().includes('FIRST-SCREEN')))) return bad('畫面沒有畫出來');
  await sleep(200);
  const first = screen();
  const inTerm = () => first.contains(document.activeElement);
  if (kind === 'busy') return document.activeElement === compose() ? { ok: true, why: '' } : bad('人在輸入框打字，終端出現把焦點搶走了：' + where());
  if (kind === 'menu') return inTerm() ? bad('選單開著，終端出現把焦點搶走了') : { ok: true, why: '' };
  if (!inTerm() && kind !== 'frozen') return bad('畫面出來了，鍵盤焦點不在終端上：' + where());
  const use = async () => { press(); return wait(() => typedCalls().length === 1) };
  if (kind === 'focus') {
    if (!(await use())) return bad('按了方向鍵沒有送出');
  } else if (kind === 'repeat') {
    key('Enter', 13, true);
    await sleep(300);
    if (typedCalls().length !== 0) return bad('按住不放重複出來的 Enter 送進終端了');
    key('Enter', 13);
    if (!(await wait(() => typedCalls().length === 1))) return bad('自己按的 Enter 沒有送出');
    key('Enter', 13, true);
    if (!(await wait(() => typedCalls().length === 2))) return bad('在終端裡按住 Enter 應該照常重複送');
  } else if (kind === 'frozen') {
    first.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    if (!(await wait(() => rows().includes('OLDER-LINE')))) return bad('往上捲沒有載到舊內容：' + rows().slice(0, 60));
    push(2, 'AFTER-KEY');
    await sleep(300);
    if (rows().includes('AFTER-KEY')) return bad('看舊內容時畫面應該停住');
    first.querySelector('textarea').focus();
    if (!(await use())) return bad('按了方向鍵沒有送出');
    if (!(await wait(() => rows().includes('AFTER-KEY')))) return bad('按鍵送出了，畫面還停在舊內容：' + rows().slice(0, 60));
  } else {
    ${CTABS_JS}
    if (tabs().length < 2) return bad('分頁不到兩個：' + tabs().length);
    if (kind !== 'watch' && !(await use())) return bad('按了方向鍵沒有送出');
    if (kind === 'draft') { const ta = compose(); ta.focus(); ta.value = '打到一半'; ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(100); }
    if (kind === 'lost') {
      send('term-view-closed', { view_id: ${VIEW}, reason: '探測：畫面斷掉' });
      if (!(await wait(() => vis('.term-view-lost').length > 0))) return bad('畫面斷掉沒有說明');
    }
    tabs()[1].focus();
    tabs()[1].click();
    if (!(await wait(() => !first.getClientRects().length))) return bad('切到第二個分頁後，第一個終端還在畫面上');
    await sleep(200);
    if (kind === 'dialog') {
      const box = document.createElement('div');   // 任何一種框都用 role=dialog 標示；這裡放一個替身
      box.setAttribute('role', 'dialog');
      box.textContent = '框';
      document.body.appendChild(box);
    }
    tabs()[0].focus();
    tabs()[0].click();
    if (!(await wait(() => first.getClientRects().length > 0))) return bad('切不回第一個分頁');
    await sleep(300);
    if (kind === 'back' && !inTerm()) return bad('打過終端，切回來鍵盤焦點不在終端上：' + where());
    if (kind === 'dialog' && inTerm()) return bad('有框開著，切回來還是把焦點給了終端');
    if (['watch', 'draft', 'lost'].includes(kind) && document.activeElement !== compose()) return bad('切回來焦點應該在輸入框：' + where());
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
  scenarios: KINDS.map(scenario),
}
