import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const FILE = '20261219093000_launcher_models_partial.sql'
const sql = fs.readFileSync(new URL(`../migrations/${FILE}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const down = fs.readFileSync(new URL(`../rollback/${FILE.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const prev = fs.readFileSync(new URL('../migrations/20261126100000_launcher_models.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const WIRE = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/launcher-models-wire.json', import.meta.url), 'utf8'))

const fnBody = (text, name) => { const m = new RegExp(`create or replace function ${name.replace('.', '\\.')}\\(.*?\\$function\\$;`, 's').exec(text); assert.ok(m, name); return m[0] }

test('靜態：只換 relay.sanitize_launcher_models、不 grant、回復檔與套用前除舊註釋外逐字相同', () => {
  assert.match(sql, /create or replace function relay\.sanitize_launcher_models\(/)
  assert.doesNotMatch(sql, /grant |alter table|drop |asn_relay_set_launcher/i)
  assert.match(sql, /revoke all on function relay\.sanitize_launcher_models\(jsonb\) from public;/)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  assert.equal(fnBody(down, 'relay.sanitize_launcher_models'), fnBody(prev, 'relay.sanitize_launcher_models').split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n'))
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

async function setup() {
  const db = track(new PGlite())
  await db.exec('create schema relay;')
  await db.exec(prev)
  await db.exec(sql)
  const clean = async models => (await db.query('select relay.sanitize_launcher_models($1::jsonb) r', [JSON.stringify(models)])).rows[0].r
  return { db, clean }
}
const vend = (vendor, extra = {}) => ({ vendor, status: 'ok', models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna' }], ...extra })

test('實跑：partial 只收布林 true，false 不輸出、非布林整家丟掉', { skip }, async () => {
  const { clean } = await setup()
  assert.deepEqual(await clean([vend('codex', { partial: true })]), [vend('codex', { partial: true })])
  assert.deepEqual(await clean([vend('codex', { partial: false })]), [vend('codex')])
  assert.deepEqual(await clean([vend('codex', { partial: null })]), [vend('codex')])
  for (const partial of ['true', 1, {}, []]) {
    assert.deepEqual((await clean([vend('codex', { partial }), vend('good')])).map(v => v.vendor), ['good'], JSON.stringify(partial))
  }
})

test('實跑：Rust 的 wire 樣本經整理後深度相等（partial 不被丟）', { skip }, async () => {
  const { clean } = await setup()
  assert.equal(WIRE.models[0].partial, true)
  assert.deepEqual(await clean(WIRE.models), WIRE.models)
})

test('實跑：套用回復檔之後 partial 回到被丟掉的舊行為', { skip }, async () => {
  const { db, clean } = await setup()
  await db.exec(down)
  assert.deepEqual(await clean([vend('codex', { partial: true })]), [vend('codex')])
})

closeAtEnd()
