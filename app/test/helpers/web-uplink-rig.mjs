import { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { LINK_UPLINK_SECRET_ENV, serveRelay } from '../../../supabase/functions/_shared/link_uplink.ts'
import { LINK_SECRET_ENV, LINK_WEB_ENV, LINK_WEB_UPLINK_ENV } from '../../../supabase/functions/_shared/link_token.ts'
import { during, INTERNAL_ENV, linkWorld, ME, SECRET, settle } from './web-link-rig.mjs'

const UPLINK = 'uplink-test-secret-'.padEnd(40, 'u')
export const FLAGS = { ...INTERNAL_ENV, [LINK_SECRET_ENV]: SECRET, [LINK_WEB_ENV]: '1', [LINK_UPLINK_SECRET_ENV]: UPLINK, [LINK_WEB_UPLINK_ENV]: '1' }
export const OWN_TRAFFIC = ['whoami', 'link_token', 'asn_presence', 'room_list', 'resume']

function backendObject(world) {
  const nowSec = Math.floor(Date.now() / 1000)
  const ws = { att: { tenant: ME.tenant_id, node: ME.id, conn: 'c1', tokenExp: nowSec + 90, connExp: nowSec + 1800, origin: 'https://web.example.test', agent: 'test' }, deserializeAttachment() { return this.att }, serializeAttachment(v) { this.att = v }, close() {}, send(text) { this.to.push(JSON.parse(text)) } }
  const object = new AccountLink({ getWebSockets: () => [ws], storage: { setAlarm: async () => {} } }, { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_UPLINK_ENABLED: '1', [LINK_UPLINK_SECRET_ENV]: UPLINK })
  const inner = async (_url, init) => serveRelay({ env: k => world.env[k], now: Date.now, rpc: async fn => ({ data: fn === 'asn_relay_link_uplink_once' ? true : [], error: null }) }, new Request('https://backend.example.test/relay', init), async req => {
    world.reached.push(req)
    return world.answer(req.url, { method: req.method, headers: Object.fromEntries(req.headers), ...(req.method === 'POST' ? { body: await req.clone().text() } : {}) }, world.linked)
  })
  world.inner = inner
  return (text, socket) => during(async () => {
    ws.to = socket
    await object.webSocketMessage(ws, text)
  })
}

export async function uplinkWorld({ env = FLAGS, api = null, tabs = 1 } = {}) {
  const world = linkWorld({ env, api })
  Object.assign(world, { linked: [], reached: [] })
  world.serve = backendObject(world)
  world.uplink = world.serve
  const { end } = world
  const real = globalThis.fetch
  globalThis.fetch = world.inner
  world.end = () => { globalThis.fetch = real; end() }
  for (let i = 0; i < tabs; i += 1) { world.tab(); await settle() }
  if (world.sockets[0]) await world.sockets[0].accept()
  await settle()
  world.requests = (from = 0) => world.sockets.slice(from).flatMap(s => s.sent).filter(f => f.t === 'req' && !OWN_TRAFFIC.includes(f.a))
  world.ways = () => ({ https: world.calls.filter(a => !OWN_TRAFFIC.includes(a)), link: world.requests().map(f => f.a) })
  return world
}
