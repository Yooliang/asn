import { AT_JS, CATCH_FAIL_END_JS, FAIL_JS, OK_JS, SHOWN_JS, SLEEP_JS, TXT_JS, pollJs, realJs } from '../smoke-probe-js.mjs'
import { GEM_OK } from '../smoke-agy.mjs'
import { PID, fid } from '../smoke-codes.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'

const NODE = 'Q'
const PARTNERS = {
  cla: { engine: 'claude', model: 'claude-opus-5-5', effort: 'medium', opened_by: 'asn', mod_installed: true, keys: 'model|version|effort', on: 'opus|5.5|medium', next: 'sonnet' },
  gem: { engine: 'gemini', model: 'gemini-4-neon-high', keys: 'model|effort', on: 'gemini-4-neon|high', next: 'gemini-4-argon' },
  pie: { engine: 'pi', model: 'anthropic/claude-sonnet-5', effort: 'medium', keys: 'model|version|effort', on: 'anthropic|claude-sonnet-5|medium', next: 'openai-codex' },
  gro: { engine: 'grok', model: 'grok-4.6', keys: 'model', on: 'grok-4.6', next: 'grok-4.6-fast' },
}
const NAMES = Object.keys(PARTNERS)
const INFO = Object.fromEntries(NAMES.map(n => { const { keys: _keys, on: _on, next: _next, ...info } = PARTNERS[n]; return [PID(NODE, n), { ...info, status: 'idle' }] }))
const GROK = { vendor: 'grok', status: 'ok', models: [{ id: 'grok-4.6', name: 'Grok 4.6' }, { id: 'grok-4.6-fast', name: 'Grok 4.6 Fast' }] }
const PI = [['anthropic', 'claude-sonnet-5'], ['openai-codex', 'gpt-6'], ['openai-codex', 'gpt-6-mini']].map(([provider, model]) => ({ provider, model, thinking: true }))

