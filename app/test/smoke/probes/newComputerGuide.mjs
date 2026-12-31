import { AT_JS, CALLS_JS, CATCH_JS, SLEEP_JS, TXT_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'
import { CLAUDE, detectTools, listScene } from '../smoke-launch.mjs'

const GUIDE_CARD_BACK_GUARD_JS = `if (!(await waitFor(card, 20))) return { ok: false, why: '按「顯示新手引導」之後卡片沒有回來' };`
const CHECK_DLG_CLAUDE_GUARD_JS = `if ((bad = await checkDlg('Claude'))) return { ok: false, why: bad };`
const EXPECT_ROW_CLAUDE_GUARD_JS = `if ((bad = await expectRow('claude', [], '找不到 Claude Code。剛裝好的話，按下面的「重新檢查」。'))) return { ok: false, why: bad };`
const FOUR_VENDORS_ORDER_GUARD_JS = `if (order !== 'claude,codex,gemini,grok') return { ok: false, why: '四家順序不對：' + order };`

const BTNS_JS = `const btns = k => [...rowOf(k).querySelectorAll('button')].map(b => b.textContent.trim());`
const CARD_JS = `const card = () => [...document.querySelectorAll('.ng-card')].find(vis);`
const HIDE_JS = `const hide = card().querySelector('.ng-hide');`
const KEY_JS = `const KEY = 'asnNewComputerGuideHidden';`
const ORDER_JS = `const order = [...card().querySelectorAll('.ng-row')].map(r => r.getAttribute('data-vendor')).join(',');`
const ROWOF_JS = `const rowOf = k => card() && card().querySelector('.ng-row[data-vendor="' + k + '"]');`

export const GUIDE_TOOLS = { blank: detectTools([]), partial: detectTools(['claude', 'codex', 'agy']), ready: detectTools(['claude', 'codex', 'agy', 'grok']), recheck: detectTools([]) }
const FOUND_CLAUDE = detectTools(['claude'])

const CLICK_CLAUDE_ROW_500_JS = `await real({ click: at(rowOf('claude').querySelector('button')) }, 500);`
export const newComputerGuideProbeSource = ({ kind = 'blank', page = 'partners' } = {}) => `(async () => {
  const want = ${JSON.stringify({ kind, page })};
  const FOUND_CLAUDE = ${JSON.stringify(FOUND_CLAUDE)}, CLAUDE_LOGIN = ${JSON.stringify(CLAUDE[0])};
  ${KEY_JS}
  try {
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollJs('waitFor', 60)}
  ${CALLS_JS}
  ${CARD_JS}
  ${ROWOF_JS}
  ${TXT_JS}
  const reshow = () => [...document.querySelectorAll('.ng-reshow')].find(vis);
  localStorage.removeItem(KEY);
  const top = document.querySelector(want.page === 'chats' ? '.ttab-chats' : '.ttab-partners');
  if (!top) return { ok: false, why: '找不到上方的分頁鈕' };
  await real({ click: at(top) }, 400);
  if (!(await waitFor(card, 80))) return { ok: false, why: '看不到新手引導卡（頁面：' + want.page + '）：' + txt(document.querySelector('.list-pane') || document.body).slice(0, 120) };
  if (!txt(card().querySelector('.ng-title')).includes('這台電腦還沒有 AI 夥伴，選一個開始')) return { ok: false, why: '標題不對：' + txt(card().querySelector('.ng-title')) };
  if (document.body.textContent.includes('這一頁目前沒有視窗。') || document.body.textContent.includes('還沒有對話。到「夥伴」點一位開始。')) return { ok: false, why: '出現卡片時還留著舊的空白說明' };
  ${ORDER_JS}
  ${FOUR_VENDORS_ORDER_GUARD_JS}
  ${BTNS_JS}
  const expectRow = async (k, buttons, noteHas) => {
    const got = await waitFor(() => { const b = btns(k); return JSON.stringify(b) === JSON.stringify(buttons) ? b : null }, 40);
    if (!got) return k + ' 這一列的按鈕應該是 [' + buttons.join('、') + ']，實際是 [' + btns(k).join('、') + ']：' + txt(rowOf(k));
    if (noteHas !== undefined && !txt(rowOf(k)).includes(noteHas)) return k + ' 這一列少了「' + noteHas + '」：' + txt(rowOf(k));
    return '';
  };
  const closeDlg = async () => { if (document.querySelector('.dlg-back:has(.partner-dlg)')) await real({ click: [4, 4] }, 300); };
  const checkDlg = async (vendorLabel) => {
    const back = await waitFor(() => [...document.querySelectorAll('.dlg-back:has(.partner-dlg)')].find(vis));
    if (!back) return '按「開一個視窗」之後沒有開出開新夥伴對話框';
    const dev = back.querySelector('.pdevice.on');
    if (!dev || dev.getAttribute('data-node') !== 'P') return '對話框沒有選好這台電腦：' + (dev ? dev.getAttribute('data-node') : '沒有選到');
    const on = back.querySelector('.asn-choice.on .asn-choice-lb');
    if (!on || txt(on) !== vendorLabel) return '對話框沒有選好 ' + vendorLabel + '：' + txt(on);
    const step = back.querySelector('.lst-steps li.is-now');
    if (!step || txt(step) !== '模型') return '對話框應該直接在第 2 步（模型）：' + txt(step);
    await closeDlg();
    if (!(await waitFor(() => !document.querySelector('.dlg-back:has(.partner-dlg)'), 20))) return '對話框沒有關掉';
    return '';
  };
  let bad = '';
  if (want.kind === 'pending') {
    for (const k of ['claude', 'codex', 'gemini', 'grok']) { if (!txt(rowOf(k)).includes('正在檢查…') || btns(k).length) return { ok: false, why: k + ' 偵測還沒回來應該只寫「正在檢查…」：' + txt(rowOf(k)) } }
    return { ok: true, why: '' };
  }
  if (want.kind === 'blank') {
    if (card().querySelector('button.ng-btn')) return { ok: false, why: '一家都沒裝，不該有動作按鈕' };
    ${EXPECT_ROW_CLAUDE_GUARD_JS}
    for (const [k, n] of [['codex', 'Codex'], ['gemini', 'Gemini'], ['grok', 'Grok']]) { if ((bad = await expectRow(k, [], '還沒裝 ' + n + '，裝好後這裡會出現「開一個視窗」。'))) return { ok: false, why: bad } }
    for (const [k, n] of [['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Gemini'], ['grok', 'Grok']]) { if (!txt(rowOf(k)).includes('到 ' + n + ' 官網 下載安裝')) return { ok: false, why: k + ' 少了官網說明：' + txt(rowOf(k)) } }
    for (const k of ['claude', 'codex', 'gemini', 'grok']) { const e = rowOf(k).querySelectorAll('.ng-edge'); if (e.length !== 1 || txt(e[0]) !== 'Edge 擋下載的話，按「…」→「保留」→「仍要保留」') return { ok: false, why: k + ' 官網下面應該有一行 Edge 擋下載的提醒：' + txt(rowOf(k)) } }
    if (/https?:|curl|irm /.test(txt(card()))) return { ok: false, why: '卡片上不該出現網址或安裝指令文字：' + txt(card()) };
    const before = calls('open_link').length;
    const link = rowOf('codex').querySelector('a.ng-link');
    if (!link) return { ok: false, why: 'Codex 那列沒有官網連結' };
    await real({ click: at(link) }, 400);
    const c = calls('open_link');
    if (c.length !== before + 1 || !c[c.length - 1][1] || c[c.length - 1][1].url !== 'https://developers.openai.com/codex') return { ok: false, why: '點官網連結應該呼叫 open_link 開 Codex 官網：' + JSON.stringify(c.slice(before)) };
    if (location.hash) return { ok: false, why: '點官網連結不該改頁面網址' };
  }
  if (want.kind === 'partial') {
    if ((bad = await expectRow('claude', ['開一個視窗']))) return { ok: false, why: bad };
    if ((bad = await expectRow('codex', ['登入']))) return { ok: false, why: bad };
    if ((bad = await expectRow('gemini', ['開一個視窗']))) return { ok: false, why: bad };
    if ((bad = await expectRow('grok', [], '還沒裝 Grok，裝好後這裡會出現「開一個視窗」。'))) return { ok: false, why: bad };
    // 登入：走既有的 ai_cli_login
    const b0 = calls('ai_cli_login').length;
    await real({ click: at(rowOf('codex').querySelector('button')) }, 400);
    const lg = calls('ai_cli_login');
    if (lg.length !== b0 + 1 || !lg[lg.length - 1][1] || lg[lg.length - 1][1].toolId !== 'codex') return { ok: false, why: '按 Codex 的「登入」應該呼叫 ai_cli_login（toolId codex）：' + JSON.stringify(lg.slice(b0)) };
    globalThis.__smokeOverride = { codex_account_current: { email: 'codex@example.com', plan: 'plus' } };
    await real({ click: at([...card().querySelectorAll('.ng-recheck')].find(vis)) }, 300);
    if ((bad = await expectRow('codex', ['開一個視窗']))) return { ok: false, why: 'Codex 登入好、按「重新檢查」之後沒有變成可開視窗：' + bad };
    ${CLICK_CLAUDE_ROW_500_JS}
    ${CHECK_DLG_CLAUDE_GUARD_JS}
    await real({ click: at(rowOf('gemini').querySelector('button')) }, 500);
    if ((bad = await checkDlg('Gemini'))) return { ok: false, why: bad };
  }
  if (want.kind === 'recheck') {
    ${EXPECT_ROW_CLAUDE_GUARD_JS}
    const d0 = calls('ai_cli_detect').length;
    const rb = [...card().querySelectorAll('.ng-recheck')].find(vis);
    if (!rb || txt(rb) !== '重新檢查') return { ok: false, why: '卡片上沒有「重新檢查」鈕：' + txt(rb) };
    globalThis.__smokeOverride = { ai_cli_detect: FOUND_CLAUDE, claude_account_current: CLAUDE_LOGIN };
    await real({ click: at(rb) }, 300);
    if (!(await waitFor(() => calls('ai_cli_detect').length > d0, 30))) return { ok: false, why: '按「重新檢查」沒有再呼叫 ai_cli_detect' };
    if ((bad = await expectRow('claude', ['開一個視窗']))) return { ok: false, why: '裝好、登入 Claude 再按「重新檢查」，沒有變成可開視窗：' + bad };
    if (!(await waitFor(() => { const b = [...card().querySelectorAll('.ng-recheck')].find(vis); return b && !b.disabled && txt(b) === '重新檢查' }, 30))) return { ok: false, why: '檢查完「重新檢查」鈕沒有恢復' };
    const d1 = calls('ai_cli_detect').length;
    ${CLICK_CLAUDE_ROW_500_JS}
    ${CHECK_DLG_CLAUDE_GUARD_JS}
    if (calls('ai_cli_detect').length <= d1) return { ok: false, why: '開新夥伴對話框時沒有再偵測一次（ai_cli_detect 沒有再被呼叫）' };
  }
  if (want.kind === 'ready') {
    for (const k of ['claude', 'codex', 'gemini', 'grok']) { if ((bad = await expectRow(k, ['開一個視窗']))) return { ok: false, why: bad } }
    await real({ click: at(rowOf('grok').querySelector('button')) }, 500);
    if ((bad = await checkDlg('Grok'))) return { ok: false, why: bad };
  }
  // 先不用：卡片收起、出現「顯示新手引導」、記在本機；再點回來
  ${HIDE_JS}
  if (!hide || txt(hide) !== '先不用') return { ok: false, why: '卡片上沒有「先不用」' };
  await real({ click: at(hide) }, 400);
  if (!(await waitFor(() => !card(), 60))) return { ok: false, why: '按「先不用」之後卡片還在' };
  if (localStorage.getItem(KEY) !== '1') return { ok: false, why: '「先不用」沒有記在本機' };
  const rs = await waitFor(reshow, 20);
  if (!rs || txt(rs) !== '顯示新手引導') return { ok: false, why: '收起後沒有「顯示新手引導」：' + txt(rs) };
  await real({ click: at(rs) }, 400);
  ${GUIDE_CARD_BACK_GUARD_JS}
  if (localStorage.getItem(KEY) !== null) return { ok: false, why: '「顯示新手引導」沒有清掉本機的記號' };
  if (reshow()) return { ok: false, why: '卡片回來後「顯示新手引導」還在' };
  return { ok: true, why: '' };
  ${CATCH_JS}
  finally { try { localStorage.removeItem(KEY) } catch (e) {} delete globalThis.__smokeOverride }
})()`

const scene = (name, kind, page = 'partners', skin = '') => listScene({ name, state: { signedIn: true, guideKind: kind, ...(skin ? { skin } : {}) }, probe: { newComputerGuide: { kind, page } } })

export default {
  key: 'newComputerGuide',
  kind: '新手引導卡檢查',
  source: probe => newComputerGuideProbeSource(probe.newComputerGuide),
  scenarios: [
    scene('list-guide-blank', 'blank'),
    scene('list-guide-partial', 'partial'),
    scene('list-guide-ready', 'ready'),
    scene('list-guide-pending', 'pending'),
    scene('list-guide-recheck', 'recheck'),
    scene('list-guide-chats-blank', 'blank', 'chats'),
    scene('list-guide-chats-partial', 'partial', 'chats'),
    scene('list-guide-modern', 'partial', 'partners', 'modern'),
    scene('list-guide-line', 'blank', 'partners', 'line'),
  ],
  table: (scenario, t) => {
    const k = scenario.state?.guideKind
    if (!k) return undefined
    const o = { open_link: null, ai_cli_login: null, grok_accounts_list: [], launch_cwd_candidates: [] }
    if (k !== 'pending') o.ai_cli_detect = GUIDE_TOOLS[k]
    if (k === 'recheck') { o.claude_accounts_list = []; o.claude_account_current = null }
    if (k === 'partial' || k === 'ready') { o.claude_accounts_list = CLAUDE; o.claude_account_current = CLAUDE[0] }
    if (k === 'ready') { o.codex_account_current = { email: 'me@example.com', plan: 'plus' }; o.grok_accounts_list = [{ email: 'me@example.com', current: true }] }
    return o
  },
}
