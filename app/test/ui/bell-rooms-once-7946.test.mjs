import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoomBellGate, REFRESH_STUCK_MS } from '../../ui/lib/rooms/bell-rooms.mjs'

const settle = () => new Promise(r => setImmediate(r))
const ROOM = { kind: 'room' }

function rig() {
  let t = 1_000_000
  const runs = []
  const gate = createRoomBellGate({ refresh: () => new Promise((ok, fail) => runs.push({ ok, fail })), now: () => t })
  return { gate, runs, jump: ms => { t += ms } }
}

test('#7946 還在抓時又響幾次：不另外抓，抓完只補一次；補完再響照樣抓', async () => {
  const { gate, runs } = rig()
  for (let i = 0; i < 10; i++) gate.ring(ROOM)
  assert.equal(runs.length, 1)
  runs[0].ok(); await settle()
  assert.equal(runs.length, 2)
  runs[1].ok(); await settle()
  assert.equal(runs.length, 2)
  gate.ring(ROOM)
  assert.equal(runs.length, 3)
})

test('#7946 只響一次：馬上抓，抓完不補', async () => {
  const { gate, runs } = rig()
  gate.ring(ROOM); runs[0].ok(); await settle()
  assert.equal(runs.length, 1)
})

test('#7946 前一次卡住：過五秒再響就另外抓；卡住的那次後來才回來，不會多抓', async () => {
  const { gate, runs, jump } = rig()
  gate.ring(ROOM); jump(REFRESH_STUCK_MS - 1); gate.pull()
  assert.equal(runs.length, 1)
  jump(1); gate.ring(ROOM)
  assert.equal(runs.length, 2)
  runs[1].ok(); await settle()
  assert.equal(runs.length, 2)
  gate.ring(ROOM)
  assert.equal(runs.length, 3)
  runs[0].ok(); await settle()
  assert.equal(runs.length, 3)
  runs[2].ok(); await settle()
  assert.equal(runs.length, 4)
})
