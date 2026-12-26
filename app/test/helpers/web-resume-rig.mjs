import { handleResume } from '../../../supabase/functions/_shared/resume.ts'
import { readNodeInbox } from '../../../supabase/functions/_shared/inbox_exclude.ts'
import { handleNodeRoomAction } from '../../../supabase/functions/_shared/rooms.ts'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeRelayApi, makeRoomApi } from '../../ui/lib/core/tauri.mjs'
import { bellJobs, createRoomBellGate } from '../../ui/lib/rooms/bell-rooms.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { memStore } from '../helpers.mjs'
import { linkWorld, ME, settle, until } from './web-link-rig.mjs'

export const USER = '99999999-9999-4999-8999-999999999999'
export const MEMBER = `~u:${USER}`
const uuid = i => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const at = i => `2026-12-24T01:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.${String(100000 + i)}+00:00`

export function relayDb() {
  const mails = []
  const rooms = new Map()
  let clock = 0
  let seq = 1_766_542_268
  const lastOf = room => rooms.get(room).length
  const rpc = async (fn, args) => {
    const ok = data => ({ data, error: null })
    if (fn === 'asn_relay_inbox') {
      const after = args.p_after_at ? `${args.p_after_at}|${args.p_after_id}` : ''
      const rows = mails.filter(m => !m.acked && `${m.row.created_at}|${m.row.id}` > after).slice(0, args.p_limit ?? 50)
      for (const m of rows) m.delivered = true
      return ok(rows.map(m => m.row))
    }
    if (fn === 'asn_relay_room_list') return ok({ rooms: [...rooms].map(([id, list]) => ({ id, name: id, last_seq: list.length, last_at: list.at(-1)?.at, last_body: list.at(-1)?.body, mine: [{ member: MEMBER, unread: list.filter(m => m.seq > (db.read[id] ?? 0) && m.from !== MEMBER).length }], members: [{ key: MEMBER, label: '我', member_kind: 'human', mine: true }] })) })
    if (fn === 'asn_relay_room_read') {
      const messages = rooms.get(args.p_room).filter(m => m.seq > (args.p_since ?? 0)).slice(0, args.p_limit ?? 50)
      if (args.p_mark && messages.length) db.read[args.p_room] = messages.at(-1).seq
      return ok({ messages, last_seq: lastOf(args.p_room), key: MEMBER, reads: [], wakes: [] })
    }
    if (fn === 'asn_relay_room_members') return ok({ members: [] })
    if (fn === 'asn_relay_attach_for') return ok([])
    return { data: null, error: { message: `unexpected ${fn}` } }
  }
  const room = { rpc, ring: async () => {}, rosterHas: async () => true }
  const db = {
    read: {}, mails, rooms, hold: null, down: false, unpushed: false, resumes: [],
    mail(body, extra = {}) {
      clock += 1
      const row = { id: uuid(clock), from_node: 'wrk9b2', from_agent: '政策', to_node: ME.id, to_agent: '網頁', body, to_partner_id: null, from_partner_id: 'p_0123456789abcdef0123', about_partner_id: null, reply_to: null, created_at: at(clock), expects_reply: false, fanout_id: null, voice: false, kind: null, from_owner: true, sender_display: null, sender_device: '工作機', sender_engine: 'claude', trust: 'member', ...extra }
      mails.push({ row, acked: false, delivered: false })
      if (!db.unpushed) seq += 1
      return { v: 1, t: 'msg', seq, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [{ ...row, attachments: [] }] } }
    },
    async say(id, body, extra = {}) {
      clock += 1
      const list = rooms.get(id) ?? rooms.set(id, []).get(id)
      list.push({ seq: list.length + 1, from: 'x:amei', from_name: '小美', from_kind: 'human', relation: 'other', trust: 'member', body, mentions: [], at: at(clock), is_seed: false, wake_info: null, ...extra })
      if (!db.unpushed) seq += 1
      const r = await handleNodeRoomAction(room, { id: ME.id }, 'room_read', { room: id, since: list.length - 1, limit: 1 })
      return { v: 1, t: 'msg', seq, kind: 'room', fmt: 1, a: 'room_read', q: { room: id }, b: r.body }
    },
    async api(action, params) {
      if (action === 'resume') {
        db.resumes.push(params.cursor)
        if (db.down) return { status: 500, body: { error: 'internal' } }
        const got = await handleResume({ rpc, room, signed: USER }, { id: ME.id }, params)
        if (db.hold) await db.hold.wait
        return got
      }
      if (action === 'inbox') return { status: 200, body: { messages: (await readNodeInbox(rpc, ME.id, null)).data } }
      if (action === 'ack') { for (const m of mails) if (params.ids.includes(m.row.id)) m.acked = true; return { status: 200, body: { acked: params.ids.length } } }
      if (action === 'room_list' || action === 'room_read') return handleNodeRoomAction(room, { id: ME.id }, action, { ...params, since: Number(params.since ?? 0), limit: Number(params.limit ?? 50) })
      return null
    },
    pause() { let go; const wait = new Promise(res => { go = res }); db.hold = { wait }; return () => { db.hold = null; go() } },
  }
  return db
}

export function openPage(tab, { viewing = () => false, opened = ['g1'] } = {}) {
  const call = (cmd, args) => tab.host.invoke(cmd, args)
  const page = { seen: [], tab }
  page.core = new AsnCore({ transport: { ...makeRelayApi(call), sentStatus: async () => [], history: async () => ({ messages: [] }) }, store: memStore(), selfNode: ME.id, windowName: '網頁', log: () => {}, isChatVisible: async () => false })
  page.core.on('log', id => { const row = page.core.logs.get(id)?.at(-1); if (row) page.seen.push(row.text) })
  page.hub = createRoomHub({ invoke: call, groupApi: {}, selfNode: ME.id, windowName: '網頁', roomApi: makeRoomApi(call), visible: async id => viewing(id) })
  page.refresh = async () => { await page.hub.refresh(); for (const id of opened) if (page.hub.raw(id)) await page.hub.read(id) }
  const gate = createRoomBellGate({ refresh: () => void page.refresh(), take: list => { void page.hub.take(list, ids => { for (const id of ids) page.seen.push(...page.room(id).filter(t => !page.seen.includes(t))) }).then(whole => (whole ? undefined : page.refresh())) } })
  void tab.host.listen('relay-bell', p => { if (bellJobs(p).mail) void page.core.pull('bell', p?.mail ?? null); gate.ring(p) })
  page.texts = () => [...page.core.logs.values()].flat().map(r => r.text)
  page.room = id => (page.hub.st.logs[id] ?? []).map(r => r.text)
  return page
}

export async function resumeWorld(db, { tabs = 1, page = {}, beforeLink = async () => {} } = {}) {
  const world = linkWorld({ api: db.api })
  world.pages = []
  for (let i = 0; i < tabs; i += 1) { world.pages.push(openPage(world.tab(), page)); await settle() }
  for (const p of world.pages) await p.refresh()
  await beforeLink()
  await world.sockets[0].accept()
  await settle()
  world.reconnect = async () => {
    world.open()[0].drop(1006)
    const n = world.sockets.length
    await world.tabs[0].time.pass(1500)
    await until(() => world.sockets.length > n)
    await world.sockets.at(-1).accept()
  }
  world.since = () => { const from = world.calls.length; return () => world.calls.slice(from).filter(a => !['asn_presence', 'whoami', 'link_token'].includes(a)) }
  return world
}
