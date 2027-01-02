import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { migrationFiles, readMigration, runnable, SUPABASE_STUBS } from '../tools/schema-lib.mjs'
import { createLinkCore } from '../../app/ui/lib/link/link-core.mjs'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'
import { LINK_BODY_FORMAT, LINK_FRAME_MAX, linkPushWanted, pushDownlink } from '../functions/_shared/link_push.ts'
import { bellTopicsOf } from '../functions/_shared/account_me.ts'
import { sendWithClientId } from '../functions/_shared/send_client_id.ts'
import { readNodeInbox } from '../functions/_shared/inbox_exclude.ts'
import { withAttachments, withRoomAttachments } from '../functions/_shared/attachments.ts'
import { handleNodeRoomAction } from '../functions/_shared/rooms.ts'
import { signedRpc } from '../functions/_shared/groups.ts'

closeAtEnd()
const MIG = '20261224300000_link_push.sql'
const DOWN = `../rollback/${MIG.replace('.sql', '_down.sql')}`
const LATER_DOWN = '../rollback/20261227200000_link_take_pin_down.sql'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const [U1, U2, U3] = [1, 2, 3].map(uuid)
const [T1, T2, T3] = [4, 5, 6].map(uuid)
const ROOM = 'groom0000001'
const OTHER_ROOM = 'groom0000002'
const SECRET_LINE = '這句是內文-9f3a'

const freshDb = async () => track(await PGlite.after([SUPABASE_STUBS,
  ...migrationFiles().map(f => runnable(readMigration(f)))]))

const WORLD = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
  insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '甲方', '{"dm_rooms": false}'), ('${T2}', '${U2}', '乙方', '{"dm_rooms": false}'), ('${T3}', '${U3}', '丙方', '{"dm_rooms": false}');
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
    ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
    ('pc2', '乙的機', 'k2', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_via) values
    ('web1', 'Chrome', 'web:1', 'bell-web1', 'member', '${T1}', '${U1}', 'active', 'Chrome', 'web', 'web', 'web-login'),
    ('web2', 'Firefox', 'web:2', 'bell-web2', 'member', '${T2}', '${U2}', 'active', 'Firefox', 'web', 'web', 'web-login'),
    ('web3', 'Edge', 'web:3', 'bell-web3', 'member', '${T3}', '${U3}', 'active', 'Edge', 'web', 'web', 'web-login');
  insert into relay.web_sessions(user_id, session_id, device_hash, node_id, browser) values
    ('${U1}', '${uuid(7)}', '${'a'.repeat(64)}', 'web1', 'Chrome'), ('${U2}', '${uuid(8)}', '${'b'.repeat(64)}', 'web2', 'Firefox'), ('${U3}', '${uuid(9)}', '${'c'.repeat(64)}', 'web3', 'Edge');
  insert into relay.asn_presence(node, window_name, version, status) values ('web1', 'Chrome', '0.4.0', 'online'), ('web2', 'Firefox', '0.4.0', 'online');
  insert into relay.roster(node, name, status, engine) values ('pc1', '小甲', 'idle', 'claude'), ('pc2', '小乙', 'idle', 'codex');
  insert into relay.rooms(id, name, created_by, tenant_id) values ('${ROOM}', '群', 'pc1', '${T1}'), ('${OTHER_ROOM}', '別群', 'pc2', '${T2}');
  insert into relay.room_members(room_id, member) values
    ('${ROOM}', '~u:${U1}'), ('${ROOM}', '~u:${U2}'), ('${ROOM}', 'pc1~小甲'), ('${ROOM}', 'pc2~小乙'), ('${OTHER_ROOM}', '~u:${U2}');`

const FLAG = t => `update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"link_push": true}'::jsonb where id = '${t}'`

function rpcOf(db, calls = []) {
  return async (fn, args) => {
    calls.push(fn)
    const keys = Object.keys(args)
    try {
      const { rows } = await db.query(`select to_jsonb(public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) r`, keys.map(k => args[k]))
      return { data: rows[0].r, error: null }
    } catch (error) { return { data: null, error } }
  }
}

