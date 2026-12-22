import WebSocket from '../../app/node_modules/ws/wrapper.mjs'
import { isMainScript } from '../../build/lib/root.mjs'
import { attemptCap, parseArgs, stageTargets, stopReason, summarize } from './plan.mjs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

const openOne = (url, timeoutMs, Socket) => new Promise(resolve => {
  const started = performance.now()
  const ws = new Socket(url)
  const timer = setTimeout(() => {
    ws.terminate()
    resolve({ ok: false, reason: 'timeout' })
  }, timeoutMs)
  ws.once('open', () => {
    clearTimeout(timer)
    resolve({ ok: true, ws, connectMs: performance.now() - started })
  })
  ws.once('error', err => {
    clearTimeout(timer)
    resolve({ ok: false, reason: String(err?.code ?? err?.message ?? err) })
  })
})

const heartbeat = (conn, mode) => {
  if (mode === 'proto') {
    conn.sentAt = performance.now()
    conn.ws.ping()
    return
  }
  conn.sentAt = performance.now()
  conn.ws.send(mode === 'auto' ? 'ping' : JSON.stringify({ t: Date.now() }))
}

const wire = (conn, mode, onRtt, onClose) => {
  const answered = () => {
    if (conn.sample && conn.sentAt !== null) onRtt(performance.now() - conn.sentAt)
    conn.sentAt = null
  }
  conn.ws.on(mode === 'proto' ? 'pong' : 'message', answered)
  conn.ws.on('close', () => onClose(conn))
}

export async function runProbe(opts, { Socket = WebSocket, log = line => console.log(JSON.stringify(line)) } = {}) {
  const conns = []
  const failures = {}
  let closed = 0
  let rtts = []
  const results = []
  const onClose = conn => {
    conn.dead = true
    closed += 1
  }
  for (const target of stageTargets(opts.start, opts.max)) {
    let opened = 0
    let failed = 0
    const connectMs = []
    rtts = []
    closed = 0
    const batch = Math.max(1, Math.round(opts.rate / 10))
    let capped = false
    while (conns.filter(c => !c.dead).length < target) {
      if (opened + failed >= attemptCap(target)) {
        capped = true
        break
      }
      const need = Math.min(batch, target - conns.filter(c => !c.dead).length)
      const made = await Promise.all(Array.from({ length: need }, () => openOne(opts.url, opts['connect-timeout-ms'], Socket)))
      for (const r of made) {
        if (!r.ok) {
          failed += 1
          failures[r.reason] = (failures[r.reason] ?? 0) + 1
          continue
        }
        opened += 1
        connectMs.push(r.connectMs)
        const conn = { ws: r.ws, sample: conns.length < opts.sample, sentAt: null, dead: false }
        wire(conn, opts.mode, ms => rtts.push(ms), onClose)
        conns.push(conn)
      }
      if (failed / Math.max(1, opened + failed) > opts['stop-fail-rate'] && opened + failed >= 20) break
      await wait(100)
    }
    const heartbeatTimer = setInterval(() => {
      for (const conn of conns) if (!conn.dead) heartbeat(conn, opts.mode)
    }, opts['ping-ms'])
    await wait(opts['hold-ms'])
    clearInterval(heartbeatTimer)
    const stage = { target, alive: conns.filter(c => !c.dead).length, opened, failed, closedDuringStage: closed, capped, failures: { ...failures }, connectMs: summarize(connectMs), rtt: summarize(rtts), at: new Date().toISOString() }
    results.push(stage)
    log(stage)
    const reason = stopReason(stage, opts)
    if (reason) {
      log({ stopped: reason, target })
      break
    }
  }
  for (const conn of conns) if (!conn.dead) conn.ws.terminate()
  return results
}

if (isMainScript(import.meta.url)) {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error('參數錯誤：' + String(err?.message ?? err))
    process.exit(2)
  }
  runProbe(opts).catch(err => {
    console.error('探測失敗：' + String(err?.message ?? err))
    process.exit(1)
  })
}
