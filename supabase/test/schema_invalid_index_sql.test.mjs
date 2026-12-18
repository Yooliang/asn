import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fastPGlite } from './_pglite_close.mjs'
import { INVALID_MARK, compare, expectedSchema, migrationFiles, readMigration, report } from '../tools/schema-lib.mjs'

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const INDEX = 'relay.messages_inbox_idx'
const BROKEN = 'zz_index_build_failed.sql'
const breakIndex = `update pg_index set indisvalid = false where indexrelid = '${INDEX}'::regclass;`

test('#5184 索引建到一半失敗：定義跟建好的一字不差，對帳仍要報出「索引無效，要刪掉重建」', { skip }, async () => {
  const files = migrationFiles()
  const want = await expectedSchema(PGlite, files)
  const file = want.origin.get(`indexes ${INDEX}`)
  assert.ok(want.schema.indexes[INDEX] && file, `${INDEX} 要是 migration 真的建出來的索引`)
  const prod = await expectedSchema(PGlite, [...files, BROKEN], f => f === BROKEN ? breakIndex : readMigration(f))
  assert.equal(prod.schema.indexes[INDEX], want.schema.indexes[INDEX] + INVALID_MARK)
  const diff = compare(want, prod.schema)
  assert.deepEqual(diff, [{ section: 'indexes', key: INDEX, kind: 'invalid', file }])
  assert.match(report(diff), /索引 relay\.messages_inbox_idx：正式庫的索引無效（建到一半失敗），要刪掉重建/)
})

test('#5184 定義真的不同的索引仍報「別的版本」，不會被當成無效', { skip }, async () => {
  const chain = sql => expectedSchema(PGlite, ['0.sql'], () => `create table public.t(a int, b int); ${sql}`)
  const want = await chain('create index t_i on public.t (a);')
  const prod = await chain('create index t_i on public.t (b);')
  assert.deepEqual(compare(want, prod.schema), [{ section: 'indexes', key: 'public.t_i', kind: 'different', file: '0.sql' }])
})

test('測試用的 PGlite 會把 not null 列成約束、正式庫不列：約束段要排除，not null 只在欄位段比', { skip }, async () => {
  const { schema } = await expectedSchema(PGlite, ['0.sql'], () => 'create table public.t(a int not null);')
  assert.equal(schema.columns['public.t.a'], 'integer not null')
  assert.deepEqual(Object.keys(schema.constraints).filter(k => k.startsWith('public.t.')), [])
})