const INTERNAL = 'link-push-test-'.padEnd(40, 'p')
const linkEnv = k => ({ [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: 'https://relay.myasn.app/link/internal' })[k]

const linkTo = fetch => ({ env: linkEnv, now: Date.now, fetch })

async function world({ flags = [T1, T2, T3], reach } = {}) {
  const db = await freshDb()
  await db.exec(WORLD)
  for (const t of flags) await db.exec(FLAG(t))
  const calls = []
  const pushed = []
  const rung = []
  const rpc = rpcOf(db, calls)
  const deps = { room: { rpc, ring: async () => {}, rosterHas: async () => true } }
  const roomDeps = deps.room
  deps.link = linkTo(async (_url, init) => {
    if (reach && !reach()) return new Response(null, { status: 503 })
    const command = (await new Response(init.body).json())
    const { asn_tenant } = JSON.parse(Buffer.from(init.headers.authorization.split('.')[1], 'base64url').toString('utf8'))
    pushed.push({ tenant: asn_tenant, ...command })
    return Response.json({ ok: true, delivered: command.nodes.length })
  })
  const ring = async (topic, payload = {}, ref) => { rung.push(topic); if (linkPushWanted(payload, ref)) await pushDownlink(deps, topic, ref) }
  const mail = async (args, attach = []) => {
    const { data, error } = await sendWithClientId(rpc, null, { p_from_agent: null, p_to_agent: null, p_reply_to: null, ...args })
    assert.equal(error, null, String(error))
    assert.equal(data.error, undefined, JSON.stringify(data))
    for (const id of attach) await db.query(`update relay.attachments set message_id = $1 where id = $2`, [data.id, id])
    for (const t of bellTopicsOf(data)) await ring(t, { kind: 'mail' }, { mail: data.id })
    return data
  }
  const post_ = async (node, agent, body, extra = {}, room = ROOM) => {
    const r = await handleNodeRoomAction({ ...roomDeps, ring, ...extra }, { id: node }, 'room_post', { room, body, ...(agent ? { as_agent: agent } : {}) })
    assert.equal(r.status, 200, JSON.stringify(r))
    return r.body.seq
  }
  const inbox = async node => {
    const { data } = await readNodeInbox(rpc, node, null)
    return { messages: await withAttachments({ rpc }, data) }
  }
  const read = async (node, user, room, q) => {
    const r = await handleNodeRoomAction({ ...roomDeps, rpc: signedRpc(rpc, user) }, { id: node }, 'room_read', { room, ...q })
    if (r.status === 200) r.body.messages = await withRoomAttachments({ rpc }, room, r.body.messages)
    return r
  }
  const to = node => pushed.filter(p => p.nodes.includes(node)).map(p => p.frame)
  return { db, rpc, deps, ring, mail, post: post_, inbox, read, pushed, rung, calls, to }
}

const wire = v => JSON.parse(JSON.stringify(v))
const personAlias = async (w, u) => (await w.db.query('select public.asn_person_alias($1) a', [u])).rows[0].a
const attachment = async (w, node, tenant, name) => (await w.db.query(`insert into relay.attachments(tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, committed_at)
  values ($1, $2, 'file', 'text/plain', $3, 12, $4, 'ready', now()) returning id`, [tenant, node, name, `x/${crypto.randomUUID()}`])).rows[0].id

async function logsOf(fn) {
  const lines = []
  const saved = { ...console }
  for (const k of ['log', 'info', 'warn', 'error']) console[k] = (...a) => lines.push(a.map(String).join(' '))
  try { await fn() } finally { Object.assign(console, saved) }
  return lines
}

test('#6213 靜態：這支只新增、不改現有函式與資料表；兩張新表不給前端角色；回復檔把新增的全部拿掉', () => {
  const sql = readMigration(MIG)
  assert.deepEqual([...sql.matchAll(/create or replace function (\S+)\(/g)].map(m => m[1]), ['relay.link_mail_view', 'public.asn_relay_link_take'])
  assert.deepEqual([...sql.matchAll(/create table if not exists (\S+)/g)].map(m => m[1]), ['relay.link_seq', 'relay.link_log'])
  assert.doesNotMatch(sql, /alter table (?!relay\.link_)|drop |body text|grant [^;]*to (anon|authenticated|public)/i)
  for (const t of ['relay.link_seq', 'relay.link_log']) {
    assert.ok(sql.includes(`alter table ${t} enable row level security;`) && sql.includes(`revoke all on ${t} from public, anon, authenticated;`), t)
  }
  assert.match(sql, /revoke all on function public\.asn_relay_link_take\([^)]*\) from public, anon, authenticated;\ngrant execute on function public\.asn_relay_link_take\([^)]*\) to service_role;/)
  assert.match(sql, /bell_topic = any\(p_topics\)[^;]*order by n\.id\n/)
  const down = readMigration(DOWN)
  for (const name of ['public.asn_relay_link_take', 'relay.link_mail_view', 'relay.link_log', 'relay.link_seq']) assert.ok(down.includes(name), name)
})

