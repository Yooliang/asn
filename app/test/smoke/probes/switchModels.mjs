import { ARGON_HIGH_GUARD_JS, AT_JS, CALLS_JS, CATCH_FAIL_END_JS, FAIL_JS, NOTE_ON_FAIL_GUARD_JS, NOTE_READY_GUARD_JS, SLEEP_JS, TXT_JS, VIS_JS, pollMsJs, realJs } from '../smoke-probe-js.mjs'
import { GEM_GONE, GEM_OK, agyModels } from '../smoke-agy.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { fid } from '../smoke-codes.mjs'

const NO_INPUT_FALLBACK_GUARD_JS = `if (!input() || select()) return fail('讀不到時應退回輸入框');`

const O_JS = `const o = [...select().options].map(x => x.textContent.trim());`

const LIST_COUNT_GUARD_JS = `if (o.length !== ${agyModels.length}) return fail('清單筆數不對：' + o.length);`
export const dlswProbeSource = ({ kase, closed = false }) => `(async () => {
  const kase = ${JSON.stringify(kase)}, closed = ${JSON.stringify(closed)};
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollMsJs('waitFor', 60)}
  ${TXT_JS}
  ${CALLS_JS}
  ${FAIL_JS}
  try {
    const btn = await waitFor(() => [...document.querySelectorAll('.actionbar .abtn[data-slot="model"]')].find(vis), 80);
    if (!btn) return fail('找不到功能列的「切換模型」');
    await real({ click: at(btn) }, 500);
    if (kase === 'claude') {
      const box = await waitFor(() => { const b = [...document.querySelectorAll('.dlg [data-pick="model"]')].find(vis); return b ? b.closest('.dlg') : null }, 60);
      if (!box) return fail('點了切換模型沒有出現對話框');
      const names = key => [...box.querySelectorAll('[data-pick="' + key + '"] button')].filter(vis);
      for (const [key, want] of [['model', 'fable|opus|sonnet|haiku'], ['version', '5.6|5.5|5'], ['effort', 'low|medium|high|xhigh|max']]) {
        const got = names(key).map(b => b.dataset.value).join('|');
        if (got !== want) return fail(key + ' 的選項不對：' + got);
        const on = names(key).filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.value).join('|');
        const now = { model: 'opus', version: '5.5', effort: 'medium' }[key];
        if (on !== now) return fail(key + ' 應該停在目前用的 ' + now + '：' + on);
        const wide = names(key).find(b => b.scrollWidth > b.clientWidth + 1);
        if (wide) return fail(key + ' 的字放不下：' + txt(wide));
      }
      const go = [...box.querySelectorAll('.asn-actions button')].find(b => txt(b) === '切換');
      if (!go || !go.disabled) return fail('跟目前一樣時「切換」不能按');
      await real({ click: at(names('version')[0]) }, 300);
      if (go.disabled) return fail('選了別的版本「切換」要能按');
      if (calls('agent_models').length) return fail('Claude 不該向本機讀清單');
      return { ok: true, why: '' };
    }
    const dlg = await waitFor(() => [...document.querySelectorAll('.partner-dlg, .asn-dialog, [role="dialog"]')].find(x => vis(x) && txt(x).includes('模型')), 60);
    if (!dlg) return fail('點了切換模型沒有開出對話框');
    const select = () => [...dlg.querySelectorAll('select[aria-label="模型"]')].find(vis) || null;
    const input = () => [...dlg.querySelectorAll('input[aria-label="模型"]')].find(vis) || null;
    const note = () => [...dlg.querySelectorAll('.asn-note[aria-label="型號清單狀況"]')].find(vis) || null;
    if (kase === 'agy-remote') {
      // #2355 P4：工作者在別台（辦公室），清單讀那台回報的摘要（向後台問 launchers），不向本機讀
      if (!(await waitFor(select, 60))) return fail('別台工作者的清單沒有出現（還是輸入框？）：' + (input() ? '輸入框' : '都沒有') + '／' + txt(note()));
      if (calls('agent_models').length) return fail('工作者在別台，不該向本機讀清單：' + JSON.stringify(calls('agent_models')));
      ${O_JS}
      ${LIST_COUNT_GUARD_JS}
      if (note()) return fail('讀到清單不該有說明：' + txt(note()));
      if (!closed) select().size = 9;
      return { ok: true, why: '' };
    }
    if (kase === 'agy-remote-unavailable') {
      ${NOTE_ON_FAIL_GUARD_JS}
      if (!txt(note()).includes('讀不到型號清單：Gemini 還沒登入（到那台電腦登入後再試）')) return fail('說明不對：' + txt(note()));
      if (!txt(note()).includes('那台電腦約每 10 分鐘會自己更新一次清單')) return fail('要說明那台會定期更新：' + txt(note()));
      ${NO_INPUT_FALLBACK_GUARD_JS}
      if (![...note().querySelectorAll('button')].some(b => txt(b) === '再查一次')) return fail('要有「再查一次」鈕');
      if (calls('agent_models').length) return fail('工作者在別台，不該向本機讀清單');
      return { ok: true, why: '' };
    }
    const call = calls('agent_models')[0]?.[1];
    if (!call || call.vendor !== 'gemini' || call.force !== false) return fail('應向本機讀 gemini 的清單：' + JSON.stringify(call));
    if (kase === 'agy') {
      if (!(await waitFor(select, 60))) return fail('清單沒有出現（還是輸入框？）：' + (input() ? '輸入框' : '都沒有'));
      ${O_JS}
      ${LIST_COUNT_GUARD_JS}
      ${ARGON_HIGH_GUARD_JS}
      ${NOTE_READY_GUARD_JS}
      if (!closed) select().size = 9;   // 截圖用：把下拉撐成清單才拍得到選項；收合版（closed）不撐開，拍實際畫面
      if (closed && select().size > 1) return fail('收合版的型號應該是下拉，不是展開的清單');
      return { ok: true, why: '' };
    }
    if (kase === 'agy-unavailable') {
      ${NOTE_ON_FAIL_GUARD_JS}
      if (!txt(note()).includes('讀不到型號清單：Gemini 還沒登入（登入後再試）')) return fail('說明不對：' + txt(note()));
      ${NO_INPUT_FALLBACK_GUARD_JS}
      if (![...note().querySelectorAll('button')].some(b => txt(b) === '重新讀取')) return fail('要有「重新讀取」鈕');
      return { ok: true, why: '' };
    }
    return fail('不認得的檢查：' + kase);
  ${CATCH_FAIL_END_JS}`

