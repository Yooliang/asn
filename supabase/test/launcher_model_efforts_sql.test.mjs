import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const FILE = '20270102010000_launcher_model_efforts.sql'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const sql = read(`../migrations/${FILE}`), down = read(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const base = read('../migrations/20261126100000_launcher_models.sql'), prev = read('../migrations/20261219093000_launcher_models_partial.sql')
const body = text => /create or replace function relay\.sanitize_launcher_models\(.*?\$function\$;/s.exec(text)[0]

test('靜態：只換 relay.sanitize_launcher_models，回復檔與套用前逐字相同', () => {
  assert.doesNotMatch(sql, /grant |alter table|drop |asn_relay_set_launcher/i)
  assert.match(sql, /revoke all on function relay\.sanitize_launcher_models\(jsonb\) from public;/)
  assert.equal(body(down), body(prev).split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const LIST = [{ id: 'gpt-6-luna', name: 'Luna' }, { id: 'gpt-5.5', name: 'GPT-5.5' }]
const row = extra => ({ vendor: 'codex', status: 'ok', models: LIST, ...extra })

async function setup(...files) {
  const db = track(new PGlite())
  await db.exec('create schema relay;')
  for (const f of files) await db.exec(f)
  return async efforts => (await db.query('select relay.sanitize_launcher_models($1::jsonb) r', [JSON.stringify([row({ efforts })])])).rows[0].r
}

test('實跑：只留清單裡那幾個型號的檔位，怪字丟掉、最多 12 檔、順序照原樣', { skip }, async () => {
  const clean = await setup(base, prev, sql)
  assert.deepEqual(await clean({ 'gpt-6-luna': ['low', 'Bad One', 'HIGH', 3, null, 'max'], 'gpt-9': ['low'], 'gpt-5.5': 'low' }), [row({ efforts: { 'gpt-6-luna': ['low', 'max'] } })])
  const many = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'a', 'b', 'c', 'd', 'e']
  assert.deepEqual((await clean({ 'gpt-5.5': many }))[0].efforts, { 'gpt-5.5': many.slice(0, 12) })
  const fits = 'a'.repeat(16)
  assert.deepEqual((await clean({ 'gpt-5.5': ['b'.repeat(17), fits] }))[0].efforts, { 'gpt-5.5': [fits] })
})

test('實跑：沒有檔位、形狀不對：不帶這個欄位，型號照存', { skip }, async () => {
  const clean = await setup(base, prev, sql)
  for (const v of [undefined, null, [], 'x', 5, {}, { 'gpt-5.5': [] }, { 'gpt-5.5': ['LOW\n'] }]) assert.deepEqual(await clean(v), [row()], JSON.stringify(v))
})

test('實跑：套用回復檔之後檔位又被丟掉，型號照存', { skip }, async () => {
  const clean = await setup(base, prev, sql, down)
  assert.deepEqual(await clean({ 'gpt-5.5': ['low'] }), [row()])
})

closeAtEnd()
