// 本機假 relay（測試與 --shot 驅動用）：只在記憶體裡，不碰真實後端。
// 行為照 supabase/functions/relay/index.ts：x-relay-key 標頭、list／inbox&agent／ack&agent／send／whoami。
import http from 'node:http'
import { createHash } from 'node:crypto'

export const U = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
// 夥伴代號（#2479 名字根治）：測試用的名字（節點＋視窗名）換成固定的假代號 p_ 加 20 個十六進位字元，同一個名字永遠同一個代號。
// 名單的視窗列與來信預設自動帶上（要沒有代號就明給 partner_id: null／from_partner_id: null），測試比對對話鍵用 fid(節點, 名字)＝「節點/代號」
export const PID = (node, name) => `p_${createHash('sha1').update(`${node}\n${name}`).digest('hex').slice(0, 20)}`
export const fid = (node, name) => [node, PID(node, name)].join('/')
// 名單成員補代號：視窗列沒寫 partner_id 就算一個；程式掃描出來的（kind: process）本來就沒有；寫了 null 就是沒有
export const withCodes = m => ({ ...m, agents: (m.agents ?? []).map(a => {
  if ('partner_id' in a || a.kind === 'process') return a   // 明給 partner_id（含 null＝後台沒有這位的代號）就照給的
  return { ...a, partner_id: PID(m.id, a.name) }
}) })
export const FAKE_KEY = 'fake-machine-key'