const scene = (name, kase, bar, closed = false) => ({
  name, page: 'pages/list/list.html', width: 900, height: 700,
  state: { signedIn: true, bar, dlsw: kase },
  ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: { switchModels: { kase, closed } }, shot: `${name}.png`,
})

export default {
  key: 'switchModels',
  kind: '電腦版切換模型的型號清單檢查',
  source: probe => dlswProbeSource(probe.switchModels),
  scenarios: [
    scene('list-switch-models-agy', 'agy', 'acp'),
    scene('list-switch-models-agy-unavailable', 'agy-unavailable', 'acp'),
    scene('list-switch-models-claude', 'claude', 'claude'),
    scene('list-switch-models-agy-closed', 'agy', 'acp', true),   // 收合版：實際畫面的下拉
    // #2355 P4：工作者在別台（辦公室）：清單讀那台回報的摘要（向後台問 launchers），不向本機讀
    scene('list-switch-models-agy-remote', 'agy-remote', 'acp'),
    scene('list-switch-models-agy-remote-closed', 'agy-remote', 'acp', true),
    scene('list-switch-models-agy-remote-unavailable', 'agy-remote-unavailable', 'acp'),
  ],
  table: (scenario, t) => {
    const k = scenario.state?.dlsw
    if (!k) return undefined
    if (k.startsWith('agy-remote')) {
      const rg = k === 'agy-remote-unavailable' ? GEM_GONE : GEM_OK
      return {
        relay_list: { members: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', engine: 'gemini', cwd_label: 'demo' }] }] },
        store_load: storeWithMe(t, deskMe({ tabs: [fid('Q', 'demo')] })),
        relay_launchers: { machines: [{ node: 'Q', online: true, launcher: { profiles: [{ id: 'gemini', engine: 'acp', mode: 'background' }], cwd_allow: ['D:/work'], launch_model: true, models: [rg] } }] },
        agent_models: { models: [] },
      }
    }
    const gem = k === 'agy-unavailable' ? GEM_GONE : GEM_OK
    return {
      agent_models: { by: 'vendor', values: { gemini: { models: [gem] } }, fallback: { models: [] } },
      model_switch_query: { ok: true, canSwitch: true, idle: true, model: 'claude-opus-5-5', effort: 'medium', viaPlugin: true, pid: 4242, sessionId: 's-1' },
    }
  },
}
