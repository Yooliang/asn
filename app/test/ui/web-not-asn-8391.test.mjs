import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MUST_HAVE } from '../../ui/lib/web/action-retry.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'

const session = () => ({ deviceId: () => 'D'.repeat(32), token: () => 'tok', signedIn: () => true, setToken() {}, clearToken() {} })

function backendSaying(text) {
  const logs = [], asked = []
  const fetchFn = async url => { asked.push(new URL(url).searchParams.get('action')); return new Response(text, { status: 200 }) }
  return { backend: createBackend({ base: 'https://relay.example.test', session: session(), fetchFn, log: (...a) => logs.push(a.join(' ')) }), logs, asked }
}

test('#8391 網頁版：後台被擋下回一小段 JSON 時，名單、群組、收信說沒有成功，不當成空的；記錄不寫內容', async () => {
  assert.deepEqual(Object.keys(MUST_HAVE).sort(), ['inbox', 'inbox_peek', 'list', 'room_list', 'room_post', 'send'])
  for (const action of Object.keys(MUST_HAVE)) {
    for (const text of ['{"blocked":true}', '{}', '', '{"members":"x","rooms":null,"messages":{},"id":5,"seq":-1}', '{"seq":"7","id":null}', '<html>blocked</html>']) {
      const { backend, logs } = backendSaying(text)
      await assert.rejects(backend.call(action), e => e.message === '連線失敗：收到的不是 ASN 的回應' && !e.lost, `${action} ${text}`)
      assert.ok(logs.some(l => l.includes(`${action} 的回應不是 ASN 的回應`)), logs.join('\n'))
      assert.ok(logs.every(l => !l.includes('blocked')), logs.join('\n'))
    }
  }
})

test('#8391 網頁版：後台照常回的空名單、空收件匣照收；表外的動作不受影響', async () => {
  for (const [action, reply] of Object.entries({ list: { members: [] }, room_list: { rooms: [] }, inbox: { messages: [] }, send: { id: 'm-1' }, room_post: { seq: 0 } })) {
    assert.deepEqual(await backendSaying(JSON.stringify(reply)).backend.call(action), reply, action)
  }
  assert.deepEqual(await backendSaying('{"blocked":true}').backend.call('whoami'), { blocked: true })
  assert.equal(await backendSaying('').backend.call('ack'), null)
  assert.equal(await backendSaying('').backend.call('toString'), null)
})
