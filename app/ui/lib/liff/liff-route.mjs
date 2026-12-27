import { INVITE_CODE_RE, LIFF_INVITE_PATH, LIFF_ROOM_PATH } from '../rooms/groups.mjs'

export const LIFF_ROOM_RE = /^[A-Za-z0-9_-]{1,32}$/
export const LIFF_ROUTE_KINDS = Object.freeze(['list', 'invite', 'room', 'unknown'])

const ROUTES = [
  { kind: 'invite', prefix: LIFF_INVITE_PATH, re: INVITE_CODE_RE },
  { kind: 'room', prefix: LIFF_ROOM_PATH, re: LIFF_ROOM_RE },
]

export function liffRoute(pathname) {
  const p = String(pathname ?? '').replace(/\/+$/, '')
  if (p === '') return { kind: 'list' }
  for (const r of ROUTES) {
    if (!p.startsWith(r.prefix)) continue
    const id = p.slice(r.prefix.length)
    return r.re.test(id) ? { kind: r.kind, id } : { kind: 'unknown' }
  }
  return { kind: 'unknown' }
}

export function liffStatePath(search) {
  const state = new URLSearchParams(search ?? '').get('liff.state')
  if (!state) return null
  const url = new URL(`https://liff.invalid${/^[/?#]/.test(state) ? '' : '/'}${state}`)
  return url.pathname.replace(/^\/{2,}/, '/')
}

export const liffPath = route => {
  const r = ROUTES.find(x => x.kind === route?.kind)
  return r && r.re.test(route.id ?? '') ? r.prefix + route.id : '/'
}
