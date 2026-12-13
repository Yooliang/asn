import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { compare, expectedSchema, migrationFiles, readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const F = '20261214700000_drop_xisu_backups.sql'
const TABLES = ['messages', 'launches', 'rooms', 'tenants', 'nodes'].map(t => `relay._backup_xisu_20261023_${t}`)

test('靜態：只刪那五張備份表，不用 cascade', () => {
  const sql = readMigration(F).replace(/\r\n/g, '\n')
  assert.deepEqual(sql.match(/relay\.[a-z0-9_]+/g), TABLES)
  assert.equal((sql.match(/\bdrop\b/gi) ?? []).length, 1)
  assert.doesNotMatch(sql, /cascade|truncate|delete from/i)
})

test('實跑：整條 migration 鏈跑完沒有備份表；正式庫還留著時對帳指得出是這支沒套', { skip }, async () => {
  const want = await expectedSchema(PGlite, migrationFiles())
  const before = await expectedSchema(PGlite, migrationFiles().filter(f => f !== F))
  const backup = k => k.includes('_backup_xisu_')
  assert.deepEqual(Object.keys(want.schema.columns).filter(backup), [])
  const left = compare(want, before.schema)
  assert.ok(left.length > 0)
  assert.ok(left.every(d => d.kind === 'extra' && d.file === F && backup(d.key)), JSON.stringify(left.slice(0, 3)))
  assert.deepEqual([...new Set(left.map(d => d.key.split('.').slice(0, 2).join('.')))].sort(), [...TABLES].sort())
})
