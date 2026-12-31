import { AT_JS, CALLS_JS, CATCH_END_JS, MODEL_CARDS_JS, PARTNER_DLG_JS, SLEEP_JS, TXT_JS, VIS_JS, openLaunchDialogJs, pollJs, realJs } from '../smoke-probe-js.mjs'
import { CLAUDE, detectTools, listScene } from '../smoke-launch.mjs'

const GROK_HINT = 'ASN 還不能替你安裝 Grok CLI，請到 xAI 官網照說明安裝（若 PATH 上已有社群版 grok，請先移除以免衝突）；裝好後 ASN 會自動偵測。'
const DETECT = detectTools(['claude', 'codex', 'agy'])
DETECT.tools.find(t => t.id === 'grok').install_blurb = GROK_HINT
const STATUS = { tools: [{ id: 'claude', installed: true, login: 'in', login_count: 1 }, { id: 'codex', installed: true, login: 'out', login_count: 0 }, { id: 'agy', installed: true, login: 'unknown', login_count: 0 }] }

export const dlaunchProbeSource = ({ step = 2, termServer = true, guide = false } = {}) => `(async () => {
  const want = ${JSON.stringify({ step, termServer, guide })};
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollJs('waitFor', 60)}
  ${TXT_JS}
  ${CALLS_JS}
  ${PARTNER_DLG_JS}
  const stepNow = () => txt(dlg()?.querySelector('.lst-steps li.is-now'));
  try {
    ${openLaunchDialogJs({ useFail: false })}
    // ---- 第 2 頁 ----
    if (stepNow() !== '模型') return { ok: false, why: '對話框應該直接在第 2 步：' + stepNow() };
    await sleep(300);
    ${MODEL_CARDS_JS}
    if (want.step === 2) {
    const steps = [...dlg().querySelectorAll('.lst-steps li')].map(txt).join('|');
    if (steps !== '設備|模型|設定|啟動|回報|完成') return { ok: false, why: '步驟列不對：' + steps };
    if (dlg().querySelector('.partner-run') || dlg().querySelector('input[name="partner-run"]')) return { ok: false, why: '第 2 頁還有「運行」選項' };
    // 只看畫面上看得到的字（innerText 不含被收起的第 3 頁）
    const shown = dlg().innerText.replace(/\\s+/g, ' ');
    if (shown.includes('運行')) return { ok: false, why: '對話框畫面上還寫著「運行」：' + shown.slice(0, 160) };
    const cardInfo = c => ({ label: txt(c.querySelector('.asn-choice-lb')), tag: txt(c.querySelector('.asn-choice-tag')), disabled: c.className.includes('off') })
    const got = cards().map(c => { const i = cardInfo(c); return i.label + '/' + i.tag + '/' + (i.disabled ? '灰' : '可') }).join('、');
    const wantCards = 'Claude/終端畫面/可、Gemini/無終端畫面/可、Codex/尚未登入/灰、Grok/尚未安裝/灰、DeepSeek/尚未安裝/灰、MiniMax/尚未安裝/灰';
    if (got !== wantCards) return { ok: false, why: '廠牌卡與標示不對：' + got + '（應為 ' + wantCards + '）' };
    // 標示在卡片右邊、跟名稱同一行
    for (const c of cards()) {
      const tag = c.querySelector('.asn-choice-tag'); if (!tag) continue;
      const a = c.querySelector('.asn-choice-lb').getBoundingClientRect(), b = tag.getBoundingClientRect(), box = c.getBoundingClientRect();
      if (Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) > 8) return { ok: false, why: '標示跟名稱不在同一行：' + txt(c) };
      if (b.left < a.right - 0.5 || b.right > box.right + 0.5) return { ok: false, why: '標示不在卡片右邊：' + txt(c) };
      if (c.scrollWidth > c.clientWidth + 1) return { ok: false, why: '卡片字被切掉：' + txt(c) };
    }
    if (!cards()[0].className.includes('on')) return { ok: false, why: 'Claude 沒有被選起來' };
    for (const c of cards().filter(x => x.className.includes('off'))) { c.click(); await sleep(60) }
    if (!cards()[0].className.includes('on') || cards().filter(c => c.className.includes('on')).length !== 1) return { ok: false, why: '點反灰的卡片之後選取變了' };
    const codexTag = cards()[2].querySelector('.asn-choice-tag'), missTag = cards()[3].querySelector('.asn-choice-tag');
    if (getComputedStyle(codexTag).color === getComputedStyle(missTag).color) return { ok: false, why: '尚未登入與尚未安裝的字樣顏色一樣，分不出來' };
    const arrow = cards()[2].querySelector('.asn-choice-go');
    if (!arrow || !vis(arrow)) return { ok: false, why: '尚未登入的 Codex 那列沒有箭頭按鈕' };
    const ab = arrow.getBoundingClientRect(), rb = cards()[2].getBoundingClientRect(), tb = codexTag.getBoundingClientRect();
    if (ab.left < tb.right - 0.5 || ab.right > rb.right + 0.5 || ab.top < rb.top - 0.5 || ab.bottom > rb.bottom + 0.5) return { ok: false, why: '箭頭按鈕不在那列的最後面' };
    if (getComputedStyle(arrow).opacity !== '1' || getComputedStyle(cards()[2]).opacity !== '1') return { ok: false, why: '箭頭按鈕跟著反灰了' };
    const heights = cards().map(c => c.getBoundingClientRect().height);
    if (Math.max(...heights) - Math.min(...heights) > 1) return { ok: false, why: '有箭頭的那列高度跟別列不一樣：' + heights.join('、') };
    arrow.click(); await sleep(200);
    const guide = () => [...dlg().querySelectorAll('.partner-step')].find(x => x.getAttribute('aria-label') === '去登入 Codex');
    if (!guide() || !vis(guide())) return { ok: false, why: '按箭頭沒有進登入引導' };
    if (cards().some(vis)) return { ok: false, why: '進了引導，廠牌清單還在' };
    if (guide().querySelectorAll('li').length !== 3) return { ok: false, why: '引導不是三個步驟' };
    if (want.guide === true) return { ok: true, why: '' };
    const openBtn = [...guide().querySelectorAll('button')].find(b => txt(b) === '開登入視窗');
    if (!openBtn) return { ok: false, why: '引導沒有「開登入視窗」' };
    openBtn.click();
    if (!(await waitFor(() => calls('ai_cli_login').length === 1, 40))) return { ok: false, why: '按「開登入視窗」沒有開登入視窗' };
    if (JSON.stringify(calls('ai_cli_login')[0][1]) !== JSON.stringify({ toolId: 'codex' })) return { ok: false, why: '開的不是 Codex 的登入：' + JSON.stringify(calls('ai_cli_login')[0][1]) };
    [...guide().querySelectorAll('button')].find(b => txt(b).includes('回廠牌列表')).click(); await sleep(200);
    if (guide() || !vis(cards()[0])) return { ok: false, why: '按「回廠牌列表」沒有回到清單' };
    if (cards().some(c => Boolean(c.querySelector('.asn-choice-go')) !== c.className.includes('off'))) return { ok: false, why: '尚未登入、尚未安裝的列才有箭頭按鈕，而且每一列都要有' };
    const install = () => [...dlg().querySelectorAll('.partner-step')].find(x => x.getAttribute('aria-label') === '看 Grok 的安裝說明');
    cards()[3].querySelector('.asn-choice-go').click(); await sleep(200);
    if (!install() || !vis(install())) return { ok: false, why: '按 Grok 的箭頭沒有進安裝說明' };
    if (cards().some(vis)) return { ok: false, why: '進了安裝說明，廠牌清單還在' };
    if (!txt(install()).includes(${JSON.stringify(GROK_HINT)})) return { ok: false, why: '安裝說明不是這台回報的那一句：' + txt(install()) };
    if (![...install().querySelectorAll('.ng-link')].some(a => txt(a) === 'Grok 官網' && vis(a))) return { ok: false, why: '安裝說明沒有 Grok 官網的連結' };
    if (![...install().querySelectorAll('button')].some(b => txt(b) === '重新檢查' && vis(b))) return { ok: false, why: '安裝說明沒有「重新檢查」' };
    if (want.guide === 'install') return { ok: true, why: '' };
    [...install().querySelectorAll('button')].find(b => txt(b).includes('回廠牌列表')).click(); await sleep(200);
    cards()[0].click(); await sleep(150);
    // 型號：Claude 有，選項是三個別名
    const pick = dlg().querySelector('.partner-model-pick select');
    if (!pick || !vis(pick)) return { ok: false, why: 'Claude 沒有型號下拉' };
    if ([...pick.options].length < 4) return { ok: false, why: '型號下拉選項太少：' + [...pick.options].map(o => o.textContent).join('、') };
    // Gemini：也有型號（內建通道），而且切過去還是只有一個被選
    cards()[1].click(); await sleep(150);
    if (!cards()[1].className.includes('on')) return { ok: false, why: '點 Gemini 沒有選起來' };
    // 清單向本機讀（#2355），讀到才有選項
    await waitFor(() => (dlg().querySelector('.partner-model-pick select')?.options.length ?? 0) > 1, 40);
    const gp = dlg().querySelector('.partner-model-pick select');
    if (!gp || !vis(gp) || ![...gp.options].some(o => /Gemini/.test(o.textContent))) return { ok: false, why: 'Gemini 沒有型號下拉' };
    cards()[0].click(); await sleep(150);
    await sleep(200);
    return { ok: true, why: '' };
    }
    // ---- 第 3 頁 ----
    const nextBtn = () => [...dlg().querySelectorAll('.partner-actions .asn-btn.lv-primary')].find(vis);
    const goPage3 = async () => { const b = nextBtn(); if (!b || b.disabled) return '第 2 頁的「下一步」不能按'; b.click(); await sleep(250); return stepNow() === '設定' ? '' : '按下一步沒有到第 3 頁：' + stepNow() };
    let bad = await goPage3();
    if (bad) return { ok: false, why: bad };
    const labels = [...dlg().querySelectorAll('label')].filter(vis).map(l => txt(l).slice(0, 12));
    for (const w of ['名字', '工作資料夾', '第一句話']) { if (!labels.some(l => l.startsWith(w))) return { ok: false, why: '第 3 頁少了「' + w + '」：' + labels.join('、') } }
    if (dlg().querySelector('.partner-display') || dlg().innerText.includes('顯示方式')) return { ok: false, why: '第 3 頁不該有「顯示方式」' };
    if ([...dlg().querySelectorAll('.partner-sum')].some(vis)) return { ok: false, why: '第 3 頁還有摘要列' };
    if ([...dlg().querySelectorAll('select[aria-label="經 pi 開的模型"]')].some(vis)) return { ok: false, why: '第 3 頁還有 pi 的模型下拉' };
    const go = [...dlg().querySelectorAll('.partner-actions .asn-btn.lv-primary')].find(vis);
    if (!go || txt(go) !== '開始') return { ok: false, why: '第 3 頁的按鈕應該寫「開始」：' + txt(go) };
    if (want.step === 3) {
      await sleep(200);
      return { ok: true, why: '' };
    }
    // ---- 送出 ----
    const name = dlg().querySelector('input[aria-label="夥伴名字"]');
    if (!name || !name.value.trim()) return { ok: false, why: '名字沒有預設值' };
    const cwd = dlg().querySelector('select[aria-label="工作資料夾"]');
    if (!cwd || !cwd.value) return { ok: false, why: '工作資料夾沒有預設值' };
    const n0 = calls('partner_launch_local').length;
    go.click();
    if (!(await waitFor(() => calls('partner_launch_local').length > n0, 40))) return { ok: false, why: '按「開始」沒有呼叫 partner_launch_local' };
    const req = calls('partner_launch_local').pop()[1]?.req ?? {};
    if (req.profile !== 'claude') return { ok: false, why: '送出的 profile 應該是 claude：' + JSON.stringify(req) };
    if ('run' in req) return { ok: false, why: '送出的內容不該有 run：' + JSON.stringify(req) };
    if ('display' in req) return { ok: false, why: '送出的內容不該有 display：' + JSON.stringify(req) };
    return { ok: true, why: '' };
  ${CATCH_END_JS}`

