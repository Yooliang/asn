import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { runFanout } from '../../../tools/ws-probe/fanout.mjs'

const rooms = new Map()

const listen = () => new Promise(resolve => {
  rooms.clear()
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', (ws, request) => {
    const room = new URL(request.url, 'http://x').searchParams.get('room')
    rooms.set(room, [...(rooms.get(room) ?? []), ws])
    ws.on('message', data => {
      const text = String(data)
      if (text.startsWith('{"bcast"')) for (const peer of rooms.get(room)) peer.send(text)
      if (text.startsWith('{"relay"')) for (const peer of rooms.get(JSON.parse(text).relay) ?? []) peer.send(text)
    })
  })
  server.on('listening', () => resolve({ server, base: 'ws://127.0.0.1:' + server.address().port }))
})

const stop = server => new Promise(resolve => {
  for (const client of server.clients) client.terminate()
  server.close(() => resolve())
})

test('#6201 扇出量測：廣播給同房全部，送達數＝送出則數乘接收者，沒有遺失', async () => {
  const { server, base } = await listen()
  const lines = []
  await runFanout({ base, kind: 'bcast', receivers: 5, rate: 20, seconds: 1 }, line => lines.push(line))
  await stop(server)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].sent, 20)
  assert.equal(lines[0].expected, 100)
  assert.equal(lines[0].delivered, 100)
  assert.equal(lines[0].lost, 0)
  assert.ok(lines[0].last.max >= lines[0].each.p50)
})

test('#6201 扇出量測：跨房呼叫只送到另一個房間的接收者，送出者在自己的房間不算接收者', async () => {
  const { server, base } = await listen()
  const lines = []
  await runFanout({ base, kind: 'relay', receivers: 3, rate: 10, seconds: 1 }, line => lines.push(line))
  await stop(server)
  assert.equal(lines[0].expected, 30)
  assert.equal(lines[0].delivered, 30)
  assert.equal(lines[0].lost, 0)
})

test('#6201 扇出量測：伺服器少送時要算進遺失，不假裝全到', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const peers = []
  server.on('connection', ws => {
    peers.push(ws)
    ws.on('message', data => { if (peers.length > 1) peers[1].send(String(data)) })
  })
  await new Promise(resolve => server.on('listening', resolve))
  const lines = []
  await runFanout({ base: 'ws://127.0.0.1:' + server.address().port, kind: 'bcast', receivers: 3, rate: 10, seconds: 1 }, line => lines.push(line))
  await stop(server)
  assert.equal(lines[0].expected, 30)
  assert.ok(lines[0].lost > 0)
  assert.equal(lines[0].delivered + lines[0].lost, 30)
})
