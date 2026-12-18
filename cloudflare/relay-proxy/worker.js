export default {
  async fetch(req) {
    const u = new URL(req.url)
    const path = u.pathname.startsWith('/v1/') ? u.pathname : '/v1/relay' + (u.pathname === '/' ? '' : u.pathname)
    const sb = 'https://etccgmkrosbzpltudlgt.supabase.co'
    const target = /^\/(auth|realtime|storage|rest|graphql)\/v1(\/|$)/.test(u.pathname) ? sb + u.pathname + u.search : sb + '/functions' + path + u.search
    const headers = new Headers(req.headers)
    headers.delete('host')
    const cip = req.headers.get('cf-connecting-ip')
    if (cip) headers.set('x-forwarded-for', cip)
    else headers.delete('x-forwarded-for')
    headers.set('x-asn-entry-host', 'relay.myasn.app')
    const init = { method: req.method, headers, redirect: 'manual' }
    if (req.method !== 'GET' && req.method !== 'HEAD') init.body = req.body
    return fetch(target, init)
  }
}
