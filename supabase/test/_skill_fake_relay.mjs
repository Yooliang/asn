// 官網雲端代理技能守門（skill_doc.test.mjs）用的本機假 relay（只在記憶體，只聽 127.0.0.1；行為照 supabase/functions/irori-relay/index.ts）。
// 比 app/test/fake-relay.mjs 多了 register、節點信箱（不帶 agent 的 inbox／ack）、roster（可設成 403）、夥伴編號登記（partner_claim／partner_sync，可設成被拒）。
import http from 'node:http'

export const U = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
export const FAKE_KEY = 'fake-grok-node-key'
export const INVITE = 'good-invite-code'
export const ISSUED_KEY = 'issued-secret-key-for-test'
export const JOIN_CODE = 'join-code-secret-4567890'

const withTips = u => ({ tips, ...m }) => (tips && u.searchParams.get('tips') === '1' ? { ...m, tips } : m)

export async function startFakeRelay({ node = 'grok', rosterStatus = 200, onAck = null, inboxFailRemaining = 0, members = null, roomListStatus = 200 } = {}) {
  const defaultMembers = [
    { id: node, name: node, online: true, presence: 'live', agents: [] },
    { id: 'W', name: '工作', online: false, presence: 'idle', agents: [] },
  ]
  const st = { claimStarts: [], claimPolls: [], approveAfter: 2, claimTaken: false, claimAccount: null, joinTaken: false, channelReports: [], mails: [], reqs: [], sent: [], rosters: [], acks: [], rosterStatus, roomListStatus, inboxFailRemaining, roomReadStatus: 200, roomPostStatus: 200, partnerClaimStatus: 200, partnerSyncStatus: 200, partnerSyncOut: null, posts: [], rooms: [], roomMsgs: {}, members: members ?? defaultMembers, presences: [], presenceStatus: 200, latestVersion: null, linkToken: null, inboxGate: null, tipTexts: [], server: null, url: '', port: 0 }
  const readBody = req => new Promise(r => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => r(b ? JSON.parse(b) : null)) })
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), action = u.searchParams.get('action')
    const body = await readBody(req)
    st.reqs.push({ action, method: req.method, key: req.headers['x-relay-key'], ua: req.headers['user-agent'], body, query: Object.fromEntries(u.searchParams) })
    const out = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json', connection: 'close' })
      res.end(JSON.stringify(obj))
    }
    if (action === 'register') {
      st.registerBody = body
      if (body?.invite !== INVITE) return out(403, { error: 'invalid_invite' })
      if (body.id === 'taken') return out(409, { error: 'id_taken' })
      return out(200, { id: body.id, key: ISSUED_KEY, bell_topic: 'bell-x' })
    }
    if (action === 'device_code_start') {
      st.claimStarts.push(body)
      if (body?.kind !== 'cloud') return out(400, { error: 'bad_request' })
      return out(200, { user_code: 'ABCD-2345', device_code: 'device-code-secret-123', expires_in: 600, interval: 1, verify_url: 'https://myasn.app/link/?code=ABCD-2345' })
    }
    if (action === 'device_code_poll') {
      st.claimPolls.push(body)
      if (body?.device_code === JOIN_CODE) {
        if (st.joinTaken) return out(410, { error: 'expired' })
        st.joinTaken = true
        return out(200, { status: 'approved', id: node + '-ch', key: ISSUED_KEY, bell_topic: 'bell-ch', owner_name: '良糕' })
      }
      if (body?.device_code !== 'device-code-secret-123') return out(400, { error: 'bad_request' })
      if (st.claimPolls.length < st.approveAfter) return out(200, { status: 'pending', interval: 1 })
      if (st.claimTaken) return out(410, { error: 'expired' })
      st.claimTaken = true
      return out(200, { status: 'approved', id: node, key: ISSUED_KEY, bell_topic: 'bell-x', owner_name: '良糕', ...(st.claimAccount ? { account: st.claimAccount } : {}) })
    }
    const k = req.headers['x-relay-key']
    if (k !== FAKE_KEY && k !== ISSUED_KEY) return out(401, { error: 'unauthorized' })
    const own = st.extra?.(action, { ...Object.fromEntries(u.searchParams), ...body })
    if (own) return out(own[0], own[1])
    if (action === 'whoami') return out(200, { node, bell_topic: 'bell-test', ...(st.latestVersion ? { latest_version: st.latestVersion } : {}) })
    if (action === 'asn_presence') { st.presences.push(body); return out(st.presenceStatus, st.presenceStatus === 200 ? { ok: true } : { error: 'not_found' }) }
    if (action === 'link_token' && st.linkToken) { const r = await st.linkToken(); return out(r.status, r.body) }
    if (action === 'cloud_channels_report') { st.channelReports.push(body); return out(200, { ok: true, count: Array.isArray(body?.channels) ? body.channels.length : 0 }) }
    if (action === 'acct_report') return out(200, { ok: true, count: Array.isArray(body?.accounts) ? body.accounts.length : 0 })
    if (action === 'list') return out(200, { members: st.members })
    if (action === 'inbox') {
      if (st.inboxFailRemaining > 0) { st.inboxFailRemaining--; return out(500, { error: 'server_error' }) }
      const messages = st.mails.filter(m => !m.acked).slice(0, 50).map(withTips(u))
      await st.inboxGate
      const texts = st.tipTexts.filter(t => (u.searchParams.get('tip_texts') ?? '').split(',').includes(String(t.v)))
      return out(200, { messages, ...(texts.length ? { tip_texts: texts } : {}) })
    }
    if (action === 'ack') {
      st.acks.push(body.ids)
      onAck?.(body.ids)
      for (const m of st.mails) if (body.ids.includes(m.id)) m.acked = true
      return out(200, { acked: body.ids.length })
    }
    // 群組：st.rooms＝[{id,name,mine:[{member}]}]、st.roomMsgs[房號]＝訊息（seq 遞增）；room_read 一律帶 since（照後端：不帶會推進已讀）
    if (action === 'room_list') {
      if (st.roomListStatus !== 200) return out(st.roomListStatus, { error: 'forbidden' })
      return out(200, { rooms: st.rooms.map(r => ({ ...r, last_seq: (st.roomMsgs[r.id] ?? []).at(-1)?.seq ?? 0, last_body: (st.roomMsgs[r.id] ?? []).at(-1)?.body, last_from_name: (st.roomMsgs[r.id] ?? []).at(-1)?.from_name })) })
    }
    if (action === 'room_read') {
      if (st.roomReadStatus !== 200) return out(st.roomReadStatus, { error: 'server_error' })
      const room = u.searchParams.get('room'), since = Number(u.searchParams.get('since')), limit = Number(u.searchParams.get('limit') || 50)
      const asAgent = u.searchParams.get('as_agent')
      const isMine = m => { const [memberNode, ...rest] = m.member.split('~'); return memberNode === node && (asAgent ? rest.join('~') === asAgent : rest.length === 0) }
      if (!st.rooms.some(r => r.id === room && r.mine.some(isMine))) return out(403, { error: 'not_member' })
      const all = st.roomMsgs[room] ?? []
      return out(200, { messages: all.filter(m => m.seq > since).slice(0, limit).map(withTips(u)), last_seq: all.at(-1)?.seq ?? 0 })
    }
    if (action === 'room_post') {
      if (st.roomPostStatus !== 200) return out(st.roomPostStatus, { error: 'rate_limited' })
      if (!st.rooms.some(r => r.id === body?.room)) return out(403, { error: 'not_member' })
      if (typeof body?.body !== 'string' || !body.body) return out(400, { error: 'bad_body' })
      const seq = (st.roomMsgs[body.room].at(-1)?.seq ?? 0) + 1
      st.posts.push(body)
      st.roomMsgs[body.room].push({ seq, from: body.from_agent ? [node, body.from_agent].join('~') : node, from_name: body.from_agent ?? node, trust: 'member', at: '2026-10-25T09:00:00Z', body: body.body, for_me: false })
      return out(200, { seq, mentions: [] })
    }
    if (action === 'partner_claim') {
      if (st.partnerClaimStatus !== 200) return out(st.partnerClaimStatus, { error: 'claim_failed' })
      return out(200, { partner_id: st.partnerIdOf?.(body.claim_key) ?? 'p_fake_partner' })
    }
    if (action === 'partner_sync') {
      if (st.partnerSyncStatus !== 200) return out(st.partnerSyncStatus, { error: 'sync_failed' })
      return out(200, st.partnerSyncOut ?? { ok: true })
    }
    if (action === 'roster') {
      st.rosters.push(body)
      if (st.rosterStatus !== 200) return out(st.rosterStatus, { error: 'forbidden' })
      return out(200, { ok: true, count: body.agents.length })
    }
    if (action === 'send') {
      if (typeof body?.to_node !== 'string' || typeof body?.body !== 'string') return out(400, { error: 'bad_request' })
      st.sent.push(body)
      return out(200, { id: U(900 + st.sent.length) })
    }
    out(404, { error: 'not_found' })
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  st.server = srv
  st.port = srv.address().port
  st.url = `http://127.0.0.1:${st.port}/relay`
  st.close = () => new Promise(r => { srv.closeAllConnections?.(); srv.close(r) })
  st.mail = (n, extra = {}) => {
    const m = { id: U(n), from_node: 'W', from_agent: 'W-政策', to_node: node, to_agent: 'Grok', body: `信${n}`, reply_to: null, created_at: '2026-10-20T08:00:00Z', trust: 'member', expects_reply: true, acked: false, ...extra }
    st.mails.push(m)
    return m
  }
  st.room = (id, members = [node], name = `群組${id}`) => { st.rooms.push({ id, name, mine: members.map(member => ({ member })) }); st.roomMsgs[id] ??= []; return id }
  st.roomMsg = (id, extra = {}) => {
    const list = st.roomMsgs[id], seq = (list.at(-1)?.seq ?? 0) + 1
    const m = { seq, from: 'W~W-政策', from_name: 'W-政策', trust: 'member', at: '2026-10-25T08:00:00Z', body: `群組訊息${seq}`, for_me: false, ...extra }
    list.push(m)
    return m
  }
  return st
}
