// 電腦版看別台電腦夥伴的終端：狀態文字在視窗最下面的狀態列（不在終端上方），黑色畫面和下面的訊息框等寬、四周留同一組間距。
// 探測在頁面裡執行；這個檔案只產生探測原始碼，字串裡不寫反斜線。
// kind：'watch'＝只能看；'typing'＝在下方輸入框打字按「送出」，直接打進那個終端（#1288；狀態列要用醒目的紅色警示）；
// 'compose'＝用真的點擊在對話與終端間切換，終端模式輸入列拿掉「＋」等工具、切回對話照舊（#1642）
import { TERM_GRACE_MS } from '../ui/lib/term-grace.mjs'
import { PASTE_TEXT } from '../ui/lib/term-view.mjs'
import { SEND_LABEL, SEND_LABEL_TERM } from '../ui/lib/compose.mjs'
import { TERM_BTN_MSG, TERM_BTN_TERM } from '../ui/lib/term-entry.mjs'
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
export const DTERM_ME = { winMode: 'merged', session: { v: 1, tabs: [{ id: DTERM_NODE + '/demo' }], active: { id: DTERM_NODE + '/demo' }, panel: { guide: '', setting: '' }, windows: [], panelWindows: [] } }

export const dtermProbeSource = ({ kind }) => `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const kind = ${JSON.stringify(kind)};
  const entry = await wait(() => [...document.querySelectorAll('.actionbar button')].find(b => (b.getAttribute('aria-label') || b.textContent || '').includes('終端')));
  if (!entry) return { ok: false, why: '按鈕列沒有「終端」' };
  // compose（#1642）：用真的點擊在對話與終端之間來回切，輸入列的工具（＋、表情、震動、傳照片、傳檔案、截圖、通話）只在對話模式出現；終端模式只留輸入框、送出鈕和麥克風
  if (kind === 'compose') {
    const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
    const at = el => { const r = el.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] };
    const tap = async el => { el.scrollIntoView({ block: 'nearest' }); await sleep(80); globalThis.__smokeInput(JSON.stringify({ click: at(el) })); await sleep(300) };
    const row = () => document.querySelector('.chatpane .compose-row');
    const tools = () => [...row().querySelectorAll('.mc-plus, .lc-more, .lc-photo, .lc-emo, .toolbar .tool:not(.mic):not(.dict)')].filter(vis);
    const mic = () => [...row().querySelectorAll('.mc-mic, .mc-dict, .toolbar .tool.mic, .toolbar .tool.dict')].filter(vis);
    const send = () => row().querySelector('form button[type=submit]');
    const rowsOf = () => document.querySelector('.term-view-screen .xterm-rows')?.textContent || '';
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
    if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '終端畫面沒有出現假畫面的字：' + rowsOf().slice(0, 40) };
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
  const rowsOf = () => document.querySelector('.term-view-screen .xterm-rows')?.textContent || '';
  if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '終端畫面沒有出現假畫面的字：' + rowsOf().slice(0, 40) };
  // multi：輸入框送多行 → 先問一次；按「取消」不送，字放回輸入框；再送一次按「送出」才送（整段＋Enter）。兩顆鈕的字取自 PASTE_TEXT（本機和看別台同字，#1378）
  // refused：輸入框送出 → 等連上那台時保留原本的畫面、上面疊「正在連到那台電腦」（#1647）→ 那台沒允許 → 自動回到只能看、寫明原因、字放回輸入框，沒有送進任何字
  if (kind === 'refused') {
    const core = globalThis.__TAURI__.core, orig = core.invoke;
    core.invoke = async (cmd, args) => {
      if (cmd === 'term_view_remote_start' && args && args.scope === 'input') {
        (globalThis.__smokeCalls ||= []).push([cmd, args]);
        setTimeout(() => { for (const fn of ((globalThis.__smokeListeners || {})['term-view-remote-end'] || [])) fn({ event: 'term-view-remote-end', payload: { id: 'v2', text: '那邊的人沒有允許' } }) }, 900);
        return { id: 'v2', expires_s: Math.floor(Date.now() / 1000) + 600 };
      }
      return orig(cmd, args);
    };
    const ta = document.querySelector('.chatpane .compose-row textarea');
    const go = ta && ta.closest('form').querySelector('button[type=submit]');
    if (!ta || !go) return { ok: false, why: '找不到下方的輸入框或送出鈕' };
    if (!ta.placeholder.includes('送出即打字') || ta.placeholder.includes('只能看')) return { ok: false, why: '輸入框的提示沒寫「送出即連過去打字」，或還寫著「只能看」：' + ta.placeholder };
    ta.value = 'ls'; ta.dispatchEvent(new Event('input'));
    await sleep(50);
    go.click();
    const note = await wait(() => document.querySelector('.term-wait-note'));
    if (!note || !note.textContent.includes('正在連到那台電腦')) return { ok: false, why: '送出後沒有疊「正在連到那台電腦」' };
    if (document.querySelector('.term-wait-snap')) return { ok: false, why: '等待時還在用純文字墊圖（.term-wait-snap），顏色會不見' };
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
    const core = globalThis.__TAURI__.core, orig = core.invoke;
    core.invoke = async (cmd, args) => {
      if (cmd === 'term_view_remote_start' && args && args.scope === 'input') return await new Promise(() => {});
      return orig(cmd, args);
    };
    const ta = document.querySelector('.chatpane .compose-row textarea');
    const go = ta && ta.closest('form').querySelector('button[type=submit]');
    if (!ta || !go) return { ok: false, why: '找不到下方的輸入框或送出鈕' };
    ta.value = 'ls'; ta.dispatchEvent(new Event('input'));
    await sleep(50);
    go.click();
    const note = await wait(() => document.querySelector('.term-wait-note'));
    if (!note || !note.textContent.includes('正在連到那台電腦')) return { ok: false, why: '送出後沒有疊「正在連到那台電腦」' };
    if (document.querySelector('.term-wait-snap')) return { ok: false, why: '等待時還在用純文字墊圖（.term-wait-snap），顏色會不見' };
    const rows = await wait(() => { const x = document.querySelector('.term-remote-input .term-view-screen .xterm-rows'); return x && x.textContent.includes('測試通過') ? x : null });
    if (!rows) return { ok: false, why: '等待時 xterm 裡沒有原本的畫面' };
    const row = [...rows.children].find(r => r.textContent.includes('測試通過'));
    const colored = row && [...row.querySelectorAll('span')].filter(e => /xterm-fg-|xterm-bold/.test(e.className) || /color/.test(e.getAttribute('style') || ''));
    if (!colored || !colored.length) return { ok: false, why: '等待時畫面的顏色不見了：' + (row ? row.innerHTML.slice(0, 300) : '沒有那一列') };
    return { ok: true, why: '' };
  }
  if (kind === 'multi') {
    const ta = document.querySelector('.chatpane .compose-row textarea');
    const go = ta && ta.closest('form').querySelector('button[type=submit]');
    if (!ta || !go) return { ok: false, why: '找不到下方的輸入框或送出鈕' };
    const two = 'echo a' + String.fromCharCode(10) + 'echo b';
    const sent = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_input').map(c => (c[1] || {}).data);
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
    if (ta.value !== '') return { ok: false, why: '送出後輸入框沒有清空' };
    return { ok: true, why: '' };
  }
  if (kind === 'typing') {
    const ta = document.querySelector('.chatpane .compose-row textarea');
    const go = ta && ta.closest('form').querySelector('button[type=submit]');
    if (!ta || !go) return { ok: false, why: '找不到下方的輸入框或送出鈕' };
    ta.value = 'ls'; ta.dispatchEvent(new Event('input'));
    await sleep(50);
    go.click();
    if (!(await wait(() => document.querySelector('.typing')?.textContent.includes('打字：')))) return { ok: false, why: '在輸入框按「送出」後狀態列沒出現打字中：' + (document.querySelector('.typing')?.textContent || '').slice(0, 60) };
    const sent = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_input').map(c => (c[1] || {}).data);
    if (!(await wait(() => sent().length >= 2))) return { ok: false, why: '輸入框的字沒有送進終端：' + JSON.stringify(sent()) };
    if (sent()[0] !== 'ls' || sent()[1] !== String.fromCharCode(13)) return { ok: false, why: '送進終端的不是「整句＋Enter」：' + JSON.stringify(sent()) };
    if (ta.value !== '') return { ok: false, why: '送出後輸入框沒有清空：' + ta.value };
    if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '打字的終端畫面沒有出現假畫面的字' };
    // 同時有語音提示：按麥克風（假的語音引擎已就緒、瀏覽器沒有麥克風，會留下一句提示）。打字中的警示與「結束打字」不能被語音提示蓋掉
    const mic = document.querySelector('.chatpane .compose-row .tool.mic');
    if (!mic) return { ok: false, why: '找不到麥克風按鈕' };
    mic.click();
    const extra = await wait(() => document.querySelector('.chatpane .typing .typing-extra'), 60);
    if (!extra) return { ok: false, why: '按麥克風後狀態列沒有語音提示（要和打字中並列）：' + (document.querySelector('.typing')?.textContent || '').slice(0, 60) };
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
  const above = [...view.querySelectorAll('p')].find(p => /正在看|正在「/.test(p.textContent));
  if (above) return { ok: false, why: '終端區裡還有狀態文字：' + above.textContent.slice(0, 40) };
  // (b) 狀態列的文字（在視窗最下面，在訊息框的下方）
  const text = bar.textContent.trim();
  if (bar.getBoundingClientRect().top < msgBox.getBoundingClientRect().bottom - 1) return { ok: false, why: '狀態列沒有在訊息框下面' };
  if (kind === 'watch' && (/只能看|正在看/.test(text) || bar.classList.contains('typing-info'))) return { ok: false, why: '只看畫面時不該再有藍色狀態列（#1865）：' + text.slice(0, 60) };
  if (/只能看/.test(document.body.textContent)) return { ok: false, why: '畫面上還有「只能看」（#1865）' };
  if (kind === 'typing') {
    if (!/正在「.+」上「.+」打字/.test(text)) return { ok: false, why: '狀態列沒有打字中的文字：' + text.slice(0, 60) };
    if (!bar.classList.contains('typing-danger')) return { ok: false, why: '打字中的狀態列沒有醒目樣式（typing-danger）：' + bar.className };
    const cs = getComputedStyle(bar);
    if (cs.backgroundColor !== 'rgb(122, 13, 13)' || cs.color !== 'rgb(255, 255, 255)') return { ok: false, why: '打字中的狀態列不是深紅底白字：' + cs.backgroundColor + ' / ' + cs.color };
    if (![...bar.querySelectorAll('button')].some(b => b.textContent.includes('結束打字'))) return { ok: false, why: '打字中的狀態列沒有「結束打字」' };
  }
  // 窄視窗也不能把狀態文字截掉
  if (bar.scrollWidth > bar.clientWidth + 1) return { ok: false, why: '狀態列的文字被截掉：' + bar.scrollWidth + ' > ' + bar.clientWidth };
  // (c) 黑色畫面的左右和訊息框對齊，四周的間距都一樣（上＝和上一個元件、下＝和訊息框、左右＝和對話區邊緣）
  const S = screen.getBoundingClientRect(), M = msgBox.getBoundingClientRect(), P = pane.getBoundingClientRect();
  const prevEl = view.previousElementSibling;
  const prevBottom = prevEl ? prevEl.getBoundingClientRect().bottom : P.top;
  const lineSkin = document.documentElement.dataset.skin === 'line';   // LINE 外觀的輸入框本來就比黑色畫面寬一圈，左右對齊與間距一致只在另兩套檢查
  if (!lineSkin && (Math.abs(S.left - M.left) > 1 || Math.abs(S.right - M.right) > 1)) return { ok: false, why: '黑色畫面和訊息框沒有左右對齊：畫面 ' + [S.left, S.right].map(Math.round).join('~') + '、訊息框 ' + [M.left, M.right].map(Math.round).join('~') };
  const side = S.left - P.left, top = S.top - prevBottom, bottom = M.top - S.bottom;
  const gaps = '左 ' + side.toFixed(1) + '、上 ' + top.toFixed(1) + '、下 ' + bottom.toFixed(1) + '、右 ' + (P.right - S.right).toFixed(1);
  if (!(side > 0 && top > 0 && bottom > 0 && P.right - S.right > 0)) return { ok: false, why: '黑色畫面四周沒有間距：' + gaps };
  if (!lineSkin && (Math.abs(top - side) > 1 || Math.abs(bottom - side) > 1 || Math.abs((P.right - S.right) - side) > 1)) return { ok: false, why: '黑色畫面四周的間距不一致（要和訊息框一樣）：' + gaps };
  // (d) 沒有橫向溢出
  if (document.documentElement.scrollWidth > window.innerWidth + 1 || document.body.scrollWidth > window.innerWidth + 1) return { ok: false, why: '整頁橫向溢出：' + document.documentElement.scrollWidth + ' > ' + window.innerWidth };
  if (pane.scrollWidth > pane.clientWidth + 1 || view.scrollWidth > view.clientWidth + 1) return { ok: false, why: '對話區橫向溢出：對話區 ' + pane.scrollWidth + '/' + pane.clientWidth + '、終端區 ' + view.scrollWidth + '/' + view.clientWidth };
  // (e) 終端上方沒有「打字」按鈕（#1288 拿掉了）；輸入框的提示字與按鈕字換成打進終端的說法
  if (document.querySelector('.term-remote-switch')) return { ok: false, why: '終端上方的「打字」按鈕還在（應該拿掉）' };
  const ta2 = document.querySelector('.chatpane .compose-row textarea');
  if (!ta2 || !ta2.placeholder.includes(kind === 'typing' ? '會直接打進' : '送出即打字') || !ta2.placeholder.includes('demo')) return { ok: false, why: '終端畫面時輸入框的提示字不對：' + (ta2 ? ta2.placeholder : '') };
  const go2 = ta2.closest('form').querySelector('button[type=submit]');
  if (!go2 || go2.textContent.trim() !== '送出') return { ok: false, why: '終端畫面時按鈕不是「送出」：' + (go2 ? go2.textContent : '') };
  return { ok: true, why: '' };
})()`

