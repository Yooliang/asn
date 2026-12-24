import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd, fastPGlite, track, useThenClose } from './_pglite_close.mjs'

closeAtEnd()
const skip = await fastPGlite() ? false : '沒有安裝 @electric-sql/pglite'

class FakeDb {
  closed = false
  closes = 0
  async close() { this.closed = true; this.closes++ }
}

test('#7134 真的資料庫：情境跑完就關，結果照樣拿得到；下一個情境開新的', { skip }, async () => {
  const PGlite = await fastPGlite()
  const seen = []
  for (const n of [1, 2]) {
    const db = track(new PGlite())
    const got = await useThenClose({ db }, async w => {
      await w.db.exec('create table t (n int)')
      await w.db.query('insert into t values ($1)', [n])
      return (await w.db.query('select n from t')).rows
    })
    assert.deepEqual(got, [{ n }])
    assert.equal(db.closed, true)
    seen.push(db)
  }
  assert.notEqual(seen[0], seen[1])
})

test('#7134 情境失敗：原本的錯誤照丟，資料庫一樣關掉', async () => {
  const db = track(new FakeDb())
  const boom = new Error('情境錯了')
  await assert.rejects(useThenClose({ db }, async () => { throw boom }), e => e === boom)
  assert.equal(db.closed, true)
})

test('#7134 直接給資料庫也可以；情境自己關過的不再關一次；認不出資料庫就報錯，不默默漏關', async () => {
  const db = track(new FakeDb())
  assert.equal(await useThenClose(db, async d => { await d.close(); return 7 }), 7)
  assert.equal(db.closes, 1)
  for (const bad of [undefined, {}, { db: {} }]) await assert.rejects(useThenClose(bad, () => 1), /useThenClose 要資料庫/)
})

test('#7134 一項測試同時開著的資料庫有上限：逐個關的開幾個都行，留著不關的會報錯並說怎麼改', async () => {
  for (let i = 0; i < 30; i++) await useThenClose(track(new FakeDb()), () => i)
  const open = []
  assert.throws(() => { for (let i = 0; i < 30; i++) open.push(track(new FakeDb())) }, /同時開著 \d+ 個資料庫.*useThenClose/)
  assert.ok(open.length >= 2 && open.length <= 10, `放行 ${open.length} 個`)
})

test('#7134 改用 useThenClose 的測試檔，沒有哪個情境又寫回「開了留到整項測試結束」', () => {
  const dir = new URL('.', import.meta.url)
  const users = fs.readdirSync(dir).filter(f => f.endsWith('_sql.test.mjs'))
    .map(f => [f, fs.readFileSync(new URL(f, dir), 'utf8')]).filter(([, s]) => /\buseThenClose\b/.test(s))
  assert.ok(users.length >= 25, `只有 ${users.length} 個檔`)
  assert.deepEqual(users.filter(([, s]) => /\b(?:fn|scenario\w+)\(await world\(/.test(s)).map(([f]) => f), [])
})
