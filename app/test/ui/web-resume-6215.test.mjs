import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createResumeStore, newsOfFrame, RESUME_CURSOR_KEY, RESUME_PAGES_MAX } from '../../ui/lib/web/web-resume.mjs'
import { LINK_CURSOR_KEY } from '../../ui/lib/web/web-link.mjs'
import { createHandedMail, HANDED_DONE_KEEP } from '../../ui/lib/core/handed-mail.mjs'
import { memory, ME, settle, spin, until } from '../helpers/web-link-rig.mjs'
import { MEMBER, relayDb, resumeWorld } from '../helpers/web-resume-rig.mjs'

const run = (name, fn) => test(name, async () => {
  const worlds = []
  try { await fn(async (...a) => { const w = await resumeWorld(...a); worlds.push(w); return w }) } finally { for (const w of worlds) w.end() }
})
const seeded = async () => { const db = relayDb(); for (const body of ['早', '安']) await db.say('g1', body); return db }
const cursorOf = tab => JSON.parse(tab.storage.getItem(RESUME_CURSOR_KEY) ?? 'null')
const linkSeq = tab => Number((tab.storage.getItem(LINK_CURSOR_KEY) ?? ':0').split(':')[1])

run('#6215 斷線期間來的信與群組訊息：重連後第一件事就是補漏，全部補到、不重複、順序對，不另外拉信拉群組', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  assert.deepEqual(cursorOf(w.tabs[0]), { node: ME.id, rooms: { g1: 2 } })
  w.sockets[0].push(db.mail('連著的時候'))
  await until(() => page.texts().length === 1)
  w.sockets[0].drop(1006)
  db.mail('斷線一'); db.mail('斷線二'); await db.say('g1', '斷線三'); await db.say('g1', '斷線四')
  const calls = w.since()
  await w.tabs[0].time.pass(1500)
  await w.sockets.at(-1).accept()
  await until(() => page.room('g1').length === 4 && page.texts().length === 3)
  await settle()
  assert.deepEqual(page.texts(), ['連著的時候', '斷線一', '斷線二'])
  assert.deepEqual(page.room('g1'), ['早', '安', '斷線三', '斷線四'])
  assert.deepEqual(calls(), ['resume', 'ack'])
  assert.equal(page.hub.rowOf('g1').unread, 4)
  assert.deepEqual(cursorOf(w.tabs[0]).rooms, { g1: 4 })
  await w.reconnect()
  await settle()
  assert.deepEqual([page.texts().length, page.room('g1').length, page.hub.rowOf('g1').unread], [3, 4, 4])
})

run('#6215 補完才處理新下行：補漏還沒回來時到的新訊息先排隊，補完照順序接上，一則都不丟', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  w.sockets[0].push(db.mail('對序號'))
  await until(() => page.texts().length === 1)
  await settle()
  w.sockets[0].drop(1006)
  db.unpushed = true
  db.mail('舊信'); await db.say('g1', '舊話')
  db.unpushed = false
  page.seen.length = 0
  const go = db.pause()
  await w.tabs[0].time.pass(1500)
  await w.sockets.at(-1).accept()
  await until(() => db.resumes.length === 3)
  await spin()
  w.sockets.at(-1).push(db.mail('新信'))
  w.sockets.at(-1).push(await db.say('g1', '新話'))
  await spin()
  assert.deepEqual(page.seen, [], '補漏還沒回來，新的不能先出現')
  go()
  await until(() => page.seen.length >= 4)
  await settle()
  assert.deepEqual(page.texts(), ['對序號', '舊信', '新信'])
  assert.deepEqual(page.seen.filter(t => t.endsWith('話')), ['舊話', '新話'])
  assert.ok(page.seen.indexOf('舊信') < page.seen.indexOf('新信'))
  assert.deepEqual(page.room('g1'), ['早', '安', '舊話', '新話'])
  assert.equal(page.hub.rowOf('g1').unread, 4)
})

