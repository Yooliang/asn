import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DM, NOW, PID, ask, backend, kept, newKey, page, readAll, rest, until, used } from '../helpers/web-ledger-rig.mjs'
import { fakeIdb } from '../helpers/fake-idb.mjs'
import { hubOn, ROOM, roomBackend } from '../helpers/ledger-room-rig.mjs'
import { createWebLedger } from '../../ui/lib/web/web-ledger.mjs'
import { createWebVault, VAULT_STORE } from '../../ui/lib/web/web-vault.mjs'

test('#9425 重開網頁：群組和好友第一次打開就從瀏覽器拿內文，後台少傳，畫面的字相同', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey()
  const first = await readAll(page(t, back, { idb, askKey: () => key }))
  await until(() => kept(idb).length === 3)
  const again = page(t, back, { idb, askKey: () => key })
  assert.deepEqual(await readAll(again), first)
  assert.deepEqual(back.b.calls.map(c => c.held_to), [undefined, 3])
  assert.deepEqual(back.held, [undefined, { room: DM, from: 1, to: 3 }])
  assert.deepEqual([again.lines, again.asked.length], [[], 1])
})

test('#9425 重開後連線送來的接著存，再重開還在；沒有新的就不重寫', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey()
  await readAll(page(t, back, { idb, askKey: () => key }))
  await until(() => kept(idb).length === 3)
  const second = page(t, back, { idb, askKey: () => key })
  await readAll(second)
  await rest(30)
  const before = JSON.stringify(kept(idb).map(([k, v]) => [k, [...v.iv]]))
  await second.api.rooms.read(ask())
  await rest(30)
  assert.equal(JSON.stringify(kept(idb).map(([k, v]) => [k, [...v.iv]])), before)
  back.b.say('晚餐呢')
  second.api.rooms.landed(ROOM, back.b.pushed(4))
  await until(() => JSON.stringify(kept(idb).map(([k, v]) => [k, [...v.iv]])) !== before)
  await rest(30)
  const third = page(t, back, { idb, askKey: () => key })
  await readAll(third)
  assert.equal(back.b.calls.at(-1).held_to, 4)
})

test('#9425 瀏覽器資料庫裡看不到內文、名字、對話代號和密碼，同一份內容每次存的都不同', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey()
  await readAll(page(t, back, { idb, askKey: () => key }))
  await until(() => kept(idb).length === 3)
  const seen = kept(idb).map(([k, v]) => `${k} ${Object.keys(v)} ${Buffer.from(v.iv).toString('latin1')} ${Buffer.from(v.data).toString('latin1')}`).join('\n')
  for (const word of ['午餐吃什麼', '便當', '私下第', '小美', ROOM, DM, PID, 'body', key.key]) {
    assert.equal(seen.includes(word), false, word)
    assert.equal(seen.includes(Buffer.from(word).toString('latin1')), false, word)
  }
  assert.deepEqual(kept(idb).map(([, v]) => Object.keys(v).sort()), [['data', 'iv'], ['data', 'iv'], ['data', 'iv']])
  assert.equal(new Set(kept(idb).map(([, v]) => Buffer.from(v.iv).toString('hex'))).size, 3)
  const other = fakeIdb()
  await readAll(page(t, back, { idb: other, askKey: () => key }))
  await until(() => kept(other).length === 3)
  for (const [k, v] of kept(other)) assert.notDeepEqual(Buffer.from(v.data), Buffer.from(new Map(kept(idb)).get(k).data))
})

test('#9425 換了一把密碼（新的登入）：舊的讀不到，也從瀏覽器清掉', async t => {
  const back = backend(), idb = fakeIdb(), old = newKey(), next = newKey()
  await readAll(page(t, back, { idb, askKey: () => old }))
  await until(() => kept(idb).length === 3)
  const p = page(t, back, { idb, askKey: () => next })
  await p.api.rooms.rooms()
  await until(() => kept(idb).length === 0)
  await readAll(p)
  assert.equal(back.b.calls.at(-1).held_to, undefined)
  await until(() => kept(idb).length === 3)
  assert.ok(kept(idb).every(([k]) => k.startsWith(`${next.id}/`)))
})