test('#6213 帳號旗標沒開：信與群組訊息照寄、門鈴照敲，一則都不推，也不記序號', { skip }, async () => {
  const w = await world({ flags: [] })
  await w.mail({ p_from_node: 'pc1', p_from_agent: '小甲', p_to_node: 'web1', p_to_agent: 'web', p_body: SECRET_LINE })
  await w.post('pc1', '小甲', '群裡說一句')
  assert.ok(w.rung.includes('bell-web1') && w.rung.includes('bell-web2'))
  assert.deepEqual(w.pushed, [])
  assert.equal((await w.db.query('select (select count(*) from relay.link_seq) + (select count(*) from relay.link_log) n')).rows[0].n, 0)
})

test('#6213 旗標按帳號放：同一則群組訊息只推給開了旗標的帳號', { skip }, async () => {
  const w = await world({ flags: [T2] })
  await w.post('pc1', '小甲', '群裡說一句')
  assert.deepEqual(w.pushed.map(p => [p.tenant, p.nodes]), [[T2, ['web2']]])
})

test('#6213 一對一：推下來的內容和收件人自己用 HTTPS 拉到的逐欄相同（含附件），而且推送不算送達', { skip }, async () => {
  const w = await world()
  const file = await attachment(w, 'pc1', T1, '說明.txt')
  await w.mail({ p_from_node: 'pc1', p_from_agent: '小甲', p_to_node: 'pc1', p_to_agent: await personAlias(w, U1), p_body: SECRET_LINE, p_expects_reply: true }, [file])
  const frames = w.to('web1')
  assert.equal(frames.length, 1)
  const { rows } = await w.db.query(`select delivered_at, acked_at from relay.messages where to_node = 'web1'`)
  assert.deepEqual(rows, [{ delivered_at: null, acked_at: null }])
  const pulled = wire(await w.inbox('web1'))
  assert.equal(pulled.messages.length, 1)
  assert.equal(pulled.messages[0].attachments.length, 1)
  assert.deepEqual(frames[0].b, pulled)
  assert.deepEqual({ ...frames[0], b: null, seq: null }, { v: 1, t: 'msg', seq: null, kind: 'mail', fmt: LINK_BODY_FORMAT, a: 'inbox', b: null })
  assert.equal(w.pushed.find(p => p.nodes[0] === 'web1').tenant, T1)
})

test('#6213 一對一：本人簽章、語音、回信、雲端夥伴寄的信，逐欄都和 inbox 相同', { skip }, async () => {
  const w = await world()
  await w.db.exec(`update relay.nodes set kind = 'cloud' where id = 'pc2'; update relay.nodes set tenant_id = '${T1}', owner_user = '${U1}' where id = 'pc2'`)
  const first = await w.mail({ p_from_node: 'web1', p_to_node: 'pc1', p_to_agent: '小甲', p_body: '本人說的', p_signed_user: U1, p_as_person: true })
  await w.mail({ p_from_node: 'pc2', p_from_agent: '小乙', p_to_node: 'pc1', p_to_agent: '小甲', p_body: '回你', p_reply_to: first.id })
  await w.mail({ p_from_node: 'pc2', p_from_agent: '不在名單', p_to_node: 'pc1', p_to_agent: null, p_body: '沒指定視窗' })
  await w.db.exec(`insert into relay.messages(from_node, to_node, body, tenant_id, voice, about_partner_id, fanout_id) values ('web1', 'pc1', '語音說的', '${T1}', true, 'p_${'0'.repeat(20)}', '${uuid(3)}')`)
  await w.ring('bell-pc1', { kind: 'mail' }, { mail: uuid(3) })
  const pulled = wire(await w.inbox('pc1')).messages
  const got = w.to('pc1').flatMap(f => f.b.messages)
  assert.equal(got.length, 4)
  assert.deepEqual(got, pulled)
  assert.ok(pulled.some(m => m.trust === 'owner' && m.sender_display === '甲方') && pulled.some(m => m.voice === true) && pulled.some(m => m.sender_engine === 'cloud'))
})

