import crypto from 'node:crypto'
import { NODE, SECRET, sign, TENANT } from './_link_object.mjs'
import { changedTables, sha, snapshot, tokenOf, WEB_ORIGIN, withEnv } from './_relay_entry.mjs'
import { phone, world } from './_retry_world.mjs'
import { linkKeyTag } from '../functions/_shared/link_token.ts'

export const UPLINK = 'link-uplink-test-'.padEnd(40, 'u')
export const uplinkEnv = { ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_UPLINK_SECRET: UPLINK }

export function uplinkRequest(conn, { a, q, b, s, d }) {
  const body = JSON.stringify({ v: 1, a, q, b, s, d, o: conn.origin, ua: conn.agent })
  const iat = Math.floor(Date.now() / 1000)
  const token = sign({ asn_scope: 'link-uplink', asn_tenant: conn.tenant ?? TENANT, asn_node: conn.node ?? NODE, ...(conn.key ? { asn_key: conn.key } : {}), iat, exp: iat + 30,
    bh: crypto.createHash('sha256').update(body).digest('base64url') }, { secret: UPLINK })
  return new Request(`https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay?action=${a}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-asn-link-uplink': token }, body })
}

export function linkedWorld(t, w) {
  withEnv(t, uplinkEnv)

  async function connect(who) {
    if (who.web) {
      await w.call('web_sessions_list', { user: who.user, web: who.web })
      const [n] = (await w.db.query('select n.id, n.tenant_id from relay.web_sessions s join relay.nodes n on n.id = s.node_id where s.session_id = $1', [who.web.session])).rows
      return { node: n.id, tenant: n.tenant_id, origin: WEB_ORIGIN }
    }
    const [n] = (await w.db.query('select id, tenant_id from relay.nodes where key_hash = $1', [sha(who.as)])).rows
    return { node: n.id, tenant: n.tenant_id, key: await linkKeyTag(sha(who.as)) }
  }

  const send = (conn, action, { user = null, method = 'POST', query = {}, body = {}, web = null } = {}) => w.watch(async () => {
    const res = await w.handle(uplinkRequest(conn, { a: action, q: query, b: method === 'POST' ? body : null, ...(user ? { s: tokenOf(user, web?.session) } : {}), ...(web ? { d: web.device } : {}) }))
    return { status: res.status, body: await res.json() }
  })

  return { connect, send }
}

const plain = (w, v) => JSON.parse(JSON.stringify(v ?? null).replaceAll(w.room, 'ROOM').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID')
  .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(\+00(:00)?|Z)?/g, 'TIME').replace(/p_[0-9a-f]{20}/g, 'PID').replace(/"(node|id)":"n[0-9a-f]{8}"/g, '"$1":"WEBNODE"').replace(/"short":"[0-9a-f]{8}"/g, '"short":"S"').replace(/"seconds_left":\d+/g, '"seconds_left":0'))
const seen = (w, r) => ({ status: r.status, body: plain(w, r.body), sent: r.sent.map(x => new URL(x.to).pathname) })

export async function both(t, action, reqOf, before, reuse = null) {
  const out = []
  for (const linked of [false, true]) {
    const w = reuse ?? await world()
    const link = linkedWorld(t, w)
    const req0 = reqOf(w)
    const conn = await link.connect(req0.web || req0.as ? req0 : phone)
    await before?.(w, conn)
    const req = reqOf(w)
    const start = await snapshot(w.db)
    const r = linked ? await link.send(conn, action, req) : await w.call(action, req)
    out.push({ ...seen(w, r), tables: changedTables(start, await snapshot(w.db)) })
  }
  return out
}
