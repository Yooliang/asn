import { createReloginDrawer } from '../../ui/lib/account/relogin-drawer.mjs'
import { AUTH_PROGRAM, shortIdMark } from '../../ui/lib/account/auth-words.mjs'

export const URL_OK = 'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=oAuthStateToken'
export const SID = '0123456789ab'
export const mark = id => shortIdMark(id)
export const row = (id, extra = {}) => ({ id, node_name: '工作機', program: AUTH_PROGRAM, purpose: `替那台授權 Claude Code：開啟授權頁，再貼上頁面顯示的授權碼${mark(SID)}`, fingerprint: 'c156-67ee', link: null, seconds_left: 500, ...extra })

export function rig({ state = { trusted: true, paired: true }, key = { state: 'candidate' }, request = { rid: 'R'.repeat(22), exp: 9 }, verify = {} } = {}) {
  const w = { calls: [], fetches: [], pending: [], replies: [], status: { nodes: [] }, authorized: [], closed: 0, notes: [], opened: [], now: 1_000_000, key, state, request, fetchQ: [], picks: [], cleared: [] }
  const api = {
    supported: () => true,
    nodeState: async n => { w.calls.push(['nodeState', n]); return w.state },
    nodeKey: async (n, label) => { w.calls.push(['nodeKey', n, label]); const k = w.key; if (k instanceof Error) throw k; return k },
    pairClear: async n => { w.cleared.push(n); w.calls.push(['pairClear', n]) },
    deviceRequest: async (n, code) => { w.calls.push(['deviceRequest', n, code]); const r = w.request; if (r instanceof Error) throw r; return r },
    deviceFetch: async rid => { w.calls.push(['deviceFetch', rid]); return w.fetchQ.length > 1 ? w.fetchQ.shift() : w.fetchQ[0] ?? { state: 'waiting', status: 'pending', detail: '' } },
    deviceCancel: async rid => { w.calls.push(['deviceCancel', rid]) },
    remoteStatus: async () => w.status,
    remoteRequest: async n => { w.calls.push(['remoteRequest', n]); return { already: false } },
    secretPending: async () => ({ requests: w.pending }),
    secretReply: async (id, secret) => { w.replies.push([id, secret]) },
  }
  const verifyApi = {
    challenge: async p => { w.calls.push(['challenge', p.node]); return verify.challenge ?? { state: 'ok', id: 'CH1', options: ['aaaa bbbb cccc dddd', '1111 2222 3333 4444', 'eeee ffff 0000 1111', '5555 6666 7777 8888'] } },
    pick: async (id, i, node) => { w.picks.push([id, i, node]); return verify.pick ?? 'done' },
  }
  const flow = createReloginDrawer({
    authApi: api, verifyApi, openPage: async url => { w.opened.push(url); return '' }, readClipboard: async () => '', notify: (t, k) => w.notes.push([k, t]),
    onAuthorized: p => w.authorized.push(p), onClose: () => { w.closed++ }, now: () => w.now, setIntervalFn: () => 1, clearIntervalFn: () => {},
  })
  return { w, api, flow, s: flow.state }
}
export const ready = { state: 'ready', url: URL_OK, code: SID, code_exp: 9999999999, name: '工作機' }

export async function toOpen(opts) {
  const r = rig(opts)
  await r.flow.open('H', '工作機', 'a@x.test', { route: 'device' })
  r.w.fetchQ = [ready]
  r.w.status = { nodes: [{ id: 'H', setup: { state: 'taken', detail: '' } }] }
  await r.flow.poll()
  r.w.pending = [row('other', { purpose: `替那台授權 Claude Code${mark('ffffffffffff')}` }), row('mine')]
  await r.flow.poll()
  return r
}