test('#6213 群組：兩個帳號的網頁各拿到自己用 HTTPS 讀到的那一份，已讀位置不動', { skip }, async () => {
  const w = await world()
  const file = await attachment(w, 'pc1', T1, '群組檔.txt')
  const seq = await w.post('pc1', '小甲', `@小乙 ${SECRET_LINE}`, { beforeRing: async s => { await w.db.query(`update relay.attachments set room_id = $1, room_seq = $2 where id = $3`, [ROOM, s, file]) } })
  for (const [node, user] of [['web1', U1], ['web2', U2]]) {
    const [frame, ...rest] = w.to(node)
    assert.equal(rest.length, 0, node)
    const pulled = await w.read(node, user, ROOM, { since: seq - 1, limit: 1 })
    assert.equal(pulled.body.messages[0].attachments.length, 1)
    assert.deepEqual(frame.b, wire(pulled.body), node)
    assert.deepEqual({ ...frame, b: null, seq: null }, { v: 1, t: 'msg', seq: null, kind: 'room', fmt: LINK_BODY_FORMAT, a: 'room_read', q: { room: ROOM }, b: null })
  }
  assert.deepEqual((await w.db.query(`select read_seq from relay.room_members where member like '~u:%' and room_id = '${ROOM}'`)).rows, [{ read_seq: 0 }, { read_seq: 0 }])
})

test('#6213 群組：別的帳號那一份只有對外代號，看不到寄件人的節點代號與帳號編號', { skip }, async () => {
  const w = await world()
  await w.post('pc1', '小甲', '@小乙 看一下')
  const [mine] = w.to('web1')
  const [theirs] = w.to('web2')
  assert.equal(mine.b.messages[0].from, 'pc1~小甲')
  assert.match(theirs.b.messages[0].from, /^x:/)
  const text = JSON.stringify(theirs)
  for (const leak of ['pc1', U1, T1]) assert.ok(!text.includes(leak), leak)
  assert.notDeepEqual(theirs.b, mine.b)
})

const MORE_TABS = `
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_via) values
    ('web1b', 'Safari', 'web:1b', 'bell-web1b', 'member', '${T1}', '${U1}', 'active', 'Safari', 'web', 'web', 'web-login'),
    ('web1c', 'Opera', 'web:1c', 'bell-web1c', 'member', '${T1}', '${U1}', 'active', 'Opera', 'web', 'web', 'web-login');
  insert into relay.web_sessions(user_id, session_id, device_hash, node_id, browser) values
    ('${U1}', '${uuid('a')}', '${'d'.repeat(64)}', 'web1b', 'Safari'), ('${U1}', '${uuid('b')}', '${'e'.repeat(64)}', 'web1c', 'Opera');`
const READ = 'asn_relay_group_read'
const TAKE = 'asn_relay_link_take'
const times = (w, fn) => w.calls.filter(c => c === fn).length

test('#6213 同一個人開三個網頁：一則群組訊息只查一次、只讀一次內文，三個節點各拿自己的序號，內容和各自用 HTTPS 讀到的逐欄相同', { skip }, async () => {
  const w = await world({ flags: [T1] })
  await w.db.exec(MORE_TABS)
  const file = await attachment(w, 'pc1', T1, '群組檔.txt')
  const base = { web1: 100, web1b: 200, web1c: 300 }
  for (const [node, n] of Object.entries(base)) await w.db.query('insert into relay.link_seq(node, seq) values ($1, $2)', [node, n])
  const seq = await w.post('pc1', '小甲', `@小乙 ${SECRET_LINE}`, { beforeRing: async s => { await w.db.query(`update relay.attachments set room_id = $1, room_seq = $2 where id = $3`, [ROOM, s, file]) } })
  assert.deepEqual([times(w, TAKE), times(w, READ)], [1, 1])
  const nodes = Object.keys(base)
  assert.deepEqual(w.pushed.flatMap(p => p.nodes).sort(), nodes)
  for (const node of nodes) {
    const [frame] = w.to(node)
    assert.equal(frame.seq, base[node] + 1, node)
    const pulled = await w.read(node, U1, ROOM, { since: seq - 1, limit: 1 })
    assert.equal(pulled.body.messages[0].attachments.length, 1)
    assert.deepEqual(frame.b, wire(pulled.body), node)
  }
})

