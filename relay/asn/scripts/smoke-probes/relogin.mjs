// 冒煙探測「手機重新登入 Claude 檢查」（probe.relogin，#1512 C、#1592、#2557）。scripts/smoke-probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 那台電腦回報 Claude 登入失效時，設定的「帳號」頁：帳號卡標「登入已失效」、名單上方有提示、那台電腦的列整列標黃、有黃色「重新登入」鈕（安裝入口的總開關關著也有；設備詳情已沒有帳號，#1860）；
// 按了開專屬抽屜並送出要求（同一個 setup_remote_request，帶那台的節點與 mode: relogin）。抽屜每一步同高、最下方三顆等寬按鈕。
// 另一台沒回報失效的：沒有這顆。全部用真的點擊（__smokeInput）。
// 情境（probe.relogin 的值）：
//   base     走完一趟：登入頁到了→貼授權碼→送出（帶對的欄位）→「先關掉」；不另外跳「有程式在向你要密碼」
//   failed   電腦回報失敗（沒安裝 Claude Code）：失敗畫面寫原因與下一步，「上一步」灰、有「重來」
//   wait     電腦還沒來取（它跟著 60 秒一次的在線回報才來取）：送出 25 秒時還在第 1 步；系統返回鍵關掉抽屜、留在帳號頁
//   noreply  電腦一直沒接手：超過 90 秒才顯示「這台電腦沒有回應」
//   （等待時間用「注入腳本把這個頁面的 Date.now 往前推」縮短，只在探測自己的頁面生效；點擊都是真的，正式程式沒有任何可改等待時間的入口）
//   healthy  電腦回報目前登入正常：顯示「不需要重新登入」
//   done     重新登入成功：成功畫面寫那台的 Claude 可以正常用了，不提扣信
//   already  後台說已經有進行中的要求：第 1 步明說
// 探測原始碼是字串，裡面不寫反斜線

export const NOT_INSTALLED = '這台電腦還沒安裝 Claude Code，重新登入不會替你安裝；要安裝請在這台電腦打開「允許從手機安裝並登入」'
export const LOGIN_OK = '這台電腦的 Claude 目前登入正常，不需要重新登入'
const REQUEST = { id: '11111111-1111-4111-8111-111111111111', node_name: '辦公室', program: 'Claude Code 登入', purpose: '示範', fingerprint: 'c156-67ee', link: 'https://claude.com/cai/oauth/authorize?code=true', link_host: 'claude.com', seconds_left: 523 }

