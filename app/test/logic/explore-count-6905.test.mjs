import test from 'node:test'
import assert from 'node:assert/strict'
import { COUNT_GAP_MS, COUNT_MAX_EACH, COUNT_MAX_ITEMS, COUNT_WAIT_MS, createExploreCounter } from '../../ui/lib/explore/explore-count.mjs'
import { WEB_BACKEND_COMMANDS } from '../../ui/lib/web/web-commands.mjs'

const rig = ({ fail = () => false, skip } = {}) => {
  let at = 1_000_000, jobs = [], id = 0
  const sent = [], logs = []
  const c = createExploreCounter({
    send: async items => { sent.push({ at, items }); if (fail()) throw new Error('連不上') },
    skip, now: () => at, log: s => logs.push(s),
    later: (fn, ms) => { jobs.push({ id: ++id, fn, due: at + ms }); return id },
    cancel: x => { jobs = jobs.filter(j => j.id !== x) },
  })
  const pass = async ms => {
    const end = at + ms
    for (;;) {
      const next = jobs.filter(j => j.due <= end).sort((a, b) => a.due - b.due)[0]
      if (!next) break
      jobs = jobs.filter(j => j !== next); at = next.due; next.fn()
    }
    at = end
    for (let i = 0; i < 5; i++) await null
  }
  return { c, sent, logs, pass, waiting: () => jobs.length }
}

test('同一次打開，捲來捲去只算一次；再打開才再算', async () => {
  const r = rig()
  r.c.opened(); r.c.shown('a'); r.c.shown('b'); r.c.shown('a')
  await r.pass(COUNT_WAIT_MS)
  assert.deepEqual(r.sent.map(s => s.items), [[{ key: 'a', shows: 1, clicks: 0 }, { key: 'b', shows: 1, clicks: 0 }]])
  r.c.shown('a'); await r.pass(COUNT_GAP_MS * 2)
  assert.equal(r.sent.length, 1)
  r.c.opened(); r.c.shown('a'); await r.pass(COUNT_GAP_MS)
  assert.equal(r.sent.length, 2)
})

test('點幾次算幾次，和看到的攢在同一批；沒有東西就不連線', async () => {
  const r = rig()
  r.c.opened(); await r.pass(COUNT_GAP_MS); assert.equal(r.waiting(), 0)
  r.c.shown('a'); r.c.clicked('a'); r.c.clicked('a')
  await r.pass(COUNT_WAIT_MS)
  assert.deepEqual(r.sent.map(s => s.items), [[{ key: 'a', shows: 1, clicks: 2 }]])
})

test('離開就送；剛送過的先攢著，兩批至少隔一分鐘', async () => {
  const r = rig()
  r.c.opened(); r.c.shown('a'); r.c.left()
  assert.equal(r.waiting(), 0); await r.pass(0)
  assert.equal(r.sent.length, 1)
  for (let i = 0; i < 5; i++) { r.c.opened(); r.c.shown('a'); r.c.left(); await r.pass(1000) }
  assert.equal(r.sent.length, 1)
  await r.pass(COUNT_GAP_MS)
  assert.deepEqual(r.sent[1].items, [{ key: 'a', shows: 5, clicks: 0 }])
  assert.ok(r.sent[1].at - r.sent[0].at >= COUNT_GAP_MS)
})

test('一批不超過後台收的數量，多的下一批送', async () => {
  const r = rig()
  r.c.opened()
  for (let i = 0; i < COUNT_MAX_ITEMS + 3; i++) r.c.shown(`k${i}`)
  for (let i = 0; i < COUNT_MAX_EACH + 4; i++) r.c.clicked('k0')
  await r.pass(COUNT_WAIT_MS + COUNT_GAP_MS)
  assert.deepEqual(r.sent.map(s => s.items.length), [COUNT_MAX_ITEMS, 3])
  assert.equal(r.sent[0].items[0].clicks, COUNT_MAX_EACH)
})

test('送不出去就丟掉、不丟錯、不重送，連續失敗只記一次', async () => {
  let down = true
  const r = rig({ fail: () => down })
  for (const key of ['a', 'b']) { r.c.opened(); r.c.shown(key); await r.pass(COUNT_GAP_MS + COUNT_WAIT_MS) }
  assert.deepEqual(r.sent.map(s => s.items.map(x => x.key)), [['a'], ['b']])
  assert.equal(r.logs.length, 1)
  down = false; r.c.opened(); r.c.shown('c'); await r.pass(COUNT_GAP_MS)
  assert.deepEqual(r.sent[2].items.map(x => x.key), ['c'])
})

test('範例不算', async () => {
  const r = rig({ skip: key => key === 'demo' })
  r.c.opened(); r.c.shown('demo'); r.c.clicked('demo'); r.c.shown('a')
  await r.pass(COUNT_WAIT_MS)
  assert.deepEqual(r.sent[0].items.map(x => x.key), ['a'])
})

test('網頁送出的內容只有編號和次數', () => {
  const items = [{ key: 'a', shows: 1, clicks: 0 }]
  assert.equal(WEB_BACKEND_COMMANDS.explore_count.action, 'explore_count')
  assert.deepEqual(WEB_BACKEND_COMMANDS.explore_count.body({ items }), { items })
  assert.throws(() => WEB_BACKEND_COMMANDS.explore_count.body({}))
})