test('#6213 兩個不同的人不共用內文：各讀一次，各拿自己視角的那一份', { skip }, async () => {
  const w = await world()
  await w.db.exec(MORE_TABS)
  const seq = await w.post('pc1', '小甲', '@小乙 看一下')
  assert.deepEqual([times(w, TAKE), times(w, READ)], [1, 2])
  for (const [node, user] of [['web1', U1], ['web1b', U1], ['web1c', U1], ['web2', U2]]) {
    assert.deepEqual(w.to(node).map(f => f.b), [wire((await w.read(node, user, ROOM, { since: seq - 1, limit: 1 })).body)], node)
  }
  assert.equal(w.to('web1b')[0].b.messages[0].from, 'pc1~小甲')
  assert.match(w.to('web2')[0].b.messages[0].from, /^x:/)
})

test('#6213 同一個人的其中一個登入剛失效：那一台不送也不配號，其餘照送，內文仍只讀一次', { skip }, async () => {
  for (const [gone, sql] of Object.entries({
    web1: `update relay.web_sessions set signed_out_at = now() where node_id = 'web1'`,
    web1b: `update relay.web_sessions set last_seen_at = now() - interval '20 days' where node_id = 'web1b'`,
    web1c: `update relay.web_sessions set first_seen_at = now() - interval '20 days' where node_id = 'web1c'`,
  })) {
    const w = await world({ flags: [T1] })
    await w.db.exec(MORE_TABS)
    await w.db.exec(sql)
    await w.post('pc1', '小甲', SECRET_LINE)
    const left = ['web1', 'web1b', 'web1c'].filter(node => node !== gone)
    assert.deepEqual(w.pushed.flatMap(p => p.nodes).sort(), left, gone)
    assert.ok(w.pushed.every(p => p.frame.b.messages[0].body === SECRET_LINE), gone)
    assert.equal(times(w, READ), 1, gone)
    assert.deepEqual((await w.db.query('select node from relay.link_log order by node')).rows.map(r => r.node), left, gone)
  }
})

test('#6213 一個人的內文讀取出錯，不影響同一則訊息的其他人', { skip }, async () => {
  const w = await world()
  const { rpc } = w.deps.room
  const seq = await w.post('pc1', '小甲', SECRET_LINE)
  await w.db.exec('delete from relay.link_log')
  w.pushed.length = 0
  const room = { ...w.deps.room, rpc: async (fn, args) => { if (fn === READ && args.p_signed_user === U1) throw new Error(SECRET_LINE); return rpc(fn, args) } }
  const lines = await logsOf(() => pushDownlink({ ...w.deps, room }, 'bell-web1', { room: ROOM, seq, topics: ['bell-web1', 'bell-web2'] }))
  assert.deepEqual(w.pushed.map(p => p.nodes), [['web2']])
  assert.deepEqual(lines, ['link_push failed'])
})

test('#6213 只推給有權看的收件人：沒進群組、已退出、看不到這一則、已登出或閒置過久的網頁都收不到', { skip }, async () => {
  const cases = {
    沒進群組: null,
    已退出: `update relay.room_members set left_at = now() where room_id = '${ROOM}' and member = '~u:${U2}'`,
    看不到這一則: `update relay.room_members set visible_from_seq = 99 where room_id = '${ROOM}' and member = '~u:${U2}'`,
    已登出: `update relay.web_sessions set signed_out_at = now() where node_id = 'web2'`,
    閒置過久: `update relay.web_sessions set last_seen_at = now() - interval '20 days' where node_id = 'web2'`,
    節點停用: `update relay.nodes set status = 'revoked' where id = 'web2'`,
  }
  for (const [name, sql] of Object.entries(cases)) {
    const w = await world()
    if (sql) await w.db.exec(sql)
    const seq = await w.post('pc1', '小甲', SECRET_LINE)
    for (const node of ['web2', 'web3']) await w.ring(`bell-${node}`, { kind: 'room' }, { room: ROOM, seq, topics: [`bell-${node}`] })
    const want = sql ? ['web1'] : ['web1', 'web2']
    assert.deepEqual([...new Set(w.pushed.flatMap(p => p.nodes))].sort(), want, name)
  }
})