for (const [why, over, line, count = 1] of [
  ['後台不給密碼', { askKey: () => { throw new Error('網頁版不能做這件事') } }, /stays in memory: 網頁版不能做這件事/],
  ['密碼格式不對', { askKey: () => ({ id: 'x', key: 'c2hvcnQ' }) }, /stays in memory: bad_key/],
  ['密碼一直沒回來', { askKey: () => new Promise(() => {}), vaultOver: { answerWaitMs: 5, quietWaitMs: 300 } }, /stays in memory: timed out/, 2],
  ['瀏覽器開得了、讀不回應', { idb: fakeIdb({ hang: 'readonly' }), vaultOver: { answerWaitMs: 5, quietWaitMs: 300 } }, /stays in memory: timed out/, 2],
  ['瀏覽器存了不回應', { idb: fakeIdb({ hang: 'readwrite' }), vaultOver: { quietWaitMs: 300 } }, /could not be saved.*timed out/],
  ['瀏覽器不給開資料庫', { idb: fakeIdb({ noOpen: true }) }, /stays in memory: The user denied/],
  ['瀏覽器沒有資料庫', { idb: null }, /stays in memory: this browser/],
  ['沒有加密功能', { vaultOver: { crypto: {} } }, /stays in memory: this browser/],
  ['空間滿了', { idb: fakeIdb({ noPut: true }) }, /could not be saved.*quota/],
]) {
  test(`#9425 ${why}：畫面照舊，同一頁裡照樣用記憶體，記一行，瀏覽器裡什麼都沒留`, async t => {
    const back = backend(), idb = 'idb' in over ? over.idb : fakeIdb()
    const p = page(t, back, { idb, askKey: () => newKey(), ...over })
    const first = await readAll(p)
    assert.deepEqual(first, [['午餐吃什麼', '便當', '看這張'], ['私下第 1 則', '私下第 2 則', '私下第 3 則']])
    await rest(30)
    assert.deepEqual(await readAll(p), first)
    await rest(30)
    assert.deepEqual(back.b.calls.map(c => c.held_to), [undefined, 3])
    await until(() => p.lines.length >= count)
    await rest(100)
    assert.equal(p.lines.length, count, p.lines.join('\n'))
    assert.match(p.lines.at(-1), line)
    if (idb) assert.deepEqual(kept(idb), [])
  })
}

test('#9425 帳本開關關著：不要密碼，也不開資料庫', async t => {
  const back = backend(), idb = fakeIdb()
  back.b.on = false
  const p = page(t, back, { idb, askKey: () => newKey() })
  await readAll(p); await readAll(p)
  await rest(30)
  assert.deepEqual([p.asked, idb.seen], [[], []])
})

test('#9425 存的被改過、搬到別的對話、或解開後對不上：那一格丟掉重來，不混到畫面', async t => {
  const back = backend(), key = newKey()
  const spoil = {
    改過: idb => { for (const [, v] of kept(idb)) new Uint8Array(v.data)[0] ^= 1 },
    搬過: idb => { const rows = kept(idb); rows.forEach(([k], i) => idb.stores.get(VAULT_STORE).set(k, rows[(i + 1) % 3][1])) },
  }
  for (const [name, run] of Object.entries(spoil)) {
    const idb = fakeIdb()
    const first = await readAll(page(t, back, { idb, askKey: () => key }))
    await until(() => kept(idb).length === 3)
    run(idb)
    const gone = page(t, back, { idb, askKey: () => key })
    assert.equal(await gone.vault.load(`book:${ROOM}`), null, name)
    await until(() => kept(idb).length === 2)
    const p = page(t, back, { idb, askKey: () => key })
    assert.deepEqual(await readAll(p), first, name)
    assert.match(gone.lines[0], /could not be read back/, name)
    await until(() => kept(idb).length === 3)
  }
  const lines = []
  t.mock.method(console, 'info', (...a) => { lines.push(a.join(' ')) })
  const idb = fakeIdb(), p = page(t, back, { idb, askKey: () => key })
  p.vault.save(`book:${ROOM}`, () => '{"v":1}')
  await until(() => kept(idb).length === 1)
  assert.equal((await readAll(page(t, back, { idb, askKey: () => key })))[0].length, 3)
  assert.match(lines.join('\n'), /could not be used, starting over/)
})

