import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { migrationFiles, readMigration, runnable, SUPABASE_STUBS } from '../tools/schema-lib.mjs'

closeAtEnd()
const MIG = '20261229140000_link_news.sql'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const [U1, U2, T1, T2] = [1, 2, 4, 5].map(uuid)
const ROOM = 'groom0000001'

const NODES = {
  pc: [T1, U1, 'null', 'active'], laptop: [T1, U1, 'null', 'active'], phone: [T1, U1, "'phone'", 'active'], headless: [T1, U1, "'headless'", 'active'],
  cloud: [T1, U1, "'cloud'", 'active'], gone: [T1, U1, 'null', 'revoked'], shared: [T1, 'null', 'null', 'active'], other: [T2, U2, 'null', 'active'], lent: [T2, U1, 'null', 'active'],
}
const WORLD = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
  insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '甲', '{"link_push": true}'), ('${T2}', '${U2}', '乙', '{"link_push": true}');
  ${Object.entries(NODES).map(([id, [t, u, kind, status]]) => `insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, can_roster)
    values ('${id}', '${id}', 'k-${id}', 'bell-${id}', 'member', '${t}', ${u === 'null' ? 'null' : `'${u}'`}, '${status}', 'm', 'windows', ${kind}, true);`).join('\n')}
  insert into relay.rooms(id, tenant_id, name, created_by) values ('${ROOM}', '${T1}', '專案', 'pc');
  insert into relay.room_members(room_id, member) values ('${ROOM}', '~u:${U1}'), ('${ROOM}', '~u:${U2}'), ('${ROOM}', 'pc~w1');`

let dump = null
async function world() {
  if (!dump) {
    const db = new PGlite()
    try {
      await db.exec(SUPABASE_STUBS)
      for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
      await db.exec(WORLD)
      dump = await db.dumpDataDir('none')
    } finally { await db.close() }
  }
  const db = track(new PGlite({ loadDataDir: dump }))
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    const { rows } = await db.query(`select to_jsonb(public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) r`, keys.map(k => args[k]))
    return rows[0].r
  }
  const nodes = async args => (await call('asn_relay_link_news_nodes', args)).map(a => [a.tenant, [...a.nodes].sort()])
  return { db, call, nodes }
}

test('#8821 要通知哪幾台：同帳號其他設備；無畫面、雲端、停用的、別的帳號不給；同一個人的要真的是他登入的那幾台', { skip }, async () => {
  const { db, call, nodes } = await world()
  assert.deepEqual(await nodes({ p_from: 'pc' }), [[T1, ['laptop', 'phone', 'shared']]])
  assert.deepEqual(await nodes({ p_user: U1 }), [[T1, ['laptop', 'pc', 'phone']]])
  assert.deepEqual(await nodes({ p_user: U1, p_from: 'phone' }), [[T1, ['laptop', 'pc']]])
  assert.deepEqual(await nodes({ p_topics: ['bell-phone', 'bell-cloud', 'bell-gone'] }), [[T1, ['phone']]])
  assert.deepEqual(await nodes({ p_from: 'other' }), [[T2, ['lent']]], '同一個人的設備掛在別人帳號底下，只算那個帳號的')
  await db.exec("update relay.nodes set last_seen_at = case id when 'phone' then now() when 'pc' then now() - interval '1 hour' end where id in ('phone', 'pc', 'laptop')")
  assert.deepEqual((await call('asn_relay_link_news_nodes', { p_user: U1 }))[0].nodes, ['phone', 'pc', 'laptop'], '最近上線的排前面')
  for (const none of [{}, { p_from: 'gone' }, { p_from: 'nobody' }, { p_topics: [] }]) assert.deepEqual(await nodes(none), [], JSON.stringify(none))
  for (const off of [`features = '{"link_push": "true"}'`, `features = '{"link_push": true}', status = 'suspended'`]) {
    await db.exec(`update relay.tenants set ${off} where id = '${T1}'`)
    assert.deepEqual([await nodes({ p_from: 'pc' }), await nodes({ p_user: U1 }), await nodes({ p_topics: ['bell-phone'] })], [[], [], []], off)
  }
  for (const role of ['anon', 'authenticated']) {
    const { rows: [{ ok }] } = await db.query(`select has_function_privilege('${role}', 'public.asn_relay_link_news_nodes(text[], text, uuid, boolean)', 'execute') ok`)
    assert.equal(ok, false, role)
  }
})

test('#8821 網頁要還登入著才給；開了網頁密碼時，鎖住的不給', { skip }, async () => {
  const { db, nodes, call } = await world()
  const session = crypto.randomUUID()
  const web = (await call('asn_relay_web_touch', { p_user: U1, p_session: session, p_device_hash: crypto.randomBytes(32).toString('hex'), p_label: 'Chrome', p_create: true, p_pin: true })).node.id
  assert.ok(web)
  const has = async args => (await nodes({ p_user: U1, ...args }))[0][1].includes(web)
  assert.deepEqual([await has({}), await has({ p_pin: true })], [true, false])
  await call('asn_relay_web_touch', { p_user: U1, p_session: crypto.randomUUID(), p_device_hash: crypto.randomBytes(32).toString('hex'), p_label: 'Edge', p_create: true, p_pin: true })
  await db.query('update relay.web_sessions set signed_out_at = now() where session_id = $1', [session])
  assert.equal(await has({}), false)
})

const PREFS = (rev, order) => ({ order, shown: [], removed: [], rev })
const PINS = (rev, ids) => ({ pins: ids.map(id => ({ id, at: 1 })), unpinned: [], rev })
const longAgo = db => db.exec(`update relay.tenants set features = jsonb_set(jsonb_set(features, '{device_prefs,at}', '1'), '{chat_pins,at}', '1') where id = '${T1}'`)

test('#8821 設備順序與釘選：真的寫進去才說有變；一樣的、比較舊的、太頻繁的、只是讀都不說', { skip }, async () => {
  const { db, call } = await world()
  const order = p => call('asn_account_device_prefs', { p_user: U1, p_prefs: p })
  const pins = p => call('asn_account_chat_pins', { p_user: U1, p_pins: p })
  const said = async list => (await Promise.all(list)).map(r => r.changed === true)
  assert.deepEqual(await said([order(PREFS(1, ['pc'])), pins(PINS(1, ['a']))]), [true, true])
  assert.deepEqual(await said([order(PREFS(1, ['pc'])), pins(PINS(1, ['a'])), order(null), pins(null)]), [false, false, false, false])
  assert.deepEqual([await order(PREFS(2, ['phone'])), await pins(PINS(2, ['b']))], [{ error: 'rate_limited' }, { error: 'rate_limited' }])
  await longAgo(db)
  const old = [await order(PREFS(1, ['phone'])), await pins(PINS(1, ['b']))]
  assert.deepEqual(old.map(r => [r.stale, r.changed]), [[true, undefined], [true, undefined]])
  assert.deepEqual(await said([order(PREFS(2, ['phone'])), pins(PINS(2, ['b']))]), [true, true])
})

const LAUNCHER = (age, models = [{ id: 'opus', name: 'Opus' }], label = '一般') => ({
  profiles: [{ id: 'claude', label, engine: 'claude' }], cwd_allow: ['C:\\code'], max_per_hour: 6,
  models: [{ vendor: 'claude', status: 'ok', stale: true, age_s: age, models }],
})

test('#8821 啟動設定：內容有變才說有變；清單放了幾秒不算，照樣存最新的；被退的不說', { skip }, async () => {
  const { db, call } = await world()
  const put = async l => (await call('asn_relay_set_launcher', { p_node: 'pc', p_launcher: l })).changed
  assert.equal(await put(LAUNCHER(1)), true)
  assert.deepEqual([await put(LAUNCHER(1)), await put(LAUNCHER(61)), await put(LAUNCHER(3600))], [false, false, false])
  const { rows: [{ age }] } = await db.query("select launcher->'models'->0->'age_s' age from relay.nodes where id = 'pc' and launcher_at > now() - interval '1 minute'")
  assert.equal(age, 3600)
  assert.equal(await put(LAUNCHER(3600, [{ id: 'opus', name: 'Opus' }, { id: 'haiku', name: 'Haiku' }])), true)
  assert.equal(await put(LAUNCHER(3600, undefined, '改過')), true)
  assert.deepEqual([await put(null), await put(null)], [true, false])
  assert.deepEqual(await call('asn_relay_set_launcher', { p_node: 'pc', p_launcher: { profiles: 1 } }), { error: 'bad_request' })
  assert.deepEqual(await call('asn_relay_set_launcher', { p_node: 'gone', p_launcher: LAUNCHER(1) }), { error: 'forbidden' })
})

test('#8821 群組已讀：本人真的往後讀了才帶讀到第幾則；再讀一次、只是看、夥伴讀都不帶', { skip }, async () => {
  const { db, call } = await world()
  const say = seq => db.exec(`insert into relay.room_messages(room_id, seq, from_member, trust, from_kind, body, at) values ('${ROOM}', ${seq}, '~u:${U2}', 'member', 'human', '第${seq}則', now());
    update relay.rooms set last_seq = ${seq} where id = '${ROOM}'`)
  const read = (o = {}) => call('asn_relay_group_read', { p_node: 'phone', p_agent: null, p_room: ROOM, p_since: null, p_limit: 50, p_owner: false, p_tail: false, p_mark: true, p_signed_user: U1, ...o })
  await db.exec(`update relay.room_members set read_seq = 0 where room_id = '${ROOM}'`)
  await say(1)
  await say(2)
  assert.equal((await read({ p_mark: false })).seen_seq, undefined)
  const partner = await read({ p_node: 'pc', p_agent: 'w1', p_signed_user: null })
  assert.deepEqual([partner.last_seq, partner.seen_seq], [2, undefined])
  assert.equal((await read()).seen_seq, 2)
  assert.equal((await read()).seen_seq, undefined)
  await say(3)
  assert.equal((await read()).seen_seq, 3)
})

test('#8821 回復檔：函式回到原本的樣子，再套一次照常', { skip }, async () => {
  const { db, call, nodes } = await world()
  await db.exec(runnable(fs.readFileSync(new URL('../rollback/20261229140000_link_news_down.sql', import.meta.url), 'utf8')))
  await assert.rejects(nodes({ p_from: 'pc' }), /asn_relay_link_news_nodes/)
  assert.deepEqual(await call('asn_relay_set_launcher', { p_node: 'pc', p_launcher: LAUNCHER(1) }), { ok: true })
  assert.equal('changed' in await call('asn_account_device_prefs', { p_user: U1, p_prefs: PREFS(1, ['pc']) }), false)
  assert.equal('changed' in await call('asn_account_chat_pins', { p_user: U1, p_pins: PINS(1, ['a']) }), false)
  await db.exec(runnable(readMigration(MIG)))
  assert.deepEqual(await nodes({ p_topics: ['bell-phone'] }), [[T1, ['phone']]])
  assert.equal((await call('asn_relay_set_launcher', { p_node: 'pc', p_launcher: LAUNCHER(1) })).changed, false)
})
