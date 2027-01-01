import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createPostText, createUnsent, mergeUnsent } from '../../ui/lib/chat/unsent.mjs'
import { chatsOfAccount } from '../../ui/lib/account/account-switch.mjs'
import { makeSettingsApi, makeStore } from '../../ui/lib/core/tauri.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_STORE_KEY } from '../../ui/lib/web/web-save-limit.mjs'
import { keepOtherTabs, onOtherTabSaved } from '../../ui/lib/web/web-unsent.mjs'
const flush = ms => new Promise(r => setTimeout(r, ms))

const partner = `p_${'a'.repeat(20)}`
const members = [{ id: 'n1', display_name: '家裡電腦', agents: [{ name: '小黑', partner_id: partner, status: 'idle', engine: 'claude' }] }]
let id = ''
const LOST = new Error('連不上 ASN')

function browser(t) {
  const mem = new Map(), tabs = [], w = { send: async () => ({ id: crypto.randomUUID() }), ids: [] }
  w.saved = () => JSON.parse(JSON.parse(mem.get(WEB_STORE_KEY) ?? '{}').chats ?? '{}')
  w.open = async (account = 'me') => {
    const tab = { heard: true }
    const storage = { getItem: k => mem.get(k) ?? null, removeItem: k => mem.delete(k), setItem: (k, v) => { if (mem.get(k) === String(v)) return; mem.set(k, String(v)); for (const o of tabs) if (o !== tab && o.heard) void o.onStorage({ key: k }) } }
    const host = createWebHost({ storage })
    const store = chatsOfAccount(makeStore(`chats`, makeSettingsApi((cmd, args) => host.invoke(cmd, args))), account)
    const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}), send: p => { w.ids.push(p.client_id); return w.send(p) } }, store, selfNode: '', windowName: 'ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
    const unsent = createUnsent({ post: createPostText({ hub: null, getCore: () => core }), changed: () => core.saveSoon() })
    core.unsent = unsent
    Object.assign(tab, { core, unsent, onStorage: onOtherTabSaved({ unsent, load: store.load }), rows: () => unsent.rows(id, core.logOf(id)), texts: () => tab.rows().map(r => r.text), save: () => core.flush() })
    t.after(() => core.stop())
    tabs.push(tab)
    await core.start()
    id = [...core.friends.keys()].find(k => k.includes(partner))
    return tab
  }
  return w
}

test('#8425 開兩個分頁：一頁有沒送到的，另一頁存檔不會蓋掉，重新整理還在', async t => {
  const w = browser(t), a = await w.open(), b = await w.open()
  w.send = async () => { throw LOST }
  await a.unsent.send(id, '打了十分鐘的一段')
  await a.save()
  w.send = async () => ({ id: crypto.randomUUID() })
  await b.unsent.send(id, '另一頁送的')
  await b.save()
  assert.deepEqual(w.saved().unsent.map(e => e.text), ['打了十分鐘的一段'])
  assert.deepEqual((await w.open()).texts(), ['打了十分鐘的一段'])
  w.send = async () => { throw LOST }
  await b.unsent.send(id, '兩頁都有沒送到的')
  await b.save(); await a.save()
  assert.deepEqual((await w.open()).texts(), ['打了十分鐘的一段', '兩頁都有沒送到的'])
})

test('#8425 一頁重送成功：另一頁不用重新整理就收掉，之後存檔也不會再冒出來', async t => {
  const w = browser(t), a = await w.open()
  w.send = async () => { throw LOST }
  await a.unsent.send(id, '第二段')
  await a.save()
  const b = await w.open()
  assert.deepEqual(b.texts(), ['第二段'])
  w.send = async () => ({ id: crypto.randomUUID() })
  await a.unsent.act(id, a.rows()[0].n, 'retry')
  await a.save(); await flush(20)
  assert.deepEqual([a.texts(), b.texts()], [[], []])
  await b.save()
  assert.deepEqual((await w.open()).texts(), [])
})

test('#8425 另一頁沒聽到通知就先存檔：送到的、刪掉的都不會被它存回來', async t => {
  const w = browser(t), a = await w.open()
  w.send = async () => { throw LOST }
  for (const text of ['會送到的', '會刪掉的', '留著的']) await a.unsent.send(id, text)
  await a.save()
  const b = await w.open()
  b.heard = false
  w.send = async () => ({ id: crypto.randomUUID() })
  await a.unsent.act(id, a.rows()[0].n, 'retry')
  await a.unsent.act(id, a.rows()[0].n, 'remove')
  await a.save(); await b.save()
  assert.deepEqual(w.saved().unsent.map(e => e.text), ['留著的'])
  assert.deepEqual((await w.open()).texts(), ['留著的'])
})

