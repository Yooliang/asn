// 冒煙探測組「注入頁面的程式字串」時共用的小工具（#2479 清債：原本每支探測各抄一份，同一行逐字重複上百次）。
// 每個常數是一行（或一段）逐字的頁面內程式，用 ${...} 插進探測的樣板字串；改這裡＝改所有用到它的探測。
// 這支不 import 任何東西：探測檔不能 import smoke-lib（smoke-lib 開頭就在載入探測，會互相等），所以放這裡讓探測檔放心 import。

// ─── 等待、座標、可見 ───
export const SLEEP_JS = `const sleep = ms => new Promise(r => setTimeout(r, ms));`
export const AT_JS = `const at = el => { const r = el.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] };`
export const R_JS = `const R = e => e.getBoundingClientRect();`
// 「看得見」有幾種寫法（判斷的條件不同，不能混用）
export const VIS_JS = `const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';`
export const VIS_STRICT_JS = `const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';`
export const VIS_OFFSET_JS = `const vis = e => e && e.offsetParent !== null;`
export const VIS_RECT_JS = `const vis = e => e && e.getClientRects().length > 0;`
export const VIS_SEL_JS = `const vis = sel => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length > 0);`
export const SHOWN_JS = `const shown = e => { if (!e) return false; const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0 };`
export const SHOWN_SEL_JS = `const shown = sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent !== null);`

// ─── 取文字 ───
export const TXT_JS = `const txt = e => (e ? e.textContent.replace(/\\s+/g, ' ').trim() : '');`
export const TXT_NULLSAFE_JS = `const txt = e => (e?.textContent || '').replace(/\\s+/g, ' ').trim();`
export const TXT_SPLIT_JS = `const txt = e => (e ? e.textContent.split(String.fromCharCode(10)).join(' ').split(' ').filter(Boolean).join(' ') : '');`

// ─── 真輸入（__smokeInput）：送出後等 ms 毫秒 ───
// real(req, ms)：呼叫端可以再指定等多久，沒指定就等 ms
export const realJs = ms => `const real = async (req, ms) => { globalThis.__smokeInput(JSON.stringify(req)); await sleep(ms || ${ms}) };`
// real(req)：固定等 ms 毫秒（async）
export const realFixedJs = ms => `const real = async req => { globalThis.__smokeInput(JSON.stringify(req)); await sleep(${ms}) };`
// real(req)：不用 async，直接回傳 sleep 的 Promise
export const realRetJs = ms => `const real = req => { globalThis.__smokeInput(JSON.stringify(req)); return sleep(${ms}) };`

// ─── 輪詢等到條件成立（每 100 毫秒看一次，最多 n 次；等不到回 null） ───
export const pollJs = (name, n) => `const ${name} = async (fn, n = ${n}) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };`
// 同上，但呼叫端可以指定間隔 ms（預設 100）
export const pollMsJs = (name, n) => `const ${name} = async (fn, n = ${n}, ms = 100) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(ms) } return null };`

// ─── 其他小函式 ───
export const CALLS_JS = `const calls = name => (globalThis.__smokeCalls || []).filter(c => c[0] === name);`
export const ESC_JS = `const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));`
export const FAIL_JS = `const fail = why => ({ ok: false, why });`

// ─── 探測結尾 ───
export const OK_JS = `return { ok: true, why: '' };`
export const CATCH_JS = `} catch (e) { return { ok: false, why: '檢查出錯：' + (e && e.message || e) } }`
export const CATCH_FAIL_JS = `} catch (e) { return fail('檢查出錯：' + (e && e.message || e)) }`
// 「全部過了」＋「出錯就回報」＋收尾（接在探測最外層的 try { 後面，縮排 2 格）
export const OK_CATCH_END_JS = `${OK_JS}\n  ${CATCH_JS}\n})()`
// 只有「全部過了」＋收尾（沒有 try）
export const OK_END_JS = `${OK_JS}\n})()`
export const CATCH_END_JS = `${CATCH_JS}\n})()`
export const CATCH_FAIL_END_JS = `${CATCH_FAIL_JS}\n})()`

// ─── 常見檢查 ───
export const PAGE_OVERFLOW_JS = `if (document.documentElement.scrollWidth > window.innerWidth + 1) return { ok: false, why: '整頁橫向溢出' };`
export const NO_DEVICE_BTN_JS = `if (!btn) return { ok: false, why: '找不到設定裡的「設備」' };`

// ─── 多行：幾支探測共用的一段 ───
// 第一行的縮排由呼叫處的樣板決定；後面幾行的縮排寫在這裡（接在樣板裡縮排 2 格的位置）。

