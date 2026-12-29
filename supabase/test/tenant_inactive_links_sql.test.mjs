import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { migrationFiles, readMigration, runnable, SUPABASE_STUBS } from '../tools/schema-lib.mjs'
import { gateWebRequest } from '../functions/_shared/web_session.ts'
import { LINK_SECRET_ENV, LINK_WEB_ENV, webLinkOn } from '../functions/_shared/link_token.ts'
import { askNode, pushCommand, pushDownlink } from '../functions/_shared/link_push.ts'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'
import { sendWithClientId } from '../functions/_shared/send_client_id.ts'

closeAtEnd()
const MIG = '20261226640000_tenant_inactive_links.sql'
const DOWN = `../rollback/${MIG.replace('.sql', '_down.sql')}`
const LATER_DOWN = '../rollback/20261227200000_link_take_pin_down.sql'
const PREV = {
  'public.asn_relay_link_take': '20261224300000_link_push.sql',
  'public.asn_relay_link_account': '20261224330000_link_account.sql',
  'public.asn_relay_link_cmd_target': '20261224350000_link_cmd.sql',
  'public.asn_relay_web_touch': '20261225310000_web_pin.sql',
}
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const [U1, U2] = [1, 2].map(uuid)
const [T1, T2] = [4, 5].map(uuid)
const WEB = 'https://web.example.test'
const DEVICE = 'd'.repeat(32)
const INTERNAL = 'tenant-inactive-test-'.padEnd(40, 'p')

let dump = null
async function freshDb() {
  if (!dump) {
    const db = new PGlite()
    try {
      await db.exec(SUPABASE_STUBS)
      for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
      dump = await db.dumpDataDir('none')
    } finally { await db.close() }
  }
  return track(new PGlite({ loadDataDir: dump }))
}