const EMPTY_BELL = { v: 1, t: 'bell', kind: 'mail' }

test('#6213 只推給收件人：一對一的信拿別人的門鈴去要，內文一個字都拿不到，頂多敲一聲空門鈴；同一封內文不推第二次；停用的節點連門鈴都不敲', { skip }, async () => {
  const w = await world()
  const sent = await w.mail({ p_from_node: 'web1', p_to_node: 'pc1', p_to_agent: '小甲', p_body: SECRET_LINE })
  assert.deepEqual(w.pushed.map(p => p.nodes), [['pc1']])
  const lines = await logsOf(async () => { for (const node of ['web1', 'web2', 'web3', 'pc2', 'pc1']) await w.ring(`bell-${node}`, { kind: 'mail' }, { mail: sent.id }) })
  const msgs = () => w.pushed.filter(p => p.frame.t === 'msg').length
  assert.equal(msgs(), 1)
  assert.deepEqual(w.pushed.slice(1).map(p => [p.nodes, p.frame]), ['web1', 'web2', 'web3', 'pc2', 'pc1'].map(node => [[node], EMPTY_BELL]))
  assert.deepEqual(lines, [])
  const before = w.pushed.length
  await w.db.exec(`update relay.nodes set status = 'revoked' where id = 'pc1'; insert into relay.messages(id, from_node, to_node, body, tenant_id) values ('${uuid(3)}', 'web1', 'pc1', '停用後的信', '${T1}')`)
  await w.ring('bell-pc1', { kind: 'mail' }, { mail: uuid(3) })
  assert.equal(w.pushed.length, before)
})

test('#6213 群組內文只推給網頁這種登入過的端：電腦節點不推，照舊走門鈴', { skip }, async () => {
  const w = await world()
  await w.post('pc2', '小乙', SECRET_LINE)
  assert.ok(w.rung.includes('bell-pc1') && w.rung.includes('bell-pc2'))
  assert.deepEqual(w.to('pc1').concat(w.to('pc2')), [])
})

test('#6213 序號：每個節點自己一串、信與群組共用、逐一加一；網頁的連線層照收不漏不重', { skip }, async () => {
  const w = await world()
  const alias = await personAlias(w, U1)
  for (let i = 0; i < 3; i++) {
    await w.mail({ p_from_node: 'pc1', p_from_agent: '小甲', p_to_node: 'pc1', p_to_agent: alias, p_body: `第 ${i} 封` })
    await w.post('pc1', '小甲', `第 ${i} 則`)
  }
  const frames = w.to('web1')
  assert.equal(frames.length, 6)
  assert.deepEqual(frames.map(f => f.seq), frames.map((_, i) => frames[0].seq + i))
  assert.deepEqual(frames.map(f => f.kind), ['mail', 'room', 'mail', 'room', 'mail', 'room'])
  const core = createLinkCore({ cursor: frames[0].seq - 1 })
  core.handle({ t: 'start', now: 0 })
  core.handle({ t: 'opened', now: 0 })
  const acts = [...frames, frames[2]].flatMap(frame => core.handle({ t: 'frame', now: 1, frame }))
  assert.deepEqual(acts.map(a => [a.t, a.seq]), frames.map(f => ['deliver', f.seq]))
})

test('#6213 推送失敗會留下看得出來的缺口：下一則一到，連線層就整批重拉', { skip }, async () => {
  let ok = true
  const w = await world({ reach: () => ok })
  const say = async () => { await w.post('pc1', '小甲', '一句') }
  await logsOf(async () => { await say(); ok = false; await say(); ok = true; await say() })
  const frames = w.to('web1')
  assert.deepEqual(frames.map(f => f.seq - frames[0].seq), [0, 2])
  const core = createLinkCore({ cursor: frames[0].seq - 1 })
  core.handle({ t: 'start', now: 0 })
  core.handle({ t: 'opened', now: 0 })
  assert.deepEqual(frames.flatMap(frame => core.handle({ t: 'frame', now: 1, frame })).map(a => a.t), ['deliver', 'send', 'resync'])
})

