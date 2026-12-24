import crypto from 'node:crypto'
import { NODE, SECRET, sign, TENANT } from './_link_object.mjs'

export const UPLINK = 'link-uplink-test-'.padEnd(40, 'u')
export const UPSTREAM = 'https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'
export const uplinkEnv = { ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_UPLINK_SECRET: UPLINK }

export function uplinkRequest(conn, { a, q, b, s, d }) {
  const body = JSON.stringify({ v: 1, a, q, b, s, d, o: conn.origin, ua: conn.agent })
  const iat = Math.floor(Date.now() / 1000)
  const token = sign({ asn_scope: 'link-uplink', asn_tenant: conn.tenant ?? TENANT, asn_node: conn.node ?? NODE, ...(conn.key ? { asn_key: conn.key } : {}), jti: crypto.randomUUID(), iat, exp: iat + 30,
    bh: crypto.createHash('sha256').update(body).digest('base64url') }, { secret: UPLINK })
  return new Request(`${UPSTREAM}?action=${a}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-asn-link-uplink': token }, body })
}
