import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { catalogLabel, launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { launchModelView, pickedModel, remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { NONE_TEXT } from '../../ui/lib/launch/remote-models.mjs'
import { createModelLoader } from '../../ui/lib/launch/local-models.mjs'
import { buildLaunchRequest } from '../../ui/lib/mobile/mobile-launch.mjs'

mock.method(console, 'info', () => {})

const read = async entry => {
  const c = launchModelChoices('grok', 'acp', { engine: 'acp' })
  const asked = []
  let view = null
  await createModelLoader({ fetch: async a => { asked.push(a); return { models: [entry] } }, onChange: (_, v) => { view = v } }).load(c.vendor)
  return { asked, view: launchModelView(c, view) }
}

test('在這台開 Grok：第 2 頁有型號下拉，清單向這台的 Grok 讀，照原文列', async () => {
  const { asked, view } = await read({ vendor: 'grok', status: 'ok', code: 'ok', models: [{ id: 'grok-4.7', name: 'grok-4.7' }, { id: 'kimi-k3', name: 'kimi-k3' }] })
  assert.deepEqual(asked, [{ vendor: 'grok', force: false }])
  assert.equal(view.show, true)
  assert.deepEqual(view.models.map(m => m.id), ['grok-4.7', 'kimi-k3'], '不是 grok 開頭的也列')
  assert.equal(pickedModel(view, 'grok-4.7'), 'grok-4.7')
  assert.equal(pickedModel(view, 'grok-0'), '', '不在清單裡的不帶')
})

test('讀不到 Grok 的清單：寫原因，不指定型號照樣開得了', async () => {
  const { view } = await read({ vendor: 'grok', status: 'unavailable', code: 'not_logged_in', models: [] })
  assert.match(view.note, /Grok 還沒登入/)
  assert.deepEqual(view.models, [])
  assert.equal(pickedModel(view, 'grok-4.7'), '')
})

test('Grok 開在 ASN 終端、經 pi：不能指定型號', () => {
  for (const run of ['term', 'pi']) assert.equal(launchModelChoices('grok', run, { engine: 'acp' }).show, false, run)
})

const GOLDEN = JSON.parse(readFileSync(new URL('../../../shared/test-vectors/launcher-summary-models-2355p4.json', import.meta.url), 'utf8'))
const LIST = [{ vendor: 'grok', status: 'ok', models: [{ id: 'grok-4.7', name: 'grok-4.7' }] }]
const far = extra => ({ profiles: [{ id: 'grok', engine: 'acp', mode: 'background' }], launch_model: true, models: LIST, ...extra })
const row = { id: 'grok', profileId: 'grok' }
const send = launcher => buildLaunchRequest({ node: 'N', name: '小格', cwd: 'D:/x', first: '', profile: 'grok' }, { run: 'acp', row, launcher, model: 'grok-4.7' })

test('替別台開 Grok：那台說收得到 Grok 的型號，就出下拉、把選的送過去', () => {
  const launcher = far({ launch_model_vendors: GOLDEN.launch_model_vendors })
  const c = remoteLaunchModelChoice(launcher, row, 'acp')
  assert.deepEqual([c.show, c.kind, c.vendor, c.note], [true, 'list', 'grok', ''])
  assert.equal(send(launcher).model, 'grok-4.7')
})

test('替別台開 Grok：那台收不了 Grok 的型號，不出下拉、不送型號；舊版寫明要先更新，有回報清單的不叫人更新', () => {
  for (const [launch_model_vendors, note] of [[undefined, NONE_TEXT], [['claude', 'gemini'], t('launch.model_not_taken')]]) {
    const c = remoteLaunchModelChoice(far({ launch_model_vendors }), row, 'acp')
    assert.deepEqual([c.show, c.note], [false, note])
    assert.equal('model' in send(far({ launch_model_vendors })), false)
  }
})

test('讀清單的說明用 Grok 這個名字，不用代號', () => {
  assert.deepEqual(['grok', 'gemini', 'codex', '沒聽過'].map(catalogLabel), ['Grok', 'Gemini', 'Codex', '沒聽過'])
})