test('#9425 滿 90 天的不讀也不存，沒滿的照留', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey()
  back.b.rows[0].at = '2026-10-01T00:00:00Z'
  back.b.rows[1].at = '2026-10-03T00:00:00Z'
  await readAll(page(t, back, { idb, askKey: () => key }))
  await until(() => kept(idb).length === 3)
  const same = page(t, back, { idb, askKey: () => key })
  assert.equal(await same.api.rooms.rooms().then(() => same.api.rooms.read(ask({ since: 1 }))).then(() => back.b.calls.at(-1).held_to), 3)
  const later = page(t, back, { idb, askKey: () => key, now: () => Date.parse('2027-01-02T00:00:00Z') })
  await later.api.rooms.rooms()
  await later.api.rooms.read(ask({ since: 1 }))
  assert.equal(back.b.calls.at(-1).held_to, undefined)
  const all = page(t, back, { idb, askKey: () => key })
  await all.api.rooms.rooms()
  await all.api.rooms.read(ask())
  assert.equal(back.b.calls.at(-1).held_to, undefined)
})

test('#9425 每個對話最多留 2,000 則，重開後也一樣', async t => {
  const idb = fakeIdb(), key = newKey(), b = roomBackend()
  for (let i = 1; i <= 2010; i++) b.say(`${i}`)
  const open = () => page(t, { b, history: async () => ({ messages: [] }) }, { idb, askKey: () => key })
  const p = open()
  await p.api.rooms.rooms()
  for (let since = 0; since < 2010; since += 200) await p.api.rooms.read(ask({ since, limit: 200 }))
  await rest(200)
  const again = open()
  await again.api.rooms.rooms()
  await again.api.rooms.read(ask({ since: 10, limit: 200 }))
  assert.equal(b.calls.at(-1).held_to, 210)
  await again.api.rooms.read(ask({ since: 9, limit: 200 }))
  assert.equal(b.calls.at(-1).held_to, undefined)
})

test('#9425 後台說已經不是成員：存在瀏覽器的那一格也拿掉，別的留著', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey()
  const p = page(t, back, { idb, askKey: () => key })
  await readAll(p)
  await until(() => kept(idb).length === 3)
  back.b.readRoom = async () => { throw new Error('HTTP 403 not_member') }
  await assert.rejects(p.api.rooms.read(ask()), /not_member/)
  await until(() => kept(idb).length === 2)
})

function slowCrypto(step) {
  const real = globalThis.crypto, seen = { made: [], raw: [] }
  const subtle = new Proxy(real.subtle, { get: (s, k) => async (...a) => {
    if (k === 'importKey') seen.raw.push(a[1])
    const out = await s[k](...a)
    if (k === 'importKey' || k === 'deriveKey') seen.made.push(out)
    if (k === step?.at) { step.reached = true; await step.wait }
    return out
  } })
  return { seen, crypto: { subtle, getRandomValues: a => real.getRandomValues(a) } }
}

test('#9425 加密到一半登出：那一格不會寫進去', async t => {
  let go
  const step = { at: 'encrypt', wait: new Promise(ok => { go = ok }) }
  const back = backend(), idb = fakeIdb(), p = page(t, back, { idb, askKey: () => newKey(), vaultOver: { crypto: slowCrypto(step).crypto } })
  await readAll(p)
  await until(() => step.reached)
  p.vault.save('book:y', () => 'y')
  await rest(20)
  await p.vault.wipe()
  go()
  await rest(40)
  assert.deepEqual([kept(idb), p.asked.length], [[], 1])
})

