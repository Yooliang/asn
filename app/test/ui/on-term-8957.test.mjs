import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MODEL_CATALOG, launchModelChoices, termProfileOf } from '../../ui/lib/launch/model-catalog.mjs'
import { remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { buildLaunchRequest } from '../../ui/lib/mobile/mobile-launch.mjs'

const rust = readFileSync(new URL('../../src-tauri/src/bridge/launcher.rs', import.meta.url), 'utf8')
const edge = readFileSync(new URL('../../../supabase/functions/_shared/launch.ts', import.meta.url), 'utf8')
const row = id => MODEL_CATALOG.find(m => m.id === id)
const TERM = [{ id: 'gemini-term', label: 'Gemini', engine: 'agy', mode: 'term' }, { id: 'grok-term', label: 'Grok', engine: 'grok', mode: 'term' }]
const host = (vendors = ['claude', 'gemini', 'geminiterm']) => ({ launch_model: true, launch_model_vendors: vendors, profiles: [{ id: 'claude', engine: 'claude', mode: 'window' }, { id: 'gemini', engine: 'acp', mode: 'background' }, { id: 'grok', engine: 'acp', mode: 'background' }, ...TERM], cwd_allow: ['D:/w'] })
const form = profile => ({ node: 'H', name: '小格', cwd: 'D:/w', first: '', profile })

test('_8957_ 畫面送出的終端代號，跟電腦端認得的同一組', () => {
  const table = /const TERM_PROFILES[^=]*= \[(.*)\];/.exec(rust)[1]
  const known = [...table.matchAll(/\("([a-z-]+)"/g)].map(m => m[1])
  assert.deepEqual(MODEL_CATALOG.map(termProfileOf).filter(Boolean).sort(), known.sort())
  for (const id of ['claude', 'codex', 'pi']) assert.equal(termProfileOf(row(id)), '', id)
})

test('_8957_ 那台說收得下，Gemini 開在終端才帶型號；舊版那台照舊不帶', () => {
  const ask = (vendors, id = 'gemini') => buildLaunchRequest(form(id), { run: 'term', row: row(id), launcher: host(vendors), model: 'gemini-3.8-flash' })
  assert.deepEqual([ask().profile, ask().model], ['gemini-term', 'gemini-3.8-flash'])
  assert.equal(remoteLaunchModelChoice(host(), row('gemini'), 'term').show, true)
  const no = remoteLaunchModelChoice(host(['claude', 'gemini']), row('gemini'), 'term')
  assert.deepEqual([no.show, no.note], [false, t('launch.model_not_taken')], '不能選要說原因')
  for (const old of [['claude', 'gemini'], null]) {
    const r = ask(old)
    assert.deepEqual([r.profile, 'model' in r], ['gemini-term', false])
  }
  assert.deepEqual([ask(undefined, 'grok').profile, 'model' in ask(undefined, 'grok')], ['grok-term', false])
})

test('_8957_ 背景的 Gemini、終端的 Claude 選型號照舊', () => {
  assert.equal(remoteLaunchModelChoice(host(['claude', 'gemini']), row('gemini'), 'acp').show, true)
  assert.equal(remoteLaunchModelChoice(host(['claude']), row('claude'), 'term').show, true)
  assert.equal(launchModelChoices('grok', 'term').show, false)
})

test('_8957_ 後台收設備回報時，不會把「終端收型號」那個字丟掉', () => {
  const rule = new RegExp(/const VENDOR_ID_RE = \/(.+)\/;/.exec(edge)[1])
  const word = termProfileOf(row('gemini')).replace('-', '')
  assert.ok(rule.test(word), word)
})
