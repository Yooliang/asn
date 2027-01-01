import { AT_JS, CALLS_JS, CATCH_FAIL_END_JS, FAIL_JS, SLEEP_JS, TXT_JS, VIS_JS, pollMsJs, realJs } from '../smoke-probe-js.mjs'
import { GEM_GONE, GEM_OK, agyModels } from '../smoke-agy.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { fid } from '../smoke-codes.mjs'
import { geminiModels } from '../../../ui/lib/launch/model-gemini.mjs'

const MODEL_IDS = geminiModels(agyModels.map(({ id, name }) => ({ id, label: name }))).map(m => m.id)

const PI_MODELS = [['anthropic', 'claude-sonnet-5'], ['openai-codex', 'gpt-6'], ['openai-codex', 'gpt-6-mini']].map(([provider, model]) => ({ provider, model, thinking: true }))

export const dlswProbeSource = ({ kase }) => `(async () => {
  const kase = ${JSON.stringify(kase)};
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
    const picker = () => waitFor(() => { const b = [...document.querySelectorAll('.dlg [data-pick="model"]')].find(vis); return b ? b.closest('.dlg') : null }, 60);
    const chips = (box, key) => [...box.querySelectorAll('[data-pick="' + key + '"] button')].filter(vis);
    const note = () => [...document.querySelectorAll('.dlg .asn-note[role="status"]')].find(vis) || null;
    if (kase === 'claude') {
      const box = await picker();
      if (!box) return fail('點了切換模型沒有出現對話框');
      const names = key => chips(box, key);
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
    if (kase === 'pi') {
      const box = await picker();
      if (!box) return fail('清單沒有出現：' + txt(note()));
      const names = key => chips(box, key).map(b => b.dataset.value).join('|');
      if (names('model') !== 'anthropic|openai-codex') return fail('提供者的選項不對：' + names('model'));
      await real({ click: at(chips(box, 'model').find(b => b.dataset.value === 'openai-codex')) }, 300);
      if (names('version') !== 'gpt-6|gpt-6-mini') return fail('模型的選項不對：' + names('version'));
      if (names('effort') !== 'off|minimal|low|medium|high|xhigh|max') return fail('思考強度的選項不對：' + names('effort'));
      const wide = ['model', 'version', 'effort'].flatMap(k => chips(box, k)).find(b => b.scrollWidth > b.clientWidth + 1);
      if (wide) return fail('字放不下：' + txt(wide));
      const go = [...box.querySelectorAll('.asn-actions button')].find(b => txt(b) === '切換');
      if (!go || go.disabled) return fail('選了別的模型「切換」要能按');
      if (calls('relay_partner_op')[0]?.[1]?.body?.op !== 'info') return fail('要先問那個視窗目前的模型');
      return { ok: true, why: '' };
    }
    const far = kase.startsWith('agy-remote');
    if (kase.endsWith('-unavailable')) {
      if (!(await waitFor(note, 60))) return fail('讀不到時要有說明');
      const why = far ? '讀不到型號清單：Gemini 還沒登入（到那台電腦登入後再試）' : '讀不到型號清單：Gemini 還沒登入（登入後再試）';
      if (!txt(note()).includes(why)) return fail('說明不對：' + txt(note()));
      if (far && !txt(note()).includes('那台電腦約每 10 分鐘會自己更新一次清單')) return fail('要說明那台會定期更新：' + txt(note()));
      if (![...note().querySelectorAll('button')].some(b => txt(b) === '再查一次')) return fail('要有「再查一次」鈕');
    } else {
      const box = await picker();
      if (!box) return fail('清單沒有出現：' + txt(note()));
      if (note()) return fail('讀到清單不該有說明：' + txt(note()));
      const got = chips(box, 'model').map(b => b.dataset.value);
      if (got.join('|') !== ${JSON.stringify(MODEL_IDS.join('|'))}) return fail('模型的選項不對：' + got.join('、'));
      const wide = chips(box, 'model').find(b => b.scrollWidth > b.clientWidth + 1);
      if (wide) return fail('模型的字放不下：' + txt(wide));
      await real({ click: at(chips(box, 'model').find(b => b.dataset.value === 'gemini-4-argon')) }, 300);
      const levels = chips(box, 'effort').map(b => b.dataset.value).join('|');
      if (levels !== 'low|medium|high') return fail('思考強度的選項不對：' + levels);
      const go = [...box.querySelectorAll('.asn-actions button')].find(b => txt(b) === '切換');
      if (!go || go.disabled) return fail('選了別的模型「切換」要能按');
    }
    const asked = calls('agent_models')[0]?.[1];
    if (far && asked) return fail('工作者在別台，不該向本機讀清單：' + JSON.stringify(asked));
    if (!far && (!asked || asked.vendor !== 'gemini' || asked.force !== false)) return fail('應向本機讀 gemini 的清單：' + JSON.stringify(asked));
    return { ok: true, why: '' };
  ${CATCH_FAIL_END_JS}`

const scene = (name, kase, bar) => ({
  name, page: 'pages/list/list.html', width: 900, height: 700,
  state: { signedIn: true, bar, dlsw: kase },
  ready: '#app.win .actionbar .abtn[aria-label="管理"]', probe: { switchModels: { kase } }, shot: `${name}.png`,
})

export default {
  key: 'switchModels',
  kind: '電腦版切換模型的型號清單檢查',
  source: probe => dlswProbeSource(probe.switchModels),
  scenarios: [
    scene('list-switch-models-agy', 'agy', 'acp'),
    scene('list-switch-models-agy-unavailable', 'agy-unavailable', 'acp'),
    scene('list-switch-models-claude', 'claude', 'claude'),
    scene('list-switch-models-agy-remote', 'agy-remote', 'acp'),
    scene('list-switch-models-agy-remote-unavailable', 'agy-remote-unavailable', 'acp'),
    scene('list-switch-models-pi', 'pi', 'claude'),
  ],
  table: (scenario, t) => {
    const k = scenario.state?.dlsw
    if (!k) return undefined
    if (k === 'pi') return {
      relay_list: { members: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', engine: 'pi', model: 'anthropic/claude-sonnet-5', cwd_label: 'demo' }] }] },
      store_load: storeWithMe(t, deskMe({ tabs: [fid('Q', 'demo')] })),
      relay_launchers: { machines: [{ node: 'Q', online: true, launcher: { profiles: [{ id: 'pi', engine: 'pi', mode: 'window' }], cwd_allow: ['D:/work'], pi_models: PI_MODELS } }] },
      relay_partner_op: { id: 'op-1' },
      relay_partner_ops: { ops: [{ id: 'op-1', status: 'ok', result: { engine: 'pi', model: 'anthropic/claude-sonnet-5', effort: 'medium', status: 'idle' } }] },
    }
    if (k.startsWith('agy-remote')) {
      const rg = k === 'agy-remote-unavailable' ? GEM_GONE : GEM_OK
      return {
        relay_list: { members: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', engine: 'gemini', model: 'gemini-4-neon-high', cwd_label: 'demo' }] }] },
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