export const reloginProbeSource = (kind = 'base') => `(async () => {
  const KIND = ${JSON.stringify(kind)};
  const REQUEST = ${JSON.stringify(REQUEST)};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
  const at = el => { const r = el.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] };
  const real = async (req, ms) => { globalThis.__smokeInput(JSON.stringify(req)); await sleep(ms || 400) };
  const tap = async el => { el.scrollIntoView({ block: 'center' }); await sleep(120); await real({ click: at(el) }) };
  const wait = async (fn, n = 60) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const calls = name => (globalThis.__smokeCalls || []).filter(c => c[0] === name);
  const drawer = () => [...document.querySelectorAll('.m-rl')].find(vis);
  const stepIs = (step, n) => wait(() => { const d = drawer(); return d && d.dataset.step === step ? d : null }, n);
  const buttons = () => [...drawer().querySelectorAll('.m-rl-btns button')];
  const bottom = () => buttons().map(b => b.disabled ? '(' + b.textContent.trim() + ')' : b.textContent.trim()).join(' ');
  const shape = () => { const d = drawer().getBoundingClientRect(); const w = buttons().map(b => Math.round(b.getBoundingClientRect().width)); return { h: Math.round(d.height), w, y: Math.round(buttons()[0].getBoundingClientRect().top), inside: buttons().every(b => { const r = b.getBoundingClientRect(); return r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth }) } };
  // #1860：設備詳情沒有帳號了，重新登入改從設定的「帳號」頁進：帳號卡上標「登入已失效」，辦公室那一列有黃色「重新登入」鈕
  const btn = await wait(() => [...document.querySelectorAll('.m-row-btn')].find(b => vis(b) && b.textContent.includes('帳號')));
  if (!btn) return { ok: false, why: '找不到設定裡的「帳號」' };
  await tap(btn);
  const lost = await wait(() => { const l = [...document.querySelectorAll('.m-dv-my .m-dv-acct[data-status="lost"]')].filter(vis); return l.length ? l : null }, 200);
  if (!lost) return { ok: false, why: '帳號頁沒有標「登入已失效」的帳號卡' };
  for (const c of lost) {
    const tag = c.querySelector('.m-dv-lost');
    if (!tag || tag.textContent.trim() !== '登入已失效') return { ok: false, why: '失效的帳號卡沒有「登入已失效」標籤：' + c.textContent.trim().slice(0, 80) };
  }
  const notes = [...document.querySelectorAll('.m-dv-lostnotes')].find(vis);
  if (!notes || !notes.textContent.includes('需要重新登入')) return { ok: false, why: '帳號頁名單上方沒有「需要重新登入」的提示' };
  if ([...document.querySelectorAll('.m-dv-acct:not([data-status="lost"]) .m-dv-lost')].some(vis)) return { ok: false, why: '沒失效的帳號卡不該有「登入已失效」標籤' };
  const relogin = await wait(() => [...document.querySelectorAll('.m-dv-my .m-dv-dev.relogin')].find(vis), 200);   // 帳號回報讀回來才有入口：全套並行跑時比較慢，多等一點
  if (!relogin) return { ok: false, why: '那台回報 Claude 登入失效，帳號頁卻沒有「重新登入」鈕' };
  if (relogin.textContent.trim() !== '重新登入') return { ok: false, why: '按鈕的字不對：' + relogin.textContent };
  const row = relogin.closest('.m-dv-devrow');
  if (!row.classList.contains('lost') || getComputedStyle(row).borderTopWidth === '0px' || !row.textContent.includes('登入已失效') || row.textContent.includes('扣著')) return { ok: false, why: '失效那一列要整列標黃、只寫登入已失效（扣不扣信不一定）：' + row.textContent };
  if ([...document.querySelectorAll('.m-dv-my .m-btn, .m-dv-my button')].filter(vis).some(b => b.textContent.includes('安裝並登入'))) return { ok: false, why: '安裝入口的總開關關著，不該出現「從手機安裝並登入」' };
  await tap(relogin);
  const first = await stepIs('prepare', 30) || drawer();
  if (!first) return { ok: false, why: '按了沒有開重新登入抽屜' };
  if (!(await wait(() => calls('setup_remote_request').length === 1))) return { ok: false, why: '開抽屜沒有送出要求（或送了不只一次）：' + calls('setup_remote_request').length };
  const args = calls('setup_remote_request')[0][1] || {};
  if (JSON.stringify(Object.keys(args).sort()) !== JSON.stringify(['mode', 'node']) || args.node !== 'Q' || args.mode !== 'relogin') return { ok: false, why: '要求只帶那台的節點與 mode: relogin，不帶別的：' + JSON.stringify(args) };
  if (!drawer().textContent.includes('辦公室 重新登入 Claude')) return { ok: false, why: '抽屜標題不對：' + drawer().textContent.slice(0, 60) };
  const base = shape();
  if (!base.inside || new Set(base.w).size > 2 || Math.max(...base.w) - Math.min(...base.w) > 1) return { ok: false, why: '三顆按鈕要等寬、都在畫面內：' + JSON.stringify(base) };
  const same = label => { const s = shape(); return Math.abs(s.h - base.h) <= 1 && Math.abs(s.y - base.y) <= 1 ? '' : label + '：抽屜高度或按鈕位置跟第 1 步不一樣 ' + JSON.stringify([base, s]) };
  if (KIND === 'base') {
    if (bottom() !== '取消 (上一步) (下一步)') return { ok: false, why: '第 1 步的按鈕：' + bottom() };
    globalThis.__smokeOverride = { android_secret_pending: { requests: [REQUEST] } };
    if (!(await stepIs('open', 100))) return { ok: false, why: '登入頁到了沒有自動到第 2 步：' + drawer()?.textContent };
    if (bottom() !== '取消 (上一步) 下一步') return { ok: false, why: '第 2 步的按鈕：' + bottom() };
    const t = drawer().textContent;
    if (!t.includes('開啟登入頁') || !t.includes('claude.com') || !t.includes('c156-67ee') || !t.includes('剩 ')) return { ok: false, why: '第 2 步少了開啟登入頁或「網域・核對碼・剩餘時間」：' + t };
    if (same('第 2 步')) return { ok: false, why: same('第 2 步') };
    await tap(buttons()[2]);
    if (!(await stepIs('code'))) return { ok: false, why: '下一步沒有到貼授權碼' };
    if (bottom() !== '取消 上一步 下一步') return { ok: false, why: '第 3 步的按鈕：' + bottom() };
    if (same('第 3 步')) return { ok: false, why: same('第 3 步') };
    const input = drawer().querySelector('input');
    if (!input || input.type !== 'password' || !drawer().textContent.includes('從剪貼簿貼上')) return { ok: false, why: '第 3 步少了輸入框或「從剪貼簿貼上」' };
    input.value = 'SMOKE-CODE'; input.dispatchEvent(new Event('input'));
    await sleep(100);
    await tap(buttons()[2]);
    if (!(await stepIs('signing'))) return { ok: false, why: '送出後沒有到第 4 步：' + drawer()?.textContent };
    const sentCode = calls('android_secret_reply');
    if (sentCode.length !== 1 || sentCode[0][1].id !== REQUEST.id || sentCode[0][1].secret !== 'SMOKE-CODE') return { ok: false, why: '授權碼沒有照實送出一次' };
    if (bottom() !== '先關掉 (上一步) (下一步)') return { ok: false, why: '第 4 步的按鈕：' + bottom() };
    if (same('第 4 步')) return { ok: false, why: same('第 4 步') };
    if ([...document.querySelectorAll('.m-ops-h')].some(h => vis(h) && h.textContent.includes('有程式在向你要密碼'))) return { ok: false, why: '抽屜管的請求又跳了一般的密碼框' };
    await tap(buttons()[0]);
    if (!(await wait(() => !drawer()))) return { ok: false, why: '「先關掉」沒有關掉抽屜' };
    if (calls('android_secret_reply').length !== 1) return { ok: false, why: '「先關掉」不該回絕請求' };
    // 截圖要留抽屜：再開一次，會接回進行中的第 4 步
    await tap(await wait(() => [...document.querySelectorAll('.m-dv-my .m-dv-dev.relogin')].find(vis)));
    if (!(await stepIs('signing'))) return { ok: false, why: '再按「重新登入」沒有接回進行中的那一步' };
  } else if (KIND === 'failed') {
    if (!(await stepIs('fail', 100))) return { ok: false, why: '電腦回報失敗，抽屜沒有到失敗畫面：' + drawer()?.textContent };
    const t = drawer().textContent;
    if (!t.includes('沒登入成功') || !t.includes('這台電腦還沒安裝 Claude Code') || !t.includes('打開「允許從手機安裝並登入」')) return { ok: false, why: '失敗的原因與下一步沒寫出來：' + t };
    if (bottom() !== '取消 (上一步) 重來') return { ok: false, why: '失敗畫面的按鈕：' + bottom() };
    if (same('失敗畫面')) return { ok: false, why: same('失敗畫面') };
  } else if (KIND === 'noreply') {
    await sleep(4000);
    if (!(await stepIs('prepare', 5))) return { ok: false, why: '還沒到 90 秒就不該結束：' + drawer()?.textContent };
    // 調快時鐘 91 秒（不真的等）：下一輪查狀態就該看到「沒有回應」
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + 91000;
    const d = await stepIs('fail', 80);
    Date.now = realNow;
    if (!d) return { ok: false, why: '送出超過 90 秒電腦都沒接手，抽屜沒有說沒有回應：' + drawer()?.textContent };
    if (!d.textContent.includes('這台電腦沒有回應，請確認它的 ASN 開著，稍後再試')) return { ok: false, why: '沒有回應的說明不對：' + d.textContent };
  } else if (KIND === 'wait') {
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + 25000;
    await sleep(3500);   // 等下一輪查狀態跑過
    Date.now = realNow;
    const d = drawer();
    if (!d || d.dataset.step !== 'prepare' || !d.textContent.includes('約 1 分鐘')) return { ok: false, why: '送出 25 秒時應該還在等電腦：' + (d?.textContent ?? '沒有抽屜') };
    history.back();   // 系統返回鍵
    if (!(await wait(() => !drawer()))) return { ok: false, why: '返回鍵沒有關掉抽屜' };
    if (![...document.querySelectorAll('.m-dv-my')].some(vis)) return { ok: false, why: '返回鍵應該只關抽屜、留在帳號頁' };
    await tap(await wait(() => [...document.querySelectorAll('.m-dv-my .m-dv-dev.relogin')].find(vis)));
    if (!(await stepIs('prepare'))) return { ok: false, why: '關掉後再按沒有重新開抽屜' };
  } else if (KIND === 'healthy') {
    const d = await stepIs('ok', 100);
    if (!d || !d.textContent.includes('不需要重新登入') || !d.textContent.includes('這台電腦的 Claude 目前登入正常，不需要重新登入')) return { ok: false, why: '電腦回報登入正常，抽屜沒有說不需要重新登入：' + drawer()?.textContent };
    if (d.textContent.includes('扣著') || d.textContent.includes('可以正常用了')) return { ok: false, why: '沒有重新登入就不該說重新登入成功的話：' + d.textContent };
    if (bottom() !== '(取消) (上一步) 完成') return { ok: false, why: '完成畫面的按鈕：' + bottom() };
  } else if (KIND === 'done') {
    const d = await stepIs('ok', 100);
    if (!d || !d.textContent.includes('登入好了') || !d.textContent.includes('那台的 Claude 可以正常用了')) return { ok: false, why: '成功畫面的字不對：' + drawer()?.textContent };
    if (d.textContent.includes('扣著')) return { ok: false, why: '成功畫面不提扣信（不一定在扣）：' + d.textContent };
    if (bottom() !== '(取消) (上一步) 完成') return { ok: false, why: '完成畫面的按鈕：' + bottom() };
    if (same('成功畫面')) return { ok: false, why: same('成功畫面') };
  } else if (KIND === 'already') {
    if (!(await wait(() => drawer() && drawer().textContent.includes('這台電腦已經有一個進行中的要求'), 80))) return { ok: false, why: '後台說已經有進行中的要求，抽屜沒有明說：' + drawer()?.textContent };
  }
  if (document.documentElement.scrollWidth > window.innerWidth + 1) return { ok: false, why: '整頁橫向溢出' };
  return { ok: true, why: '' };
})()`