run('#6215 跳號：整批重拉一次；重拉時沒收錄到的後面幾則不漏，連線序號停在觸發的那則，之後連號的直接顯示', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  const [s] = w.sockets
  s.push(db.mail('一'))
  await until(() => page.texts().length === 1)
  await settle()
  const before = db.resumes.length
  db.mail('漏掉的')
  const trigger = db.mail('觸發的')
  const go = db.pause()
  s.push(trigger)
  await until(() => db.resumes.length === before + 1)
  await spin()
  const late = [db.mail('後到一'), db.mail('後到二')]
  for (const f of late) s.push(f)
  s.push({ v: 1, t: 'ping' })
  assert.deepEqual(s.sent.at(-1), { v: 1, t: 'pong' }, '補漏時心跳照回')
  assert.equal(linkSeq(w.tabs[0]), trigger.seq - 2)
  go()
  await until(() => page.texts().length === 5)
  await settle()
  assert.deepEqual(page.texts(), ['一', '漏掉的', '觸發的', '後到一', '後到二'])
  assert.equal(db.resumes.length, before + 1)
  assert.equal(linkSeq(w.tabs[0]), late[1].seq)
  s.push(trigger)
  s.push(late[0])
  await settle()
  assert.equal(page.texts().length, 5)
})

run('#6215 重拉期間又跳號：排隊的先停下、再補一次，仍然不漏不重', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  const [s] = w.sockets
  s.push(db.mail('一'))
  await until(() => page.texts().length === 1)
  db.mail('漏一')
  const go = db.pause()
  const n = db.resumes.length
  s.push(db.mail('觸發一'))
  await until(() => db.resumes.length === n + 1)
  await spin()
  db.mail('漏二')
  s.push(db.mail('觸發二'))
  s.push(db.mail('接著的'))
  go()
  await until(() => page.texts().length === 6)
  await settle()
  assert.deepEqual(page.texts(), ['一', '漏一', '觸發一', '漏二', '觸發二', '接著的'])
  assert.equal(db.resumes.length, n + 2)
})

run('#6215 一批裝不下就拿新游標續拉到完：信與群組都全、依序、不重複', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  w.sockets[0].drop(1006)
  const mails = Array.from({ length: 120 }, (_, i) => `信${i}`)
  const talks = Array.from({ length: 70 }, (_, i) => `話${i}`)
  for (const t of mails) db.mail(t)
  for (const t of talks) await db.say('g1', t)
  const n = db.resumes.length
  await w.tabs[0].time.pass(1500)
  await w.sockets.at(-1).accept()
  await until(() => page.texts().length >= 120 && page.room('g1').length >= 72)
  await settle()
  assert.deepEqual(page.texts(), mails)
  assert.deepEqual(page.room('g1'), ['早', '安', ...talks])
  assert.equal(db.resumes.length, n + 3)
  assert.ok(db.resumes.length - n <= RESUME_PAGES_MAX)
  assert.equal(db.resumes[n].mail, null)
  assert.ok(db.mails.every(m => m.acked))
})

run('#6215 補漏失敗：退回原本的拉信與重抓群組，排隊的照樣放行；下次重連群組從沒補到的地方接', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  w.sockets[0].drop(1006)
  db.mail('斷線的'); await db.say('g1', '漏的話')
  db.down = true
  const calls = w.since()
  await w.tabs[0].time.pass(1500)
  await w.sockets.at(-1).accept()
  await until(() => page.texts().length === 1 && page.room('g1').length === 3)
  await settle()
  assert.deepEqual([calls()[0], calls().includes('inbox'), calls().includes('room_list')], ['resume', true, true])
  assert.ok(w.logs.some(l => l.includes('補漏失敗')))
  assert.deepEqual(cursorOf(w.tabs[0]).rooms, { g1: 2 })
  db.down = false
  w.sockets.at(-1).push(await db.say('g1', '再來'))
  await until(() => page.room('g1').length === 4)
  assert.deepEqual(page.room('g1'), ['早', '安', '漏的話', '再來'])
})

run('#6215 下行帶內文就直接顯示、不再拉一次，看完照樣確認；格式不認得的只當門鈴，照原本去拉', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  w.sockets[0].push(db.mail('先對上序號'))
  await until(() => page.texts().length === 1)
  await settle()
  const calls = w.since()
  w.sockets[0].push(db.mail('直接看到'))
  w.sockets[0].push(await db.say('g1', '群組也是'))
  await until(() => page.texts().length === 2 && page.room('g1').length === 3)
  await settle()
  assert.deepEqual(calls(), ['ack'])
  assert.ok(db.mails.every(m => m.acked))
  const next = w.since()
  w.sockets[0].push({ ...db.mail('新格式'), fmt: 2 })
  await until(() => page.texts().length === 3)
  await settle()
  assert.deepEqual(next(), ['inbox', 'ack'])
})