test('#6213 通知信與群組系統訊息：只敲門鈴、沒說是哪一則也會推；別人的一般來信不會被順手帶出去', { skip }, async () => {
  const w = await world()
  await w.db.exec(`insert into relay.messages(from_node, to_node, to_agent, body, tenant_id) values ('pc1', 'web1', 'web', '附件還沒綁好的信', '${T1}')`)
  const notice = (await w.rpc('asn_relay_send_notice', { p_node: 'pc1', p_topic: 'mux_down', p_body: '終端服務停了' })).data
  assert.equal(notice.notify, 'sent', JSON.stringify(notice))
  await w.db.query(`select relay.room_append('${ROOM}', '~u:${U1}', 'member', '某某加入了群組', '{}', 'system', false, null, now(), '{}')`)
  for (let i = 0; i < 2; i++) await w.ring('bell-web1')
  const frames = w.to('web1')
  assert.deepEqual(frames.map(f => [f.kind, f.b.messages[0].body]), [['mail', '終端服務停了'], ['room', '某某加入了群組']])
  const pulled = wire(await w.inbox('web1')).messages.find(m => m.kind === 'notice:mux_down')
  assert.deepEqual(frames[0].b.messages[0], pulled)
})

test('#6213 收件人已經收下的信，內文不再推，頂多敲一聲空門鈴', { skip }, async () => {
  const w = await world()
  await w.db.exec(`insert into relay.messages(id, from_node, to_node, body, tenant_id, acked_at) values ('${uuid(3)}', 'pc1', 'web1', '早就收下的信', '${T1}', now())`)
  await w.ring('bell-web1', { kind: 'mail' }, { mail: uuid(3) })
  assert.deepEqual(w.to('web1'), [EMPTY_BELL])
})

test('#6213 推過的群組系統訊息不會擋住後面新的那一則', { skip }, async () => {
  const w = await world()
  for (const body of ['甲加入了群組', '乙加入了群組']) {
    await w.db.query(`select relay.room_append('${ROOM}', '~u:${U1}', 'member', '${body}', '{}', 'system', false, null, now(), '{}')`)
    await w.ring('bell-web1')
  }
  assert.deepEqual(w.to('web1').map(f => f.b.messages[0].body), ['甲加入了群組', '乙加入了群組'])
})

test('#6213 inbox 不回的紀錄信（sys: 開頭、超過一小時）也不推內文，頂多敲一聲空門鈴', { skip }, async () => {
  const w = await world()
  await w.db.exec(`insert into relay.messages(id, from_node, to_node, body, tenant_id, kind, created_at) values ('${uuid(3)}', 'pc1', 'web1', '改名紀錄', '${T1}', 'sys:partner_renamed', now() - interval '61 minutes')`)
  await w.ring('bell-web1')
  assert.deepEqual(w.pushed, [])
  await w.ring('bell-web1', { kind: 'mail' }, { mail: uuid(3) })
  assert.deepEqual(w.to('web1'), [EMPTY_BELL])
  assert.deepEqual((await w.inbox('web1')).messages, [])
})

test('#6213 不是訊息的門鈴（名單、終端詢問等有種類的）不查、不推', () => {
  for (const kind of ['roster', 'term_req', 'perm_req', 'fp_show']) assert.equal(linkPushWanted({ kind }), false, kind)
  assert.equal(linkPushWanted({}), true)
  assert.equal(linkPushWanted({ kind: 'mail' }, { mail: 'x' }), true)
})

