import crypto from 'node:crypto'
import fs from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const CLIENT = 'data:text/javascript,' + encodeURIComponent('export const createClient = () => globalThis.__relayEntryClient')
const BASE = 'http://relay.test'
const ENV = { SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: 'test-service-key' }

let current = null
const client = {
  rpc: async (fn, args) => {
    if (fn === 'asn_relay_auth') return { data: current.nodes.filter(n => hashOf(n.id) === args.p_key_hash), error: null }
    try { return { data: await current.rpc(fn, args), error: null } }
    catch (e) { return { data: null, error: { code: e.code, message: e.message } } }
  },
  auth: { getUser: async token => ({ data: { user: token.startsWith('signed-in-user-') ? { id: token.slice(15) } : null }, error: null }) },
}

async function loadEntry() {
  registerHooks({
    resolve: (name, ctx, next) => name.startsWith('jsr:@supabase/') ? { url: CLIENT, shortCircuit: true } : next(name, ctx),
    load: (url, ctx, next) => url.startsWith('file:') && url.endsWith('.ts')
      ? { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(fs.readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' }) } : next(url, ctx),
  })
  let handler = null
  globalThis.__relayEntryClient = client
  globalThis.Deno = { env: { get: k => ENV[k] }, serve: h => { handler = h } }
  await import(new URL('../functions/relay/index.ts', import.meta.url).href)
  return handler
}
const handle = await loadEntry()

const keyOf = node => `node-key-${node}`
const hashOf = node => crypto.createHash('sha256').update(keyOf(node)).digest('hex')

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input)
  if (!url.startsWith(BASE)) return realFetch(input, init)
  for (const m of JSON.parse(init.body).messages) current.bells.push([m.topic, m.payload?.kind ?? null])
  return new Response(null, { status: 202 })
}

export function relayEntry(db, rpc) {
  const bells = []
  const answer = async request => {
    const nodes = (await db.query(`select id, bell_topic, role, tenant_id from relay.nodes where status = 'active'`)).rows
    current = { rpc, bells, nodes }
    const res = await handle(request)
    await new Promise(r => setImmediate(r))
    return res
  }
  const call = async (node, user, query, body) => {
    const res = await answer(new Request(`${BASE}/relay?action=${query}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-relay-key': keyOf(node), 'content-type': 'application/json', ...(user ? { 'x-asn-user': `Bearer signed-in-user-${user}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
    return { status: res.status, body: await res.json() }
  }
  return { answer, call, takeBells: () => bells.splice(0).map(b => b.join(' ')).sort() }
}
