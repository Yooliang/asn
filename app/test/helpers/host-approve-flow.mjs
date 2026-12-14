import * as A from '../../ui/lib/account/host-approve.mjs'
import { cleanName } from '../../ui/lib/account/cloud-invite.mjs'

export const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
export const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

export const BIND = { kind: 'bind', name: '機房甲', age_s: 125, replaces_key: false }
export const HOST = { kind: 'host', name: null, age_s: 30 }
export const CLOUD = { kind: 'cloud', name: '小真', age_s: 200 }
export const CODE_A = 'ABCD-2345'
export const CODE_B = 'WXYZ-6789'

export function make({ peek = () => BIND, approve = null } = {}) {
  const s = { busy: false, msg: '', ...A.approveFields() }
  const calls = []
  const api = {
    peek: async code => { calls.push(['peek', code]); return peek(code) },
    approve: async (...args) => { calls.push(['approve', ...args]); return approve ? approve(...args) : { id: 't9-box', name: '機房甲' } },
  }
  const flow = A.createHostApprove({ s, api, errText: e => String(e?.message ?? e), cleanName })
  return { s, calls, flow, sent: () => calls.filter(c => c[0] === 'approve') }
}

export const preview = async (m, code = CODE_A) => { m.s.code = code; await m.flow.look() }
