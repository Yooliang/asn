import WebSocket from '../../app/node_modules/ws/wrapper.mjs'
import { percentile } from './plan.mjs'
import { isMainScript } from '../../build/lib/root.mjs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

const open = (url, onMessage) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url)
  ws.on('message', data => onMessage(String(data), Date.now()))
  ws.once('open', () => resolve(ws))
  ws.once('error', reject)
})

export async function runFanout({ base, kind, receivers, rate, seconds }, log = line => console.log(JSON.stringify(line))) {
  const roomA = 'fan-a-' + Date.now()
  const roomB = kind === 'relay' ? 'fan-b-' + Date.now() : roomA
  const seen = new Map()
  const record = (text, at) => {
    if (!text.startsWith('{"' + kind)) return
    const { seq, t } = JSON.parse(text)
    const list = seen.get(seq) ?? []
    list.push(at - t)
    seen.set(seq, list)
  }
  const sockets = []
  for (let i = 0; i < receivers; i++) sockets.push(await open(base + '/?room=' + roomB, record))
  const sender = kind === 'relay' ? await open(base + '/?room=' + roomA, () => {}) : sockets[0]
  const total = rate * seconds
  for (let seq = 0; seq < total; seq++) {
    sender.send(JSON.stringify({ [kind]: kind === 'relay' ? roomB : 1, seq, t: Date.now() }))
    await wait(1000 / rate)
  }
  await wait(3000)
  const lastLatency = [...seen.values()].map(list => Math.max(...list)).sort((a, b) => a - b)
  const all = [...seen.values()].flat().sort((a, b) => a - b)
  const delivered = all.length
  const expected = total * receivers
  for (const ws of [...sockets, sender]) ws.close()
  log({ kind, receivers, rate, seconds, sent: total, expected, delivered, lost: expected - delivered, each: { p50: percentile(all, 50), p95: percentile(all, 95), max: all.at(-1) }, last: { p50: percentile(lastLatency, 50), p95: percentile(lastLatency, 95), max: lastLatency.at(-1) } })
}

if (isMainScript(import.meta.url)) {
  const [, , base, kind, receivers, rate, seconds] = process.argv
  runFanout({ base, kind, receivers: Number(receivers), rate: Number(rate), seconds: Number(seconds) }).catch(err => { console.error('失敗：' + String(err?.message ?? err)); process.exit(1) })
}
