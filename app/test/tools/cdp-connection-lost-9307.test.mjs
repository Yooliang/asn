import test from 'node:test'
import assert from 'node:assert/strict'
import { connect } from '../smoke/lib/cdp-lib.mjs'

const withFakeSocket = async run => {
  const real = globalThis.WebSocket
  let ws
  globalThis.WebSocket = class { constructor() { ws = this; this.sent = [] } send(text) { this.sent.push(JSON.parse(text)) } close() { this.onclose?.() } }
  try {
    const opening = connect('ws://127.0.0.1:1/x')
    ws.onopen()
    await run(await opening, ws)
  } finally { globalThis.WebSocket = real }
}

test('#9307 瀏覽器中途不見：等著的和之後送的指令都立刻回錯，不會一直等到檢查逾時', { timeout: 5000 }, () => withFakeSocket(async (cdp, ws) => {
  const answered = cdp.send('Page.enable')
  ws.onmessage({ data: JSON.stringify({ id: ws.sent[0].id, result: { ok: 1 } }) })
  assert.deepEqual(await answered, { ok: 1 })
  assert.equal(cdp.alive(), true)
  const waiting = cdp.send('Page.captureScreenshot')
  ws.onclose()
  await assert.rejects(waiting, /偵錯連線斷了/)
  assert.equal(cdp.alive(), false)
  await assert.rejects(cdp.send('Page.enable'), /偵錯連線斷了/)
}))