const WORLD = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
  insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '阿明', '{"link_push": true}'), ('${T2}', '${U2}', '阿華', '{"link_push": true}');
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
    ('pc1', '阿明的機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
    ('pc1b', '阿明的筆電', 'k1b', 'bell-pc1b', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
    ('pc2', '阿華的機', 'k2', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows'),
    ('pc2b', '阿華的筆電', 'k2b', 'bell-pc2b', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');`

function rpcOf(db) {
  return async (fn, args) => {
    const keys = Object.keys(args)
    try {
      const { rows } = await db.query(`select to_jsonb(public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) r`, keys.map(k => args[k]))
      return { data: rows[0].r, error: null }
    } catch (error) { return { data: null, error } }
  }
}

async function world() {
  const db = await freshDb()
  await db.exec(WORLD)
  const rpc = rpcOf(db)
  const pushed = []
  const link = {
    env: k => ({ [LINK_INTERNAL_SECRET_ENV]: INTERNAL, [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal', [LINK_SECRET_ENV]: 'k'.repeat(40), [LINK_WEB_ENV]: '1' })[k],
    now: Date.now,
    fetch: async (_url, init) => {
      const command = await new Response(init.body).json()
      pushed.push(command)
      return Response.json({ ok: true, delivered: command.nodes.length })
    },
  }
  const room = { rpc, ring: async () => {}, rosterHas: async () => true }
  const sessions = { [U1]: uuid(7), [U2]: uuid(8) }
  const web = {
    origins: [WEB],
    verifyJwt: async token => {
      const user = token.slice(4)
      return { id: user, email: null, name: null, sessionId: sessions[user] }
    },
    sha256Hex: async s => crypto.createHash('sha256').update(s).digest('hex'),
    rpc,
  }
  const gate = async (user, action = 'inbox') => {
    const g = await gateWebRequest(web, { action, origin: WEB, hasKey: false, device: DEVICE, userHeader: `Bearer tok-${user}`, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537' })
    return g.kind === 'web' ? { web: g.me.id } : g.kind === 'reply' ? { status: g.status, error: g.body.error } : { kind: g.kind }
  }
  const newSession = user => (sessions[user] = crypto.randomUUID())
  const useSession = (user, sid) => { sessions[user] = sid }
  const status = (tenant, s) => db.exec(`update relay.tenants set status = '${s}' where id = '${tenant}'`)
  const mail = async (from, to) => {
    const { data, error } = await sendWithClientId(rpc, null, { p_from_node: from, p_from_agent: null, p_to_node: to, p_to_agent: null, p_reply_to: null, p_body: '測試信' })
    assert.equal(error, null, String(error))
    assert.equal(data.error, undefined, JSON.stringify(data))
    return data.id
  }
  const take = async (topic, id) => {
    const before = pushed.length
    await pushDownlink({ room, link }, topic, { mail: id })
    return pushed.slice(before).flatMap(p => (p.frame.t === 'msg' ? p.nodes : p.nodes.map(n => `${p.frame.t} ${n}`)))
  }
  const command = async topic => {
    const before = pushed.length
    await pushCommand({ rpc, link }, topic, 'perm_req')
    return pushed.slice(before).flatMap(p => p.nodes)
  }
  const ask = async node => {
    const before = pushed.length
    await askNode({ rpc, link }, node, 'acct_ask')
    return pushed.slice(before).flatMap(p => p.nodes)
  }
  const linkOn = node => webLinkOn({ env: link.env, rpc }, { id: node })
  return { db, rpc, gate, session: user => sessions[user], newSession, useSession, status, mail, take, command, ask, linkOn }
}

const pick = (sql, name) => {
  const at = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(at >= 0, name)
  return sql.slice(at, sql.indexOf('$function$;', sql.indexOf('as $function$', at) + 13) + '$function$;'.length)
}

test('靜態：在交易內、只改四支函式、不開放給前端；新版只多帳號狀態判斷；回復檔逐字還原上一版', () => {
  const mig = readMigration(MIG)
  const down = readMigration(DOWN)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;\n[\s\S]*\ncommit;\n$/)
    assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)|drop |alter table|create table/i)
    assert.deepEqual([...sql.matchAll(/create or replace function (\S+)\(/g)].map(m => m[1]), Object.keys(PREV))
  }
  for (const [name, prev] of Object.entries(PREV)) {
    const before = pick(readMigration(prev), name)
    assert.ok(before.length > 200, name)
    assert.equal(pick(down, name), before, `${name} 回復檔逐字還原`)
    const after = pick(mig, name)
    assert.notEqual(after, before, name)
    const added = after.split('\n').filter(l => !before.split('\n').includes(l)).join('\n')
    assert.match(added, /status = 'active'/, name)
  }
})

test('網頁：帳號停用後，已登入的網頁回帳號停用，跟新開的網頁同一個回應；恢復後原本的登入照用、新登入也能用；沒停用的帳號不受影響', { skip }, async () => {
  const w = await world()
  const oldSession = w.session(U1)
  const first = await w.gate(U1)
  assert.ok(first.web, JSON.stringify(first))
  const other = await w.gate(U2)
  assert.ok(other.web)
  for (const s of ['suspended', 'deleting']) {
    await w.status(T1, s)
    for (const action of ['inbox', 'whoami', 'room_list']) assert.deepEqual(await w.gate(U1, action), { status: 403, error: 'tenant_inactive' }, `已登入的網頁 ${action} ${s}`)
    assert.deepEqual(await w.gate(U2), other, `別的帳號 ${s}`)
  }
  const freshSession = w.newSession(U1)
  assert.deepEqual(await w.gate(U1, 'whoami'), { status: 403, error: 'tenant_inactive' }, '新開的網頁跟已登入的同一個回應')
  await w.status(T1, 'active')
  w.useSession(U1, oldSession)
  assert.deepEqual(await w.gate(U1), first, '恢復後原本的登入照用')
  w.useSession(U1, freshSession)
  const again = await w.gate(U1, 'whoami')
  assert.ok(again.web && again.web !== first.web, '恢復後新登入也能用')
  assert.deepEqual(await w.gate(U2), other)
})

test('常駐連線憑證：帳號停用後不給，恢復後照給；沒停用的帳號不變', { skip }, async () => {
  const w = await world()
  const web1 = (await w.gate(U1)).web
  const web2 = (await w.gate(U2)).web
  assert.deepEqual([await w.linkOn(web1), await w.linkOn(web2), await w.linkOn('pc1')], [true, true, true])
  await w.status(T1, 'suspended')
  assert.deepEqual([await w.linkOn(web1), await w.linkOn(web2), await w.linkOn('pc1'), await w.linkOn('pc2')], [false, true, false, true])
  await w.status(T1, 'deleting')
  assert.equal(await w.linkOn('pc1'), false)
  await w.status(T1, 'active')
  assert.deepEqual([await w.linkOn(web1), await w.linkOn('pc1')], [true, true])
})

test('推信：帳號停用後不推給它的設備，停用期間的信在恢復後照推；沒停用的帳號照推', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.take('bell-pc1', await w.mail('pc1b', 'pc1')), ['pc1'])
  await w.status(T1, 'suspended')
  const held = await w.mail('pc1b', 'pc1')
  assert.deepEqual(await w.take('bell-pc1', held), [])
  assert.deepEqual(await w.take('bell-pc2', await w.mail('pc2b', 'pc2')), ['pc2'])
  await w.status(T1, 'active')
  assert.deepEqual(await w.take('bell-pc1', held), ['pc1'])
  assert.deepEqual(await w.take('bell-pc1', held), ['bell pc1'], '推過的內文不重推，只敲一聲')
})

test('叫本機領指令、問帳號：帳號停用後不叫，恢復後照叫；沒停用的帳號照叫', { skip }, async () => {
  const w = await world()
  assert.deepEqual([await w.command('bell-pc1'), await w.ask('pc1')], [['pc1'], ['pc1']])
  await w.status(T1, 'suspended')
  assert.deepEqual([await w.command('bell-pc1'), await w.ask('pc1')], [[], []])
  assert.deepEqual([await w.command('bell-pc2'), await w.ask('pc2')], [['pc2'], ['pc2']])
  await w.status(T1, 'active')
  assert.deepEqual([await w.command('bell-pc1'), await w.ask('pc1')], [['pc1'], ['pc1']])
})

test('帳號刪除中（deleting）也一樣擋：網頁、常駐連線憑證、推信、叫本機領指令、問帳號；改回 active 後照常；沒停用的帳號不受影響', { skip }, async () => {
  const w = await world()
  const web1 = (await w.gate(U1)).web
  const web2 = (await w.gate(U2)).web
  const held = await w.mail('pc1b', 'pc1')
  const other = await w.mail('pc2b', 'pc2')
  await w.status(T1, 'deleting')
  assert.deepEqual(await w.gate(U1, 'whoami'), { status: 403, error: 'tenant_inactive' })
  assert.deepEqual([await w.linkOn(web1), await w.linkOn('pc1')], [false, false])
  assert.deepEqual(await w.take('bell-pc1', held), [])
  assert.deepEqual([await w.command('bell-pc1'), await w.ask('pc1')], [[], []])
  assert.deepEqual([(await w.gate(U2)).web, await w.linkOn(web2), await w.linkOn('pc2')], [web2, true, true])
  assert.deepEqual(await w.take('bell-pc2', other), ['pc2'])
  assert.deepEqual([await w.command('bell-pc2'), await w.ask('pc2')], [['pc2'], ['pc2']])
  await w.status(T1, 'active')
  assert.deepEqual([(await w.gate(U1)).web, await w.linkOn('pc1')], [web1, true])
  assert.deepEqual(await w.take('bell-pc1', held), ['pc1'])
  assert.deepEqual([await w.command('bell-pc1'), await w.ask('pc1')], [['pc1'], ['pc1']])
})

test('回復檔實套：套回去回到上一版的行為，再套新版回到這版的判斷', { skip }, async () => {
  const w = await world()
  const web1 = (await w.gate(U1)).web
  await w.status(T1, 'suspended')
  const blocked = async () => [await w.gate(U1), await w.linkOn('pc1'), await w.command('bell-pc1'), await w.take('bell-pc1', await w.mail('pc1b', 'pc1'))]
  const closed = [{ status: 403, error: 'tenant_inactive' }, false, [], []]
  assert.deepEqual(await blocked(), closed)
  await w.db.exec(runnable(readMigration(LATER_DOWN)))
  await w.db.exec(runnable(readMigration(DOWN)))
  assert.deepEqual(await blocked(), [{ web: web1 }, true, ['pc1'], ['pc1']])
  await w.db.exec(runnable(readMigration(MIG)))
  assert.deepEqual(await blocked(), closed)
})