run('#6215 兩個分頁：連線的分頁把內容轉給另一個，兩邊都直接看到、都不拉信', async make => {
  const db = await seeded()
  const w = await make(db, { tabs: 2 })
  w.sockets[0].push(db.mail('對序號'))
  await until(() => w.pages.every(p => p.texts().length === 1))
  await settle()
  const calls = w.since()
  w.sockets[0].push(db.mail('大家都有'))
  w.sockets[0].push(await db.say('g1', '這裡也有'))
  await until(() => w.pages.every(p => p.texts().length === 2 && p.room('g1').length === 3))
  await settle()
  assert.deepEqual([...new Set(calls())], ['ack'])
})

run('#6215 已讀：正在看的群組收到推送會去標已讀；沒在看的不打後台、只加未讀', async make => {
  const db = await seeded()
  await db.say('g2', '另一群')
  const w = await make(db, { page: { viewing: id => id === 'g1', opened: ['g1', 'g2'] } })
  const [page] = w.pages
  w.sockets[0].push(await db.say('g2', '對序號'))
  await until(() => page.room('g2').length === 2)
  await settle()
  const calls = w.since()
  w.sockets[0].push(await db.say('g2', '背景的'))
  await until(() => page.room('g2').length === 3)
  await settle()
  assert.deepEqual([calls(), page.hub.rowOf('g2').unread, db.read.g2 ?? 0], [[], 3, 0])
  w.sockets[0].push(await db.say('g1', '正在看'))
  await until(() => db.read.g1 === 3)
  await settle()
  assert.deepEqual([calls(), page.hub.rowOf('g1').unread], [['room_read'], 0])
})

run('#6215 送達：推來的信不是給這個視窗的，補拉一次信箱讓後台記下送達，不顯示也不確認', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  w.sockets[0].push(db.mail('對序號'))
  await until(() => page.texts().length === 1)
  await settle()
  const calls = w.since()
  w.sockets[0].push(db.mail('給別的視窗', { to_agent: '別的視窗' }))
  await until(() => calls().length > 0)
  await settle()
  assert.deepEqual([calls(), page.texts().length], [['inbox'], 1])
  assert.deepEqual([db.mails.at(-1).delivered, db.mails.at(-1).acked], [true, false])
})

run('#6215 開頁自己拉信跟補漏撞在一起：同一封信不重複加未讀、不重複提示', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  let told = 0
  page.core.on('notify', () => { told += 1 })
  const frame = db.mail('撞在一起')
  const calls = w.since()
  void page.core.pull('startup')
  void page.core.pull('bell', frame.b.messages)
  await until(() => db.mails.at(-1).acked)
  await settle()
  void page.core.pull('bell', frame.b.messages)
  await settle()
  const unread = [...page.core.friends.values()].reduce((n, f) => n + (f.unread ?? 0), 0)
  assert.deepEqual([page.texts(), told, unread], [['撞在一起'], 1, 1])
  assert.equal(calls().filter(a => a === 'inbox').length, 1)
})

run('#6215 群組接不上（中間缺號）或有系統訊息：不硬接，重抓群組', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  const { st, take } = page.hub
  const row = seq => ({ seq, from: 'x:amei', from_kind: 'human', relation: 'other', body: `第${seq}則`, at: '2026-12-24T02:00:00+00:00' })
  assert.equal(await take([{ room: 'g1', messages: [row(5)] }]), false)
  assert.deepEqual(page.room('g1'), ['早', '安'])
  assert.equal(await take([{ room: 'gone', messages: [row(1)] }]), false)
  assert.equal(await take([{ room: 'g1', messages: [{ ...row(3), from_kind: 'system', relation: 'system' }] }]), false)
  assert.equal(st.logs.g1.length, 3)
  assert.equal(await take([{ room: 'g1', messages: [row(4)] }]), true)
  await page.hub.refresh()
  assert.equal(page.hub.rowOf('g1').lastSeq, 4, '清單回來得比推送舊，不把剛收到的退回去')
})