// 手機「設定」頁裡找「設備」那一列按鈕（最多等 6 秒）：找到放進 btn，找不到就回報；indent 是這幾行在樣板裡的縮排
export const deviceBtnJs = ({ vis = false, indent = '  ' } = {}) => [
  `let btn = null;`,
  `for (let i = 0; i < 60 && !btn; i++) { btn = [...document.querySelectorAll('.m-row-btn')].find(b => ${vis ? 'vis(b) && ' : ''}b.textContent.includes('設備')) || null; if (!btn) await sleep(100) }`,
  NO_DEVICE_BTN_JS,
].join(`\n${indent}`)

// 手機「設定」頁裡點進名字含 open 的那一列（v＝放按鈕的變數名、p＝find 裡的參數名，各探測原本的寫法不同）
export const openSettingRowJs = (v = 'row', p = 'b') => [
  `if (open) {`,
  `    let ${v} = null;`,
  `    for (let i = 0; i < 60 && !${v}; i++) { ${v} = [...document.querySelectorAll('.m-row-btn')].find(${p} => ${p}.textContent.includes(open)) || null; if (!${v}) await sleep(100) }`,
  `    if (!${v}) return { ok: false, why: '找不到「' + open + '」' };`,
  `    ${v}.click();`,
  `  }`,
].join('\n')

// 手機：先進「設定 → 設備」（沒有 phone 就不動）；settle＝點進去後再等 300 毫秒
export const openPhoneDevicesJs = ({ settle = true } = {}) => [
  `if (phone) {`,
  `    ${deviceBtnJs({ vis: true, indent: '    ' })}`,
  `    await real({ click: at(btn) });${settle ? ' await sleep(300);' : ''}`,
  `  }`,
].join('\n')

// 手機大字體檢查：把全頁字放大 1.3 倍（big 為 false 就不放大）；settle＝放大後再等 300 毫秒讓版面穩定
export const bigFontJs = (big, { settle = true } = {}) => [
  `if (${big ? 'true' : 'false'}) {`,
  `    const els = [...document.querySelectorAll('#app *')];`,
  `    const sizes = els.map(e => parseFloat(getComputedStyle(e).fontSize) || 0);`,
  `    els.forEach((e, i) => { if (sizes[i]) e.style.fontSize = (sizes[i] * 1.3) + 'px' });`,
  ...(settle ? [`    await sleep(300);`] : []),
  `  }`,
].join('\n')

// 手機底部的四個頁籤：等到四個都出現（最多 6 秒）；check＝沒到四個就回報
export const fourTabsJs = ({ check = true } = {}) => [
  `let tabs = [];`,
  `for (let i = 0; i < 60 && tabs.length < 4; i++) { tabs = [...document.querySelectorAll('.m-tabs button')]; if (tabs.length < 4) await sleep(100) }`,
  ...(check ? [`if (tabs.length !== 4) return { ok: false, why: '頁籤應該固定四個，實際 ' + tabs.length };`] : []),
].join('\n  ')

// 找看得見的對話頁（sel 可以換成更窄的選擇器），最多等 6 秒；需要先有 vis
export const chatPaneJs = (sel = '.chatpane') => [
  `let pane = null;`,
  `for (let i = 0; i < 60 && !pane; i++) { pane = [...document.querySelectorAll('${sel}')].find(vis) || null; if (!pane) await sleep(100) }`,
  `if (!pane) return { ok: false, why: '找不到對話' };`,
].join('\n  ')

// 從新手引導卡開「開新夥伴」對話框（上方「夥伴」分頁 → 引導卡 Claude 那一列 → 開一個視窗），縮排 4 格（在 try 裡）。
// 回報失敗的寫法兩種：呼叫 fail(…)（useFail），或直接回 { ok: false, why }
export const openLaunchDialogJs = ({ useFail = true } = {}) => {
  const bad = why => (useFail ? `return fail('${why}')` : `return { ok: false, why: '${why}' }`)
  return [
    `const top = document.querySelector('.ttab-partners');`,
    `if (!top) ${bad('找不到上方的分頁鈕')};`,
    `await real({ click: at(top) }, 400);`,
    `const row = await waitFor(() => [...document.querySelectorAll('.ng-card .ng-row[data-vendor="claude"] button')].find(vis), 80);`,
    `if (!row) ${bad('看不到新手引導卡的 Claude 那一列')};`,
    `await real({ click: at(row) }, 600);`,
    `if (!(await waitFor(dlg, 40))) ${bad('按「開一個視窗」之後沒有開出開新夥伴對話框')};`,
  ].join('\n    ')
}

