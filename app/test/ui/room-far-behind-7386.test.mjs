import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createViewingRefill } from '../../ui/lib/core/foreground-refill.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { useFollowLatest } = await import('../../ui/lib/chat/follow-latest.mjs')
warm.unmount()

const me = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }

function setup(last) {
  const b = { last, reads: [], down: false, empty: false, late: async () => {} }
  const call = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: 'g', name: '專案群', last_seq: b.last, mine: [{ member: '~u:u1', unread: b.last - last }], members: [me] }] }
    if (cmd !== 'relay_room_read') return {}
    b.reads.push(args)
    await b.late(args)
    if (b.empty) return { messages: [], last_seq: b.last }
    if (b.down) throw new Error('HTTP 503')
    const messages = []
    for (let s = args.since + 1; s <= b.last && messages.length < args.limit; s++) messages.push({ seq: s, body: `第 ${s} 則`, from: 'W~甲', from_kind: 'ai', at: '2026-12-24T00:00:00Z' })
    return { messages, last_seq: b.last }
  }
  const hub = createRoomHub({ invoke: call, groupApi: createGroupApi(call), selfNode: 'T', windowName: 'w', visible: () => true })
  const seqs = () => hub.st.logs.g.map(e => e.seq)
  return { b, hub, seqs }
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

test('#7386 群組開著、離開很久累積 600 則：回來一次就看到最新的，中間不留洞，往上還載得到', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 700
  b.reads.length = 0
  await hub.refresh()
  await hub.read('g')
  assert.deepEqual(seqs(), range(501, 700))
  assert.equal(b.reads.length, 1)
  await hub.loadOlder('g')
  assert.deepEqual(seqs(), range(451, 700))
})

test('#7386 落後不到 200 則：照舊接著讀，原來載入的都留著', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 299
  await hub.refresh()
  await hub.read('g')
  assert.deepEqual(seqs(), range(51, 299))
})

test('#7386 落後很多但這次讀失敗：原來的訊息還在', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 700
  b.down = true
  await hub.refresh()
  assert.equal(await hub.read('g'), false)
  assert.deepEqual(seqs(), range(51, 100))
})

test('#7386 剛好落後 200 則：一次就看到最後一則', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 300
  await hub.refresh()
  await hub.read('g')
  assert.equal(seqs().at(-1), 300)
})

test('#7386 落後很多但最新那一頁是空的：畫面不清掉', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 700
  b.empty = true
  await hub.refresh()
  await hub.read('g')
  assert.deepEqual(seqs(), range(51, 100))
})

test('#7386 正在往上載的時候換成最新的：不接上舊的那段，再往上捲照樣連續', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 700
  await hub.refresh()
  let release = null
  b.late = args => (args.since < 50 ? new Promise(r => { release = r }) : null)
  const older = hub.loadOlder('g')
  await hub.read('g')
  release()
  assert.equal((await older).more, true)
  assert.deepEqual(seqs(), range(501, 700))
  b.late = async () => {}
  await hub.loadOlder('g')
  assert.deepEqual(seqs(), range(451, 700))
})

test('#7386 往上看到一半時換成最新的：畫面停在最新那一則', async () => {
  const { b, hub } = setup(100)
  await hub.open('g')
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: roomPseudoFriend(hub.rowOf('g')), log: hub.view('g'), active: true, noBar: true })))
  const box = m.find('.msgs'), high = () => props.log.length * 100
  let top = 0
  Object.defineProperty(box, 'scrollTop', { get: () => top, set: v => { top = Math.max(0, Math.min(v, high() - 300)) } })
  Object.defineProperty(box, 'scrollHeight', { get: high })
  Object.defineProperty(box, 'clientHeight', { get: () => 300 })
  const scroll = async v => { box.scrollTop = v; box.dispatchEvent(new Event('scroll')); await m.nextTick() }
  try {
    await scroll(high())
    await scroll(1000)
    b.last = 700
    await hub.refresh()
    await hub.read('g')
    props.log = hub.view('g')
    for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() }
    assert.equal(props.log.length, 200)
    assert.equal(top, high() - 300)
  } finally { m.unmount() }
})

test('#7386 只有整段換掉或自己說話才跳到最新：別人說話、往上載、第一次讀到、清空都留在原位', async () => {
  const line = (id, k = 'them') => ({ id, k, t: id * 1000, text: `第 ${id} 則` })
  const run = async ({ next, prev, busy = false, up = true, ask = null }) => {
    const box = { scrollHeight: 1000, clientHeight: 300, scrollTop: 700, getBoundingClientRect: () => ({ top: 0, bottom: 300 }), querySelectorAll: () => [] }
    box.querySelector = () => (ask === null ? null : { getBoundingClientRect: () => ({ top: ask, bottom: ask + 40 }) })
    const follow = useFollowLatest({ value: box })
    follow.noteScroll()
    if (up) { box.scrollTop = 200; follow.noteScroll() }
    follow.onLog(next, prev, busy)
    await new Promise(r => setTimeout(r, 5))
    return [box.scrollTop, follow.showLatest.value]
  }
  const old = [line(1), line(2)]
  assert.deepEqual(await run({ prev: old, next: [...old, line(3)] }), [200, true], '別人說話')
  assert.deepEqual(await run({ prev: old, next: [...old, line(3, 'me')] }), [1000, false], '自己說話')
  assert.deepEqual(await run({ prev: [line(1)], next: [line(9)] }), [1000, false], '整段換掉')
  assert.deepEqual(await run({ prev: [line(1)], next: [line(9)], busy: true }), [200, true], '正在往上載')
  assert.deepEqual(await run({ prev: old, next: [] }), [200, false], '清空')
  assert.deepEqual(await run({ prev: [], next: old, up: false, ask: 50 }), [700, false], '第一次讀到，詢問框已經看得到')
})