const CASES = [
  { name: 'm-relogin', kind: 'base', shot: 'm-relogin.png' },
  // 兩種外觀各一張（減少動態＝固定畫面）
  { name: 'm-relogin-modern', kind: 'base', skin: 'modern', shot: 'm-relogin-modern.png' },
  { name: 'm-relogin-line', kind: 'base', skin: 'line', shot: 'm-relogin-line.png' },
  { name: 'm-relogin-failed', kind: 'failed', shot: 'm-relogin-failed.png' },
  { name: 'm-relogin-wait', kind: 'wait', shot: 'm-relogin-wait.png' },
  { name: 'm-relogin-noreply', kind: 'noreply', shot: 'm-relogin-noreply.png' },
  { name: 'm-relogin-healthy', kind: 'healthy', shot: 'm-relogin-healthy.png' },
  { name: 'm-relogin-already', kind: 'already', shot: 'm-relogin-already.png' },
  { name: 'm-relogin-done', kind: 'done', shot: 'm-relogin-done.png' },
]

// 電腦（Q）對這次要求的回報；沒有就是一直沒接手
const statusOf = kind => {
  const at = new Date().toISOString()
  if (kind === 'failed') return { nodes: [{ id: 'Q', setup: { state: 'failed', detail: NOT_INSTALLED, replaced: null, at } }] }
  if (kind === 'done') return { nodes: [{ id: 'Q', setup: { state: 'done', detail: 'Claude Code 2.1.0 已安裝並登入', replaced: null, at } }] }
  if (kind === 'healthy') return { nodes: [{ id: 'Q', setup: { state: 'done', detail: LOGIN_OK, replaced: null, at } }] }
  if (kind === 'already') return { nodes: [{ id: 'Q', setup: { state: 'taken', detail: null, replaced: null, at } }] }
  return { nodes: [] }
}