// 名單上依名字找一列（手機的名單列和電腦的不同選擇器）
export const buddyRowOfJs = mode => [
  `const sel = ${JSON.stringify(mode)} === 'phone' ? '.m-buddy' : '.buddy:not(.term-buddy)';`,
  `const rowOf = name => [...document.querySelectorAll(sel)].find(b => vis(b) && (b.querySelector('.b-nick')?.textContent ?? '').trim() === name);`,
].join('\n  ')

// 設備頁的列（手機與電腦的選擇器不同，需要先有 phone、vis）：最多等 6 秒到出現 3 列以上，不夠就回報
export const DEVICE_ROWS_JS = [
  `const rowSel = phone ? '.m-dv-row' : '.dv-row';`,
  `let rows = [];`,
  `for (let i = 0; i < 60; i++) { rows = [...document.querySelectorAll(rowSel)].filter(vis); if (rows.length >= 3) break; await sleep(100) }`,
  `if (rows.length < 3) return { ok: false, why: '設備列不夠：' + rows.length };`,
].join('\n  ')

// 群組「N 人離線」按鈕與名牌的位置量測（電腦與手機同一段）：每 100 毫秒量一次、最多 6 秒，再檢查沒蓋到名牌、沒超出視窗（#1955）
export const OFFLINE_FIT_JS = [
  `let b = btn.getBoundingClientRect(), p = pl && pl.getBoundingClientRect(), ell = false;`,
  `const measure = () => {`,
  `  b = btn.getBoundingClientRect(); p = pl && pl.getBoundingClientRect();`,
  `  ell = !!pl && [pl, ...pl.querySelectorAll('*')].some(e => e.scrollWidth > e.clientWidth + 0.5 && getComputedStyle(e).textOverflow === 'ellipsis');`,
  `  return !!p && b.left >= p.right - 0.5 && b.right <= innerWidth + 0.5 && b.left >= 0 && (!want.ell || ell);`,
  `};`,
  `for (let i = 0; i < 60 && !measure(); i++) await sleep(100);`,
  `if (!p) return { ok: false, why: '找不到名牌' };`,
  `if (b.left < p.right - 0.5) return { ok: false, why: '離線按鈕蓋到名牌：按鈕左緣 ' + b.left + ' < 名牌右緣 ' + p.right };`,
  `if (b.right > innerWidth + 0.5 || b.left < 0) return { ok: false, why: '離線按鈕超出視窗：' + b.left + '~' + b.right + ' / ' + innerWidth };`,
].join('\n    ')

// 手機看終端：把注入的 Terminal 包一層、點「終端」切換鈕、等拿到 xterm 實例（游標與跟隨兩支探測共用）
export const TERM_HOOK_JS = [
  `const seen = (globalThis.__terms = []);`,
  `let real = globalThis.Terminal;`,
  `const wrap = V => class extends V { constructor(o) { super(o); seen.push(this) } };`,
  `if (real) globalThis.Terminal = wrap(real);`,
  `else Object.defineProperty(globalThis, 'Terminal', { configurable: true, get: () => real, set: v => { real = wrap(v) } });`,
  `let sw = null;`,
  `for (let i = 0; i < 80 && !sw; i++) { sw = document.querySelector('.m-term-switch'); if (!sw) await sleep(100) }`,
  `if (!sw) return { ok: false, why: '對話頁沒有「對話／終端」切換鈕' };`,
  `sw.click();`,
  `for (let i = 0; i < 80 && !seen.length; i++) await sleep(100);`,
  `const term = seen[0];`,
  `if (!term) return { ok: false, why: '沒有拿到 xterm 實例' };`,
].join('\n  ')

