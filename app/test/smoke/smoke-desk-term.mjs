// 電腦版看別台電腦夥伴的終端：狀態文字在視窗最下面的狀態列（不在終端上方），黑色畫面和下面的訊息框等寬、四周留同一組間距。
// 探測在頁面裡執行；這個檔案只產生探測原始碼，字串裡不寫反斜線。
// kind：'watch'＝只能看；'typing'＝在下方輸入框打字按「送出」，直接打進那個終端（#1288；#2762 起狀態列不寫字、也不變紅）；
// 'compose'＝用真的點擊在對話與終端間切換，終端模式輸入列拿掉「＋」等工具、切回對話照舊（#1642）
import { TERM_GRACE_MS } from '../../ui/lib/term/term-grace.mjs'
import { PASTE_TEXT } from '../../ui/lib/term/term-view.mjs'
import { SEND_LABEL, SEND_LABEL_TERM } from '../../ui/lib/chat/compose.mjs'
import { TERM_BTN_MSG, TERM_BTN_TERM } from '../../ui/lib/term/term-entry.mjs'
import { AT_JS, CALL_LOG_JS, COMPOSE_SUBMIT_JS, CTABS_JS, NO_COMPOSE_GUARD_JS, NO_TERM_ENTRY_GUARD_JS, OK_END_JS, SLEEP_JS, TA_CLEARED_GUARD_JS, TERM_ENTRY_JS, VIS_SEL_JS, VIS_STRICT_JS, pollJs } from './smoke-probe-js.mjs'
import { deskMe } from './smoke-me.mjs'
import { fid } from './smoke-codes.mjs'

const TERM_FAKE_SCREEN_GUARD_JS = `if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '終端畫面沒有出現假畫面的字：' + rowsOf().slice(0, 40) };`
// 條上沒有任何按鈕（開發紀律四之二）：要結束打字或重新看，都用功能列的「終端」切換（關掉再打開）
const NO_BAR_BUTTON_GUARD_JS = `if (vis('.chatpane .typing button').length) return { ok: false, why: '狀態列上不該有任何按鈕：' + vis('.chatpane .typing button').map(b => b.textContent.trim()).join('、') };`
const TOGGLE_TERM_JS = `const toggleTerm = async () => { entry.click(); await sleep(400); };`
const CONNECTING_NOTE_GUARD_JS = `if (!note || !note.textContent.includes('正在連到那台電腦')) return { ok: false, why: '送出後沒有疊「正在連到那台電腦」' };`
const PLACEHOLDER_TERM_GUARD_JS = `if ((vis('.chatpane .compose-row textarea')[0] || {}).placeholder?.includes('直接輸入至終端')) return { ok: false, why: '已結束時提示字還是輸入至終端' };`
const WAIT_SNAP_GUARD_JS = `if (document.querySelector('.term-wait-snap')) return { ok: false, why: '等待時還在用純文字墊圖（.term-wait-snap），顏色會不見' };`
const GO_LABEL_GUARD_JS = `if (goNow().trim() !== '傳送') return { ok: false, why: '已結束、還沒用「終端」切換重新看時輸入框要退回「傳送」：' + goNow() };`
const TABS_TWO_GUARD_JS = `if (tabs().length < 2) return { ok: false, why: '分頁不到兩個：' + tabs().length };`
const LOST_AGAIN_GUARD_JS = `if (vis('.term-view-lost button').some(b => b.textContent.trim() === '再看一次')) return { ok: false, why: '終端區還有「再看一次」（電腦版離開太久而結束時，重新看只用「終端」切換）' };`

const TA_JS = `const ta = document.querySelector('.chatpane .compose-row textarea');`
const CORE_JS = `const core = globalThis.__TAURI__.core, orig = core.invoke;`
const GONOW_JS = `const goNow = () => (vis('.chatpane .compose-row button[type=submit]')[0] || {}).textContent || '';`
const NOTE_JS = `const note = await wait(() => document.querySelector('.term-wait-note'));`
const ROWSOF_JS = `const rowsOf = () => (vis('.term-view-screen .xterm-rows')[0] || {}).textContent || '';`
const ROWSOF2_JS = `const rowsOf = () => document.querySelector('.term-view-screen .xterm-rows')?.textContent || '';`
const SC_JS = `const sc = vis('.term-view-screen .xterm-screen')[0];`
const SENT_JS = `const sent = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_input').map(c => (c[1] || {}).data);`
export const DTERM_PROBES = {
  watch: { dterm: { kind: 'watch' } },
  typing: { dterm: { kind: 'typing' } },
  compose: { dterm: { kind: 'compose' } },
  multi: { dterm: { kind: 'multi' } },
  refused: { dterm: { kind: 'refused' } },
  waitcolor: { dterm: { kind: 'waitcolor' } },
}
export const DTERM_NODE = 'Q'
export const DTERM_MEMBERS = [{ id: DTERM_NODE, name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }]
export const DTERM_ME = deskMe({ tabs: [fid(DTERM_NODE, 'demo')] })