export default {
  key: 'relogin',
  kind: '手機重新登入 Claude 檢查',
  source: probe => reloginProbeSource(typeof probe.relogin === 'string' ? probe.relogin : 'base'),
  // 都開減少動態：截圖固定
  scenarios: CASES.map(c => ({ name: c.name, page: 'm.html', state: { signedIn: true, mlayout: true, relogin: c.kind, ...(c.skin ? { skin: c.skin } : {}) }, ready: '#app.m .m-row-btn', probe: { relogin: c.kind }, ...(c.shot ? { shot: c.shot } : {}), reducedMotion: true })),
  // 辦公室（Q）回報目前的 Claude 帳號登入失效；送出要求與查狀態都只記下來
  table: (scenario, t) => {
    if (!scenario.state?.relogin) return undefined
    const list = t.android_acct_list
    const q = list?.values?.Q
    if (!q) return undefined
    const accounts = [...q.accounts.map(a => (a.vendor === 'claude' && a.current ? { ...a, login_failed: true } : a)), { vendor: 'claude', email: 'old@example.com', plan: 'pro', current: false, login_failed: true }, { vendor: 'codex', email: 'codex@example.com', plan: '', current: true }]
    // 回報時間用跑這個情境的當下算（全套跑完要二十幾分鐘，載入時算的時間到這裡已經過舊，入口照規則就不給）
    const reportedAt = new Date(Math.floor((Date.now() - 5 * 60_000) / 60_000) * 60_000).toISOString()
    const kind = typeof scenario.state.relogin === 'string' ? scenario.state.relogin : 'base'
    const request = kind === 'already' ? { ok: true, already: true, state: 'taken' } : { ok: true }
    return { android_acct_list: { ...list, values: { ...list.values, Q: { ...q, reported_at: reportedAt, accounts } } }, setup_remote_request: request, setup_remote_status: statusOf(kind), android_secret_pending: { requests: [] }, android_secret_reply: { ok: true } }
  },
}
