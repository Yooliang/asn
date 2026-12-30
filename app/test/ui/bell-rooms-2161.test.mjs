// #2161 B1：門鈴帶種類——私信不重抓群組清單、名單門鈴節流（尾端補一次）、沒帶種類照舊全抓
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { bellJobs, createRoomBellGate, ROSTER_BELL_GAP_MS } from '../../ui/lib/rooms/bell-rooms.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

// 假時鐘＋假計時器；refresh 和真的接線一樣，一開始就呼叫 noteRefresh
function rig() {
  let t = 1_000_000, seq = 0
  const timers = new Map()
  const out = { refreshed: [], keys: [] }
  const gate = createRoomBellGate({
    refresh: () => { out.refreshed.push(t); gate.noteRefresh() },
    counter: { hit: k => out.keys.push(k) },
    now: () => t,
    setTimer: (fn, ms) => { timers.set(++seq, { at: t + ms, fn }); return seq },
    clearTimer: id => { timers.delete(id) },
  })
  const advance = ms => {
    const end = t + ms
    for (;;) {
      const due = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0]); t = due[1].at; due[1].fn()
    }
    t = end
  }
  return { gate, out, timers, advance, jump: ms => { t += ms }, at: () => t }
}

test('沒帶種類＝照舊全抓：剛抓完再響也馬上抓，每一聲都抓', () => {
  const r = rig()
  r.gate.noteRefresh()
  for (const p of [undefined, null, {}, { kind: null }, { kind: '' }, { kind: 7 }]) r.gate.ring(p)
  assert.equal(r.out.refreshed.length, 6)
  assert.equal(r.timers.size, 0)
  assert.deepEqual([...new Set(r.out.keys)], ['bell:none'])
})

test('不認得的種類也照舊全抓', () => {
  const r = rig()
  r.gate.noteRefresh()
  r.gate.ring({ kind: 'something_new' })
  assert.equal(r.out.refreshed.length, 1)
  assert.deepEqual(r.out.keys, ['bell:something_new'])
})

test('#4927 room：群組發言鈴馬上重抓群組，不受名單節流擋', () => {
  const r = rig()
  r.gate.noteRefresh()
  r.gate.ring({ kind: 'room' }); r.gate.ring({ kind: 'room' })
  assert.equal(r.out.refreshed.length, 2)
  assert.equal(r.timers.size, 0)
  assert.deepEqual(r.out.keys, ['bell:room', 'bell:room'])
})

test('mail：不重抓、也不排補抓', () => {
  const r = rig()
  r.gate.ring({ kind: 'mail' })
  r.advance(120_000)
  assert.equal(r.out.refreshed.length, 0)
  assert.equal(r.timers.size, 0)
  assert.deepEqual(r.out.keys, ['bell:mail'])
})

test('roster：超過 30 秒沒抓過就馬上抓', () => {
  const r = rig()
  r.gate.ring({ kind: 'roster' })
  assert.equal(r.out.refreshed.length, 1, '從沒抓過')
  r.jump(ROSTER_BELL_GAP_MS)
  r.gate.ring({ kind: 'roster' })
  assert.equal(r.out.refreshed.length, 2, '剛好滿 30 秒')
  assert.equal(r.timers.size, 0)
})

test('roster：30 秒內響多次併成一次，期滿一定補抓', () => {
  const r = rig()
  r.gate.noteRefresh()
  const start = r.at()
  r.advance(5_000); r.gate.ring({ kind: 'roster' })
  r.advance(5_000); r.gate.ring({ kind: 'roster' })
  r.advance(5_000); r.gate.ring({ kind: 'roster' })
  assert.equal(r.out.refreshed.length, 0)
  assert.equal(r.timers.size, 1, '只排一個補抓')
  r.advance(ROSTER_BELL_GAP_MS)
  assert.deepEqual(r.out.refreshed, [start + ROSTER_BELL_GAP_MS], '期滿補抓一次，時間從上次重抓起算')
  assert.equal(r.timers.size, 0)
})

test('roster：補抓之後再響，從補抓那次重新起算', () => {
  const r = rig()
  r.gate.noteRefresh()
  const start = r.at()
  r.advance(10_000); r.gate.ring({ kind: 'roster' })
  r.advance(25_000)                       // 第 30 秒補抓過了，現在第 35 秒
  r.gate.ring({ kind: 'roster' })
  r.advance(60_000)
  assert.deepEqual(r.out.refreshed, [start + 30_000, start + 60_000])
})

test('roster 還在等的時候別的原因重抓了：取消補抓（不抓兩次）', () => {
  const r = rig()
  r.gate.noteRefresh()
  r.advance(5_000); r.gate.ring({ kind: 'roster' })
  r.advance(5_000); r.gate.ring({})       // 群組門鈴：馬上抓，涵蓋名單變化
  assert.equal(r.timers.size, 0)
  r.advance(60_000)
  assert.equal(r.out.refreshed.length, 1)
})

test('roster 還在等的時候來了 mail：補抓照舊', () => {
  const r = rig()
  r.gate.noteRefresh()
  r.advance(5_000); r.gate.ring({ kind: 'roster' }); r.gate.ring({ kind: 'mail' })
  r.advance(60_000)
  assert.equal(r.out.refreshed.length, 1)
})

