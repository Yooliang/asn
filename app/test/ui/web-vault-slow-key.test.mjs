import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backend, kept, newKey, page, readAll, rest, until } from '../helpers/web-ledger-rig.mjs'
import { fakeIdb } from '../helpers/fake-idb.mjs'

const slowKey = () => {
  let give
  const later = new Promise(ok => { give = ok })
  return { askKey: () => later, give }
}

test('#9450 密碼慢到：畫面先問後台不等，到了以後照常存，重開就不用重拿', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey(), slow = slowKey()
  const p = page(t, back, { idb, askKey: slow.askKey, vaultOver: { answerWaitMs: 20 } })
  const first = await readAll(p)
  await rest(40)
  assert.deepEqual(kept(idb), [])
  slow.give(key)
  await until(() => kept(idb).length === 3)
  assert.equal(p.asked.length, 1)
  assert.match(p.lines.join('\n'), /^\[ASN\] web ledger is late, reading from the server for now: timed out$/)
  assert.deepEqual(await readAll(page(t, back, { idb, askKey: () => key })), first)
  assert.deepEqual(back.b.calls.map(c => c.held_to), [undefined, 3])
})

test('#9450 密碼慢到：同一頁只等一次，到了以後打開的對話從瀏覽器讀', async t => {
  const idb = fakeIdb(), key = newKey(), slow = slowKey()
  const old = page(t, backend(), { idb, askKey: () => key })
  old.vault.save('book:x', () => '上次存的')
  await until(() => kept(idb).length === 1)
  const p = page(t, backend(), { idb, askKey: slow.askKey, vaultOver: { answerWaitMs: 200 } })
  assert.equal(await p.vault.load('book:x'), null)
  const began = performance.now()
  assert.equal(await p.vault.load('book:x'), null)
  assert.ok(performance.now() - began < 100, '第二次不再等')
  slow.give(key)
  await rest(50)
  assert.equal(await p.vault.load('book:x'), '上次存的')
})

test('#9450 等密碼時收起來再打開：舊的那次還沒回來，不擋新的存', async t => {
  const idb = fakeIdb(), key = newKey(), never = new Promise(() => {})
  let asks = 0
  const p = page(t, backend(), { idb, askKey: () => (asks++ ? key : never), vaultOver: { quietWaitMs: 3000 } })
  p.vault.save('book:x', () => 'x')
  await rest(20)
  p.vault.close()
  p.vault.save('book:y', () => 'y')
  await until(() => kept(idb).length === 1)
  assert.deepEqual(p.lines, [])
})

test('#9450 清掉上一次登入留下的時候瀏覽器不回應：等一下就只用記憶體', async t => {
  const back = backend(), idb = fakeIdb()
  await readAll(page(t, back, { idb, askKey: () => newKey() }))
  await until(() => kept(idb).length === 3)
  idb.hang = 'readwrite'
  const p = page(t, back, { idb, askKey: () => newKey(), vaultOver: { answerWaitMs: 5, quietWaitMs: 300 } })
  await readAll(p)
  await until(() => p.lines.some(l => /stays/.test(l)))
  assert.match(p.lines.at(-1), /stays in memory: timed out/)
})

test('#9450 收起來以後舊的密碼才到：這一次照樣用新的讀', async t => {
  const idb = fakeIdb(), key = newKey(), slow = slowKey()
  let asks = 0
  const p = page(t, backend(), { idb, askKey: () => (asks++ ? key : slow.askKey()) })
  p.vault.warm()
  await until(() => asks === 1)
  p.vault.close()
  p.vault.save('book:x', () => 'x')
  await until(() => kept(idb).length === 1)
  slow.give(newKey())
  await rest(30)
  assert.equal(await p.vault.load('book:x'), 'x')
})

test('#9450 等密碼時登出：不把沒等到記成錯誤', async t => {
  const p = page(t, backend(), { idb: fakeIdb(), askKey: () => new Promise(() => {}), vaultOver: { answerWaitMs: 20, quietWaitMs: 40 } })
  const waiting = p.vault.load('book:x')
  p.vault.close()
  assert.equal(await waiting, null)
  await rest(60)
  assert.deepEqual(p.lines, [])
})

test('#9450 網頁剛打開很忙、瀏覽器慢一點才回：畫面先問後台，之後照常存，重開就不用重拿', async t => {
  const back = backend(), idb = fakeIdb({ slow: 60 }), key = newKey()
  const p = page(t, back, { idb, askKey: () => key, vaultOver: { answerWaitMs: 5 } })
  const first = await readAll(p)
  await until(() => kept(idb).length === 3)
  assert.match(p.lines.join('\n'), /^\[ASN\] web ledger is late, reading from the server for now: timed out$/)
  idb.slow = 0
  assert.deepEqual(await readAll(page(t, back, { idb, askKey: () => key })), first)
  assert.deepEqual(back.b.calls.map(c => c.held_to), [undefined, 3])
})

test('#9450 存著的那一格讀太慢：這一頁改問後台、不再每次都等，新的照樣存', async t => {
  const idb = fakeIdb(), key = newKey()
  const p = page(t, backend(), { idb, askKey: () => key, vaultOver: { answerWaitMs: 200 } })
  p.vault.save('book:x', () => '舊的')
  await until(() => kept(idb).length === 1)
  assert.equal(await p.vault.load('book:x'), '舊的')
  idb.hang = 'readonly'
  assert.equal(await p.vault.load('book:x'), null)
  idb.hang = ''
  const began = performance.now()
  assert.equal(await p.vault.load('book:x'), null)
  assert.ok(performance.now() - began < 100, '第二次不再等')
  p.vault.save('book:y', () => '新的')
  await until(() => kept(idb).length === 2)
  assert.match(p.lines.join('\n'), /^\[ASN\] web ledger could not be read, reading from the server on this page: timed out$/)
})

test('#9450 讀到一半登出、之後才等滿：不影響下一次登入，也不記成錯誤', async t => {
  const idb = fakeIdb(), key = newKey()
  const p = page(t, backend(), { idb, askKey: () => key, vaultOver: { answerWaitMs: 200 } })
  p.vault.save('book:x', () => 'x')
  await until(() => kept(idb).length === 1)
  idb.hang = 'readonly'
  const waiting = p.vault.load('book:x')
  await rest(20)
  p.vault.close()
  idb.hang = ''
  assert.equal(await p.vault.load('book:x'), 'x')
  assert.equal(await waiting, null)
  assert.equal(await p.vault.load('book:x'), 'x')
  assert.deepEqual(p.lines, [])
})