// ---- 切分頁再切回來（電腦版）：終端要還在、有內容、不重新請求同意；離開超過寬限要在到期當下結束；打字要馬上結束 ----
export const DTERM_MEMBERS2 = [{ id: DTERM_NODE, name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: 'demo2', status: 'idle', cwd_label: 'demo2' }] }]
export const DTERM_ME2 = { winMode: 'merged', session: { v: 1, tabs: [{ id: DTERM_NODE + '/demo' }, { id: DTERM_NODE + '/demo2' }], active: { id: DTERM_NODE + '/demo' }, panel: { guide: '', setting: '' }, windows: [], panelWindows: [] } }
// switchback：開終端 → 切到第二個分頁 → 切回；expired：離開超過寬限；typeaway：打字中離開
export const DTERM_TAB_PROBES = {
  switchback: { dtermTab: { kind: 'switchback' } },
  expired: { dtermTab: { kind: 'expired' } },
  typeaway: { dtermTab: { kind: 'typeaway' } },
}

export const dtermTabProbeSource = ({ kind }) => `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async (fn, n = 60) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const kind = ${JSON.stringify(kind)};
  // 寬限（${TERM_GRACE_MS} 毫秒）在探測裡縮短：只換掉這個長度的計時，其他計時照舊
  if (kind === 'expired') { const real = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...a) => real(fn, ms === ${TERM_GRACE_MS} ? 400 : ms, ...a) }
  const calls = name => (globalThis.__smokeCalls || []).filter(c => c[0] === name).length;
  const vis = sel => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length > 0);
  const rowsOf = () => (vis('.term-view-screen .xterm-rows')[0] || {}).textContent || '';
  const barOf = () => (vis('.chatpane .typing')[0] || {}).textContent || '';
  const tabs = () => [...document.querySelectorAll('.ctab')];
  const entry = await wait(() => vis('.chatpane .actionbar button').find(b => (b.getAttribute('aria-label') || b.textContent || '').includes('終端')));
  if (!entry) return { ok: false, why: '按鈕列沒有「終端」' };
  entry.click();
  if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '終端畫面沒有出現假畫面的字：' + rowsOf().slice(0, 40) };
  if (tabs().length < 2) return { ok: false, why: '分頁不到兩個：' + tabs().length };
  if (kind === 'typeaway') {
    const ta = vis('.chatpane .compose-row textarea')[0];
    if (!ta) return { ok: false, why: '找不到下方的輸入框' };
    ta.value = 'ls'; ta.dispatchEvent(new Event('input'));
    await sleep(50);
    ta.closest('form').querySelector('button[type=submit]').click();
    if (!(await wait(() => barOf().includes('打字：')))) return { ok: false, why: '在輸入框按「送出」後狀態列沒出現打字中：' + barOf().slice(0, 60) };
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
    const again = vis('.chatpane .typing button').find(b => b.textContent.trim() === '重新看');
    if (!again) return { ok: false, why: '狀態列沒有「重新看」按鈕' };
    if (vis('.term-view-lost button').some(b => b.textContent.trim() === '再看一次')) return { ok: false, why: '終端區還有「再看一次」，和狀態列的「重新看」重複' };
    const goNow = () => (vis('.chatpane .compose-row button[type=submit]')[0] || {}).textContent || '';
    if (goNow().trim() !== '傳送') return { ok: false, why: '已結束、還沒按「重新看」時輸入框要退回「傳送」：' + goNow() };
    if ((vis('.chatpane .compose-row textarea')[0] || {}).placeholder?.includes('會直接打進')) return { ok: false, why: '已結束時提示字還是打進終端' };
    await sleep(800);
    if (calls('term_view_remote_start') !== starts) return { ok: false, why: '切回來自動重新發起了（要等本人按「重新看」）：start 次數 ' + starts + ' → ' + calls('term_view_remote_start') };
    if (barOf().includes('打字：') || vis('.term-remote-input').length) return { ok: false, why: '切回來還殘留打字：' + barOf().slice(0, 60) };
    again.click();
    if (!(await wait(() => calls('term_view_remote_start') === starts + 1))) return { ok: false, why: '按「重新看」沒有發起' };
    if (!(await wait(() => goNow().trim() === '送出'))) return { ok: false, why: '按「重新看」後輸入框沒有回到「送出」：' + goNow() };
  }
  if (kind === 'expired') {
    if (!(await wait(() => barOf().includes('已結束觀看（離開超過 5 分鐘）')))) return { ok: false, why: '切回來狀態列沒有「已結束觀看（離開超過 5 分鐘）」：' + barOf().slice(0, 60) };
    const again = vis('.chatpane .typing button').find(b => b.textContent.trim() === '重新看');
    if (!again) return { ok: false, why: '狀態列沒有「重新看」按鈕' };
    if (vis('.term-view-lost button').some(b => b.textContent.trim() === '再看一次')) return { ok: false, why: '終端區還有「再看一次」，和狀態列的「重新看」重複' };
    const goNow = () => (vis('.chatpane .compose-row button[type=submit]')[0] || {}).textContent || '';
    if (goNow().trim() !== '傳送') return { ok: false, why: '已結束、還沒按「重新看」時輸入框要退回「傳送」：' + goNow() };
    if ((vis('.chatpane .compose-row textarea')[0] || {}).placeholder?.includes('會直接打進')) return { ok: false, why: '已結束時提示字還是打進終端' };
    again.click();
    if (!(await wait(() => calls('term_view_remote_start') === starts + 1))) return { ok: false, why: '按「重新看」沒有重新發起' };
  }
  if (!(await wait(() => rowsOf().includes('測試通過')))) return { ok: false, why: '切回來後終端不見了或沒有內容：' + rowsOf().slice(0, 40) };
  const sc = vis('.term-view-screen .xterm-screen')[0];
  if (!sc || sc.clientWidth < 50) return { ok: false, why: '切回來後終端畫面寬度是 0（沒有重新排版）' };
  if (barOf().includes('只能看')) return { ok: false, why: '切回來後狀態列還寫著「只能看」：' + barOf().slice(0, 60) };
  if (kind === 'switchback' && calls('term_view_remote_start') !== starts) return { ok: false, why: '切回來又重新請求了一次（start 次數 ' + starts + ' → ' + calls('term_view_remote_start') + '）' };
  return { ok: true, why: '' };
})()`