const scene = (name, cfg, shot = true, skin = '', width = 900) => listScene({ name, width, state: { signedIn: true, dlaunch: true, ...(skin ? { skin } : {}) }, probe: { dlaunch: typeof cfg === 'object' ? cfg : { step: cfg } }, shot })

export default {
  key: 'dlaunch',
  kind: '電腦版開新夥伴三頁檢查',
  source: probe => dlaunchProbeSource(probe.dlaunch),
  scenarios: [
    scene('list-launch-dlg2', 2),
    scene('list-launch-dlg2-modern', 2, true, 'modern'),
    scene('list-launch-dlg2-line', 2, true, 'line'),
    scene('list-launch-dlg2-narrow', 2, true, '', 420),
    scene('list-launch-dlg2-modern-narrow', 2, true, 'modern', 420),
    scene('list-launch-dlg2-line-narrow', 2, true, 'line', 420),
    scene('list-launch-login', { step: 2, guide: true }),
    scene('list-launch-login-modern', { step: 2, guide: true }, true, 'modern'),
    scene('list-launch-login-line', { step: 2, guide: true }, true, 'line'),
    scene('list-launch-login-narrow', { step: 2, guide: true }, true, '', 420),
    scene('list-launch-login-modern-narrow', { step: 2, guide: true }, true, 'modern', 420),
    scene('list-launch-login-line-narrow', { step: 2, guide: true }, true, 'line', 420),
    scene('list-launch-install', { step: 2, guide: 'install' }),
    scene('list-launch-install-modern', { step: 2, guide: 'install' }, true, 'modern'),
    scene('list-launch-install-line', { step: 2, guide: 'install' }, true, 'line'),
    scene('list-launch-install-narrow', { step: 2, guide: 'install' }, true, '', 420),
    scene('list-launch-install-modern-narrow', { step: 2, guide: 'install' }, true, 'modern', 420),
    scene('list-launch-install-line-narrow', { step: 2, guide: 'install' }, true, 'line', 420),
    scene('list-launch-dlg3', 3),
    scene('list-launch-dlg-submit', { step: 'submit' }, false),
    scene('list-launch-dlg-submit-bg', { step: 'submit', termServer: false }, false),
  ],
  table: (scenario, t) => {
    if (!scenario.state?.dlaunch) return undefined
    const cfg = scenario.probe?.dlaunch ?? {}
    return {
      open_link: null, ai_cli_login: null, grok_accounts_list: [], launch_cwd_candidates: ['D:/work'],
      bridge_status: { term_server_active: cfg.termServer !== false },
      launch_prefs_get: { cwdAllow: ['D:/work'], recentCwd: [] }, launch_prefs_set: null,
      ai_cli_detect: DETECT, ai_cli_status: STATUS, pi_models: [], pi_providers: [], partner_launch_local: { ok: true },
      claude_accounts_list: CLAUDE, claude_account_current: CLAUDE[0],
      agent_models: { by: 'vendor', values: { gemini: { models: [{ vendor: 'gemini', status: 'ok', models: [{ id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }] }] } }, fallback: { models: [] } },
    }
  },
}
