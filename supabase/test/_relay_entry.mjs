import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { registerHooks, stripTypeScriptTypes } from 'node:module'

const BASE = 'http://relay.test'
export const WEB_ORIGIN = 'https://web.test'
const ENV = { SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: 'test-service-key', ASN_WEB_ORIGINS: WEB_ORIGIN,
  ASN_LINE_LOGIN_CHANNEL_ID: '1234567890', ASN_LIFF_ORIGINS: 'https://liff.test', ASN_LIFF_ID: '1234567890-abcdefgh', ASN_LINE_PUSH_TOKEN: 'test-line-token' }
const CLIENT = `export const createClient = () => ({
  rpc: (fn, args = {}) => globalThis.__relayWorld.rpc(fn, args),
  auth: { getUser: async token => globalThis.__relayWorld.user(token), admin: {} },
  storage: { from: () => globalThis.__relayWorld.storage },
})`

export const sha = s => createHash('sha256').update(s).digest('hex')
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url')
export const tokenOf = (user, session) => `${b64u({ alg: 'none' })}.${b64u({ sub: user, ...(session ? { session_id: session } : {}) })}.${'s'.repeat(43)}`
const userOf = token => { try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub ?? null } catch { return null } }

const LINE_WAIT = /(LINE_PUSH_READ_WAIT_MS = )[\d_]+/
const readEntryFile = url => {
  const source = fs.readFileSync(new URL(url), 'utf8')
  if (!url.endsWith('/_shared/line_push.ts')) return source
  if (!LINE_WAIT.test(source)) throw new Error('line_push.ts 找不到 LINE_PUSH_READ_WAIT_MS，測試會真的等')
  return source.replace(LINE_WAIT, (_, name) => name + '0')
}

async function loadEntry() {
  registerHooks({
    resolve: (spec, ctx, next) => spec === 'jsr:@supabase/supabase-js@2'
      ? { url: `data:text/javascript,${encodeURIComponent(CLIENT)}`, format: 'module', shortCircuit: true }
      : next(spec, ctx),
    load: (url, ctx, next) => url.startsWith('file:') && url.endsWith('.ts')
      ? { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(readEntryFile(url), { mode: 'transform' }) }
      : next(url, ctx),
  })
  let handler = null
  const had = globalThis.Deno
  globalThis.Deno = { env: { get: k => ENV[k] }, serve: h => { handler = h; return {} } }
  await import('../functions/relay/index.ts')
  if (had) globalThis.Deno = had
  if (!handler) throw new Error('進入點沒有註冊處理函式')
  return handler
}

let entry = null

export function withEnv(t, extra) {
  Object.assign(ENV, extra)
  t.after(() => { for (const k of Object.keys(extra)) delete ENV[k] })
}

export const SIGNATURES = `select p.proname, p.proargnames[1:p.pronargs] names, p.pronargdefaults defaults, p.proretset rows,
    array(select format_type(t, null) from unnest(p.proargtypes::oid[]) with ordinality u(t, i) order by i) types
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`