test('#9425 要密碼要到一半登出：回來的那把不用，也不清別人的', async t => {
  let go
  const back = backend(), idb = fakeIdb(), p = page(t, back, { idb, askKey: () => new Promise(ok => { go = () => ok({ ...newKey(), id: 'late' }) }) })
  const next = page(t, back, { idb, askKey: () => ({ ...newKey(), id: 'next' }) })
  next.vault.save('book:x', () => 'x')
  await until(() => kept(idb).length === 1)
  const waiting = p.vault.load('book:x')
  await until(() => go)
  p.vault.close()
  go()
  assert.equal(await waiting, null)
  await rest(30)
  assert.equal(kept(idb).length, 1)
  assert.deepEqual(p.lines, [])
})

test('#9425 要密碼要到一半登出、之後才失敗：不影響下一次登入，也不記成錯誤', async t => {
  const fails = []
  const idb = fakeIdb(), p = page(t, backend(), { idb, askKey: () => (fails.length ? newKey() : new Promise((_, no) => { fails.push(no) })) })
  p.vault.warm()
  await until(() => fails.length)
  p.vault.close()
  p.vault.save('book:x', () => 'x')
  fails[0](new Error('晚到的錯誤'))
  await until(() => kept(idb).length === 1)
  p.vault.save('book:y', () => 'y')
  await until(() => kept(idb).length === 2)
  assert.deepEqual(p.lines, [])
})

test('#9425 用到一半瀏覽器不再回應：等一下就改問後台，之後不再等', async t => {
  const back = backend(), idb = fakeIdb(), key = newKey()
  const first = await readAll(page(t, back, { idb, askKey: () => key }))
  await until(() => kept(idb).length === 3)
  const p = page(t, back, { idb, askKey: () => key, vaultOver: { answerWaitMs: 200 } })
  await p.vault.load('book:x')
  idb.hang = 'readonly'
  assert.deepEqual(await readAll(p), first)
  assert.equal(p.lines.length, 1)
  assert.match(p.lines[0], /could not be read, reading from the server on this page: timed out/)
})

test('#9425 金鑰拿不出來，解開的密碼位元組用完就清成零', async t => {
  const { seen, crypto } = slowCrypto()
  const p = page(t, backend(), { idb: fakeIdb(), askKey: () => newKey(), vaultOver: { crypto } })
  await readAll(p)
  assert.deepEqual(seen.made.map(k => k.extractable), [false, false, false])
  assert.deepEqual(seen.raw.map(b => [...b].every(n => n === 0)), [true])
})

test('#9425 正在存別的對話時被移出：那一格不會又寫回去', async t => {
  let go
  const step = { at: 'encrypt', wait: new Promise(ok => { go = ok }) }
  const idb = fakeIdb(), p = page(t, backend(), { idb, askKey: () => newKey(), vaultOver: { crypto: slowCrypto(step).crypto } })
  p.vault.save('book:a', () => 'a'); p.vault.save('book:b', () => 'b')
  await until(() => step.reached)
  const dropped = [p.vault.drop('book:a'), p.vault.drop('book:b')]
  await rest(20)
  go()
  await Promise.all(dropped)
  await rest(20)
  assert.deepEqual(kept(idb), [])
  const slow = page(t, backend(), { idb, askKey: () => newKey(), vaultOver: { saveWaitMs: 60 } })
  slow.vault.save('book:c', () => 'c')
  await slow.vault.drop('book:c')
  await rest(100)
  assert.deepEqual(kept(idb), [])
})

function shelfOf(first = {}) {
  const texts = new Map(Object.entries(first)), did = []
  let go = () => {}
  const wait = new Promise(ok => { go = ok })
  return { go, did, texts, load: async n => { await wait; return texts.get(n) ?? null }, save: (n, text) => { did.push(['save', n]); texts.set(n, text()) }, drop: async n => { did.push(['drop', n]); texts.delete(n) }, close: () => did.push(['close']) }
}
const row = (seq, day) => ({ seq, from: 'x:a', body: `第 ${seq} 則`, at: `${day}T00:00:00Z` })
const pageOf = (...rows) => ({ since: rows[0].seq - 1, messages: rows, last_seq: rows.at(-1).seq, full: false })
const all = { from: 1, to: 99 }

