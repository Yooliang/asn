import fs from 'node:fs'
import path from 'node:path'
import { startFakeRelay, FAKE_KEY, U } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, repoDir, sleep, tmp } from './_helpers.mjs'

export const NODE = 'cloudx'
export const ALONE = ['n:cloudx', '小真'].join('/')
export const SAMPLE = JSON.parse(fs.readFileSync(path.join(repoDir, 'shared/test-vectors/node-read.json'), 'utf8'))
const settled = (c, seq) => seq <= c.acked_seq || c.acked_ahead.some(([lo, hi]) => seq >= lo && seq <= hi)
const cursor = () => ({ delivered_seq: 0, acked_seq: 0, acked_ahead: [] })

function split(views) {
  const bySeq = new Map()
  for (const v of views) for (const m of v.messages) bySeq.set(m.seq, [...(bySeq.get(m.seq) ?? []), m])
  const shared = new Map([...bySeq].map(([seq, all]) => [seq, { ...Object.fromEntries(Object.entries(all[0]).filter(([k, x]) => all.every(m => k in m && JSON.stringify(m[k]) === JSON.stringify(x)))), seq }]))
  return {
    messages: [...shared.values()].sort((a, b) => a.seq - b.seq),
    views: views.map(v => ({ ...v, messages: v.messages.map(m => ({ seq: m.seq, ...Object.fromEntries(Object.entries(m).filter(([k]) => !(k in shared.get(m.seq)))) })) })),
  }
}

export async function world({ on = true } = {}) {
  const st = await startFakeRelay({ node: NODE })
  const w = { st, on, rooms: new Map(), calls: [], down: new Set(), clock: 0 }
  const at = () => new Date(Date.now() - 60_000 + ++w.clock * 10).toISOString()
  const last = r => r.messages.at(-1)?.seq ?? 0
  const seatOf = (r, asked) => r.seats.find(s => (s.win ?? '') === (asked ?? '')) ?? null

  w.pair = (id, agent = '小真', partner = 'p_1') => {
    w.rooms.set(id, { id, kind: 'pair', messages: [], seats: [{ id: `p:${partner}`, key: `p:${partner}`, win: agent, visible_from_seq: 0, read_seq: 0, cursor: cursor() }] })
    return id
  }
  w.group = (id, seats = [['小真', 'p_1']]) => {
    w.rooms.set(id, { id, kind: 'group', messages: [], seats: seats.map(([agent, partner]) => ({ id: partner ? `p:${partner}` : `n:${NODE}`, partner, win: agent, visible_from_seq: 0, read_seq: 0 })) })
    return id
  }
  w.join = (id, agent, partner, visible) => w.rooms.get(id).seats.push({ id: `p:${partner}`, partner, key: `p:${partner}`, win: agent, visible_from_seq: visible, read_seq: visible, ...(w.rooms.get(id).kind === 'pair' ? { cursor: cursor() } : {}) })
  w.say = (id, body, { to = '小真', from = 'W', reply = true, more = {} } = {}) => {
    const r = w.rooms.get(id), seq = last(r) + 1
    r.messages.push({ seq, at: at(), body, to: to === null ? [] : [to].flat(), from, reply, legacy: U(1000 + ++w.clock), more })
    return seq
  }
  const view = (r, s, m) => ({
    seq: m.seq, at: m.at, body: m.body, trust: 'member', ...(r.kind === 'pair' ? { from: [`n:${m.from}`, `${m.from}-主線`].join('/') } : { from: [m.from, `${m.from}-主線`].join('~') }),
    from_node: m.from, from_name: `${m.from}-主線`, from_kind: 'ai', for_me: m.to.includes(s.win ?? ''), ...m.more,
    ...(r.kind === 'pair' ? {
      legacy_id: m.legacy, expects_reply: m.reply, pending: !settled(s.cursor, m.seq),
      ...(m.to.includes(s.win) ? { letter: { kind: null, trust: 'member', reply_to: null, to_agent: s.win, from_node: m.from, from_agent: `${m.from}-主線`, from_owner: true, sender_device: null, sender_engine: null, ...m.more.letter } } : {}),
    } : { wake: { rank: 1, total: 1, before: [] } }),
  })
  const pairMails = () => [...w.rooms.values()].filter(r => r.kind === 'pair').flatMap(r => r.seats.flatMap(s => r.messages.filter(m => m.to.includes(s.win) && !settled(s.cursor, m.seq))
    .map(m => ({ id: m.legacy, room: r.id, seq: m.seq, from_node: m.from, from_agent: `${m.from}-主線`, to_node: NODE, to_agent: s.win, body: m.body, reply_to: null, created_at: m.at, trust: 'member', expects_reply: m.reply }))))
  const mark = (r, s, seqs) => {
    const done = new Set([...seqs, ...r.messages.filter(m => settled(s.cursor, m.seq)).map(m => m.seq)])
    let acked = s.cursor.acked_seq
    const ahead = []
    for (const m of r.messages.filter(m => m.seq > acked)) {
      if (m.seq === acked + 1 && (done.has(m.seq) || !m.to.includes(s.win))) acked = m.seq
      else if (done.has(m.seq)) ahead.push([m.seq, m.seq])
    }
    s.cursor = { delivered_seq: Math.max(s.cursor.delivered_seq, acked), acked_seq: acked, acked_ahead: ahead }
  }

  st.extra = (action, p) => {
    if (['room_read', 'room_ack', 'room_delivered', 'ack', 'inbox', 'room_list'].includes(action)) w.calls.push([action, p])
    if (w.down.has(action)) return [500, { error: 'internal' }]
    if (action === 'inbox') {
      const texts = st.tipTexts.filter(t => String(p.tip_texts ?? '').split(',').includes(String(t.v)))
      return [200, { messages: [...st.mails.filter(m => !m.acked), ...pairMails()], ...(texts.length ? { tip_texts: texts } : {}) }]
    }
    if (action === 'ack') {
      for (const r of w.rooms.values()) if (r.kind === 'pair') for (const s of r.seats) mark(r, s, r.messages.filter(m => p.ids.includes(m.legacy)).map(m => m.seq))
      return null
    }
    if (action === 'room_list') {
      const all = [...w.rooms.values()]
      return [200, {
        rooms: all.filter(r => r.kind === 'group').map(r => ({ id: r.id, name: r.id, last_seq: last(r), mine: r.seats.map(s => ({ member: [NODE, s.win].filter(Boolean).join('~'), read_seq: s.read_seq, ...(p.brief === '1' ? {} : { partner_id: s.partner ?? null }) })) })),
        ...(w.on ? { dm_rooms: true, pairs: all.filter(r => r.kind === 'pair').flatMap(r => r.seats.map(s => ({ room: r.id, key: s.key, last_seq: last(r), read_seq: s.read_seq, visible_from_seq: s.visible_from_seq, cursor: s.cursor }))) } : {}),
      }]
    }
    const r = w.rooms.get(p.room)
    if (!r || !action.startsWith('room_')) return null
    const since = Number(p.since ?? 0), limit = Math.min(Number(p.limit ?? 50), 200)
    if (action === 'room_read' && p.by_node && w.on) {
      const some = r.messages.filter(m => m.seq > since && r.seats.some(s => m.seq > s.visible_from_seq))
      const page = some.slice(0, limit)
      const views = r.seats.map(s => ({ id: s.id, key: s.key ?? s.id, agent: s.win ?? null, visible_from_seq: s.visible_from_seq, read_seq: s.read_seq, ...(s.cursor ? { cursor: s.cursor } : {}), messages: page.filter(m => m.seq > s.visible_from_seq).map(m => { const { tips, ...rest } = view(r, s, m); return p.tips === 1 && tips ? { ...rest, tips } : rest }) }))
      return [200, { kind: r.kind, room: r.id, last_seq: last(r), full: some.length > limit, ...split(views) }]
    }
    const seat = seatOf(r, p.as_agent)
    if (!seat) return [403, { error: 'not_member' }]
    if (action === 'room_read') {
      const messages = r.messages.filter(m => m.seq > since && m.seq > seat.visible_from_seq).slice(0, limit).map(m => view(r, seat, m))
      if (p.mark === true && messages.length) seat.read_seq = Math.max(seat.read_seq, messages.at(-1).seq)
      return [200, { messages, last_seq: last(r) }]
    }
    if (r.kind !== 'pair') return [400, { error: 'bad_request' }]
    if (action === 'room_delivered') { seat.cursor.delivered_seq = Math.max(seat.cursor.delivered_seq, Math.min(p.upto, last(r))); return [200, { ok: true }] }
    if (action === 'room_ack') { mark(r, seat, [...(p.seqs ?? []), ...r.messages.filter(m => m.seq <= (p.upto ?? 0)).map(m => m.seq)]); return [200, { ok: true }] }
    return null
  }
  w.home = () => { const d = tmp(); install(d); return d }
  w.env = (home, more = {}) => cleanEnv({ ASN_CLOUD_HOME: home, ASN_RELAY_URL: st.url, ASN_RELAY_ID: NODE, ASN_RELAY_KEY: FAKE_KEY, ASN_RELAY_ANON_KEY: 'fake-anon', ASN_CLOUD_NAMES: '小真', ASN_RECV_POLL_MS: '150', ...more })
  w.seat = (id, n = 0) => w.rooms.get(id).seats[n]
  return w
}