async function leftWithThree(more) {
  const s = setup(100)
  await s.hub.open('g')
  s.b.last = 103
  await s.hub.refresh()
  s.b.last = 103 + more
  s.b.reads.length = 0
  return s
}
const phoneBack = hub => {
  let reading = null
  const refill = createViewingRefill({ active: () => 'room:g', covered: () => false, narrow: () => true, markRead() {}, syncHistory() {}, syncReads() {}, pushLog() {}, noticeId: 'n', now: () => 1_000_000, readRoom: () => (reading = hub.read('g')) })
  return Promise.all([refill.wake(true).then(() => reading), hub.refresh().then(() => hub.read('g'))])
}

test('#7386 手機寬度回到畫面，清單還是舊的就先讀：多 600 則，同一次就換成最新的，往上還載得到', async () => {
  const { b, hub, seqs } = await leftWithThree(600)
  let release = null
  b.late = () => new Promise(r => { release ??= r; if (b.reads.length > 1) r() })
  const back = phoneBack(hub)
  for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r))
  release()
  await back
  assert.deepEqual(seqs(), range(504, 703))
  assert.deepEqual(b.reads.map(r => r.since), [99, 503])
  b.late = async () => {}
  await hub.loadOlder('g')
  assert.deepEqual(seqs(), range(454, 703))
})

test('#7386 清單還是舊的就先讀，多不到 200 則：照舊只問一次，已載入的都還在', async () => {
  const { b, hub, seqs } = await leftWithThree(150)
  await hub.read('g')
  assert.deepEqual(seqs(), range(51, 253))
  assert.equal(b.reads.length, 1)
})

test('#7386 清單還是舊的就先讀，剛好多 200 則：看得到最後一則，接得上就不換掉已載入的', async () => {
  const { hub, seqs } = await leftWithThree(197)
  await hub.read('g')
  assert.deepEqual(seqs(), range(51, 300))
})

test('#7386 清單還是舊的就先讀，改讀最新那次失敗：原來的還在，下一輪就是最新的', async () => {
  const { b, hub, seqs } = await leftWithThree(600)
  b.late = async () => { b.down = b.reads.length === 2 }
  assert.equal(await hub.read('g'), false)
  assert.deepEqual(seqs(), range(51, 100))
  assert.ok(hub.st.readErr.g)
  b.late = async () => { b.down = false }
  await hub.refresh()
  await hub.read('g')
  assert.deepEqual(seqs(), range(504, 703))
  assert.equal(hub.st.readErr.g, undefined)
})

test('#7386 清單還是舊的就先讀，正在往上載：不接上舊的那段，再往上捲照樣連續', async () => {
  const { b, hub, seqs } = await leftWithThree(600)
  let release = null
  b.late = args => (args.since < 50 ? new Promise(r => { release = r }) : null)
  const older = hub.loadOlder('g')
  await hub.read('g')
  release()
  assert.equal((await older).more, true)
  assert.deepEqual(seqs(), range(504, 703))
  b.late = async () => {}
  await hub.loadOlder('g')
  assert.deepEqual(seqs(), range(454, 703))
})

test('#7386 回來就是最新的，之後往上捲看舊的：下一輪來了新訊息也留在原位', async () => {
  const { b, hub } = await leftWithThree(600)
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: roomPseudoFriend(hub.rowOf('g')), log: hub.view('g'), active: true, noBar: true })))
  const box = m.find('.msgs'), high = () => props.log.length * 100
  let top = 0
  Object.defineProperty(box, 'scrollTop', { get: () => top, set: v => { top = Math.max(0, Math.min(v, high() - 300)) } })
  Object.defineProperty(box, 'scrollHeight', { get: high })
  Object.defineProperty(box, 'clientHeight', { get: () => 300 })
  const scroll = async v => { box.scrollTop = v; box.dispatchEvent(new Event('scroll')); await m.nextTick() }
  const show = async () => { props.log = hub.view('g'); for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  try {
    await scroll(high())
    await hub.read('g')
    await show()
    assert.equal(top, high() - 300)
    await scroll(5000)
    b.last += 2
    await hub.refresh()
    await hub.read('g')
    await show()
    assert.equal(props.log.length, 202)
    assert.equal(props.log.at(-1).seq, 705)
    assert.equal(top, 5000)
  } finally { m.unmount() }
})