const source = () => `(async () => {
  const INFO = ${JSON.stringify(INFO)}, WANT = ${JSON.stringify(PARTNERS)}, PIDS = ${JSON.stringify(Object.fromEntries(NAMES.map(n => [n, PID(NODE, n)])))};
  ${SLEEP_JS}
  ${AT_JS}
  ${SHOWN_JS}
  ${TXT_JS}
  ${realJs(150)}
  ${pollJs('waitFor', 60)}
  ${FAIL_JS}
  const all = s => [...document.querySelectorAll(s)].filter(shown);
  const tap = async el => { el.scrollIntoView({ block: 'nearest' }); await real({ click: at(el) }) };
  const ops = {};
  globalThis.__smokeAround.push(async (cmd, args, next) => {
    if (cmd === 'relay_partner_op') { const id = 'op-' + (Object.keys(ops).length + 1); ops[id] = args.body; return { id } }
    if (cmd === 'relay_partner_ops') return { ops: args.ids.map(id => ({ id, status: 'ok', result: INFO[ops[id].partner_id] })) };
    return next(cmd, args);
  });
  const narrow = innerWidth < 500;
  const goTo = async name => {
    const back = narrow && all('.m-chathead .m-back')[0];
    if (back) await tap(back);
    const row = await waitFor(() => all(narrow ? '.buddy' : '.ctab').find(e => [txt(e), e.getAttribute('aria-label')].join(' ').includes(name)));
    if (row) await tap(row);
    return !!row;
  };
  const openPicker = async () => {
    if (!narrow) return tap(await waitFor(() => all('.actionbar .abtn[data-slot="model"]')[0]));
    await tap(await waitFor(() => all('.chat-area .m-chathead .m-head-more, .chat-area .m-chathead .m-plate')[0]));
    await tap(await waitFor(() => all('.m-ops .m-ops-item').find(b => txt(b).includes('切換模型') && b.getAttribute('aria-disabled') !== 'true')));
  };
  const picks = () => all('[data-pick]');
  const action = label => all('.partner-actions button').find(b => txt(b) === label);
  try {
    for (const round of [1, 2]) for (const name of Object.keys(WANT)) {
      const want = WANT[name], head = name + ' 第 ' + round + ' 次：';
      if (!await goTo(name)) return fail(head + '到不了對話');
      await openPicker();
      if (!await waitFor(() => picks().length)) return fail(head + '清單沒有出現：' + all('.asn-note').map(txt).join('、'));
      const keys = picks().map(s => s.dataset.pick).join('|');
      if (keys !== want.keys) return fail(head + '列出來的項目不對：' + keys);
      const on = picks().map(s => [...s.querySelectorAll('[aria-pressed="true"]')].map(b => b.dataset.value).join('+')).join('|');
      if (on !== want.on) return fail(head + '沒有停在目前用的：' + on);
      for (const b of all('[data-pick="model"] button')) {
        const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let text = walk.nextNode();
        while (text && !text.data.trim()) text = walk.nextNode();
        const word = document.createRange(); word.selectNodeContents(text);
        const split = !/[ -]/.test(text.data.trim()) && word.getClientRects().length > 1;
        if (split) return fail(head + '名字被拆成兩行：' + txt(b));
      }
      const go = action('切換');
      if (!go || !go.disabled) return fail(head + '跟目前一樣時「切換」不能按');
      const [x, y] = at(go);
      if (!go.contains(document.elementFromPoint(x, y))) return fail(head + '「切換」要一打開就看得到，不用先往下捲');
      await tap(all('[data-pick="model"] button').find(b => b.dataset.value === want.next));
      if (action('切換').disabled) return fail(head + '選了別的「切換」要能按');
      const [nx, bottom] = [at(all('.mp-next')[0])[0], all('.mp-next')[0].getBoundingClientRect().bottom - 2];
      if (!all('.mp-next')[0].contains(document.elementFromPoint(nx, bottom))) return fail(head + '選好之後要看得到會發生什麼');
      const last = round === 2;
      await tap(action(last ? '切換' : '取消'));
      if (!await waitFor(() => !picks().length)) return fail(head + '按了之後沒有關掉');
      const sent = Object.values(ops).filter(o => o.op !== 'info');
      if (!last && sent.length) return fail(head + '按取消不該送出');
      if (last && sent.at(-1)?.partner_id !== PIDS[name]) return fail(head + '送給了別的夥伴：' + JSON.stringify(sent.at(-1)));
    }
    ${OK_JS}
  ${CATCH_FAIL_END_JS}`

export default {
  key: 'modelSwitchFour',
  kind: '四家輪流打開切換模型，互不影響',
  source,
  scenarios: [['wide', 900, 700], ['narrow', 360, 740]].map(([where, width, height]) => ({
    name: `list-switch-models-four-${where}`, page: 'pages/list/list.html', width, height,
    state: { signedIn: true, chatMsgs: true, modelSwitchFour: true },
    ready: where === 'wide' ? '#app.win .actionbar .abtn[aria-label="管理"]' : '#app.win .buddy',
    probe: { modelSwitchFour: true }, shot: `list-switch-models-four-${where}.png`,
  })),
  table: (s, t) => (s.state?.modelSwitchFour ? {
    relay_list: { members: [{ id: NODE, name: '辦公室', agents: NAMES.map(name => ({ name, status: 'idle', engine: PARTNERS[name].engine, model: PARTNERS[name].model, cwd_label: name })) }] },
    store_load: storeWithMe(t, deskMe({ tabs: NAMES.map(n => fid(NODE, n)) })),
    relay_launchers: { machines: [{ node: NODE, online: true, launcher: { profiles: [], cwd_allow: ['D:/work'], launch_model: true, models: [GEM_OK, GROK], pi_models: PI } }] },
    relay_partner_op: { id: 'op-0' }, relay_partner_ops: { ops: [] },
  } : undefined),
}