test('#6215 群組游標只認連號、跟著節點走，壞值當沒有；補拉的信處理過就不再處理一次', () => {
  const storage = memory()
  const logs = []
  const store = createResumeStore({ node: 'a', storage, log: (...x) => logs.push(x.join(' ')) })
  store.advance([{ room: 'g1', messages: [{ seq: 1 }] }])
  assert.equal(store.load(), null)
  store.save({ g1: 4 })
  store.advance([{ room: 'g1', messages: [{ seq: 5 }, { seq: 6 }, { seq: 8 }] }, { room: 'g2', messages: [{ seq: 1 }] }])
  assert.deepEqual(store.load(), { g1: 6 })
  assert.equal(createResumeStore({ node: 'b', storage, log: () => {} }).load(), null)
  for (const bad of ['x', '{}', '{"node":"a","rooms":[]}', '{"node":"a","rooms":{"g1":-1}}']) { storage.setItem(RESUME_CURSOR_KEY, bad); assert.equal(store.load(), null, bad) }
  assert.equal(logs.length, 1)
  const handed = createHandedMail()
  handed.settled(Array.from({ length: HANDED_DONE_KEEP + 1 }, (_, i) => `m${i}`))
  handed.add([{ id: 'm0' }, { id: 'm1' }, { id: 'new' }])
  assert.deepEqual(handed.take().messages.map(m => m.id), ['m0', 'new'])
  assert.equal(handed.take(), null)
})

test('#6215 下行內容欄位不對就只當門鈴，不把壞資料交給畫面', () => {
  const mail = { kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [{ id: 'x' }] } }
  assert.deepEqual(newsOfFrame(mail), { kind: 'mail', mail: [{ id: 'x' }] })
  for (const f of [{ ...mail, fmt: 9 }, { ...mail, a: 'other' }, { ...mail, b: null }, { ...mail, b: { messages: [] } }, { ...mail, b: { messages: [null] } }, { ...mail, b: { messages: [{ id: 3 }] } }]) assert.deepEqual(newsOfFrame(f), { kind: 'mail' }, JSON.stringify(f))
  const room = { kind: 'room', fmt: 1, a: 'room_read', q: { room: 'g1' }, b: { messages: [{ seq: 1 }], last_seq: 1 } }
  assert.deepEqual(newsOfFrame(room), { kind: 'room', rooms: [{ room: 'g1', messages: [{ seq: 1 }], last_seq: 1 }] })
  for (const f of [{ ...room, q: null }, { ...room, b: { messages: [{ seq: 'x' }] } }]) assert.deepEqual(newsOfFrame(f), { kind: 'room' }, JSON.stringify(f))
})

run('#6215 開頁讀完清單、還沒連上之間來的群組訊息：第一次連上就看得到', async make => {
  const db = await seeded()
  const w = await make(db, { beforeLink: () => db.say('g1', '空檔裡的') })
  const [page] = w.pages
  await until(() => page.room('g1').length === 3)
  assert.deepEqual(page.room('g1'), ['早', '安', '空檔裡的'])
  assert.equal(page.hub.rowOf('g1').unread, 3)
})

run('#6215 自己在別台說的話推過來：看得到、不加未讀', async make => {
  const db = await seeded()
  const w = await make(db)
  const [page] = w.pages
  const before = page.hub.rowOf('g1').unread
  w.sockets[0].push(await db.say('g1', '我在別台說的', { from: MEMBER }))
  await until(() => page.room('g1').length === 3)
  await settle()
  assert.equal(page.hub.rowOf('g1').unread, before)
})

run('#6215 沒打開的群組中間缺號：重抓清單，未讀數跟後台一致', async make => {
  const db = await seeded()
  const w = await make(db, { page: { opened: [] } })
  const [page] = w.pages
  w.sockets[0].push(db.mail('對序號'))
  await until(() => page.texts().length === 1)
  await settle()
  db.unpushed = true
  await db.say('g1', '沒推到的')
  db.unpushed = false
  w.sockets[0].push(await db.say('g1', '推到的'))
  await settle()
  await until(() => page.hub.rowOf('g1').unread >= 3)
  await settle()
  assert.equal(page.hub.rowOf('g1').unread, 4)
})