export const ago = hours => new Date(Date.now() - hours * 3_600_000).toISOString().replace('Z', '123+00:00')
export function longStanding(w) {
  w.group('g-old'); w.group('g-busy'); w.group('g-quiet')
  for (const [body, hours, to] of [['已讀過的', 50], ['兩天前點名', 48], ['兩天前閒聊', 47, null], ['剛剛點名', 1], ['剛剛閒聊', 1, null]]) w.say('g-old', body, { to, more: { at: ago(hours) } })
  w.seat('g-old').read_seq = 1
  for (let i = 1; i <= 230; i++) w.say('g-busy', `第 ${i} 則`, { more: { at: ago(1) } })
  w.say('g-quiet', '看過的', { more: { at: ago(1) } })
  w.seat('g-quiet').read_seq = 1
}
export const CAUGHT_UP = ['剛剛點名', ...Array.from({ length: 200 }, (_, i) => `第 ${i + 31} 則`)].sort()
export const cursorsOf = home => { try { return JSON.parse(fs.readFileSync(path.join(home, 'rooms.json'), 'utf8')) } catch { return {} } }

export async function until(check, what, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) { const got = await check(); if (got) return got }
  throw new Error(`等不到：${what}`)
}
export const stateOf = (home, room, root = 'ledger') => { try { return JSON.parse(fs.readFileSync(path.join(home, root, 'rooms', `${room}.state.json`), 'utf8')) } catch { return null } }
export const linesOf = file => { try { return fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).filter(Boolean).map(l => JSON.parse(l)) } catch (e) { if (e.code === 'ENOENT') return []; throw e } }
