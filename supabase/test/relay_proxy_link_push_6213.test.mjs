import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'
import { LINK_FRAME_MAX, pushDownlink } from '../functions/_shared/link_push.ts'
import { accept, fakeState, inner, SECRET } from './_link_object.mjs'

const INTERNAL = 'link-push-test-'.padEnd(40, 'p')
const [MINE, THEIRS] = ['4', '5'].map(n => `${n.repeat(8)}-0000-4000-8000-${n.repeat(12)}`)
const NODES = { web1: MINE, pc1: MINE, web2: THEIRS }

async function world(items) {
  const states = { [MINE]: fakeState(), [THEIRS]: fakeState() }
  const env = {
    ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, [LINK_INTERNAL_SECRET_ENV]: INTERNAL,
    ASN_LINK: { idFromName: name => name, get: id => ({ fetch: req => new AccountLink(states[id], env).fetch(req) }) },
  }
  const sockets = {}
  for (const [node, tenant] of Object.entries(NODES)) {
    sockets[node] = (await accept(new AccountLink(states[tenant], env), inner({ 'x-asn-link-tenant': tenant, 'x-asn-link-node': node }))).server
  }
  const link = {
    env: k => ({ [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: 'https://relay.myasn.app/link/internal' })[k],
    now: Date.now,
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
  }
  const rpc = async fn => ({ data: fn === 'asn_relay_link_take' ? [{ node: 'web1', tenant: MINE, user: null, items }] : [], error: null })
  await pushDownlink({ room: { rpc }, link }, 'bell-web1', { mail: 'm' })
  return Object.fromEntries(Object.entries(sockets).map(([node, ws]) => [node, ws.sent.map(t => JSON.parse(t))]))
}

test('#6213 真的 Worker：依序送到收件節點那一條連線，同帳號的別台、別的帳號都收不到', async () => {
  const got = await world([{ seq: 5, mail: { id: 'a', body: '一' } }, { seq: 6, mail: { id: 'b', body: '二' } }])
  assert.deepEqual(got.web1.map(f => [f.t, f.seq, f.b.messages[0].body]), [['msg', 5, '一'], ['msg', 6, '二']])
  assert.deepEqual([got.pc1, got.web2], [[], []])
})

test('#6213 真的 Worker：剛好頂到我們自訂上限的框，過得了 Worker 的內文上限', async () => {
  const shell = JSON.stringify({ v: 1, t: 'msg', seq: 5, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [{ id: 'a', body: '' }] } }).length
  const body = 'x'.repeat(LINK_FRAME_MAX - shell)
  const { web1 } = await world([{ seq: 5, mail: { id: 'a', body } }])
  assert.equal(web1[0].b?.messages[0].body.length, body.length)
})