test('#6213 送不到、資料庫出錯都不丟錯，後面幾則不再硬送；記錄只有固定字樣，沒有內文', { skip }, async () => {
  let tries = 0
  const w = await world({ reach: () => { tries += 1; return false } })
  await w.db.exec(`insert into relay.messages(from_node, to_node, body, tenant_id, kind) values ('pc1', 'web1', '${SECRET_LINE}', '${T1}', 'notice:a'), ('pc1', 'web1', '${SECRET_LINE}', '${T1}', 'notice:b')`)
  assert.deepEqual(await logsOf(() => w.ring('bell-web1')), ['link_internal push rejected 503'])
  assert.equal(tries, 1)
  const link = linkTo(async () => { throw new Error(SECRET_LINE) })
  assert.deepEqual(await logsOf(() => pushDownlink({ ...w.deps, link }, 'bell-pc1', { mail: uuid(3) })), ['link_internal push unreachable'])
  await w.db.exec(`insert into relay.messages(id, from_node, to_node, body, tenant_id) values ('${uuid(3)}', 'web1', 'pc1', '${SECRET_LINE}', '${T1}')`)
  assert.deepEqual(await logsOf(() => pushDownlink({ ...w.deps, link }, 'bell-pc1', { mail: uuid(3) })), ['link_internal push unreachable'])
  for (const [rpc, word] of [[async () => { throw new Error(SECRET_LINE) }, 'failed'], [async () => ({ data: null, error: { message: SECRET_LINE } }), 'take_failed']]) {
    assert.deepEqual(await logsOf(() => pushDownlink({ room: { rpc }, link }, 'bell-x', { mail: 'm' })), [`link_push ${word}`])
  }
})

test('#6213 太大或讀不到內容：改送沒有序號的門鈴框，端照舊自己去拉', async () => {
  const frames = []
  const link = linkTo(async (_url, init) => { frames.push((await new Response(init.body).json()).frame); return Response.json({ ok: true, delivered: 1 }) })
  const items = [{ seq: 5, mail: { id: 'm', body: '字'.repeat(LINK_FRAME_MAX / 3) } }, { seq: 6, room: 'r', room_seq: 2 }]
  const rpc = async fn => ({ data: fn === 'asn_relay_link_take' ? [{ node: 'web1', tenant: T1, user: U1, items }] : { error: 'not_member' }, error: null })
  const lines = await logsOf(() => pushDownlink({ room: { rpc }, link }, 'bell-web1', { mail: 'm' }))
  assert.deepEqual(frames, [{ v: 1, t: 'bell', kind: 'mail' }, { v: 1, t: 'bell', kind: 'room' }])
  assert.deepEqual(lines, ['link_push too_large web1', 'link_push read_failed web1'])
  const core = createLinkCore({ cursor: 4 })
  core.handle({ t: 'start', now: 0 })
  core.handle({ t: 'opened', now: 0 })
  assert.deepEqual(core.handle({ t: 'frame', now: 1, frame: frames[0] }), [{ t: 'bell', kind: 'mail' }])
  assert.deepEqual(core.handle({ t: 'frame', now: 2, frame: frames[1] }), [{ t: 'bell', kind: 'room' }])
})

test('#6213 回復再重套：序號接著往上走，不會退回舊號讓端誤以為收過', { skip }, async () => {
  const w = await world()
  await w.post('pc1', '小甲', '一')
  await w.post('pc1', '小甲', '二')
  const before = w.to('web1').at(-1).seq
  await w.db.exec(readMigration(LATER_DOWN))
  await w.db.exec(readMigration(DOWN))
  const objects = `select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'relay' and c.relname ~ '^link_(seq|log)(_|$)')
    + (select count(*) from pg_proc where proname in ('link_mail_view', 'asn_relay_link_take')) n`
  assert.equal((await w.db.query(objects)).rows[0].n, 0)
  await new Promise(r => setTimeout(r, 2100))
  await w.db.exec(readMigration(MIG))
  await w.post('pc1', '小甲', '三')
  assert.ok(w.to('web1').at(-1).seq > before)
})

test('#6213 接線：推送只掛在敲門鈴那一個出口、放背景跑；寄信與群組發言只多告訴它是哪一則', () => {
  const index = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const ringBody = index.slice(index.indexOf('async function ring('), index.indexOf('async function applyWindowRename'))
  assert.equal(index.match(/pushDownlink\(/g).length, 1)
  assert.match(ringBody, /signal\.background\(signal\.putBell\(topic\)\);\n {2}if \(linkInternalEnabled\(linkDeps\.env\) && linkPushWanted\(payload, ref\)\) signal\.background\(pushDownlink\(/)
  assert.match(ringBody, /body: JSON\.stringify\(\{ messages: \[\{ topic, event: "bell", payload, private: false \}\] \}\)/)
  assert.ok(index.includes('await ring(t, MAIL_BELL, { mail: sent.id });'))
})
