import test from 'node:test'
import assert from 'node:assert/strict'
import { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { accept, fakeState, inner, SECRET } from './_link_object.mjs'

const TENANT = '44444444-0000-4000-8000-444444444444'
const ENDS = { app1: ['app', 1], app2: ['app', 2], later: ['app', 99], web1: ['web', 1], web2: ['web', 2], headless: ['headless', 2], cloud: ['cloud-agent-node', 2] }
const LEVEL_1 = ['roster', 'launchers', 'device_prefs', 'chat_pins', 'room_seen']

async function heard(kind) {
  const link = new AccountLink(fakeState(), { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET })
  const sockets = {}
  for (const [node, [is, news]] of Object.entries(ENDS)) {
    sockets[node] = (await accept(link, inner({ 'x-asn-link-tenant': TENANT, 'x-asn-link-node': node }))).server
    await link.webSocketMessage(sockets[node], JSON.stringify({ v: 1, t: 'hello', ver: '0.4.40', kind: is, news }))
    sockets[node].sent.length = 0
  }
  link.news(Object.keys(ENDS), { v: 1, t: 'bell', kind })
  return Object.keys(ENDS).filter(n => sockets[n].sent.length)
}

test('#8901 真的 Worker：遠端更新只給報第 2 級的電腦和手機，第 1 級的舊端和網頁收不到', async () => {
  assert.deepEqual(await heard('remote_update'), ['app2', 'later'])
})

test('#8901 真的 Worker：原本五種，第 1 級和第 2 級都照收', async () => {
  for (const kind of LEVEL_1) assert.deepEqual(await heard(kind), ['app1', 'app2', 'later', 'web1', 'web2'], kind)
})