test('roster：時鐘往回跳，最多等 30 秒', () => {
  const r = rig()
  r.gate.noteRefresh()
  r.jump(-3_600_000)
  r.gate.ring({ kind: 'roster' })
  r.advance(ROSTER_BELL_GAP_MS)
  assert.equal(r.out.refreshed.length, 1)
})

test('接線：list.js、m.js 的門鈴把內容交給 roomBells，不再直接重抓', () => {
  const list = jsSource('ui/pages/list/list.js')
  for (const [name, src] of [['pages/list/list.js', list]]) {
    const top = src.split('\n').find(l => /^\s*core\.on\('relay-bell'/.test(l))
    assert.ok(top, `${name} 頂層門鈴不見了`)
    assert.ok(/core\.on\('relay-bell', p => \{[^\n]*roomBells\.ring\(p\)/.test(top), `${name} 要把門鈴內容交給 roomBells.ring`)
    assert.ok(!/refreshRooms\('bell'\)|roomsHook\.refresh/.test(top.split('//')[0]), `${name} 門鈴不能繞過分流直接重抓`)
  }
  assert.ok(list.includes("createRoomBellGate({ refresh: () => refreshRooms('bell'), take: rooms => void takeRooms(rooms), counter: roomPollCounter })"))
  assert.ok(list.includes("if (!whole || unloaded) roomBells.pull()"))
})

test('接線：每次重抓群組清單都先告訴 roomBells', () => {
  for (const f of ['../ui/pages/list/list.js']) {
    const lines = jsSource(f.slice(3)).split('\n')
    const i = lines.findIndex(l => /^\s*(?:export )?async function refreshRooms\(/.test(l))
    assert.ok(i >= 0, f)
    const body = lines.slice(i, i + 5)
    const noted = body.findIndex(l => /^\s*roomBells\.noteRefresh\(\)/.test(l))
    const fetched = body.findIndex(l => /await hub\.refresh\(\)/.test(l))
    assert.ok(noted > 0 && fetched > noted, `${f}：refreshRooms 要先 noteRefresh 再抓`)
  }
})

test('接線：後台寄信、名單、群組發言各一處帶種類；確認卡與群組管理不帶', () => {
  const index = read('../../../supabase/functions/relay/index.ts')
  assert.ok(index.includes('const MAIL_BELL = { kind: "mail" };') && index.includes('const ROSTER_BELL = { kind: "roster" };'), '種類寫死在後台')
  assert.equal(index.split('ring(t, MAIL_BELL, { mail: sent.id })').length, 2, '寄信門鈴只有一處')
  assert.equal(index.split('ring(t, ROSTER_BELL)').length, 2, '名單門鈴只有一處')
  const code = index.split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join(' ')
  assert.equal(code.split('kind: "roster"').length, 2, '名單種類只有一處')
  assert.equal(code.split('kind: "mail"').length, 2, '寄信種類只有一處')
  assert.ok(!code.includes('kind: "room"'), '群組種類只寫在 rooms.ts 的發言那一處')
  const rooms = read('../../../supabase/functions/_shared/rooms.ts')
  assert.equal(rooms.split('deps.ring(t, { kind: "room" }, i === 0 ? { room, seq: res.data.seq, topics } : undefined)').length, 2, '只有發言敲 room 鈴，確認卡照舊不帶種類')
  assert.ok(!/kind: "(mail|roster)"/.test(rooms), 'rooms.ts 的門鈴不帶 mail／roster')
  const groups = read('../../../supabase/functions/_shared/groups.ts')
  assert.ok(!/kind: "(mail|roster|room)"/.test(groups), '群組管理（建群、邀請、加人、確認決定）照舊不帶種類，用戶端全抓')
})

test('#4927 畫面分鈴：mail 只收信、roster 只重抓名單與群組、room 只重抓群組、其他照舊全做', () => {
  assert.deepEqual(bellJobs({ kind: 'mail' }), { mail: true, roster: false, rest: false, changed: [] })
  assert.deepEqual(bellJobs({ kind: 'roster' }), { mail: false, roster: true, rest: false, changed: [] })
  assert.deepEqual(bellJobs({ kind: 'room' }), { mail: false, roster: false, rest: false, changed: [] })
  for (const p of [undefined, null, {}, { kind: null }, { kind: '' }, { kind: 7 }, { kind: 'something_new' }]) {
    assert.deepEqual(bellJobs(p), { mail: true, roster: true, rest: true, changed: [] }, JSON.stringify(p))
  }
})

test('#4927 接線：畫面門鈴照 bellJobs 分流，啟動設定與待辦只在 rest 時跑', () => {
  const list = jsSource('ui/pages/list/list.js')
  const top = list.split('\n').find(l => /^\s*core\.on\('relay-bell'/.test(l))
  assert.ok(top.includes('bellJobs(p)'), top)
  assert.ok(top.includes("if (j.mail) void core.pull('bell', p?.mail ?? null)"), top)
  assert.ok(top.includes('if (j.roster) core.refreshRosterSoon()'), top)
  assert.ok(top.includes('if (j.rest) { refreshLaunchersOnBell(); for (const tap of bellTaps) tap() }'), top)
  const desk = jsSource('ui/lib/notice/desk-ask.mjs')
  assert.ok(desk.includes('if (bellJobs(p).rest) void session.checkPermReqs()'), '權限框清單不被 mail／roster 門鈴叫醒')
})
