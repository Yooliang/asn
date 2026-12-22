import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { attemptCap, parseArgs, percentile, stageTargets, stopReason, summarize } from '../../../tools/ws-probe/plan.mjs'
import { runProbe } from '../../../tools/ws-probe/load.mjs'

const listen = onConn => new Promise(resolve => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', onConn)
  server.on('listening', () => resolve({ server, url: 'ws://127.0.0.1:' + server.address().port }))
})

const closeAll = server => new Promise(resolve => {
  for (const client of server.clients) client.terminate()
  server.close(() => resolve())
})

const quick = url => ({ url, mode: 'app', start: 2, max: 4, 'hold-ms': 400, rate: 200, sample: 10, 'ping-ms': 60, 'stop-fail-rate': 0.05, 'stop-p95-ms': 1000, 'connect-timeout-ms': 2000 })

test('#6201 探測：每階段連線數加倍到上限，最後一階段剛好是上限', () => {
  assert.deepEqual(stageTargets(100, 10000), [100, 200, 400, 800, 1600, 3200, 6400, 10000])
  assert.deepEqual(stageTargets(5, 5), [5])
  assert.deepEqual(stageTargets(3, 10), [3, 6, 10])
  assert.throws(() => stageTargets(0, 10))
  assert.throws(() => stageTargets(10, 5))
})

test('#6201 探測：百分位與摘要用最近排名法，空資料回空值', () => {
  const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
  assert.equal(percentile(sorted, 50), 50)
  assert.equal(percentile(sorted, 95), 100)
  assert.equal(percentile([], 50), null)
  assert.deepEqual(summarize([30, 10, 20]), { count: 3, p50: 20, p95: 30, max: 30 })
  assert.deepEqual(summarize([]), { count: 0, p50: null, p95: null, max: null })
})

test('#6201 探測：參數有預設值，不認得的旗標、缺網址、壞模式都直接報錯', () => {
  const opts = parseArgs(['--url', 'wss://example.invalid/probe'])
  assert.equal(opts.start, 100)
  assert.equal(opts.max, 10000)
  assert.equal(opts.mode, 'app')
  assert.equal(parseArgs(['--url', 'x', '--start', '10', '--max', '50']).max, 50)
  assert.throws(() => parseArgs([]), /缺少參數/)
  assert.throws(() => parseArgs(['--url', 'x', '--nope', '1']), /不認得/)
  assert.throws(() => parseArgs(['--url', 'x', '--mode', 'tcp']), /mode/)
  assert.throws(() => parseArgs(['--url', 'x', '--max', 'abc']), /數字/)
  assert.throws(() => parseArgs(['--url']), /沒有值/)
})

test('#6201 探測：參數超出範圍或上限小於起點直接報錯，不等到跑起來才壞', () => {
  assert.throws(() => parseArgs(['--url', 'x', '--start', '0']), /超出範圍/)
  assert.throws(() => parseArgs(['--url', 'x', '--rate', '-5']), /超出範圍/)
  assert.throws(() => parseArgs(['--url', 'x', '--stop-fail-rate', '1.5']), /超出範圍/)
  assert.throws(() => parseArgs(['--url', 'x', '--ping-ms', '1']), /超出範圍/)
  assert.throws(() => parseArgs(['--url', 'x', '--start', '500', '--max', '100']), /不能小於/)
  assert.equal(parseArgs(['--url', 'x', '--start', '1', '--max', '1', '--sample', '0']).sample, 0)
})

test('#6201 探測：失敗率或延遲超標就停，沒超標回空值', () => {
  const opts = parseArgs(['--url', 'x'])
  assert.match(stopReason({ opened: 90, failed: 10, rtt: { p95: 10 } }, opts), /失敗率/)
  assert.match(stopReason({ opened: 100, failed: 0, rtt: { p95: 2500 } }, opts), /p95/)
  assert.equal(stopReason({ opened: 100, failed: 1, rtt: { p95: 20 } }, opts), null)
  assert.equal(stopReason({ opened: 0, failed: 0, rtt: { p95: null } }, opts), null)
})

test('#6201 探測：對真的 WebSocket 伺服器爬坡，兩個階段都連滿並量到往返', async () => {
  const { server, url } = await listen(ws => ws.on('message', data => ws.send(data.toString())))
  const lines = []
  const stages = await runProbe(quick(url), { log: line => lines.push(line) })
  await closeAll(server)
  assert.deepEqual(stages.map(s => [s.target, s.alive, s.failed]), [[2, 2, 0], [4, 4, 0]])
  assert.ok(stages.every(s => s.rtt.count > 0 && s.connectMs.count > 0))
  assert.equal(lines.length, 2)
})

test('#6201 探測：自動回應模式對 ping 回 pong 也量得到往返', async () => {
  const { server, url } = await listen(ws => ws.on('message', data => ws.send(data.toString() === 'ping' ? 'pong' : data.toString())))
  const stages = await runProbe({ ...quick(url), mode: 'auto', start: 2, max: 2 }, { log: () => {} })
  await closeAll(server)
  assert.equal(stages.length, 1)
  assert.ok(stages[0].rtt.count > 0)
})

test('#6201 探測：協定層 ping 模式由 ws 函式庫自動回 pong，量得到往返', async () => {
  const { server, url } = await listen(() => {})
  const stages = await runProbe({ ...quick(url), mode: 'proto', start: 2, max: 2 }, { log: () => {} })
  await closeAll(server)
  assert.ok(stages[0].rtt.count > 0)
})

test('#6201 探測：連不上時記下失敗原因並在該階段後停下，不繼續爬坡', async () => {
  const { server, url } = await listen(() => {})
  await closeAll(server)
  const lines = []
  const stages = await runProbe({ ...quick(url), start: 20, max: 80 }, { log: line => lines.push(line) })
  assert.equal(stages.length, 1)
  assert.ok(stages[0].failed >= 20)
  assert.equal(stages[0].alive, 0)
  assert.ok(Object.keys(stages[0].failures).length > 0)
  assert.ok(lines.some(line => typeof line.stopped === 'string'))
})

test('#6201 探測：連上後立刻被對方關閉也有嘗試上限，不會無限開新連線', async () => {
  let accepted = 0
  const { server, url } = await listen(ws => {
    accepted += 1
    ws.close()
  })
  const lines = []
  const stages = await runProbe({ ...quick(url), start: 5, max: 20, 'hold-ms': 100 }, { log: line => lines.push(line) })
  await closeAll(server)
  assert.equal(stages.length, 1)
  assert.equal(stages[0].capped, true)
  assert.ok(accepted <= attemptCap(5) + 200)
  assert.ok(lines.some(line => /嘗試次數/.test(line.stopped ?? '')))
})
