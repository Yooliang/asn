// 冒煙探測「手機額度選單按鈕檢查」（probe.usageMenu，#1512 A）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 情境與假後台欄位都放在這個檔：手機權限框的列表換成額度選單那一筆（其餘沿用 mpermreq 的假後台）
import { ASK_BOX_JS, OK_END_JS, PAGE_OVERFLOW_JS, PERM_DECIDED_JS, SLEEP_JS, TERM_OPT_BTNS_JS } from '../smoke-probe-js.mjs'
import { PID } from '../smoke-codes.mjs'

// 額度用完的選單（#1512、#2439）：電腦端送選單原文與照原文的全部選項，付費那項要按住；舊版手機仍只拿得到不花錢的兩顆。
// 原文取自真實樣本 claude-limit-menu.real.txt；兩顆的字跟 claude_screen.rs 的 PHONE_USAGE_* 同一組（smoke-ui.test 核對）
export const USAGE_MENU_TEXT = 'What do you want to do?\n\n1. Stop and wait for limit to reset\n2. Wait here, then continue automatically at Nov 16, 12am\n3. Switch to usage credits\n\nEnter to confirm · Esc to cancel'
export const USAGE_MENU_LABELS = ['停下來，等額度恢復', '在這裡等，額度恢復後自動繼續']
const FULL = [['Stop and wait for limit to reset', 'other'], ['Wait here, then continue automatically at Nov 16, 12am', 'other'], ['Switch to usage credits', 'allow_always']].map(([label, kind], i) => ({ n: i + 1, label, kind }))
export const usageMenuRows = () => [{ id: '11111111-2222-3333-4444-555555555557', node: 'Q', partner_id: PID('Q', 'demo'), window_name: 'demo', prompt_text: USAGE_MENU_TEXT, complete: true, options: USAGE_MENU_LABELS.map((label, i) => ({ n: i + 1, label })), options_full: FULL, risk: { codes: [], uncertain: false }, body_hash: 'd'.repeat(64), expires_at: new Date(Date.now() + 600000).toISOString() }]
export const usageMenuProbeSource = () => `(async () => {
  ${SLEEP_JS}
  ${ASK_BOX_JS}
  await sleep(900);   // 等 ARM_MS
  const text = panel.querySelector('.m-perm-text').textContent;
  for (const raw of ['What do you want to do?', 'Enter to confirm · Esc to cancel']) if (!text.includes(raw)) return { ok: false, why: '提示框沒有照原文顯示：' + raw };
  if (panel.querySelector('.m-perm-warn')) return { ok: false, why: '額度選單不該有危險警告' };
  ${TERM_OPT_BTNS_JS}
  const labels = btns.map(b => b.textContent.trim());
  const want = ${JSON.stringify(FULL.map(o => o.label))};
  if (labels.length !== 3 || !want.every((w, i) => labels[i].includes(w))) return { ok: false, why: '應該照原文顯示三顆：' + JSON.stringify(labels) };
  const twice = want.filter(w => text.includes(w));   // 選項只在按鈕上（#3088），框裡不再列一次
  if (twice.length) return { ok: false, why: '提示框重複列了按鈕上的選項：' + JSON.stringify(twice) };
  const holds = btns.map(b => b.classList.contains('m-hold'));
  if (JSON.stringify(holds) !== '[false,false,true]') return { ok: false, why: '只有付費那項要按住：' + JSON.stringify(holds) };
  ${PERM_DECIDED_JS}
  btns[2].click(); await sleep(200);
  if (decided().length) return { ok: false, why: '付費那項點一下就送出了' };
  btns[0].click();
  for (let i = 0; i < 30 && !decided().length; i++) await sleep(100);
  const d = decided();
  if (d.length !== 1) return { ok: false, why: '按「停下來等」沒有送出（或送了 ' + d.length + ' 次）' };
  const a = d[0][1] || {};
  if (a.choiceN !== 1 || a.hash !== 'd'.repeat(64)) return { ok: false, why: '送出的選項或雜湊不對：' + JSON.stringify(a) };
  ${PAGE_OVERFLOW_JS}
  ${OK_END_JS}`

export default {
  key: 'usageMenu',
  kind: '手機額度選單按鈕檢查',
  source: () => usageMenuProbeSource(),
  scenarios: [
    { name: 'm-usage-menu', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true, usageMenu: true }, ready: '#app.m .m-pager .m-search', probe: { usageMenu: true }, shot: 'm-usage-menu.png' },
    { name: 'm-usage-menu-line', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true, usageMenu: true, skin: 'line' }, ready: '#app.m .m-pager .m-search', probe: { usageMenu: true }, shot: 'm-usage-menu-line.png' },
  ],
  table: scenario => (scenario.state?.usageMenu ? { perm_req_list: { requests: usageMenuRows(), recent: [] }, perm_req_decide: { ok: true, status: 'decided' } } : undefined),
}