test('#9425 還在讀瀏覽器時換人或被移出：讀回來的不放進記憶體，等著收的那一頁也不收', async () => {
  const seed = shelfOf()
  seed.go()
  const made = createWebLedger({ shelf: () => seed, now: () => NOW })
  await made.take(ROOM, pageOf(row(1, '2026-12-29')))
  const text = seed.texts.get(`book:${ROOM}`)
  for (const leave of ['clear', 'drop']) {
    const shelf = shelfOf({ [`book:${ROOM}`]: text })
    const ledger = createWebLedger({ shelf: () => shelf, now: () => NOW })
    const reading = ledger.read(ROOM, all), taking = ledger.take(ROOM, pageOf(row(1, '2026-12-29'), row(2, '2026-12-29')))
    await rest()
    void ledger[leave](ROOM)
    shelf.go()
    assert.deepEqual([await reading, await taking], [null, null], leave)
    shelf.texts.clear()
    assert.deepEqual((await ledger.read(ROOM, all)).messages, [], leave)
    assert.equal(shelf.did.some(([what]) => what === 'save'), false, leave)
  }
})

test('#9425 滿 90 天的存的時候就不寫進去；讀回來對不上的那一格丟掉', async t => {
  const shelf = shelfOf()
  shelf.go()
  const ledger = createWebLedger({ shelf: () => shelf, now: () => NOW })
  await ledger.take(ROOM, pageOf(row(1, '2026-09-01'), row(2, '2026-12-29')))
  const text = shelf.texts.get(`book:${ROOM}`)
  assert.deepEqual([text.includes('第 1 則'), text.includes('第 2 則')], [false, true])
  for (const peer of ['p:1', 'p:1', 'p:2']) ledger.pair(peer, DM)
  assert.deepEqual(shelf.did.map(([, n]) => n), [`book:${ROOM}`, 'peer:p:1', 'peer:p:2'], '同一件事只寫一次')
  t.mock.method(console, 'info', () => {})
  const bad = shelfOf({ [`book:${ROOM}`]: '{"v":1}' })
  bad.go()
  assert.deepEqual((await createWebLedger({ shelf: () => bad, now: () => NOW }).read(ROOM, all)).messages, [])
  assert.deepEqual(bad.did, [['drop', `book:${ROOM}`]])
})

test('#9425 群組畫面隨機操作、中途一直重開：每一步都和直接讀後台相同', async t => {
  const idb = fakeIdb(), key = newKey()
  let s = 7
  const roll = n => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n) }
  const a = roomBackend(), b = roomBackend()
  const open = () => { const vault = createWebVault({ ask: async () => key, idb, saveWaitMs: 0, log() {} }); return hubOn(b, { ledger: createWebLedger({ shelf: () => vault, now: () => NOW }) }).hub }
  let left = hubOn(a).hub, right = open(), borrowed = 0
  const both = async run => { await run(a, left); await run(b, right) }
  for (let step = 0; step < 120; step++) {
    const kind = roll(6)
    if (kind === 5) {
      await rest(15)
      left = hubOn(a).hub; right = open()
      await both(async (_, hub) => { await hub.refresh(); await hub.read(ROOM) })
      borrowed += b.calls.at(-1)?.held_to ? 1 : 0
    } else {
      await both(async (back, hub) => {
        if (kind === 0) for (let i = 0; i < 70; i++) back.say(`連發 ${step}-${i}`)
        if (kind === 1) back.mine(`我說 ${step}`)
        if (kind === 2) { const from = back.last() + 1; back.say(`連線送來 ${step}`); await hub.take([{ room: ROOM, messages: back.pushed(from) }]) }
        if (kind === 3) await hub.loadOlder(ROOM)
        await hub.refresh(); await hub.read(ROOM, { force: true })
      })
    }
    assert.deepEqual(JSON.parse(JSON.stringify(right.view(ROOM))), JSON.parse(JSON.stringify(left.view(ROOM))), `第 ${step} 步（${kind}）`)
  }
  assert.ok(borrowed > 5, `重開後真的有從瀏覽器拿（${borrowed}）`)
})