const TYPE_LS_JS = `ta.value = 'ls'; ta.dispatchEvent(new Event('input'));`
export const dtermProbeSource = ({ kind }) => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 80)}
  const kind = ${JSON.stringify(kind)};
  const entries = () => [...document.querySelectorAll('.actionbar button, .chat-area .m-chathead .m-head-term, .chat-area .toolbar .m-term-switch')].filter(b => (b.getAttribute('aria-label') || b.textContent || '').includes('終端'));
  const entry = await wait(() => entries().find(b => b.getClientRects().length > 0) || entries()[0]);
  ${NO_TERM_ENTRY_GUARD_JS}
  const phoneLook = !!document.querySelector('.chat-area .m-chathead');
  // compose（#1642）：用真的點擊在對話與終端之間來回切，輸入列的工具（＋、表情、震動、傳照片、傳檔案、截圖、通話）只在對話模式出現；終端模式只留輸入框、送出鈕和麥克風
  if (kind === 'compose') {
    ${VIS_STRICT_JS}
    ${AT_JS}
    const tap = async el => { el.scrollIntoView({ block: 'nearest' }); await sleep(80); globalThis.__smokeInput(JSON.stringify({ click: at(el) })); await sleep(300) };
    const row = () => document.querySelector('.chatpane .compose-row');
    const tools = () => [...row().querySelectorAll('.mc-plus, .lc-more, .lc-photo, .lc-emo, .toolbar .tool:not(.mic):not(.dict)')].filter(vis);
    const mic = () => [...row().querySelectorAll('.mc-mic, .mc-dict, .toolbar .tool.mic, .toolbar .tool.dict')].filter(vis);
    const send = () => row().querySelector('form button[type=submit]');
    ${ROWSOF2_JS}
    const names = list => list.map(e => (e.getAttribute('aria-label') || e.className)).join('、');
    // 看得到的那顆切換鈕：一般外觀在下方按鈕列，現代外觀按鈕列整排藏起來、換成標頭的圖示鈕，所以只挑看得到的
    const barBtn = label => [...document.querySelectorAll('.chatpane button')].find(b => vis(b) && [b.getAttribute('aria-label'), b.title, b.textContent].some(s => (s || '').trim() === label));
    const modeOf = async (want, why) => {
      const ok = await wait(() => row() && send() && vis(send()) && send().textContent.trim() === want);
      return ok ? '' : why + '：送出鈕的字是「' + (send() ? send().textContent.trim() : '沒有') + '」，要「' + want + '」';
    };
    if (!row() || !row().querySelector('textarea')) return { ok: false, why: '找不到下方的輸入列' };
    // 對話模式：工具都在（＋或那一排）
    let bad = await modeOf(${JSON.stringify(SEND_LABEL)}, '一開始不是對話模式');
    if (bad) return { ok: false, why: bad };
    if (tools().length === 0) return { ok: false, why: '對話模式看不到輸入列的工具（＋或工具列）' };
    // 切到終端：只留輸入框、送出鈕、麥克風
    const toTerm = await wait(() => barBtn(${JSON.stringify(TERM_BTN_TERM.label)}));
    if (!toTerm) return { ok: false, why: '看得到的地方沒有「' + ${JSON.stringify(TERM_BTN_TERM.label)} + '」切換鈕' };
    await tap(toTerm);
    ${TERM_FAKE_SCREEN_GUARD_JS}
    bad = await modeOf(${JSON.stringify(SEND_LABEL_TERM)}, '切到終端後不是終端模式');
    if (bad) return { ok: false, why: bad };
    if (tools().length) return { ok: false, why: '終端模式還看得到輸入列的工具：' + names(tools()) };
    if (row().querySelector('.picker')) return { ok: false, why: '終端模式還有表情選單' };
    if (!vis(row().querySelector('textarea'))) return { ok: false, why: '終端模式看不到輸入框' };
    if (mic().length === 0) return { ok: false, why: '終端模式看不到麥克風' };
    // 切回對話：工具照舊
    const back = await wait(() => barBtn(${JSON.stringify(TERM_BTN_MSG.label)}));
    if (!back) return { ok: false, why: '終端模式下按鈕列沒有「' + ${JSON.stringify(TERM_BTN_MSG.label)} + '」可以切回對話' };
    await tap(back);
    bad = await modeOf(${JSON.stringify(SEND_LABEL)}, '切回後不是對話模式');
    if (bad) return { ok: false, why: bad };
    if (tools().length === 0) return { ok: false, why: '切回對話後輸入列的工具沒有回來' };
    return { ok: true, why: '' };
  }
  entry.click();
  ${ROWSOF2_JS}
  ${TERM_FAKE_SCREEN_GUARD_JS}
  // multi：輸入框送多行 → 先問一次；按「取消」不送，字放回輸入框；再送一次按「送出」才送（整段＋Enter）。兩顆鈕的字取自 PASTE_TEXT（本機和看別台同字，#1378）
  // refused：輸入框送出 → 等連上那台時保留原本的畫面、上面疊「正在連到那台電腦」（#1647）→ 那台沒允許 → 自動回到只能看、寫明原因、字放回輸入框，沒有送進任何字
  if (kind === 'refused') {
    ${CORE_JS}
    core.invoke = async (cmd, args) => {
      if (cmd === 'term_view_remote_start' && args && args.scope === 'input') {
        ${CALL_LOG_JS}
        setTimeout(() => { for (const fn of ((globalThis.__smokeListeners || {})['term-view-remote-end'] || [])) fn({ event: 'term-view-remote-end', payload: { id: 'v2', text: '那邊的人沒有允許' } }) }, 900);
        return { id: 'v2', expires_s: Math.floor(Date.now() / 1000) + 600 };
      }
      return orig(cmd, args);
    };
    ${TA_JS}
    ${COMPOSE_SUBMIT_JS}
    ${NO_COMPOSE_GUARD_JS}
    if (!ta.placeholder.includes('送出即打字') || ta.placeholder.includes('只能看')) return { ok: false, why: '輸入框的提示沒寫「送出即連過去打字」，或還寫著「只能看」：' + ta.placeholder };
    ${TYPE_LS_JS}
    await sleep(50);
    go.click();
    ${NOTE_JS}
    ${CONNECTING_NOTE_GUARD_JS}
    ${WAIT_SNAP_GUARD_JS}
    const xr = document.querySelector('.term-remote-input .term-view-screen .xterm-rows');
    if (!xr || !xr.textContent.includes('測試通過')) return { ok: false, why: '等對方回應時原本的畫面不見了：' + JSON.stringify(xr && xr.textContent.slice(0, 40)) };
    if (!(await wait(() => ta.value === 'ls'))) return { ok: false, why: '那台沒允許，字沒有放回輸入框：' + JSON.stringify(ta.value) };
    const sent = (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_input');
    if (sent.length) return { ok: false, why: '那台沒允許還送了字：' + JSON.stringify(sent) };
    if (document.querySelector('.term-wait-note')) return { ok: false, why: '那台沒允許，等待那一行還在' };
    if (!(await wait(() => document.body.textContent.includes('沒有開始打字：那邊的人沒有允許')))) return { ok: false, why: '沒有寫明沒開始打字的原因' };
    if (document.querySelector('.term-remote-input')) return { ok: false, why: '那台沒允許，沒有自動回到只能看' };
    core.invoke = orig;
    return { ok: true, why: '' };
  }
  // waitcolor（#1762）：送出後等那台連上的這段，保留原本 xterm 的彩色畫面、上面只疊一條「正在連到那台電腦」；不再有純文字的 .term-wait-snap。
  // 發起一直不回（卡在連線中），探測在等待中就收尾，讓截圖拍到等待畫面
  if (kind === 'waitcolor') {
    ${CORE_JS}
    core.invoke = async (cmd, args) => {
      if (cmd === 'term_view_remote_start' && args && args.scope === 'input') return await new Promise(() => {});
      return orig(cmd, args);
    };
    ${TA_JS}
    ${COMPOSE_SUBMIT_JS}
    ${NO_COMPOSE_GUARD_JS}
    ${TYPE_LS_JS}
    await sleep(50);
    go.click();
    ${NOTE_JS}
    ${CONNECTING_NOTE_GUARD_JS}
    ${WAIT_SNAP_GUARD_JS}
    const rows = await wait(() => { const x = document.querySelector('.term-remote-input .term-view-screen .xterm-rows'); return x && x.textContent.includes('測試通過') ? x : null });
    if (!rows) return { ok: false, why: '等待時 xterm 裡沒有原本的畫面' };
    const row = [...rows.children].find(r => r.textContent.includes('測試通過'));
    const colored = row && [...row.querySelectorAll('span')].filter(e => /xterm-fg-|xterm-bold/.test(e.className) || /color/.test(e.getAttribute('style') || ''));
    if (!colored || !colored.length) return { ok: false, why: '等待時畫面的顏色不見了：' + (row ? row.innerHTML.slice(0, 300) : '沒有那一列') };
    return { ok: true, why: '' };
  }
  if (kind === 'multi') {
    ${TA_JS}
    ${COMPOSE_SUBMIT_JS}
    ${NO_COMPOSE_GUARD_JS}
    const two = 'echo a' + String.fromCharCode(10) + 'echo b';
    ${SENT_JS}
    const askBtn = t => [...document.querySelectorAll('.term-remote-input .term-view-ask button')].find(b => b.textContent.trim() === t);
    ta.value = two; ta.dispatchEvent(new Event('input'));
    await sleep(50);
    go.click();
    const no = await wait(() => askBtn(${JSON.stringify(PASTE_TEXT.no)}));
    if (!no) return { ok: false, why: '多行沒有先問一次' };
    if (sent().length) return { ok: false, why: '還沒確認就送出了：' + JSON.stringify(sent()) };
    no.click();
    if (!(await wait(() => ta.value === two))) return { ok: false, why: '按「取消」後字沒有放回輸入框：' + JSON.stringify(ta.value) };
    await sleep(300);
    if (sent().length) return { ok: false, why: '按「取消」還是送出了：' + JSON.stringify(sent()) };
    go.click();
    const yes = await wait(() => askBtn(${JSON.stringify(PASTE_TEXT.yes)}));
    if (!yes) return { ok: false, why: '第二次送多行沒有先問' };
    yes.click();
    if (!(await wait(() => sent().length >= 2))) return { ok: false, why: '按「送出」後沒有送出：' + JSON.stringify(sent()) };
    if (sent()[0] !== two || sent()[1] !== String.fromCharCode(13)) return { ok: false, why: '送進終端的不是「整段＋Enter」：' + JSON.stringify(sent()) };
    const paste = (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_input')[0][1].paste;
    if (paste !== true) return { ok: false, why: '多行要當成貼上送：paste=' + paste };
    ${TA_CLEARED_GUARD_JS}
    return { ok: true, why: '' };
  }
  if (kind === 'typing') {
    ${TA_JS}
    ${COMPOSE_SUBMIT_JS}
    ${NO_COMPOSE_GUARD_JS}
    ${TYPE_LS_JS}
    await sleep(50);
    go.click();
    // 正在打字時底部條不寫字（#2762）：用「打字的畫面出現、字真的送進終端」證明進到打字了
    if (!(await wait(() => document.querySelector('.term-remote-input')))) return { ok: false, why: '在輸入框按「送出」後沒有開始打字（沒有打字的畫面）：' + (document.querySelector('.typing')?.textContent || '').slice(0, 60) };
    ${SENT_JS}
    if (!(await wait(() => sent().length >= 2))) return { ok: false, why: '輸入框的字沒有送進終端：' + JSON.stringify(sent()) };
    if (sent()[0] !== 'ls' || sent()[1] !== String.fromCharCode(13)) return { ok: false, why: '送進終端的不是「整句＋Enter」：' + JSON.stringify(sent()) };
    if (ta.value !== '') return { ok: false, why: '送出後輸入框沒有清空：' + ta.value };
    if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '打字的終端畫面沒有出現假畫面的字' };
    // 同時有語音提示：按麥克風（假的語音引擎已就緒、瀏覽器沒有麥克風，會留下一句提示）。打字中條上不寫字，語音提示照常出現，不會被什麼蓋掉
    const mic = document.querySelector('.chatpane .compose-row .tool.mic');
    if (phoneLook) {
      if (mic && mic.getClientRects().length) return { ok: false, why: '窄版對話頁沒有麥克風（照手機），卻看得到' };
    } else {
      if (!mic) return { ok: false, why: '找不到麥克風按鈕' };
      mic.click();
      if (!(await wait(() => document.querySelector('.chatpane .typing .bar-text')?.textContent.trim()))) return { ok: false, why: '打字中按麥克風後，語音提示沒有出現在條上：' + (document.querySelector('.typing')?.textContent || '').slice(0, 60) };
    }
    if ((document.querySelector('.chatpane .typing')?.textContent || '').includes('遠端打字')) return { ok: false, why: '打字中條上不該有「遠端打字」那一句（#2762）：' + (document.querySelector('.typing')?.textContent || '').slice(0, 60) };
  }
  await sleep(400);
  const bar = document.querySelector('.chatpane .typing');
  const screen = document.querySelector('.term-view-screen');
  const view = screen.closest('.term-view');
  const msgBox = document.querySelector('.chatpane .compose-row .compose-main');
  const pane = document.querySelector('.chatpane-main');
  if (!bar || !msgBox || !pane) return { ok: false, why: '找不到狀態列、訊息框或對話區' };
  // (a) 終端上方沒有「正在看／正在打字」那一條
  if (document.querySelector('.term-remote-bar') || document.querySelector('.term-remote-typing')) return { ok: false, why: '終端上方還有狀態那一條（term-remote-bar）' };
  const above = [...view.querySelectorAll('p')].find(p => /正在看|遠端打字/.test(p.textContent));
  if (above) return { ok: false, why: '終端區裡還有狀態文字：' + above.textContent.slice(0, 40) };
  // (b) 狀態列的文字（在視窗最下面，在訊息框的下方）
  const text = bar.textContent.trim();
  if (bar.getBoundingClientRect().top < msgBox.getBoundingClientRect().bottom - 1) return { ok: false, why: '狀態列沒有在訊息框下面' };
  if (kind === 'watch' && (/只能看|正在看/.test(text) || bar.classList.contains('typing-info'))) return { ok: false, why: '只看畫面時不該再有藍色狀態列（#1865）：' + text.slice(0, 60) };
  if (/只能看/.test(document.body.textContent)) return { ok: false, why: '畫面上還有「只能看」（#1865）' };
  if (kind === 'typing') {
    // #2762：自己正在看、正在打別台的終端，本人知道——條上沒有「遠端打字・…・含回答權限框」那一句，也沒有因為打字而變紅（送不出去才紅，由 test/ui/term-remote-no-typing-bar-2762.test.mjs 驗）
    if (/遠端打字|含回答權限框/.test(document.body.textContent)) return { ok: false, why: '打字中畫面上還有「遠端打字」那一句：' + text.slice(0, 60) };
    if (bar.classList.contains('typing-danger')) return { ok: false, why: '打字中沒有送不出去的問題，狀態列不該是紅字（typing-danger）：' + bar.className };
    if (bar.querySelector('button')) return { ok: false, why: '打字中的狀態列上不該有按鈕（結束打字用功能列的「終端」切換）：' + bar.textContent.trim().slice(0, 60) };
  }
  // 窄視窗也不能把狀態文字截掉
  if (bar.scrollWidth > bar.clientWidth + 1) return { ok: false, why: '狀態列的文字被截掉：' + bar.scrollWidth + ' > ' + bar.clientWidth };
  // (c) 黑色畫面的左右和訊息框對齊，四周的間距都一樣（上＝和上一個元件、下＝和訊息框、左右＝和對話區邊緣）
  const S = screen.getBoundingClientRect(), M = msgBox.getBoundingClientRect(), P = pane.getBoundingClientRect();
  const prevEl = view.previousElementSibling;
  const prevBottom = prevEl ? prevEl.getBoundingClientRect().bottom : P.top;
  const lineSkin = document.documentElement.dataset.skin === 'line';   // LINE 外觀的輸入框本來就比黑色畫面寬一圈，左右對齊與間距一致只在另兩套檢查
  const side = S.left - P.left, top = S.top - prevBottom, bottom = M.top - S.bottom;
  const gaps = '左 ' + side.toFixed(1) + '、上 ' + top.toFixed(1) + '、下 ' + bottom.toFixed(1) + '、右 ' + (P.right - S.right).toFixed(1);
  if (phoneLook) {
    if (Math.abs(side) > 1 || Math.abs(P.right - S.right) > 1) return { ok: false, why: '窄版對話頁的黑色畫面要左右貼滿（照手機）：' + gaps };
    if (S.bottom > M.top + 1) return { ok: false, why: '黑色畫面蓋到訊息框：' + gaps };
  } else {
    if (!lineSkin && (Math.abs(S.left - M.left) > 1 || Math.abs(S.right - M.right) > 1)) return { ok: false, why: '黑色畫面和訊息框沒有左右對齊：畫面 ' + [S.left, S.right].map(Math.round).join('~') + '、訊息框 ' + [M.left, M.right].map(Math.round).join('~') };
    if (!(side > 0 && top > 0 && bottom > 0 && P.right - S.right > 0)) return { ok: false, why: '黑色畫面四周沒有間距：' + gaps };
    if (!lineSkin && (Math.abs(top - side) > 1 || Math.abs(bottom - side) > 1 || Math.abs((P.right - S.right) - side) > 1)) return { ok: false, why: '黑色畫面四周的間距不一致（要和訊息框一樣）：' + gaps };
  }
  // (d) 沒有橫向溢出
  if (document.documentElement.scrollWidth > window.innerWidth + 1 || document.body.scrollWidth > window.innerWidth + 1) return { ok: false, why: '整頁橫向溢出：' + document.documentElement.scrollWidth + ' > ' + window.innerWidth };
  if (pane.scrollWidth > pane.clientWidth + 1 || view.scrollWidth > view.clientWidth + 1) return { ok: false, why: '對話區橫向溢出：對話區 ' + pane.scrollWidth + '/' + pane.clientWidth + '、終端區 ' + view.scrollWidth + '/' + view.clientWidth };
  // (e) 終端上方沒有「打字」按鈕（#1288 拿掉了）；輸入框的提示字與按鈕字換成打進終端的說法
  if (document.querySelector('.term-remote-switch')) return { ok: false, why: '終端上方的「打字」按鈕還在（應該拿掉）' };
  const ta2 = document.querySelector('.chatpane .compose-row textarea');
  // 打字中的提示字（#2762）：「直接輸入至終端 demo（辦公室）」——底部條不再寫字，「打到哪一台」改由這句講，機器名要在
  if (!ta2 || !ta2.placeholder.includes(kind === 'typing' ? '直接輸入至終端' : '送出即打字') || !ta2.placeholder.includes(kind === 'typing' ? 'demo（辦公室）' : 'demo')) return { ok: false, why: '終端畫面時輸入框的提示字不對：' + (ta2 ? ta2.placeholder : '') };
  const go2 = ta2.closest('form').querySelector('button[type=submit]');
  if (!go2 || go2.textContent.trim() !== '送出') return { ok: false, why: '終端畫面時按鈕不是「送出」：' + (go2 ? go2.textContent : '') };
  ${OK_END_JS}`

// ---- 切分頁再切回來（電腦版）：終端要還在、有內容、不重新請求同意；離開超過寬限要在到期當下結束；打字要馬上結束 ----
export const DTERM_MEMBERS2 = [{ id: DTERM_NODE, name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: 'demo2', status: 'idle', cwd_label: 'demo2' }] }]
export const DTERM_ME2 = deskMe({ tabs: [fid(DTERM_NODE, 'demo'), fid(DTERM_NODE, 'demo2')] })   // 對話鍵＝節點/夥伴代號（名單的視窗列由假後台依節點加名字補上同一個代號）
// switchback：開終端 → 切到第二個分頁 → 切回；expired：離開超過寬限；typeaway：打字中離開
export const DTERM_TAB_PROBES = {
  switchback: { dtermTab: { kind: 'switchback' } },
  expired: { dtermTab: { kind: 'expired' } },
  typeaway: { dtermTab: { kind: 'typeaway' } },
}

export const dtermTabProbeSource = ({ kind }) => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 60)}
  const kind = ${JSON.stringify(kind)};
  // 寬限（${TERM_GRACE_MS} 毫秒）在探測裡縮短：只換掉這個長度的計時，其他計時照舊
  if (kind === 'expired') { const real = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...a) => real(fn, ms === ${TERM_GRACE_MS} ? 400 : ms, ...a) }
  const calls = name => (globalThis.__smokeCalls || []).filter(c => c[0] === name).length;
  ${VIS_SEL_JS}
  ${ROWSOF_JS}
  const barOf = () => (vis('.chatpane .typing')[0] || {}).textContent || '';
  ${CTABS_JS}
  ${TERM_ENTRY_JS}
  ${NO_TERM_ENTRY_GUARD_JS}
  entry.click();
  ${TERM_FAKE_SCREEN_GUARD_JS}
  ${TABS_TWO_GUARD_JS}
  if (kind === 'typeaway') {
    const ta = vis('.chatpane .compose-row textarea')[0];
    if (!ta) return { ok: false, why: '找不到下方的輸入框' };
    ${TYPE_LS_JS}
    await sleep(50);
    ta.closest('form').querySelector('button[type=submit]').click();
    // 打字中條上不寫字（#2762）：用「字已經送進終端（句子加 Enter 兩筆）」證明進到打字了
    if (!(await wait(() => calls('term_view_remote_input') >= 2))) return { ok: false, why: '在輸入框按「送出」後打字沒有開始：字沒有送進終端；狀態列：' + barOf().slice(0, 60) };
  }
  const starts = calls('term_view_remote_start'), stops = calls('term_view_remote_stop');
  tabs()[1].click();
  if (!(await wait(() => vis('.term-view-screen').length === 0))) return { ok: false, why: '切到第二個分頁後，第一個分頁的終端還看得到' };
  await sleep(kind === 'expired' ? 1500 : 500);
  if (kind === 'switchback' && calls('term_view_remote_stop') !== stops) return { ok: false, why: '離開分頁就結束了觀看（寬限內不該結束），stop 被呼叫了' };
  if (kind === 'expired' && calls('term_view_remote_stop') !== stops + 1) return { ok: false, why: '離開超過寬限，到期當下就該呼叫 stop（不能等切回來）：stop 次數 ' + stops + ' → ' + calls('term_view_remote_stop') };
  if (kind === 'typeaway' && calls('term_view_remote_stop') !== stops + 1) return { ok: false, why: '打字中離開分頁，打字通道要馬上結束：stop 次數 ' + stops + ' → ' + calls('term_view_remote_stop') };
  tabs()[0].click();
  if (kind === 'typeaway') {
    if (!(await wait(() => barOf().includes('已結束打字')))) return { ok: false, why: '切回來狀態列沒有「已結束打字」：' + barOf().slice(0, 60) };
    ${NO_BAR_BUTTON_GUARD_JS}
    ${LOST_AGAIN_GUARD_JS}
    ${GONOW_JS}
    ${GO_LABEL_GUARD_JS}
    ${PLACEHOLDER_TERM_GUARD_JS}
    await sleep(800);
    if (calls('term_view_remote_start') !== starts) return { ok: false, why: '切回來自動重新發起了（要等本人用「終端」切換）：start 次數 ' + starts + ' → ' + calls('term_view_remote_start') };
    if (vis('.term-remote-input').length) return { ok: false, why: '切回來還殘留打字：' + barOf().slice(0, 60) };
    ${TOGGLE_TERM_JS}
    await toggleTerm(); await toggleTerm();   // 關掉再打開＝重新看
    if (!(await wait(() => calls('term_view_remote_start') === starts + 1))) return { ok: false, why: '用「終端」切換關掉再打開沒有重新發起' };
    if (!(await wait(() => goNow().trim() === '送出'))) return { ok: false, why: '重新看之後輸入框沒有回到「送出」：' + goNow() };
  }
  if (kind === 'expired') {
    if (!(await wait(() => barOf().includes('已結束觀看（離開超過 5 分鐘）')))) return { ok: false, why: '切回來狀態列沒有「已結束觀看（離開超過 5 分鐘）」：' + barOf().slice(0, 60) };
    ${NO_BAR_BUTTON_GUARD_JS}
    ${LOST_AGAIN_GUARD_JS}
    ${GONOW_JS}
    ${GO_LABEL_GUARD_JS}
    ${PLACEHOLDER_TERM_GUARD_JS}
    ${TOGGLE_TERM_JS}
    await toggleTerm(); await toggleTerm();   // 關掉再打開＝重新看
    if (!(await wait(() => calls('term_view_remote_start') === starts + 1))) return { ok: false, why: '用「終端」切換關掉再打開沒有重新發起' };
  }
  if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '切回來後終端不見了或沒有內容：' + rowsOf().slice(0, 40) };
  ${SC_JS}
  if (!sc || sc.clientWidth < 50) return { ok: false, why: '切回來後終端畫面寬度是 0（沒有重新排版）' };
  if (barOf().includes('只能看')) return { ok: false, why: '切回來後狀態列還寫著「只能看」：' + barOf().slice(0, 60) };
  if (kind === 'switchback' && calls('term_view_remote_start') !== starts) return { ok: false, why: '切回來又重新請求了一次（start 次數 ' + starts + ' → ' + calls('term_view_remote_start') + '）' };
  ${OK_END_JS}`

// ---- 本機終端：分頁隱藏時暫停讀取（term_view_set），切回來補讀一幅再恢復 ----
// 假後台（smoke-lib 的 injectSource）會依 paused 停推假畫面、恢復時補推一幅，並記下推了幾幅（__smokeTv.sent）
export const LTERM_NODE = 'P'   // 假 Tauri 的 startup_info 裡這台的節點代號：夥伴在這台，才走本機看終端
export const LTERM_PARTNERS = { demo: 'p_000000000000000000d1', demo2: 'p_000000000000000000d2' }   // 本機看終端照夥伴代號認人
export const LTERM_MEMBERS = [{ id: LTERM_NODE, name: '測試機', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', partner_id: LTERM_PARTNERS.demo }, { name: 'demo2', status: 'idle', cwd_label: 'demo2', partner_id: LTERM_PARTNERS.demo2 }] }]
export const LTERM_ME = deskMe({ tabs: [LTERM_NODE + '/' + LTERM_PARTNERS.demo, LTERM_NODE + '/' + LTERM_PARTNERS.demo2] })   // 對話鍵＝節點/夥伴代號
export const LTERM_PROBES = { pause: { ltermPause: true } }

export const ltermPauseProbeSource = () => `(async () => {
  ${SLEEP_JS}
  ${pollJs('wait', 60)}
  const sent = () => (globalThis.__smokeTv || {}).sent || 0;
  const sets = paused => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_set' && c[1] && c[1].paused === paused).length;
  ${VIS_SEL_JS}
  ${ROWSOF_JS}
  ${CTABS_JS}
  ${TERM_ENTRY_JS}
  ${NO_TERM_ENTRY_GUARD_JS}
  entry.click();
  if (!(await wait(() => rowsOf().includes('測試通過') && sent() >= 3))) return { ok: false, why: '本機終端畫面沒有出現假畫面的字，或沒有持續收到畫面：' + rowsOf().slice(0, 40) + ' / 已推 ' + sent() };
  ${TABS_TWO_GUARD_JS}
  tabs()[1].click();
  if (!(await wait(() => vis('.term-view-screen').length === 0))) return { ok: false, why: '切走後第一個分頁的終端還看得到' };
  await sleep(400);
  if (!(await wait(() => sets(true) >= 1, 20))) return { ok: false, why: '分頁隱藏時沒有呼叫 term_view_set(paused=true)' };
  const hiddenFrom = sent();
  await sleep(1500);
  if (sent() !== hiddenFrom) return { ok: false, why: '分頁隱藏期間後台還在推畫面：' + hiddenFrom + ' → ' + sent() };
  if (sets(false) !== 0) return { ok: false, why: '還沒切回來就呼叫了 term_view_set(paused=false)' };
  tabs()[0].click();
  if (!(await wait(() => sent() > hiddenFrom, 30))) return { ok: false, why: '切回來沒有補到最新的一幅（' + hiddenFrom + ' → ' + sent() + '）' };
  if (sets(false) < 1) return { ok: false, why: '切回來沒有呼叫 term_view_set(paused=false)' };
  const resumed = sent();
  await sleep(1000);
  if (sent() < resumed + 3) return { ok: false, why: '切回來之後沒有恢復持續推畫面：' + resumed + ' → ' + sent() };
  if (!rowsOf().includes('測試通過')) return { ok: false, why: '切回來後終端沒有內容：' + rowsOf().slice(0, 40) };
  ${SC_JS}
  if (!sc || sc.clientWidth < 50) return { ok: false, why: '切回來後終端畫面寬度是 0' };
  ${OK_END_JS}`
