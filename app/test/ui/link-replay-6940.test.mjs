import { test } from 'node:test'
import assert from 'node:assert/strict'
import { settle, spin, until } from '../helpers/web-link-rig.mjs'
import { openPage, relayDb, resumeWorld } from '../helpers/web-resume-rig.mjs'

const run = (name, opts, fn) => test(name, async () => {
  const db = relayDb()
  for (const body of ['早', '安']) await db.say('g1', body)
  const w = await resumeWorld(db, opts)
  try {
    w.sockets[0].push(db.mail('對序號'))
    await until(() => w.pages.every(p => p.texts().length === 1))
    await settle()
    for (const p of w.pages) { p.told = 0; p.core.on('notify', () => { p.told += 1 }) }
    await fn(db, w)
  } finally { w.end() }
})
const unreadMail = page => [...page.core.friends.values()].reduce((n, f) => n + (f.unread ?? 0), 0)
const state = page => ({ mail: page.texts(), room: page.room('g1'), unread: [unreadMail(page), page.hub.rowOf('g1').unread], told: page.told })
const both = async db => [db.mail('只要一次'), await db.say('g1', '群組一次')]
const ONCE = { mail: ['對序號', '只要一次'], room: ['早', '安', '群組一次'], unread: [2, 3], told: 1 }
const seen = page => page.texts().length === 2 && page.room('g1').length === 3

run('#6940 同一則下行在同一條連線上重複送達：信與群組都只顯示、只加未讀、只提示、只確認一次，也不多打後台', {}, async (db, w) => {
  const [page] = w.pages
  const calls = w.since()
  const frames = await both(db)
  for (const f of [...frames, ...frames]) w.sockets[0].push(f)
  await until(() => seen(page))
  await settle()
  for (const f of [...frames].reverse()) w.sockets[0].push(f)
  await settle()
  assert.deepEqual(state(page), ONCE)
  assert.deepEqual(calls(), ['ack'])
})

run('#6940 斷線重連後才重複送達：新連線照序號丟掉舊的那幾則', {}, async (db, w) => {
  const [page] = w.pages
  const frames = await both(db)
  for (const f of frames) w.sockets[0].push(f)
  await until(() => seen(page))
  await w.reconnect()
  await settle()
  const calls = w.since()
  for (const f of frames) w.sockets.at(-1).push(f)
  await settle()
  assert.deepEqual([state(page), calls()], [ONCE, []])
})

run('#6940 補漏還沒回來時重複送達：排隊的同一則放行後仍只處理一次', {}, async (db, w) => {
  const [page] = w.pages
  const asked = db.resumes.length
  const go = db.pause()
  db.mail('漏掉的')
  const trigger = db.mail('觸發的')
  w.sockets[0].push(trigger)
  await until(() => db.resumes.length === asked + 1)
  await spin()
  const frames = await both(db)
  for (const f of [trigger, ...frames, trigger, ...frames]) w.sockets[0].push(f)
  go()
  await until(() => page.texts().length === 4 && page.room('g1').length === 3)
  await settle()
  assert.deepEqual(state(page), { mail: ['對序號', '漏掉的', '觸發的', '只要一次'], room: ONCE.room, unread: [4, 3], told: 3 })
})

run('#6940 重新開頁後重複送達：游標記在瀏覽器裡，記憶體清空了也不再處理', {}, async (db, w) => {
  const [old] = w.pages
  const frames = await both(db)
  for (const f of frames) w.sockets[0].push(f)
  await until(() => seen(old) && db.mails.every(m => m.acked))
  await settle()
  const saved = old.tab.storage
  old.tab.crash()
  const tab = w.tab()
  for (const key of ['asnLinkCursor', 'asnResumeCursor']) tab.storage.setItem(key, saved.getItem(key))
  const page = openPage(tab)
  await until(() => w.open().length === 1)
  await page.refresh()
  await w.sockets.at(-1).accept()
  await settle()
  const calls = w.since()
  for (const f of frames) w.sockets.at(-1).push(f)
  await settle()
  assert.deepEqual([page.texts(), page.room('g1'), page.hub.rowOf('g1').unread, calls()], [[], ONCE.room, 3, []])
})

run('#6940 兩個分頁：重複送達時，連線的分頁不再轉給另一個，兩邊都只處理一次，只有連線那頁提示（#8715）', { tabs: 2 }, async (db, w) => {
  const frames = await both(db)
  for (const f of [...frames, ...frames]) w.sockets[0].push(f)
  await until(() => w.pages.every(seen))
  await settle()
  for (const page of w.pages) assert.deepEqual({ ...state(page), told: 0 }, { ...ONCE, told: 0 })
  assert.deepEqual(w.pages.map(p => p.told).sort(), [0, 1])
})

run('#6940 沒有序號的叫醒重複送達：只多拉一次，不多顯示、不多提示', {}, async (db, w) => {
  const [page] = w.pages
  for (const f of await both(db)) w.sockets[0].push(f)
  await until(() => seen(page))
  await settle()
  const calls = w.since()
  for (const kind of ['mail', 'room', 'mail', 'room']) w.sockets[0].push({ v: 1, t: 'bell', kind })
  w.sockets[0].push({ v: 1, t: 'cmd', kind: 'perm_req' })
  await until(() => calls().length > 0)
  await settle()
  assert.deepEqual(state(page), ONCE)
  assert.deepEqual([...new Set(calls())].filter(a => !['inbox', 'room_list', 'room_read'].includes(a)), [])
})

run('#6940 就算序號沒擋到，落地那一層也只收一次：信認編號、群組認序號', {}, async (db, w) => {
  const [page] = w.pages
  const [mail, room] = await both(db)
  const rooms = [{ ...room.b, room: 'g1' }]
  for (let i = 0; i < 3; i += 1) {
    void page.core.pull('bell', mail.b.messages)
    void page.hub.take(rooms)
    await settle()
  }
  assert.deepEqual(state(page), ONCE)
  assert.equal(await page.hub.take(rooms), true)
})
