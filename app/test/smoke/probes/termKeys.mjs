// 冒煙探測「手機看終端按鍵區檢查」（probe.termKeys，#1512 B、#2737、#2738）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 用真的點擊與真的打字重演一輪登入：那台停在「選登入方式」→ 按鍵區出現第二列的數字鈕 1、2，按 ↓、Enter（第一次按會先開始打字，那台跳本人確認）、按數字鈕 2 →
// 畫面出現登入網址（被折成好幾列）→ 點第二列的網址長鈕在這台開 → 輸入框貼回 code 送出 → 那台只收到一次 Enter。
// 另外驗：複製畫面文字會把折行接回來；那台回報按鍵被拿掉時要告訴本人；按鍵區不橫向溢出、在輸入框上面。
// 版面（#2738，六欄）：第一列 ↑ ↓ Esc Enter 格寬相等、複製是兩格寬（圖示加「複製」兩字）；有第二列時複製是兩列高（2×2）、沒有第二列時是一列高（整塊只有一列高）；
// 第二列只在畫面上有編號選項（數字鈕，最多四個）或網址時才有，兩種同時有時數字優先；每格至少 40px；不橫向溢出；複製後的結果提示蓋在複製那一格上、不撐高整塊。
// 網址長鈕（#2737）：第二列左邊四格合併、高度至少 40px；字靠左、後面的東西靠最右邊；一個網址＝簡短網域加開新視窗圖示、點了直接在這台開；
// 兩個以上＝「多個連結」加網址個數（小圓框數字，2、3、4、8 個都驗；超過上限只算八個）、點了不直接開而是從下方滑出清單（每個網址一列，寫完整網域與路徑）、點哪一列才開哪個並收起清單，取消、點遮罩、系統返回鍵都能收（清單開著是一筆瀏覽記錄，返回鍵只關清單、記錄退回原本深度、還在同一個對話；這個情境的對話頁就是記錄的底，沒有名單那一層可以退，所以「再按一次才離開對話」不在這裡驗，由 test/ui/urls-sheet-back-2738.test.mjs 用真的導覽驗）；
// 完整網域加路徑放長按提示與讀屏說法、不顯示問號後面的內容、字裡沒有「登入」。寬度 390／360／320 各跑一輪（場景 m-term-keys、-360、-320）
// 超長又沒有空白的路徑（截到 80 字、結尾「…」後仍沒有空白）：清單那一列要換行，清單與列都不橫向溢出、字不超出列（320 寬也一樣）
// 探測原始碼是字串，裡面不寫反斜線（ESC、Enter 用 String.fromCharCode；規則運算式不用跳脫字元）
import { AT_JS, HISTORY_IDX_JS, M_COMPOSER_JS, NO_TA_GUARD_JS, NO_TERM_SWITCH_GUARD_JS, OK_END_JS, PAGE_OVERFLOW_JS, SLEEP_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'

const COLS = 60
export const TERMKEYS_LOGIN_URL = 'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&state=smoke-state-1512'
// 畫面上同時出現的網址（前四個是不同網域；後面六個同網域，湊到超過上限八個）
export const TERMKEYS_MORE_URLS = [
  'https://platform.claude.com/code/session_01AbCdEf', 'https://console.anthropic.com/settings/keys', 'https://claude.com/docs',
  ...Array.from({ length: 6 }, (_, i) => `https://claude.ai/code/session_0${i + 5}`),
]
// 路徑一百二十字、全是字母與數字（沒有空白，也沒有連字號、斜線、點）：清單那一列寫「網域加路徑」，截成 80 字（最後一個是「…」）。
// 這一長串裡只有開頭 claude.ai/ 那十個字的斜線後面可以斷行，其餘七十字（含結尾的「…」）沒有任何可斷行的地方，要靠 overflow-wrap:anywhere 才換得了行
export const TERMKEYS_LONG_PATH_URL = 'https://claude.ai/' + 'abcdefghij0123456789'.repeat(6)

export const termKeysProbeSource = () => `(async () => {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${HISTORY_IDX_JS}
  ${realJs(300)}
  const tap = async el => { el.scrollIntoView({ block: 'nearest' }); await sleep(80); await real({ click: at(el) }) };
  ${pollJs('wait', 80)}
  const CR = String.fromCharCode(13), ESC = String.fromCharCode(27), NL = String.fromCharCode(13, 10), CURSOR = String.fromCharCode(10095);
  const COLS = ${COLS};
  const LOGIN = ${JSON.stringify(TERMKEYS_LOGIN_URL)};
  const ALL = [LOGIN, ...${JSON.stringify(TERMKEYS_MORE_URLS)}];
  const LONGP = ${JSON.stringify(TERMKEYS_LONG_PATH_URL)};
  const fullOf = u => u.replace('https://', '').split('?')[0];
  // 打字開始前的本人確認（外殼）：直接通過
  globalThis.AsnAndroid = Object.assign(globalThis.AsnAndroid || {}, { confirmWithToken(id) { setTimeout(() => globalThis.__asnConfirmViewer && globalThis.__asnConfirmViewer(id, 'ok'), 30) } });
  // 複製：記下來（無頭瀏覽器的剪貼簿不一定能用）
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { globalThis.__copied = t } } }) } catch (e) { return { ok: false, why: '換不掉剪貼簿：' + e.message } }
  const frame = (rows, extra) => { for (const fn of ((globalThis.__smokeListeners || {})['term-view-remote-frame'] || [])) fn({ event: 'term-view-remote-frame', payload: { id: 'v1', text: rows.join(NL), meta: Object.assign({ cursor_x: 2, cursor_y: 3, cols: COLS, rows: 40 }, extra || {}) } }) };
  const inputs = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_input').map(c => c[1] || {});
  const opens = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'open_link');
  const rect = el => el.getBoundingClientRect();
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  const q = sel => [...document.querySelectorAll(sel)].filter(vis);
  const longBtn = () => q('.m-term-keys .m-term-login')[0];
  const sheet = () => q('.m-ops-panel').find(p => (p.querySelector('.m-ops-h')?.textContent || '') === '要開哪個連結？');
  // 按鍵區的版面（#2738、#2737）：回問題說明，空字串＝沒問題。nums＝第二列有幾顆數字鈕；long＝第二列是不是網址長鈕（兩者不會同時有）
  const layoutBad = (nums, long) => {
    const box = document.querySelector('.m-term-keys'), br = rect(box);
    const keys = q('.m-term-keys .m-term-key:not(.m-term-sub)'), copy = q('.m-term-keys .m-term-copy')[0], subs = q('.m-term-keys .m-term-sub');
    const nSub = nums + (long ? 1 : 0);
    if (keys.length !== 4) return '第一列要四顆鍵，實際 ' + keys.length;
    if (!copy) return '找不到複製鈕';
    if (subs.length !== nSub) return '第二列應該有 ' + nSub + ' 格，實際 ' + subs.length;
    const k0 = rect(keys[0]), w0 = k0.width, gap = rect(keys[1]).left - k0.right, c = rect(copy);
    for (const k of keys) { const r = rect(k); if (!near(r.width, w0, 0.6)) return '第一列各格格寬不相等：' + k.textContent.trim() + ' ' + r.width + ' 對 ' + w0; if (r.height < 39.5) return '按鍵太矮不好按：' + k.textContent.trim() + ' ' + r.height; if (!near(r.top, k0.top, 0.5)) return '第一列沒有對齊' }
    if (!near(c.width, 2 * w0 + gap, 1)) return '複製鈕寬度要是兩格（' + Math.round(2 * w0 + gap) + '），實際 ' + Math.round(c.width);
    if (!near(c.left, rect(keys[3]).right + gap, 1) || !near(c.top, k0.top, 0.5)) return '複製鈕要接在 Enter 右邊、和第一列同高度';
    if (!near(c.right, br.right - 6, 1.5)) return '複製鈕右邊沒有切齊按鍵區';
    if (nSub === 0) {
      if (!near(c.height, k0.height, 1)) return '沒有第二列時複製鈕要是一列高：' + Math.round(c.height) + ' 對 ' + Math.round(k0.height);
      if (!near(br.height, k0.height + 9, 1.5)) return '沒有第二列時整塊只能有一列高：' + Math.round(br.height) + ' 對 ' + Math.round(k0.height + 9);
    } else {
      const span = long ? 1 : nums === 2 ? 3 : nums === 3 ? 2 : 1;
      if (span > 1) {
        if (!near(c.height, k0.height, 1)) return '第二列放寬時複製鈕只佔第一列高：' + Math.round(c.height) + ' 對 ' + Math.round(k0.height);
      } else if (!near(c.height, 2 * k0.height + 4, 1.5)) return '有第二列時複製鈕要是兩列高：' + Math.round(c.height) + ' 對 ' + Math.round(2 * k0.height + 4);
      if (!near(br.height, 2 * k0.height + 4 + 9, 1.5)) return '有第二列時整塊的高度不對：' + Math.round(br.height);
      if (long) {
        const s = subs[0], r = rect(s);
        if (!s.classList.contains('m-term-login')) return '第二列應該是網址長鈕';
        if (!near(r.width, 4 * w0 + 3 * gap, 1)) return '網址長鈕寬度要是四格加三個間距（' + Math.round(4 * w0 + 3 * gap) + '），實際 ' + Math.round(r.width);
        if (!near(r.left, k0.left, 0.6)) return '網址長鈕要從第一格的左邊起：' + Math.round(r.left) + ' 對 ' + Math.round(k0.left);
        if (r.height < 39.5 || !near(r.top, k0.top + k0.height + 4, 1)) return '網址長鈕太矮或位置不對：' + Math.round(r.height) + '、上緣 ' + Math.round(r.top);
        if (r.right > c.left || r.right > br.right) return '網址長鈕蓋到複製鈕或溢出';
      } else {
        for (let i = 0; i < subs.length; i++) {
          const r = rect(subs[i]), cell = w0 + gap;
          if (!near(r.width, span * w0 + (span - 1) * gap, 0.8) || !near(r.left, k0.left + i * span * cell, 0.8)) return '第二列第 ' + (i + 1) + ' 顆要佔 ' + span + ' 格並依序排開（寬 ' + Math.round(span * w0 + (span - 1) * gap) + '、左緣 ' + Math.round(k0.left + i * span * cell) + '），實際寬 ' + Math.round(r.width) + '、左緣 ' + Math.round(r.left) + '：' + subs[i].textContent.trim();
          if (r.height < 39.5 || !near(r.top, k0.top + k0.height + 4, 1)) return '第二列第 ' + (i + 1) + ' 格太矮或位置不對：' + subs[i].textContent.trim() + ' ' + Math.round(r.height);
          if (r.right > br.right + 0.5 || (span === 1 && r.right > c.left)) return '第二列蓋到複製鈕或溢出：' + subs[i].textContent.trim();
        }
      }
    }
    if (box.scrollWidth > box.clientWidth + 1) return '按鍵區橫向溢出';
    for (const b of q('.m-term-keys button')) {
      const r = rect(b), cs = getComputedStyle(b);
      if (r.width < 39.5 || r.height < 39.5) return '有按鈕小於 40px：' + b.textContent.trim() + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
      if (cs.color === 'rgb(26, 95, 180)' || cs.borderTopColor === 'rgb(155, 184, 224)') return '還有寫死的藍色：' + b.textContent.trim();
    }
    return '';
  };
  // 複製鈕：圖示加「複製」兩字都看得見、放得下；讀屏說法與長按提示仍是完整的「複製畫面文字」
  const copyBad = () => {
    const b = q('.m-term-keys .m-term-copy')[0];
    if (!b) return '找不到複製鈕';
    const ic = b.querySelector('svg.lic[data-icon="copy"]');
    if (!ic) return '複製鈕裡沒有複製圖示';
    const icr = rect(ic);
    if (icr.width < 20 || icr.height < 20 || getComputedStyle(ic).display === 'none') return '複製圖示看不見或太小：' + Math.round(icr.width) + '×' + Math.round(icr.height);
    if (b.textContent.trim() !== '複製') return '複製鈕上要寫「複製」兩字：' + JSON.stringify(b.textContent);
    if (b.getAttribute('aria-label') !== '複製畫面文字' || b.title !== '複製畫面文字') return '複製鈕的讀屏說法與長按提示要是「複製畫面文字」：' + b.getAttribute('aria-label') + ' / ' + b.title;
    if (b.scrollWidth > b.clientWidth + 1) return '複製鈕的圖示加字放不下（被切掉）：' + b.scrollWidth + ' 對 ' + b.clientWidth;
    const br = rect(b), txt = document.createRange(); txt.selectNodeContents(b); const tr = txt.getBoundingClientRect();
    if (tr.left < br.left || tr.right > br.right) return '複製鈕的內容超出鈕外：' + Math.round(tr.left) + '～' + Math.round(tr.right) + ' 對 ' + Math.round(br.left) + '～' + Math.round(br.right);
    return '';
  };
  // 網址長鈕的內容：寫的字、後面的圖示或徽章要放得下、不被切掉
  const longFitBad = () => {
    const b = longBtn(), br = rect(b), lab = b.querySelector('span'), tail = b.querySelector('.m-term-count, svg.lic[data-icon="external"]');
    if (!tail) return '網址長鈕後面沒有圖示也沒有個數';
    if (b.scrollWidth > b.clientWidth + 1) return '網址長鈕的內容放不下（被切掉）：' + b.scrollWidth + ' 對 ' + b.clientWidth;
    if (lab.scrollWidth > lab.clientWidth + 1) return '網址長鈕的字被截成省略號：' + lab.textContent;
    const tr = rect(tail), lr = rect(lab);
    if (tr.left < lr.right - 0.5 || tr.right > br.right - 1 || tr.width < 8) return '網址長鈕後面的圖示或個數位置不對：' + Math.round(tr.left) + '～' + Math.round(tr.right) + '，鈕 ' + Math.round(br.left) + '～' + Math.round(br.right);
    // 字靠左、圖示或個數靠最右邊（離鈕的右緣只隔內距）
    const gapR = br.right - tr.right, gapL = lr.left - br.left;
    if (gapR < 6 || gapR > 20) return '圖示或個數要靠長鈕的最右邊（離右緣 6～20px）：' + Math.round(gapR);
    if (gapL < 6 || gapL > 20) return '長鈕的字要靠左邊（離左緣 6～20px）：' + Math.round(gapL);
    return '';
  };
  // 畫面上出現 n 個網址（每個一列，登入網址太長會被折成好幾列）
  const urlRows = u => { if (u.length <= COLS) return [u]; const p = []; for (let i = 0; i < u.length; i += COLS) p.push(u.slice(i, i + COLS)); return p };
  const showUrls = async n => { frame(['Links:', ...ALL.slice(0, n).flatMap(urlRows), '', 'Paste code here if prompted >']); return await wait(() => { const b = longBtn(); return b && (n === 1 ? !b.querySelector('.m-term-count') : (b.querySelector('.m-term-count')?.textContent || '').trim() === String(Math.min(n, 8))) ? b : null }) };
  const closed = async () => await wait(() => !sheet());
  // 清單開著是一筆瀏覽記錄（#2738，同用量抽屜）：開＝記錄多一筆且那筆是網址清單層；收起（取消、點遮罩、系統返回鍵、點某一列、網址變少）都把那一筆退掉，還停在同一個對話
  const onChat = () => !!document.querySelector('.m-chat .chatpane') && !!document.querySelector('.m-term-keys');
  const sheetOpenBad = (base, how) => {
    if (idx() !== base + 1) return how + '：開清單後記錄深度是 ' + idx() + '，應該多一筆（' + (base + 1) + '）';
    if (!history.state || history.state.sheet !== 'urls') return how + '：開清單的那筆記錄不是網址清單層：' + JSON.stringify(history.state);
    return '';
  };
  const sheetClosedBad = async (base, how) => {
    await sleep(300);
    if (sheet() || document.querySelector('.m-ops')) return how + '：清單沒有收起';
    if (idx() !== base) return how + '：記錄深度是 ' + idx() + '，應該回到 ' + base + '（' + (idx() > base ? '殘留了一筆' : '多退了一筆，離開了對話') + '）';
    if (!onChat()) return how + '：離開了原本的對話';
    if (!history.state || history.state.sheet) return how + '：記錄還停在浮層：' + JSON.stringify(history.state);
    return '';
  };
  var bad = '';
  // 終端的切換鈕：一般外觀在下方圖示列，LINE 外觀在標頭
  const sw = await wait(() => [...document.querySelectorAll('.m-term-switch, .m-head-term')].find(vis));
  ${NO_TERM_SWITCH_GUARD_JS}
  await tap(sw);
  if (!(await wait(() => (document.querySelector('.term-view-screen .xterm-rows')?.textContent || '').includes('測試通過')))) return { ok: false, why: '終端畫面沒有出現假畫面的字' };
  // 那台停在選登入方式：畫面上有兩個編號選項，第二列放數字鈕 1、2
  const menu = ['Select login method:', '', ' ' + CURSOR + ' 1. Claude account with subscription', '   2. Anthropic Console account', '', 'Enter to confirm'];
  frame(menu);
  const keys = await wait(() => { const ks = q('.m-term-keys .m-term-key:not(.m-term-sub)'); return ks.length === 4 ? ks : null });
  if (!keys) return { ok: false, why: '按鍵區第一列沒有四顆鍵' };
  const labels = keys.map(k => k.textContent.trim());
  if (labels.join(',') !== '↑,↓,Esc,Enter') return { ok: false, why: '按鍵區第一列的字不對：' + labels.join(',') };
  if (q('.m-term-keys .m-term-key').length !== 6) return { ok: false, why: '有兩個編號選項時第二列應該是數字鈕 1、2，按鍵共六顆，實際 ' + q('.m-term-keys .m-term-key').length };
  if (q('.m-term-keys .m-term-key').some(k => k.disabled)) return { ok: false, why: '看終端（可以打字）時按鍵不該是停用的' };
  const byLabel = l => q('.m-term-keys .m-term-key').find(k => k.textContent.trim() === l);
  const subLabels = q('.m-term-keys .m-term-sub').map(k => k.textContent.trim()).join(',');
  if (subLabels !== '1 Claude account with subscription,2 Anthropic Console account') return { ok: false, why: '第二列的數字鈕不對：' + subLabels };
  const bad0 = layoutBad(2, false); if (bad0) return { ok: false, why: '有編號選項時，' + bad0 };
  if (longBtn()) return { ok: false, why: '有編號選項時第二列只放數字鈕，不該有網址長鈕' };
  for (const n of [3, 4]) {
    const more = ['Do you want to proceed?', '', ' ' + CURSOR + ' 1. Yes', ...Array.from({ length: n - 1 }, (_, i) => '   ' + (i + 2) + '. ' + (i === n - 2 ? 'No' : 'Yes, and allow ' + (i + 2))), '', 'Esc to cancel'];
    frame(more);
    if (!(await wait(() => q('.m-term-keys .m-term-sub').length === n))) return { ok: false, why: n + ' 個編號選項時第二列應該有 ' + n + ' 顆數字鈕，實際 ' + q('.m-term-keys .m-term-sub').length };
    const badn = layoutBad(n, false); if (badn) return { ok: false, why: n + ' 個編號選項時，' + badn };
  }
  frame(menu);
  if (!(await wait(() => q('.m-term-keys .m-term-sub').length === 2))) return { ok: false, why: '換回兩個編號選項後第二列沒有回到兩顆' };
  // 按 ↓：還沒在打字 → 先開始（本人確認）→ 那台開始送畫面才算開始打字 → 這時才送。假那台一直送同一幅
  globalThis.__tkBefore = (globalThis.__smokeCalls || []).length;
  await tap(byLabel('↓'));
  if (!(await wait(() => { frame(menu); return inputs().some(a => a.data === ESC + '[B') }))) return { ok: false, why: '按 ↓ 沒有送出向下鍵（送出的：' + JSON.stringify(inputs().map(a => a.data)) + '；按了之後呼叫過：' + (globalThis.__smokeCalls || []).slice(globalThis.__tkBefore).map(c => c[0] + (c[0] === 'term_view_remote_start' ? JSON.stringify(c[1]) : '')).join(',') + '；本人確認：' + JSON.stringify(globalThis.__smokeConfirms || []) + '；狀態列：' + (document.querySelector('.m-chat .typing')?.textContent || '').slice(0, 60) + '）' };
  const starts = (globalThis.__smokeCalls || []).filter(c => c[0] === 'term_view_remote_start' && c[1] && c[1].scope === 'input');
  if (starts.length !== 1) return { ok: false, why: '第一次按鍵應該開始打字一次，實際 ' + starts.length };
  await tap(byLabel('Enter'));
  if (!(await wait(() => inputs().filter(a => a.data === CR).length === 1))) return { ok: false, why: '按 Enter 沒有送出' };
  if (inputs().some(a => a.paste)) return { ok: false, why: '按鍵不能走貼上模式' };
  // 第二列的數字鈕真的送出數字本身（走同一條打字的路）
  await tap(q('.m-term-keys .m-term-sub').find(k => k.textContent.trim() === '2 Anthropic Console account'));
  if (!(await wait(() => inputs().some(a => a.data === '2' && !a.paste)))) return { ok: false, why: '按數字鈕 2 沒有送出數字 2：' + JSON.stringify(inputs().map(a => a.data)) };
  // 一般的畫面（沒有編號選項也沒有網址）：整個第二列不出現，複製只有一列高、整塊只有一列高；複製鈕是圖示加「複製」
  frame(['● 好的，已經改完了。', '', '  1. 先看設定', '  2. 再跑測試', '', '? for shortcuts']);
  if (!(await wait(() => q('.m-term-keys .m-term-sub').length === 0))) return { ok: false, why: '一般畫面不該有第二列（回答裡的編號清單、底下有輸入框，不算選項）' };
  const bad1 = layoutBad(0, false); if (bad1) return { ok: false, why: '沒有第二列時，' + bad1 };
  const cbad1 = copyBad(); if (cbad1) return { ok: false, why: '沒有第二列時，' + cbad1 };
  // 畫面出現登入網址，被折成好幾列：第二列放一個網址長鈕
  const parts = urlRows(LOGIN);
  const loginRows = ['Browser didn' + String.fromCharCode(39) + 't open? Use the url below to sign in:', '', ...parts, '', 'Paste code here if prompted >'];
  frame(loginRows);
  const link = await wait(() => longBtn());
  if (!link) return { ok: false, why: '畫面有網址，但沒有網址長鈕' };
  // #2737：一個網址＝格子上寫簡短網域加開新視窗圖示；完整網域加路徑在長按提示與讀屏說法，問號後面的不顯示；畫面上的網址不一定是登入用的，字不假設用途
  if (link.textContent.trim() !== 'claude.ai') return { ok: false, why: '網址長鈕上要寫簡短網域（claude.ai），不放箭頭字元或個數：' + JSON.stringify(link.textContent) };
  const ext = link.querySelector('svg.lic[data-icon="external"]');
  if (!ext) return { ok: false, why: '一個網址時長鈕後面要有開新視窗圖示' };
  const er = rect(ext);
  if (er.width < 14 || er.height < 14 || getComputedStyle(ext).display === 'none') return { ok: false, why: '開新視窗圖示看不見或太小：' + Math.round(er.width) + '×' + Math.round(er.height) };
  if (link.querySelector('.m-term-count')) return { ok: false, why: '一個網址時不該有個數' };
  const wantAria = '開啟網址：claude.ai/oauth/authorize';
  if (link.getAttribute('aria-label') !== wantAria || link.title !== wantAria || link.title.includes('?')) return { ok: false, why: '網址長鈕的讀屏說法與長按提示要是「' + wantAria + '」（完整網域加路徑、不含問號後面）：' + link.title + ' / ' + link.getAttribute('aria-label') };
  if ((link.textContent + link.title + (link.getAttribute('aria-label') || '')).includes('登入')) return { ok: false, why: '網址長鈕不能假設是登入用：' + link.textContent };
  const bad2 = layoutBad(0, true); if (bad2) return { ok: false, why: '一個網址時，' + bad2 };
  const fit1 = longFitBad(); if (fit1) return { ok: false, why: '一個網址時，' + fit1 };
  const cbad2 = copyBad(); if (cbad2) return { ok: false, why: '一個網址時，' + cbad2 };
  const open0 = opens().length;
  await tap(link);
  if (!(await wait(() => opens().length === open0 + 1))) return { ok: false, why: '點了網址長鈕沒有在這台開' };
  if (opens()[open0][1].url !== LOGIN) return { ok: false, why: '開的網址不是完整的網址（折行沒接回）：' + String(opens()[open0][1].url).slice(0, 80) };
  await sleep(300);
  if (sheet() || document.querySelector('.m-ops')) return { ok: false, why: '一個網址是直接開，不該出現清單' };
  // 兩個以上：字寫「多個連結」、後面是網址個數的數字徽章（2、3、4、8；超過上限八個的只算八個）；沒有開新視窗圖示、沒有「N 個連結」的字
  for (const n of [2, 3, 4, 8, 10]) {
    const shown = Math.min(n, 8), b = await showUrls(n);
    if (!b) return { ok: false, why: n + ' 個網址時，網址長鈕沒有出現個數徽章 ' + shown + '：' + (longBtn()?.textContent || '沒有長鈕') };
    const label = b.querySelector('span:first-child').textContent.trim(), badge = b.querySelector('.m-term-count');
    if (label !== '多個連結') return { ok: false, why: n + ' 個網址時長鈕左邊要寫「多個連結」：' + JSON.stringify(label) };
    if (badge.textContent.trim() !== String(shown)) return { ok: false, why: n + ' 個網址時徽章要是網址個數 ' + shown + '：' + badge.textContent };
    if (/[0-9] 個連結/.test(b.textContent) || b.textContent.includes('個連結：')) return { ok: false, why: '長鈕上不能寫「N 個連結」：' + b.textContent };
    if (b.querySelector('svg.lic[data-icon="external"]')) return { ok: false, why: n + ' 個網址時長鈕上不放開新視窗圖示' };
    const wantMany = '開啟連結清單（' + shown + ' 個）';
    if (b.getAttribute('aria-label') !== wantMany || b.title !== wantMany) return { ok: false, why: n + ' 個網址時讀屏說法與長按提示要是「' + wantMany + '」：' + b.getAttribute('aria-label') + ' / ' + b.title };
    if (b.textContent.includes('登入')) return { ok: false, why: '長鈕不能假設是登入用' };
    const badn = layoutBad(0, true); if (badn) return { ok: false, why: n + ' 個網址時，' + badn };
    const fitn = longFitBad(); if (fitn) return { ok: false, why: n + ' 個網址時，' + fitn };
    const cbadn = copyBad(); if (cbadn) return { ok: false, why: n + ' 個網址時，' + cbadn };
  }
  // 兩個以上：點了不直接開，從下方滑出清單；一列一個網址（寫完整網域與路徑）；點哪一列才開那個並收起清單
  await showUrls(3);
  const open1 = opens().length;
  const base = idx();
  if (!onChat()) return { ok: false, why: '開清單之前就不在對話頁上' };
  await tap(longBtn());
  const sh = await wait(() => sheet());
  if (!sh) return { ok: false, why: '三個網址時點長鈕沒有滑出清單' };
  const openBad1 = sheetOpenBad(base, '三個網址'); if (openBad1) return { ok: false, why: openBad1 };
  if (opens().length !== open1) return { ok: false, why: '兩個以上網址時點長鈕不能直接開：開了 ' + (opens().length - open1) + ' 個' };
  const rows = [...sh.querySelectorAll('.m-ops-item')];
  if (rows.length !== 3) return { ok: false, why: '三個網址清單應該有三列，實際 ' + rows.length };
  rows.forEach((r, i) => { if (bad === '' && r.querySelector('.m-opt-t').textContent.trim() !== fullOf(ALL[i])) bad = '清單第 ' + (i + 1) + ' 列要寫完整網域與路徑（' + fullOf(ALL[i]) + '）：' + r.textContent.trim() });
  if (bad) return { ok: false, why: bad };
  if (rows.some(r => r.textContent.includes('?') || r.textContent.includes('https') || r.textContent.includes('登入'))) return { ok: false, why: '清單裡不顯示問號後面的內容、通訊協定與登入字樣：' + rows.map(r => r.textContent.trim()).join(' | ') };
  if (rows.some(r => rect(r).height < 39.5)) return { ok: false, why: '清單的列太矮不好按' };
  const sr = rect(sh), mask = sh.closest('.m-ops');
  if (!mask || getComputedStyle(mask).position !== 'fixed' || !near(sr.bottom, innerHeight, 1.5) || sr.left < -0.5 || sr.right > innerWidth + 0.5) return { ok: false, why: '清單要貼在畫面最下方、不超出左右：下緣 ' + Math.round(sr.bottom) + ' 對 ' + innerHeight };
  if (sh.querySelector('.m-ops-h').textContent.trim() !== '要開哪個連結？' || !sh.querySelector('.m-ops-cancel') || sh.querySelector('.m-ops-cancel').textContent.trim() !== '取消') return { ok: false, why: '清單要有標題「要開哪個連結？」與取消鈕' };
  await tap(rows[1]);
  if (!(await wait(() => opens().length === open1 + 1))) return { ok: false, why: '點清單第二列沒有開網址' };
  if (opens()[open1][1].url !== ALL[1]) return { ok: false, why: '點清單第二列開錯網址：' + opens()[open1][1].url + ' 對 ' + ALL[1] };
  if (!(await closed())) return { ok: false, why: '點清單的某一列開了網址後，清單要收起' };
  const rowBad = await sheetClosedBad(base, '點清單某一列後'); if (rowBad) return { ok: false, why: rowBad };
  if (opens().length !== open1 + 1) return { ok: false, why: '點清單某一列後網址只該開一次：實際多了 ' + (opens().length - open1) + ' 個' };
  // 取消、點遮罩、系統返回鍵都能收（記錄退一筆、還在同一個對話），而且都不會開網址
  const open2 = opens().length;
  await tap(longBtn()); if (!(await wait(() => sheet()))) return { ok: false, why: '再次點長鈕沒有滑出清單' };
  const openBad2 = sheetOpenBad(base, '第二次開'); if (openBad2) return { ok: false, why: openBad2 };
  await tap(sheet().querySelector('.m-ops-cancel'));
  if (!(await closed())) return { ok: false, why: '按取消清單沒有收起' };
  const cancelBad = await sheetClosedBad(base, '按取消後'); if (cancelBad) return { ok: false, why: cancelBad };
  await tap(longBtn()); const sh2 = await wait(() => sheet()); if (!sh2) return { ok: false, why: '點長鈕沒有滑出清單（點遮罩前）' };
  const pr2 = rect(sh2); if (pr2.top < 12) return { ok: false, why: '清單佔滿整個畫面，沒有遮罩可以點：上緣 ' + Math.round(pr2.top) };
  await real({ click: [Math.round(innerWidth / 2), Math.max(4, Math.round(pr2.top / 2))] });
  if (!(await closed())) return { ok: false, why: '點遮罩清單沒有收起' };
  const maskBad = await sheetClosedBad(base, '點遮罩後'); if (maskBad) return { ok: false, why: maskBad };
  // 系統返回鍵（實機的返回鍵就是 history.back）：只關清單、留在同一個對話；沒有 Esc（手機沒有這個鍵）
  await tap(longBtn()); if (!(await wait(() => sheet()))) return { ok: false, why: '點長鈕沒有滑出清單（按返回鍵前）' };
  const openBad3 = sheetOpenBad(base, '按返回鍵前'); if (openBad3) return { ok: false, why: openBad3 };
  history.back();
  if (!(await closed())) return { ok: false, why: '按系統返回鍵清單沒有收起' };
  const backBad = await sheetClosedBad(base, '按系統返回鍵後'); if (backBad) return { ok: false, why: backBad };
  if (opens().length !== open2) return { ok: false, why: '取消、點遮罩、系統返回鍵都不該開網址：多開了 ' + (opens().length - open2) + ' 個' };
  // 清單開著、畫面上的網址變成不到兩個：清單自己收起（記錄也退掉）
  await tap(longBtn()); if (!(await wait(() => sheet()))) return { ok: false, why: '點長鈕沒有滑出清單（網址變少前）' };
  frame(loginRows);
  if (!(await closed())) return { ok: false, why: '畫面上網址變成一個時，清單要自己收起' };
  const fewBad = await sheetClosedBad(base, '網址變少自動收起後'); if (fewBad) return { ok: false, why: fewBad };
  // 最多八個網址的清單（上限）：八列、貼在畫面下方、清單比畫面高時可以捲動；點最後一列開第八個
  await showUrls(10);
  const open3 = opens().length;
  await tap(longBtn());
  const sh8 = await wait(() => sheet());
  if (!sh8) return { ok: false, why: '八個網址時點長鈕沒有滑出清單' };
  const rows8 = [...sh8.querySelectorAll('.m-ops-item')], r8 = rect(sh8);
  if (rows8.length !== 8) return { ok: false, why: '超過上限只列前八個：清單有 ' + rows8.length + ' 列' };
  if (rows8.map(r => r.querySelector('.m-opt-t').textContent.trim()).join(',') !== ALL.slice(0, 8).map(fullOf).join(',')) return { ok: false, why: '八列的字不對：' + rows8.map(r => r.textContent.trim()).join(' | ') };
  if (r8.top < 0 || r8.bottom > innerHeight + 1.5 || (sh8.scrollHeight > sh8.clientHeight + 1 && getComputedStyle(sh8).overflowY !== 'auto')) return { ok: false, why: '八列的清單超出畫面且不能捲動：上緣 ' + Math.round(r8.top) + '、下緣 ' + Math.round(r8.bottom) };
  const last = rows8[7]; last.scrollIntoView({ block: 'nearest' }); await sleep(120);
  const lr = rect(last); if (lr.top < r8.top - 1 || lr.bottom > r8.bottom + 1) return { ok: false, why: '第八列捲動後仍看不到' };
  await tap(last);
  if (!(await wait(() => opens().length === open3 + 1))) return { ok: false, why: '點清單第八列沒有開網址' };
  if (opens()[open3][1].url !== ALL[7]) return { ok: false, why: '點清單第八列開錯網址：' + opens()[open3][1].url + ' 對 ' + ALL[7] };
  if (!(await closed())) return { ok: false, why: '點第八列後清單要收起' };
  const row8Bad = await sheetClosedBad(base, '點第八列後'); if (row8Bad) return { ok: false, why: row8Bad };
  // 超長又沒有空白的路徑（截到 80 字、結尾「…」後仍沒有空白）：清單那一列要換行；清單與列都不橫向溢出、字不超出列（320 寬也一樣）
  frame(['Links:', ...urlRows(LONGP), ALL[1], '', 'Paste code here if prompted >']);
  if (!(await wait(() => (longBtn()?.querySelector('.m-term-count')?.textContent || '').trim() === '2'))) return { ok: false, why: '超長路徑：畫面上應該有兩個網址：' + (longBtn()?.textContent || '沒有長鈕') };
  await tap(longBtn());
  const shL = await wait(() => sheet());
  if (!shL) return { ok: false, why: '超長路徑：點長鈕沒有滑出清單' };
  const rowsL = [...shL.querySelectorAll('.m-ops-item')];
  if (rowsL.length !== 2) return { ok: false, why: '超長路徑：清單應該有兩列，實際 ' + rowsL.length };
  const longTxt = rowsL[0].querySelector('.m-opt-t').textContent.trim();
  if (longTxt.length !== 80 || longTxt.slice(-1) !== String.fromCharCode(8230) || longTxt.indexOf(' ') >= 0) return { ok: false, why: '超長路徑：第一列要是截到 80 字、結尾「…」、沒有空白的一長串字，實際 ' + longTxt.length + ' 字：' + longTxt };
  const longEl = rowsL[0].querySelector('.m-opt-t');
  const slr = rect(shL), li = rect(rowsL[0]), lt = rect(longEl);
  const where = '清單 ' + Math.round(slr.left) + '～' + Math.round(slr.right) + '、列 ' + Math.round(li.left) + '～' + Math.round(li.right) + '、字 ' + Math.round(lt.left) + '～' + Math.round(lt.right) + '、畫面寬 ' + innerWidth;
  if (shL.scrollWidth > shL.clientWidth + 1) return { ok: false, why: '超長路徑：清單被撐得橫向溢出：' + shL.scrollWidth + ' 對 ' + shL.clientWidth };
  for (const r of rowsL) if (r.scrollWidth > r.clientWidth + 1) return { ok: false, why: '超長路徑：清單的列橫向溢出（內容比列寬）：' + r.scrollWidth + ' 對 ' + r.clientWidth };
  if (longEl.scrollWidth > longEl.clientWidth + 1) return { ok: false, why: '超長路徑：字的元素自己被撐出去（內容比元素寬）：' + longEl.scrollWidth + ' 對 ' + longEl.clientWidth };
  if (lt.right > li.right + 0.5 || lt.left < li.left - 0.5 || li.right > slr.right + 0.5 || li.left < slr.left - 0.5 || slr.right > innerWidth + 0.5 || slr.left < -0.5) return { ok: false, why: '超長路徑：字或列超出了清單或畫面：' + where };
  // 用文字框的行框看（Range 的矩形）：丟掉寬或高是 0 的（換行處的空框），每一行的右緣都不能超出列，而且字真的換成了兩行以上（不然上面的斷言沒有測到東西）。
  // 行數用最上與最下兩個行框的上緣差除以行高、四捨五入再加一算：結尾的「…」若走不同的字型，上緣可能差 1px，不能因此被當成多一行
  const lineRange = document.createRange(); lineRange.selectNodeContents(longEl);
  const boxes = [...lineRange.getClientRects()].filter(r => r.width > 0 && r.height > 0);
  if (boxes.length === 0) return { ok: false, why: '超長路徑：量不到字的行框，這條斷言沒有測到東西' };
  const outBox = boxes.find(r => r.right > li.right + 0.5);
  if (outBox) return { ok: false, why: '超長路徑：有一行字超出了列的右緣：行框右緣 ' + Math.round(outBox.right) + ' 對列 ' + Math.round(li.right) };
  const tops = boxes.map(r => r.top), lineH = Math.min(...boxes.map(r => r.height));
  const lineCount = Math.round((Math.max(...tops) - Math.min(...tops)) / lineH) + 1;
  if (lineCount < 2) return { ok: false, why: '超長路徑沒有換成兩行以上（只有 ' + lineCount + ' 行），這條斷言沒有測到東西' };
  await tap(shL.querySelector('.m-ops-cancel'));
  if (!(await closed())) return { ok: false, why: '超長路徑：按取消清單沒有收起' };
  const longBad = await sheetClosedBad(base, '超長路徑的清單按取消後'); if (longBad) return { ok: false, why: longBad };
  // 數字與網址同時在畫面上：數字優先，第二列只放數字、網址不放
  frame(['Open https://claude.ai/code/session_01AbCd ?', ' ' + CURSOR + ' 1. Yes', '   2. No', '', 'Esc to cancel']);
  if (!(await wait(() => q('.m-term-keys .m-term-sub').length === 2 && q('.m-term-keys .m-term-login').length === 0))) return { ok: false, why: '數字與網址同時有時要只放數字：數字 ' + q('.m-term-keys .m-term-key.m-term-sub').length + '、網址 ' + q('.m-term-keys .m-term-login').length };
  const bad5 = layoutBad(2, false); if (bad5) return { ok: false, why: '數字優先時，' + bad5 };
  // 複製畫面文字：折行接回來；結果提示蓋在複製那一格上、不撐高整塊
  frame([...loginRows.slice(0, -2), ALL[1], '', 'Paste code here if prompted >']);
  if (!(await wait(() => (longBtn()?.querySelector('.m-term-count')?.textContent || '').trim() === '2'))) return { ok: false, why: '還原兩個網址的畫面失敗' };
  const hBefore = rect(document.querySelector('.m-term-keys')).height;
  const cbad3 = copyBad(); if (cbad3) return { ok: false, why: '複製前，' + cbad3 };
  await tap(q('.m-term-keys .m-term-copy')[0]);
  if (!(await wait(() => typeof globalThis.__copied === 'string'))) return { ok: false, why: '按了複製畫面文字沒有寫進剪貼簿' };
  if (!globalThis.__copied.includes(LOGIN)) return { ok: false, why: '複製的文字裡網址沒有接回成一行' };
  if (!(await wait(() => (document.querySelector('.m-term-keys .m-term-copied')?.textContent || '').includes('已複製')))) return { ok: false, why: '複製後沒有提示' };
  const note = rect(document.querySelector('.m-term-keys .m-term-copied')), cp = rect(q('.m-term-keys .m-term-copy')[0]);
  if (!near(note.left, cp.left, 1) || !near(note.top, cp.top, 1) || !near(note.width, cp.width, 1) || !near(note.height, cp.height, 1)) return { ok: false, why: '結果提示要蓋在複製那一格上：提示 ' + JSON.stringify([note.left, note.top, note.width, note.height].map(Math.round)) + ' 複製鈕 ' + JSON.stringify([cp.left, cp.top, cp.width, cp.height].map(Math.round)) };
  if (!near(rect(document.querySelector('.m-term-keys')).height, hBefore, 0.5)) return { ok: false, why: '出現結果提示時整塊變高了' };
  const bad6 = layoutBad(0, true); if (bad6) return { ok: false, why: '複製後出現提示時，' + bad6 };
  // 輸入框貼回 code 送出：字一次、Enter 一次
  const before = inputs().length;
  ${M_COMPOSER_JS}
  ${NO_TA_GUARD_JS}
  await tap(ta);
  await real({ text: 'abc123-smoke-code' });
  const go = ta.closest('form').querySelector('button[type=submit]');
  await tap(go);
  await sleep(900);
  const after = inputs().slice(before).map(a => a.data);
  if (JSON.stringify(after) !== JSON.stringify(['abc123-smoke-code', CR])) return { ok: false, why: '貼回 code 應該只送出字一次、Enter 一次：' + JSON.stringify(after) };
  // 那台回報按鍵被拿掉（畫面需要人確認）：告訴本人
  frame(['What do you want to do?', '', ' ' + CURSOR + ' 1. Stop and wait for limit to reset', '', 'Enter to confirm'], { keys_dropped: 1 });
  if (!(await wait(() => (document.querySelector('.m-chat .typing')?.textContent || '').includes('剛才有按鍵或文字沒有送出')))) return { ok: false, why: '按鍵被拿掉時沒有告訴本人：' + (document.querySelector('.m-chat .typing')?.textContent || '') };
  // 版面：按鍵區在輸入框上面、不橫向溢出
  const row = document.querySelector('.m-term-keys').getBoundingClientRect(), form = ta.getBoundingClientRect();
  if (row.bottom > form.top + 0.5) return { ok: false, why: '按鍵區蓋到輸入框：' + Math.round(row.bottom) + ' > ' + Math.round(form.top) };
  ${PAGE_OVERFLOW_JS}
  ${OK_END_JS}`

export default {
  key: 'termKeys',
  kind: '手機看終端按鍵區檢查',
  source: () => termKeysProbeSource(),
  scenarios: [
    { name: 'm-term-keys', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true, termKeys: true }, ready: '#app.m .m-pager .m-search', probe: { termKeys: true }, shot: 'm-term-keys.png' },
    { name: 'm-term-keys-line', page: 'pages/m/m.html', state: { signedIn: true, mtermview: true, termKeys: true, skin: 'line' }, ready: '#app.m .m-pager .m-search', probe: { termKeys: true }, shot: 'm-term-keys-line.png' },
    // 窄螢幕：「多個連結」加個數、「複製」加圖示都要放得下、不橫向溢出。這三個只跑探測、不帶 shot（不進畫面比對的取樣，否則 --limit 60 會把設定頁的情境擠掉）
    { name: 'm-term-keys-360', page: 'pages/m/m.html', width: 360, state: { signedIn: true, mtermview: true, termKeys: true }, ready: '#app.m .m-pager .m-search', probe: { termKeys: true } },
    { name: 'm-term-keys-320', page: 'pages/m/m.html', width: 320, state: { signedIn: true, mtermview: true, termKeys: true }, ready: '#app.m .m-pager .m-search', probe: { termKeys: true } },
    { name: 'm-term-keys-line-320', page: 'pages/m/m.html', width: 320, state: { signedIn: true, mtermview: true, termKeys: true, skin: 'line' }, ready: '#app.m .m-pager .m-search', probe: { termKeys: true } },
  ],
  // 打字要先過：那台的指紋確認過、拿得到一次性憑證；送字、開網址都只記下來
  table: scenario => (scenario.state?.termKeys ? {
    android_known_list: { peers: [{ node: 'Q', name: '辦公室', confirmed: true, fp: '3fa2c91b7d0e4a5f8c6b2d1e0f9a8b7c', first_seen_ms: 1763000000000 }] },
    android_known_token: 'a'.repeat(64),
    term_view_remote_input: null,
    open_link: null,
  } : undefined),
}
