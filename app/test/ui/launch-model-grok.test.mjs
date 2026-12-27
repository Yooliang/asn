import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { launchModelView, pickedModel, remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'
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

test('替別台開 Grok：那台有沒有這個功能還分不出來，先不出下拉、也不把型號送出去', () => {
  const launcher = { profiles: [{ id: 'grok', engine: 'acp', mode: 'background' }], launch_model: true, models: [{ vendor: 'grok', status: 'ok', models: [{ id: 'grok-4.7', name: 'grok-4.7' }] }] }
  const row = { id: 'grok', profileId: 'grok' }
  assert.equal(remoteLaunchModelChoice(launcher, row, 'acp').show, false)
  const req = buildLaunchRequest({ node: 'N', name: '小格', cwd: 'D:/x', first: '', profile: 'grok' }, { run: 'acp', row, launcher, model: 'grok-4.7' })
  assert.equal('model' in req, false)
})