// ─── 頁面上各塊畫面的找法（定義行；多支探測共用，需要先有 vis、txt、sleep 等小工具） ───
export const COMPOSE_SUBMIT_JS = `const go = ta && ta.closest('form').querySelector('button[type=submit]');`
export const PARTNER_PAGE_JS = `const page = () => document.querySelector('section.m-pg[aria-label="夥伴"]');`
export const MODEL_CARDS_JS = `const cards = () => [...dlg().querySelectorAll('.pmodel')];`
export const PARTNER_DLG_JS = `const dlg = () => [...document.querySelectorAll('.partner-dlg-back .partner-dlg')].find(vis);`
export const TERM_ENTRY_JS = `const entry = await wait(() => vis('.chatpane .actionbar button').find(b => (b.getAttribute('aria-label') || b.textContent || '').includes('終端')));`
export const NAME_OF_JS = `const nameOf = li => txt(li.querySelector('.b-nick'));`
export const M_COMPOSER_JS = `const ta = document.querySelector('.m-chat .composer textarea');`
export const TAB_BY_LABEL_JS = `const tab = l => tabs.find(b => b.querySelector('span')?.textContent.trim() === l);   // 用字找分頁，不靠位置（#1429 改過順序）`
export const CTABS_JS = `const tabs = () => [...document.querySelectorAll('.ctab')];`
export const M_BACK_BTN_JS = `const back = [...document.querySelectorAll('.m-icon-btn[aria-label="返回"]')].find(vis);`
export const LAUNCH_SET_BOX_JS = `const box = await waitFor(() => [...document.querySelectorAll('.launch-set')].find(vis));`
export const TERM_OPT_BTNS_JS = `const btns = [...panel.querySelectorAll('.m-term-opt')];`
export const CHAT_LIST_EL_JS = `const chats = document.querySelector('.chat-list');`
export const CRLF_JS = `const CR = String.fromCharCode(13), LF = String.fromCharCode(10), CRLF = CR + LF;`
export const PERM_DECIDED_JS = `const decided = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'android_perm_req_decide');`
export const CHAT_DOTS_JS = `const dots = document.querySelector('.m-chathead .m-icon-btn[aria-label="更多操作"]');`
export const DV_TASKS_ENTRY_JS = `const entry = await waitFor(() => [...document.querySelectorAll('.dv-tabs .dv-tasks')].find(vis));`
export const FIND_BY_TEXT_JS = `const find = async (sel, text, n = 60) => { for (let i = 0; i < n; i++) { const el = [...document.querySelectorAll(sel)].find(e => vis(e) && (!text || e.textContent.includes(text))); if (el) return el; await sleep(100) } return null };`
export const MODEL_HINT_JS = `const hint = () => [...dlg().querySelectorAll('.partner-hint[aria-label="型號清單狀況"]')].find(vis) || null;`
export const HINT_BOX_JS = `const hintBox = document.querySelector('.m-chat .composer textarea');`
export const HISTORY_IDX_JS = `const idx = () => (window.navigation ? navigation.currentEntry.index : history.length);`
export const NAT_JS = `const nat = wnat(pl), wdiff = p.width - nat;`
export const M_NEXT_BTN_JS = `const next = [...document.querySelectorAll('.m-lch .m-btn-big')].find(b => b.textContent.includes('下一步'));`
export const NO_SCROLL_JS = `const noScroll = () => document.documentElement.scrollWidth <= W + 1 && document.body.scrollWidth <= W + 1;`
export const ON_TAB_JS = `const onTab = () => (document.querySelector('.m-tabs button.on') || {}).textContent;`
export const OPENER_JS = `const opener = await find(phone ? '.m-head-more, .m-plate' : '.actionbar .abtn[aria-label="管理"], .mbtn[data-slot="more"]');`
export const MODEL_OPTS_JS = `const opts = () => (pick() ? [...pick().options].map(o => o.textContent.trim()) : []);`
export const M_PAGER_JS = `const pager = document.querySelector('.m-pager');`
export const CHATPANE_FN_JS = `const pane = () => [...document.querySelectorAll('.chatpane')].find(vis) || null;`
export const M_NOTICE_PANE_JS = `const pane = document.querySelector('.m-notice');`
export const PINNED_GROUP_JS = `const pinnedGroup = () => page()?.querySelector('.m-pinned');`
export const Q_JS = `const q = s => document.querySelector(s);`
export const BG_RGB_JS = `const rgb = (getComputedStyle(b).backgroundColor.match(/[0-9]+/g) || []).map(Number);`
export const CHAT_LIST_ROWS_JS = `const rows = () => [...document.querySelectorAll('.chat-list ul > li')].filter(vis);`
export const DV_ROWS_JS = `const rows = () => [...document.querySelectorAll('.m-dv-row')].filter(vis);`
export const TM_NODES_JS = `const rows = await waitFor(() => { const r = [...document.querySelectorAll('.tm-tree .tm-node')]; return r.length >= 9 ? r : null });`
export const CHAT_SECTION_JS = `const sec = () => document.querySelector('section.m-pg[aria-label="對話"]');`
export const DV_SELF_JS = `const self = await waitFor(() => [...document.querySelectorAll('.dv-list .dv-row')].find(r => !r.querySelector('.dv-grip')));   // 本機那一列沒有排序把手（畫面上不寫「這台」）`
export const TOP_TAB_CHAT_JS = `const tab = await waitFor(() => [...document.querySelectorAll('.top-tabs .ttab')].find(t => txt(t).startsWith('對話')));`
export const TAP_120_JS = `const tap = async el => { el.scrollIntoView({ block: 'center' }); await sleep(120); await real({ click: at(el) }) };`
export const WNAT_JS = `const wnat = (el) => { const o = el.style.width; el.style.width = 'max-content'; const w = el.getBoundingClientRect().width; el.style.width = o; return w };`
