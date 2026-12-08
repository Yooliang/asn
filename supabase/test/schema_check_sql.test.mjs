// asn#2798 發 relay 函式前的對帳工具（supabase/tools/schema-check.mjs）：用 repo 真的 migration 整鏈跑。
// 正式庫那一邊用「照同一批 migration 套出來、少套幾支」的資料庫代替。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fastPGlite } from './_pglite_close.mjs'
import { SNAPSHOT_SQL, actualSchema, compare, expectedSchema, migrationFiles, readMigration, report } from '../tools/schema-lib.mjs'

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const LOST = ['20261130810000_partner_name_60.sql', '20261201100000_partner_sync_client_ids.sql']
// 12-06 事發當時 main 上的那一段：之後的 migration 重新定義過同一批函式，整鏈比不出當時的缺口
const THEN = migrationFiles().filter(f => f <= '20261206999999')

test('整鏈套兩次（一次用 CRLF 的檔）零差異', { skip }, async () => {
  const want = await expectedSchema(PGlite, migrationFiles())
  const crlf = await expectedSchema(PGlite, migrationFiles(), f => readMigration(f).replace(/\n/g, '\r\n'))
  assert.deepEqual(compare(want, crlf.schema), [])
  for (const [section, items] of Object.entries(want.schema)) assert.ok(Object.keys(items).length > 100, `${section} 有東西可比`)
  for (const part of [' not null', ' default ']) assert.ok(Object.values(want.schema.columns).some(v => v.includes(part)), `欄位有比到${part}`)
  assert.match(report([]), /^一致/)
})

test('函式本體沒變、只有權限身分／search_path／回傳型別不同也算別的版本', { skip }, async () => {
  const make = type => `create function public.f() returns ${type} language sql as $$ select 1 $$;`
  const chain = (...sqls) => expectedSchema(PGlite, sqls.map((_, i) => `${i}.sql`), f => sqls[parseInt(f, 10)])
  const want = await chain(make('int'))
  for (const prod of [
    await chain(make('int'), 'alter function public.f() security definer;'),
    await chain(make('int'), 'alter function public.f() set search_path = public;'),
    await chain(make('bigint')),
  ]) assert.deepEqual(compare(want, prod.schema), [{ section: 'functions', key: 'public.f()', kind: 'different', file: '0.sql' }])
})

test('#2798 經連結路徑執行也真的有對帳，不會什麼都沒做就回 0', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-check-'))
  const link = path.join(tmp, 'tools')
  fs.symlinkSync(fileURLToPath(new URL('../tools/', import.meta.url)), link, 'junction')
  try {
    // PATH 換成空資料夾：叫不到 supabase 指令，所以一定是「沒對成」，也保證這支測試不會碰到正式庫
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'))
    const run = spawnSync(process.execPath, [path.join(link, 'schema-check.mjs')], { env: { ...env, PATH: tmp }, encoding: 'utf8', timeout: 90_000 })
    assert.equal(run.status, 2, `${run.stdout}${run.stderr}`)
    assert.match(run.stderr, /對帳沒做成/)
  } finally {
    // 只拆連結本身與空資料夾，不做遞迴刪除（連結指到的是原始碼）
    fs.unlinkSync(link)
    fs.rmdirSync(tmp)
  }
})

test('#2798 12-06 那次漏套的兩支：恰好指出這兩支，早就存在的函式用本體分得出舊版', { skip }, async () => {
  const want = await expectedSchema(PGlite, THEN)
  const prod = await expectedSchema(PGlite, THEN.filter(f => !LOST.includes(f)))
  const diff = compare(want, prod.schema)
  assert.deepEqual([...new Set(diff.map(d => d.file))].sort(), LOST)
  const nameOk = diff.find(d => d.key === 'public.asn_relay_launch_name_ok(p_name text)')
  assert.equal(nameOk?.kind, 'different', '函式在、本體是舊的')
  assert.equal(diff.find(d => d.key === 'relay.partner_handovers.replaced_id')?.kind, 'missing')
  assert.match(report(diff), /^不一致 \d+ 項，牽涉 2 支 migration/)
})

test('migration 拿掉過的東西正式庫還在會列出；migration 沒提過的不管', { skip }, async () => {
  const want = await expectedSchema(PGlite, migrationFiles())
  const [gone, file] = [...want.removed].find(([k]) => k.startsWith('functions '))
  const prod = structuredClone(want.schema)
  prod.functions[gone.slice('functions '.length)] = 'x'
  prod.functions['public.someone_elses_function()'] = 'x'
  assert.deepEqual(compare(want, prod), [{ section: 'functions', key: gone.slice('functions '.length), kind: 'extra', file }])
})

test('沒查到不算數：沒輸出、看不懂、空的、少一塊都丟錯', () => {
  const full = { functions: { a: '1' }, columns: { a: '1' }, indexes: { a: '1' }, constraints: { a: '1' } }
  const answer = snapshot => () => `Initialising…\n${JSON.stringify({ rows: [{ snapshot }] })}`
  assert.deepEqual(actualSchema(answer(full)), full)
  assert.deepEqual(actualSchema(answer(JSON.stringify(full))), full)
  for (const run of [() => '', () => 'connection refused', () => '{"rows":[]}', answer({ ...full, indexes: {} }), answer(null)]) assert.throws(() => actualSchema(run))
})

test('問正式庫的那支只有一個 select', () => {
  const code = fs.readFileSync(SNAPSHOT_SQL, 'utf8').replace(/--[^\n]*/g, '').trim()
  assert.match(code, /^select\b/i)
  assert.equal(code.indexOf(';'), code.length - 1, '只有一句')
  assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|call|do|set_config|nextval)\b/i)
})