// ---- 本機終端：分頁隱藏時暫停讀取（term_view_set），切回來補讀一幅再恢復 ----
// 假後台（smoke-lib 的 injectSource）會依 paused 停推假畫面、恢復時補推一幅，並記下推了幾幅（__smokeTv.sent）
export const LTERM_NODE = 'P'   // 假 Tauri 的 startup_info 裡這台的節點代號：夥伴在這台，才走本機看終端
export const LTERM_PARTNERS = { demo: 'p_000000000000000000d1', demo2: 'p_000000000000000000d2' }   // 本機看終端照夥伴代號認人
export const LTERM_MEMBERS = [{ id: LTERM_NODE, name: '測試機', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', partner_id: LTERM_PARTNERS.demo }, { name: 'demo2', status: 'idle', cwd_label: 'demo2', partner_id: LTERM_PARTNERS.demo2 }] }]
export const LTERM_ME = { winMode: 'merged', session: { v: 1, tabs: [{ id: LTERM_NODE + '/demo' }, { id: LTERM_NODE + '/demo2' }], active: { id: LTERM_NODE + '/demo' }, panel: { guide: '', setting: '' }, windows: [], panelWindows: [] } }
export const LTERM_PROBES = { pause: { ltermPause: true } }

export const ltermPauseProbeSource = () => `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async (fn, n = 60) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const sent = () => (globalThis.__smokeTv || {}).sent || 0;
  const sets = paused => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_set' && c[1] && c[1].paused === paused).length;
  const vis = sel => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length > 0);
  const rowsOf = () => (vis('.term-view-screen .xterm-rows')[0] || {}).textContent || '';
  const tabs = () => [...document.querySelectorAll('.ctab')];
  const entry = await wait(() => vis('.chatpane .actionbar button').find(b => (b.getAttribute('aria-label') || b.textContent || '').includes('終端')));
  if (!entry) return { ok: false, why: '按鈕列沒有「終端」' };
  entry.click();
  if (!(await wait(() => rowsOf().includes('測試通過') && sent() >= 3))) return { ok: false, why: '本機終端畫面沒有出現假畫面的字，或沒有持續收到畫面：' + rowsOf().slice(0, 40) + ' / 已推 ' + sent() };
  if (tabs().length < 2) return { ok: false, why: '分頁不到兩個：' + tabs().length };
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
  const sc = vis('.term-view-screen .xterm-screen')[0];
  if (!sc || sc.clientWidth < 50) return { ok: false, why: '切回來後終端畫面寬度是 0' };
  return { ok: true, why: '' };
})()`