// avatars：節點 → data URL（設備上傳的大頭貼）。名單每個節點帶 avatar_updated_at（沒上傳＝沒有這個欄位）；圖用 GET avatar&node=<節點> 取。
// set_avatar（POST，只能改金鑰所屬的自己節點）：前綴須是 data:image/png|webp;base64,、全長 ≤ 48000，否則回白話代碼（同後端）。
// claim：node_claim 的結果（'ok'＝成功、'tenant_not_yours'＝舊租戶還沒被認領、'already'＝本來就在名下）
export async function startFakeRelay({ node = 'T', members = [], mails = [], rooms = [], avatars = {}, acctRemote = {}, claim = 'ok', port = 0 } = {}) {
  const st = {
    node, members, mails: [...mails], outbox: [], rooms,
    avatars: Object.fromEntries(Object.entries(avatars).map(([n, d]) => [n, { data: d, at: '2026-10-20T08:00:00Z' }])),
    reqs: [], sent: [], clientIds: [], historyRows: [], historyStatus: 0, launches: [], presence: [], asnPresenceStatus: 0,
    launchers: { profiles: [{ id: 'claude', label: 'Claude' }], cwd_allow: ['D:/work'], max_per_hour: 6 },
    acctRemote: { ...acctRemote }, acctReports: [], acctSwitches: [], acctIncoming: [], acctResults: [],
    setCount: 1, port: 0, url: '',
  }
  const readBody = req => new Promise(r => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => r(b ? JSON.parse(b) : null)) })
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), action = u.searchParams.get('action'), agent = u.searchParams.get('agent'), exclude = u.searchParams.get('exclude')
    const body = await readBody(req)
    st.reqs.push({ action, agent, exclude, method: req.method, key: req.headers['x-relay-key'], auth: req.headers.authorization, body })
    const out = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
    // 帳號動作（登入憑證，不是節點金鑰）：照 supabase/functions/_shared/account.ts 的形狀；憑證真偽在真後端驗，這裡只認 Bearer 標頭有帶
    if (['account_bootstrap', 'node_create', 'node_claim'].includes(action) && req.method === 'POST') {
      if (!/^Bearer \S+/.test(req.headers.authorization ?? '')) return out(401, { error: 'unauthorized' })
      if (action === 'account_bootstrap') return out(200, { created: false, user: 'u1', tenant: 't1', nodes: st.claimed ? [{ id: node }] : [] })
      if (action === 'node_create') return out(200, { id: 't1-newnode01', key: 'fake-new-node-key', bell_topic: 'bell-new', rotated: false })
      if (req.headers['x-relay-key'] !== FAKE_KEY) return out(403, { error: 'invalid_key' })
      if (claim === 'tenant_not_yours') return out(409, { error: 'tenant_not_yours' })
      st.claimed = true
      return out(200, { ok: true, already: claim === 'already', node: { id: node } })
    }
    if (req.headers['x-relay-key'] !== FAKE_KEY) return out(401, { error: 'unauthorized' })
    if (action === 'whoami') return out(200, { node, bell_topic: 'bell-test' })
    if (action === 'list') return out(200, { members: st.members.map(m => { const c = withCodes(m); return st.avatars[m.id] ? { ...c, avatar_updated_at: st.avatars[m.id].at } : c }) })
    if (action === 'avatar' && req.method === 'GET') {
      const a = st.avatars[u.searchParams.get('node')]
      return a ? out(200, { node: u.searchParams.get('node'), avatar: a.data, avatar_updated_at: a.at }) : out(404, { error: 'not_found' })
    }
    if (action === 'set_avatar' && req.method === 'POST') {
      const v = body?.avatar
      if (v === null) { delete st.avatars[node]; return out(200, { ok: true, avatar_updated_at: null }) }
      if (typeof v !== 'string' || !/^data:image\/(png|webp);base64,[A-Za-z0-9+/]+=*$/.test(v)) return out(400, { error: 'bad_avatar_format' })
      if (v.length > 48000) return out(400, { error: 'avatar_too_large' })
      const at = new Date(Date.now() + st.setCount++ * 1000).toISOString()
      st.avatars[node] = { data: v, at }
      return out(200, { ok: true, avatar_updated_at: at })
    }
    // ASN 回報在線（POST，節點取自金鑰）：照後端 asn_presence 的規則驗證後記下來；st.asnPresenceStatus 可設成 404 模擬後台還沒部署
    if (action === 'asn_presence' && req.method === 'POST') {
      if (st.asnPresenceStatus) return out(st.asnPresenceStatus, { error: 'not_found' })
      const b = body ?? {}
      if (typeof b.window_name !== 'string' || !/^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$/.test(b.version ?? '') || !['online', 'away', 'busy', 'offline'].includes(b.status) || (b.psm != null && (typeof b.psm !== 'string' || [...b.psm].length > 80))) return out(400, { error: 'bad_request' })
      st.presence.push(b)
      return out(200, { ok: true })
    }
    // 往來記錄（#108）：回 st.historyRows（測試放進去的）；st.historyStatus 可設成 404／401 模擬後台還沒部署／沒登入
    if (action === 'chat_history' && req.method === 'POST') {
      if (st.historyStatus) return out(st.historyStatus, { error: 'not_found' })
      if (typeof body?.node !== 'string') return out(400, { error: 'bad_request' })
      return out(200, { messages: st.historyRows })
    }
    if (action === 'room_list' && req.method === 'GET') return out(200, { rooms: st.rooms })
    if (action === 'inbox' && agent) return out(200, { messages: st.mails.filter(m => !m.acked && m.to_agent === agent) })
    if (action === 'ack' && agent) {
      let n = 0
      for (const m of st.mails) if (!m.acked && body.ids.includes(m.id) && m.to_agent === agent) { m.acked = true; n++ }
      return out(200, { acked: n })
    }
    if (action === 'send') {
      if (typeof body?.to_node !== 'string' || typeof body?.body !== 'string') return out(400, { error: 'bad_request' })
      // 寄信帶的 client_id（#1135）：跟後台一樣驗 UUID 格式，另外記在 clientIds；sent 只留其他欄位，既有的整筆比對照舊
      const { client_id: cid, ...rest } = body
      if (cid !== undefined && !(typeof cid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cid))) return out(400, { error: 'bad_client_id' })
      st.clientIds.push(cid)
      st.sent.push(rest)
      const id = U(900 + st.sent.length)
      st.outbox.push({
        id,
        from_node: node,
        to_node: body.to_node,
        to_agent: body.to_agent ?? null,
        body: body.body,
        reply_to: body.reply_to ?? null,
        created_at: new Date().toISOString(),
        delivered_at: null,
        acked_at: null,
      })
      // st.sendExtra（選填，函式 body → 物件）：模擬後台在回應多帶欄位，例如 attachments_missing（#1205：信已寄出但這幾個附件沒附上）
      return out(200, { id, ...(typeof st.sendExtra === 'function' ? st.sendExtra(body) : {}) })
    }
    if (action === 'sent_status' && req.method === 'POST') {
      const ids = body?.ids
      if (!Array.isArray(ids) || ids.length > 50) return out(400, { error: 'bad_ids' })
      const rows = st.outbox.filter(m => m.from_node === node && ids.includes(m.id)).map(m => ({
        id: m.id,
        delivered_at: m.delivered_at,
        acked_at: m.acked_at,
        replied_at: st.mails.concat(st.outbox).reduce((t, r) => {
          if (r.reply_to !== m.id) return t
          const c = r.created_at
          return !t || (c && c < t) ? c : t
        }, null),
      }))
      return out(200, { status: rows })
    }
    if (action === 'launch' && req.method === 'POST') {
      const id = U(800 + st.launches.length + 1)
      st.launches.push({ id, status: 'pending', ...body })
      return out(200, { id })
    }
    if (action === 'launchers') {
      const ids = body?.ids
      if (Array.isArray(ids) && ids.length) {
        return out(200, { launches: st.launches.filter(l => ids.includes(l.id)).map(l => ({ id: l.id, status: l.status ?? 'ok', detail: l.detail ?? '' })) })
      }
      return out(200, { machines: [{ node, launcher: st.launchers }], launches: st.launches })
    }
    // 遠端切換 Claude 帳號（照 supabase/functions/_shared/account_switch.ts 的形狀；擁有者判斷、頻率等在真後端，這裡只管流程）
    // st.acctRemote：節點 → 那台回報的帳號清單；st.acctIncoming：等這台取走的指令；st.acctResults：這台回報過的結果
    if (action === 'acct_report' && req.method === 'POST') { st.acctReports.push(body); return out(200, { ok: true, count: body?.accounts?.length ?? 0 }) }
    if (action === 'acct_list' && req.method === 'POST') {
      const accounts = st.acctRemote[body?.node]
      return accounts ? out(200, { node: body.node, accounts, reported_at: '2026-10-21T08:00:00Z', asn_online: true }) : out(404, { error: 'not_found' })
    }
    if (action === 'acct_switch' && req.method === 'POST') {
      if (!st.acctRemote[body?.node]?.some(a => a.email === body.email)) return out(409, { error: 'unknown_account' })
      const id = U(900 + st.acctSwitches.length + 1)
      st.acctSwitches.push({ id, node: body.node, email: body.email, status: 'pending', detail: null })
      return out(200, { id })
    }
    if (action === 'acct_switch_status' && req.method === 'POST') return out(200, { switches: st.acctSwitches.filter(s => (body?.ids ?? []).includes(s.id)) })
    if (action === 'acct_switch_pending' && req.method === 'POST') { const requests = st.acctIncoming.splice(0); return out(200, { requests }) }
    if (action === 'acct_switch_result' && req.method === 'POST') { st.acctResults.push(body); return out(200, { ok: true }) }
    out(404, { error: 'not_found' })
  })
  await new Promise(r => srv.listen(port, '127.0.0.1', r))
  st.port = srv.address().port
  st.url = `http://127.0.0.1:${st.port}/relay`
  st.close = () => new Promise(r => { srv.closeAllConnections?.(); srv.close(r) })
  st.mail = (n, extra = {}) => {
    const m = { id: U(n), from_node: 'W', from_agent: 'W-政策', to_node: node, to_agent: 'T-ASN', body: `信${n}`, reply_to: null, created_at: '2026-10-20T08:00:00Z', trust: 'member', expects_reply: true, acked: false, ...extra }
    if (!('from_partner_id' in m)) m.from_partner_id = PID(m.from_node, m.from_agent)   // 後台依寄件名換好的寄件夥伴代號（沒帶就照名字算；明給 null＝後台換不出代號）
    st.mails.push(m)
    return m
  }
  return st
}
