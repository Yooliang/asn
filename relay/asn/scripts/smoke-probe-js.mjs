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

// 手機「設定」頁裡找「設備」那一列按鈕（最多等 6 秒）：找到放進 btn，找不到就回報；indent 是這幾行在樣板裡的縮排
export const deviceBtnJs = ({ vis = false, indent = '  ' } = {}) => [
  `let btn = null;`,
  `for (let i = 0; i < 60 && !btn; i++) { btn = [...document.querySelectorAll('.m-row-btn')].find(b => ${vis ? 'vis(b) && ' : ''}b.textContent.includes('設備')) || null; if (!btn) await sleep(100) }`,
  NO_DEVICE_BTN_JS,
].join(`\n${indent}`)
