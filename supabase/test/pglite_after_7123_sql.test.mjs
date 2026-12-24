import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd, closeOpened, fastPGlite, track } from './_pglite_close.mjs'

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const STEPS = ['create table born(id uuid default gen_random_uuid())', 'insert into born default values; create table notes(t text)']
const born = async db => (await db.query('select id from born')).rows[0].id
const notes = async db => (await db.query('select t from notes order by t')).rows.map(r => r.t)
const open = async steps => track(await PGlite.after(steps))

closeAtEnd()

test('#7123 步驟相同就從存好的那份還原：只套一次，兩個資料庫各寫各的，看不到彼此', { skip }, async () => {
  const a = await open(STEPS)
  await a.exec("insert into notes values ('甲')")
  const b = await open([...STEPS])
  assert.equal(await born(b), await born(a), '第二個沒有重套：隨機產生的編號跟第一個一樣')
  assert.deepEqual(await notes(b), [])
  await b.exec("insert into notes values ('乙')")
  assert.deepEqual([await notes(a), await notes(b)], [['甲'], ['乙']])
})

test('#7123 步驟有一個字不同就重建，不會拿到舊的那份', { skip }, async () => {
  const a = await open(STEPS)
  const b = await open([STEPS[0], `${STEPS[1]}; insert into notes values ('多一步')`])
  assert.deepEqual([await notes(a), await notes(b)], [[], ['多一步']])
  assert.notEqual(await born(b), await born(a))
  const c = await open([STEPS.join(';')])
  assert.notEqual(await born(c), await born(a), '切法不同也算不同')
})

test('#7123 步驟裡有錯照樣丟出來，再要一次還是錯，不會變成少套一步的資料庫', { skip }, async () => {
  const bad = [...STEPS, 'create table notes(t text)']
  for (let i = 0; i < 2; i++) await assert.rejects(PGlite.after(bad), /already exists/)
})

test('#7123 存的份數有上限，被擠掉的再要會重建', { skip }, async () => {
  const first = await born(await open(STEPS))
  for (let i = 0; i < 4; i++) await open([...STEPS, `create table extra${i}(x int)`])
  assert.notEqual(await born(await open(STEPS)), first)
})

test('#7123 一項測試裡開很多個資料庫時，用完可以先關掉，不用等整項跑完', { skip }, async () => {
  const a = await open(STEPS)
  await closeOpened()
  assert.equal(a.closed, true)
  const b = await open(STEPS)
  assert.deepEqual(await notes(b), [], '關掉之後照樣能再開')
})

test('#7123 新開的資料庫只留測試用得到的東西：沒有範本資料庫、共用記憶體 16MB、日誌檔 1MB；從存好的那份還原也一樣', { skip }, async () => {
  for (const db of [track(new PGlite()), await open(STEPS)]) {
    assert.deepEqual((await db.query('select datname from pg_database')).rows, [{ datname: 'postgres' }])
    assert.deepEqual((await db.query("select name, setting from pg_settings where name in ('shared_buffers', 'wal_segment_size') order by name")).rows, [
      { name: 'shared_buffers', setting: '2048' },
      { name: 'wal_segment_size', setting: '1048576' },
    ])
  }
})

test('#7123 存之前先收尾，還原時幾乎不用重跑日誌', { skip }, async () => {
  const lines = []
  const steps = [...STEPS, 'create table wide as select repeat(md5(n::text), 20) t from generate_series(1, 3000) n']
  const db = track(await PGlite.after(steps, { onStderr: line => lines.push(line) > 0 }))
  assert.equal((await db.query('select count(*)::int n from wide')).rows[0].n, 3000)
  const log = lines.join('\n')
  assert.match(log, /automatic recovery in progress/)
  const [from, to] = ['starts', 'done'].map(word => parseInt(new RegExp(`redo ${word} at 0/([0-9A-F]+)`).exec(log)?.[1] ?? '0', 16))
  assert.ok(to - from < 4096, `還原時重跑了 ${to - from} 位元組的日誌`)
})

test('#7123 換過的測試檔不再每項重套整串 migration', () => {
  const dir = new URL('./', import.meta.url)
  const files = fs.readdirSync(dir).filter(f => f.endsWith('_sql.test.mjs')).map(f => [f, fs.readFileSync(new URL(f, dir), 'utf8')])
  const moved = files.filter(([, text]) => /track\(await PGlite\.after\(\[/.test(text)).map(([f]) => f)
  assert.ok(moved.length >= 11, `只剩 ${moved.length} 支`)
})