test('#8425 這一頁正在重送時，聽到另一頁已經送到：先等自己有結果，不把還在送的那則抽走', async () => {
  let done
  const u = createUnsent({ post: () => new Promise(r => { done = r }) })
  u.restore([{ id, text: '還在送', opts: { clientId: 'c1' }, why: '沒送到', t: 1 }])
  void u.act(id, u.rows(id)[0].n, 'retry')
  u.settle(['c1'])
  assert.deepEqual(u.rows(id).map(r => r.busy), [true])
  done({ ok: false, error: '沒連上' }); await flush(5)
  assert.deepEqual(u.rows(id), [])
})

test('#8425 兩頁都在重送同一則：另一頁送到、這一頁失敗，那一列自己消失，不用等另一頁再存檔', async t => {
  const w = browser(t), a = await w.open()
  w.send = async () => { throw LOST }
  await a.unsent.send(id, '第三段')
  await a.save()
  const b = await w.open()
  let fail
  w.send = () => new Promise((_, no) => { fail = no })
  void b.unsent.act(id, b.rows()[0].n, 'retry'); await flush(5)
  w.send = async () => ({ id: crypto.randomUUID() })
  await a.unsent.act(id, a.rows()[0].n, 'retry')
  await a.save(); await flush(5)
  assert.deepEqual(b.rows().map(r => r.busy), [true])
  fail(LOST); await flush(5)
  assert.deepEqual(b.texts(), [])
  await b.save()
  assert.deepEqual([(await w.open()).texts(), w.saved().unsent ?? []], [[], []])
})

test('#8425 群組猜錯哪一則到了又改回來：那一則照樣存得下來', async () => {
  let t = 0
  const says = []
  const u = createUnsent({ post: (_, text, o) => { o.after(5); says.push(o); return says.length === 2 ? new Promise(() => {}) : Promise.resolve({ ok: false, error: '沒連上' }) }, now: () => ++t, newId: () => `n${++t}` })
  const room = 'room:g'
  await u.send(room, '好')
  const first = u.saved()
  void u.send(room, '好')
  u.rows(room, [{ k: 'me', seq: 6, text: '好' }])
  const guessed = u.saved()
  assert.equal(guessed.unsentGone.length, 1)
  says[1].sent(6)
  const after = mergeUnsent(mergeUnsent(first, guessed), u.saved())
  assert.deepEqual(after.unsent.map(e => e.text), ['好'])
})

test('#8425 換帳號、只有一個分頁、存檔讀不出來：照這一頁的存', async t => {
  const w = browser(t), a = await w.open('甲')
  w.send = async () => { throw LOST }
  await a.unsent.send(id, '甲的')
  await a.save()
  await a.unsent.act(id, a.rows()[0].n, 'remove')
  await a.save()
  assert.equal(w.saved().unsent, undefined)
  const theirs = JSON.stringify({ account: '乙', friends: [] })
  await a.unsent.send(id, '甲的第二則'); await a.save()
  assert.equal(keepOtherTabs(JSON.stringify(w.saved()), theirs), theirs)
  const store = new Map([[WEB_STORE_KEY, JSON.stringify({ chats: '{"unsent' })]])
  const host = createWebHost({ storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: () => {} } })
  const { warn } = console, said = []
  console.warn = (...x) => said.push(x.join(' '))
  try { await host.invoke('store_save', { name: 'chats', text: '{"friends":[]}' }) } finally { console.warn = warn }
  assert.equal(JSON.parse(store.get(WEB_STORE_KEY)).chats, '{"friends":[]}')
  assert.match(said.join('\n'), /keeping this tab only/)
})

test('#8425 合起來也有上限：最多五十則、記號兩百個', () => {
  const rows = (from, n) => Array.from({ length: n }, (_, i) => ({ id, text: `${from}${i}`, opts: { clientId: `${from}${i}` }, why: '', t: from === 'a' ? i : 1000 + i }))
  const out = mergeUnsent({ unsent: rows('a', 40), unsentGone: Array.from({ length: 200 }, (_, i) => `g${i}`) }, { friends: [], unsent: rows('b', 40), unsentGone: ['新的'] })
  assert.deepEqual([out.unsent.length, out.unsent[0].text, out.unsent.at(-1).text], [50, 'a30', 'b39'])
  assert.deepEqual([out.unsentGone.length, out.unsentGone.at(-1)], [200, '新的'])
})

test('#8425 網頁的名單畫面有聽別頁的存檔', () => {
  assert.match(fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8'), /^if \(isWeb\) browserPage\(\)\.onStorage\(onOtherTabSaved\(\{ unsent, load: chatsStore\.load \}\)\)$/m)
})
