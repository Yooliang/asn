import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { AccountLink } from '../../cloudflare/relay-proxy/worker.js'
import { createLinkCore } from '../../app/ui/lib/link/link-core.mjs'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'
import { LINK_COMMANDS, pushCommand } from '../functions/_shared/link_push.ts'
import { accept, fakeState, inner, SECRET } from './_link_object.mjs'

const INTERNAL = 'link-cmd-test-'.padEnd(40, 'c')
const [T1, T2] = [4, 5].map(n => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`)

test('#6222 #6223 #6224 真的 Worker：指令只送到那一台那一條連線，框裡只有種類；端收到不動序號、不觸發重拉，後面的信照號接上', async () => {
  const states = { [T1]: fakeState(), [T2]: fakeState() }
  const env = {
    ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, [LINK_INTERNAL_SECRET_ENV]: INTERNAL,
    ASN_LINK: { idFromName: name => name, get: id => ({ fetch: req => new AccountLink(states[id], env).fetch(req) }) },
  }
  const sockets = {}
  for (const [node, tenant] of [['pc', T1], ['phone', T1], ['web', T1], ['other', T2]]) {
    sockets[node] = (await accept(new AccountLink(states[tenant], env), inner({ 'x-asn-link-tenant': tenant, 'x-asn-link-node': node }))).server
  }
  const link = {
    env: k => ({ [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: 'https://relay.myasn.app/link/internal' })[k],
    now: Date.now, fetch: (url, init) => worker.fetch(new Request(url, init), env),
  }
  for (const kind of LINK_COMMANDS) await pushCommand({ rpc: async () => ({ data: { node: 'pc', tenant: T1 }, error: null }), link }, 'bell-pc', kind)
  assert.deepEqual(Object.fromEntries(Object.entries(sockets).map(([n, ws]) => [n, ws.sent.length])), { pc: LINK_COMMANDS.length, phone: 0, web: 0, other: 0 })
  const frames = sockets.pc.sent.map(t => JSON.parse(t))
  assert.deepEqual(frames, LINK_COMMANDS.map(kind => ({ v: 1, t: 'cmd', kind })))

  const core = createLinkCore({ cursor: 5 })
  core.handle({ t: 'start', now: 0 })
  core.handle({ t: 'opened', now: 1 })
  for (const frame of frames) assert.deepEqual(core.handle({ t: 'frame', now: 2, frame }), [{ t: 'bell' }])
  const mail = { v: 1, t: 'msg', seq: 6, kind: 'mail' }
  assert.deepEqual(core.handle({ t: 'frame', now: 3, frame: mail }), [{ t: 'deliver', seq: 6, frame: mail }])
})