export async function relayWorld(db) {
  entry ??= await loadEntry()
  const fns = new Map()
  for (const f of (await db.query(SIGNATURES)).rows) fns.set(f.proname, [...(fns.get(f.proname) ?? []), { ...f, names: f.names ?? [] }])
  const outbound = [], rpcs = []
  const files = new Map()

  async function rpc(fn, args) {
    rpcs.push(fn)
    const given = Object.keys(args).filter(k => args[k] !== undefined)
    const f = (fns.get(fn) ?? []).find(x => given.every(k => x.names.includes(k)) && x.names.slice(0, x.names.length - x.defaults).every(k => given.includes(k)))
    if (!f) return { data: null, error: { code: 'PGRST202', message: `Could not find the function ${fn}(${given})` } }
    const cols = given.map(k => `${k} ${f.types[f.names.indexOf(k)]}`).join(', ')
    const call = `public.${fn}(${given.map(k => `${k} => a.${k}`).join(', ')})`
    const from = given.length ? `from json_to_record($1::json) as a(${cols})` : ''
    const params = given.length ? [JSON.stringify(args)] : []
    const sql = f.rows
      ? `select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) r ${from}${from ? ', lateral' : ' from'} ${call} r`
      : `select to_jsonb(${call}) r ${from}`
    try { return { data: (await db.query(sql, params)).rows[0].r, error: null } } catch (e) { return { data: null, error: { code: e.code, message: e.message } } }
  }

  const world = {
    rpc,
    user: token => ({ data: { user: userOf(token) ? { id: userOf(token), email: null, user_metadata: {} } : null }, error: null }),
    storage: {
      createSignedUploadUrl: async path => ({ data: { signedUrl: `${BASE}/up/${path}` }, error: null }),
      createSignedUrl: async path => ({ data: { signedUrl: `${BASE}/down/${path}` }, error: null }),
      info: async path => files.has(path) ? { data: { size: files.get(path).length, contentType: 'text/plain' }, error: null } : { data: null, error: 'missing' },
      download: async path => ({ data: new Blob([files.get(path)]), error: null }),
      remove: async paths => { outbound.push({ to: 'storage-remove', paths }); return { error: null } },
    },
  }

  async function handle(req) {
    const realFetch = globalThis.fetch
    const real = globalThis.EdgeRuntime
    const background = []
    globalThis.__relayWorld = world
    globalThis.EdgeRuntime = { waitUntil: p => { background.push(p) } }
    globalThis.fetch = async (url, init) => { outbound.push({ to: String(url), body: init?.body ?? null }); return (await world.outside?.(url, init)) ?? new Response('{}', { status: 200 }) }
    try {
      const res = await entry(req)
      const text = await res.text()
      for (let i = 0; i < background.length; i++) await background[i]
      return new Response(text, res)
    } finally {
      globalThis.fetch = realFetch
      if (real === undefined) delete globalThis.EdgeRuntime
      else globalThis.EdgeRuntime = real
    }
  }

  async function watch(run) {
    const from = outbound.length, rpcFrom = rpcs.length
    const { status, body } = await run()
    return { status, body, sent: outbound.slice(from), rpcs: rpcs.slice(rpcFrom) }
  }

  async function call(action, { as, user = null, method = 'POST', query = {}, body = {}, web = null } = {}) {
    const url = new URL(`${BASE}/relay`)
    for (const [k, v] of Object.entries({ action, ...query })) url.searchParams.set(k, v)
    const headers = { 'content-type': 'application/json' }
    if (as) headers['x-relay-key'] = as
    if (user) { headers['x-asn-user'] = `Bearer ${tokenOf(user, web?.session)}`; headers.authorization = headers['x-asn-user'] }
    if (web) { headers.origin = WEB_ORIGIN; headers['x-asn-web'] = web.device }
    return await watch(async () => {
      const res = await handle(new Request(url, { method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined }))
      return { status: res.status, body: await res.json() }
    })
  }

  return { db, call, handle, watch, rpc, files, backend: world }
}

const MOVES_ON_EVERY_CALL = { 'relay.nodes': ['last_seen_at'] }

export async function snapshot(db) {
  const tables = (await db.query(`select n.nspname || '.' || c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'r' and n.nspname in ('relay', 'public') order by 1`)).rows.map(r => r.t)
  const out = {}
  for (const t of tables) {
    const rows = (await db.query(`select to_jsonb(x) - $1::text[] r from ${t} x`, [MOVES_ON_EVERY_CALL[t] ?? []])).rows
    out[t] = rows.map(r => JSON.stringify(r.r)).sort()
  }
  return out
}

export const changedTables = (a, b) => Object.keys(b).filter(t => JSON.stringify(a[t]) !== JSON.stringify(b[t]))
