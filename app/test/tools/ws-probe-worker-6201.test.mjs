import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../../../tools/ws-probe/cf/worker.mjs', import.meta.url), 'utf8')

async function loadRoom() {
  globalThis.WebSocketRequestResponsePair = class { constructor(request, response) { this.request = request; this.response = response } }
  const stub = "const DurableObject = class { constructor(ctx, env) { this.ctx = ctx; this.env = env } }\n"
  const code = stub + source.replace(/^import .*cloudflare:workers.*$/m, '')
  const mod = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  return new mod.ProbeRoom({ setWebSocketAutoResponse() {}, getWebSockets: () => [] }, {})
}

const fakeSocket = closeImpl => {
  const calls = []
  return { calls, close: (...args) => { calls.push(args); closeImpl?.(...args) } }
}

test('#6201 探測 Worker：連線被對方關掉時回關閉，代碼 1005 與 1006 轉成 1000', async () => {
  const room = await loadRoom()
  for (const [got, want] of [[1005, 1000], [1006, 1000], [1000, 1000], [4001, 4001]]) {
    const ws = fakeSocket()
    room.webSocketClose(ws, got)
    assert.deepEqual(ws.calls, [[want, 'closed']], '收到 ' + got)
  }
})

test('#6201 探測 Worker：關閉時對方已經關掉、close 丟例外也不往外丟（不然實測的錯誤數全被灌水）', async () => {
  const room = await loadRoom()
  const ws = fakeSocket(() => { throw new Error('WebSocket already closed') })
  assert.doesNotThrow(() => room.webSocketClose(ws, 1006))
  assert.equal(ws.calls.length, 1)
})
