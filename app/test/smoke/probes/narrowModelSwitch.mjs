import { OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { DTERM_ME, DTERM_MEMBERS, LTERM_MEMBERS, LTERM_ME } from '../smoke-desk-term.mjs'
import { storeWithMe } from '../smoke-me.mjs'

const CHOICES = { local: '[data-pick="model"] button', remote: 'button[data-model]' }
const AFTER_PICK = {
  local: `const go = () => all('.partner-actions button').find(b => b.textContent.trim() === '切換');
  if (!await until(() => go() && !go().disabled)) return { ok: false, why: '本機視窗選了型號後「切換」應該能按' };
  if (!(globalThis.__smokeCalls || []).some(c => c[0] === 'model_switch_query')) return { ok: false, why: '本機視窗沒有查目前的模型' };`,
  remote: `if (!await until(() => (globalThis.__smokeCalls || []).some(c => c[0] === 'relay_partner_op'))) return { ok: false, why: '別台視窗選了型號後沒有送出' };
  if ((globalThis.__smokeCalls || []).some(c => c[0] === 'model_switch_query')) return { ok: false, why: '別台視窗不該走本機切換' };`,
}

const source = where => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const all = s => [...document.querySelectorAll(s)].filter(shown);
  const until = async f => { for (let i = 0; i < 80; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const opener = () => all('.chat-area .m-chathead .m-head-more, .chat-area .m-chathead .m-plate')[0];
  const row = () => all('.m-ops .m-ops-item').find(b => b.textContent.includes('切換模型'));
  if (!await until(opener)) return { ok: false, why: '窄版對話頁沒有打開選單的入口' };
  opener().click();
  if (!await until(() => row() && row().getAttribute('aria-disabled') !== 'true')) return { ok: false, why: '「⋯」裡的切換模型不能按：' + (row()?.textContent || '沒有這一項') };
  row().click();
  const choices = () => all('${CHOICES[where]}');
  if (!await until(() => choices().length === 4 && choices().some(b => !b.disabled))) return { ok: false, why: '應該列四個型號，實際：' + choices().map(b => b.textContent.trim()).join('、') };
  if (all('input[aria-label="模型"]').length) return { ok: false, why: 'Claude 視窗不該出現手打型號的欄位' };
  choices().find(b => !b.disabled && b.textContent.includes('Sonnet')).click();
  ${AFTER_PICK[where]}
  ${OK_CATCH_END_JS}`

const WHERE = {
  local: { members: LTERM_MEMBERS, me: LTERM_ME, launcher: null },
  remote: { members: DTERM_MEMBERS, me: DTERM_ME, launcher: { profiles: [] } },
}

export default {
  key: 'narrowModelSwitch',
  kind: '電腦窄版對 Claude 視窗切換模型',
  source: probe => source(probe.narrowModelSwitch),
  scenarios: Object.keys(WHERE).map(where => ({
    name: `list-narrow-model-switch-${where}`, page: 'pages/list/list.html', width: 390, height: 780,
    state: { signedIn: true, chatMsgs: true, narrowModelSwitch: where },
    ready: '#app.win .chat-area .m-chathead', probe: { narrowModelSwitch: where }, shot: `list-narrow-model-switch-${where}.png`,
  })),
  table: (s, t) => {
    const w = WHERE[s.state?.narrowModelSwitch]
    if (!w) return undefined
    return {
      relay_list: { members: w.members }, store_load: storeWithMe(t, w.me),
      relay_launchers: { machines: [{ node: w.members[0].id, online: true, launcher: w.launcher }] },
      model_switch_query: { ok: true, canSwitch: true, idle: true, model: 'opus', pid: 220, sessionId: 'sid-1' },
      relay_partner_op: { id: 'op-1' }, relay_partner_ops: { ops: [] },
    }
  },
}
