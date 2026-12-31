import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { createMuseSwitcher } from '../../ui/lib/launch/model-muse.mjs'
import { nowText } from '../../ui/lib/launch/model-choices.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { LAUNCH_MODEL_RULES, remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'

const friend = { id: 'P/小繆', node: 'P', agent: '小繆', nick: '小繆', engine: 'muse-code', model: 'muse-ember-1.1' }
const models = [{ id: 'muse-spark-1.2', name: 'muse-spark-1.2' }, { id: 'muse-ember-1.1', name: 'muse-ember-1.1' }]
const ok = { vendor: 'muse', status: 'ok', models }
const row = { id: 'muse', profileId: 'muse' }
const there = vendors => ({ launch_model: true, launch_model_vendors: vendors, profiles: [{ id: 'muse', engine: 'acp', mode: 'background' }] })

test('#9231 開新夥伴：這台的 Muse 可以選型號；別台要說它收 Muse 的型號才給選', () => {
  assert.deepEqual(launchModelChoices('muse', 'acp'), { show: true, kind: 'list', vendor: 'muse', models: [], note: '' })
  assert.equal(remoteLaunchModelChoice(there(['claude', 'gemini', 'muse']), row, 'acp').vendor, 'muse')
  const old = remoteLaunchModelChoice(there(['claude', 'gemini']), row, 'acp')
  assert.deepEqual([old.show, Boolean(old.note)], [false, true])
  assert.deepEqual(['gemini', 'codex', 'muse', '別家'].map(LAUNCH_MODEL_RULES.vendorLabel), ['Gemini', 'Codex', 'Muse Code', '別家'])
})

test('#9231 對話中切換：向 Muse 要清單，現在用的那個標出來；雲端的 Muse 不走這條', async () => {
  const asked = []
  const api = { agentModels: async a => { asked.push(a); return { models: [ok] } }, launchers: async () => assert.fail('這台不用問別台') }
  const st = await modelSwitcherFor(friend, { selfNode: 'P', api }).query(friend, { force: true })
  assert.deepEqual(asked, [{ vendor: 'muse', force: true }])
  assert.deepEqual(st.choices.models.map(m => m.id), models.map(m => m.id))
  assert.equal(nowText(st.choices), 'muse-ember-1.1')
  assert.match(st.choices.effect, /對話會保留/)
  assert.deepEqual(['P', 'Q'].map(n => modelRoute(friend, n)), ['muse', 'muse'])
  assert.notEqual(modelRoute({ ...friend, engine: 'muse' }, 'P'), 'muse')
})

test('#9231 讀不到清單：說是 Muse Code 沒登入，還是可以自己輸入代號', async () => {
  const api = { agentModels: async () => ({ models: [{ vendor: 'muse', status: 'unavailable', code: 'not_logged_in', models: [] }] }) }
  const st = await createMuseSwitcher({ api, selfNode: 'P' }).query(friend)
  assert.match(st.reason, /Muse Code 還沒登入/)
  assert.match(st.choices.typed.note, /可以自己輸入代號/)
  assert.match(st.choices.typed.placeholder, /muse-spark/)
  assert.match(st.choices.typed.problem('a b'), /型號代號|模型代號/)
})
