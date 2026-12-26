import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261226494000_room_same_name_partner.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const NEW_FNS = ['relay.room_seats_follow(text[], text[])', 'relay.room_seats_replaced(text[], text[])', 'relay.partner_cards_move(text, text)']
const KEPT_FNS = ['public.asn_relay_partner_sync(text, jsonb)', 'public.asn_relay_group_ai_add(uuid, text, text, text[])']

test('#8151 靜態：版本號沒撞、沒有註解；新函式不給外面叫，改寫的兩支只給 service_role；回復檔拿掉新函式', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^set local lock_timeout = '5s';$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
    for (const sig of KEPT_FNS) {
      assert.ok(sql.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
      assert.ok(sql.includes(`grant execute on function ${sig} to service_role;`), sig)
    }
  }
  for (const sig of NEW_FNS) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', W2 = 'lap8c3', M2 = 'mei4e5', R3 = 'thr5d6'
const OLD = 'p_' + '1'.repeat(20), NEW = 'p_' + '9'.repeat(20), MATE = 'p_' + '2'.repeat(20), OTHER = 'p_' + '3'.repeat(20)
const GUEST = `~u:${U2}`
const KEY = `${W1}~小明`
const hash = s => createHash('sha256').update(s).digest('hex')
const win = (name, partner_id, session_id, more = {}) => ({ name, partner_id, session_id, engine: 'claude', ...more })
const ming = win('小明', OLD, 'sess-aaaa-1'), ming2 = win('小明', NEW, 'sess-bbbb-2'), hua = win('小華', MATE, 'sess-cccc-3')

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql = mig) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '王主人'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, can_roster) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機', true),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機', true),
      ('${W2}', '筆電', 'k3', 'bell-w2', 'member', '${T1}', '${U1}', 'active', '筆電', true),
      ('${M2}', '小美的電腦', 'k4', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '電腦', true),
      ('${R3}', '阿凱的電腦', 'k5', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦', true);`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows
  const report = async (node, windows) => {
    const r = await rpc('asn_relay_roster', { p_node: node, p_agents: JSON.stringify(windows.filter(w => !w.released).map(w => ({ name: w.name, status: 'idle', engine: 'claude', partner_id: w.partner_id }))) })
    assert.equal(r.error, undefined, JSON.stringify(r))
    const s = await rpc('asn_relay_partner_sync', { p_node: node, p_windows: JSON.stringify(windows) })
    assert.ok(Array.isArray(s.partners), JSON.stringify(s))
    return s
  }
  const group = async (keys, name = '專案', ask = 10, exec = 3) => {
    const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: name, p_ai: keys })
    assert.ok(g.id, JSON.stringify(g))
    const code = hash(name)
    await rpc('asn_relay_group_invite_create', { p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: 0, p_code_hash: code, p_ask_cards: ask, p_exec_cards: exec })
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: M2, p_code_hash: code })).room_id, g.id)
    return g.id
  }
  const say = async (room, key = KEY) => {
    const m = await rpc('asn_relay_room_post_reply', { p_node: M2, p_agent: null, p_room: room, p_body: `@${key.split('~')[1]} 幫我看`, p_mentions: [key], p_owner: false, p_signed_user: U2, p_ask_default: 10, p_exec_default: 3 })
    assert.ok(m.seq, JSON.stringify(m))
    return m.seq
  }
  const use = (room, seq, pid, kind = 'ask', node = W1) => rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: pid, p_room: room, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
  const request = (room, seq, pid) => rpc('asn_relay_room_card_request', { p_node: W1, p_partner_id: pid, p_room: room, p_seq: seq, p_summary: '改檔', p_exec_default: 3 })
  const add = (room, keys = [KEY]) => rpc('asn_relay_group_ai_add', { p_user: U1, p_node: P1, p_room: room, p_keys: keys })
  const cards = async (pid, user = U2) => { const r = (await rows('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [pid, user]))[0]; return r ? [r.ask_cards, r.exec_cards] : null }
  const seat = async (room, key = KEY) => (await rows('select partner_id from relay.room_members where room_id = $1 and member = $2 and left_at is null', [room, key]))[0]?.partner_id
  return { db, rpc, rows, report, group, say, use, request, add, cards, seat }
}

const scenarios = {
  '關掉小明、同一台再開一位小明：扣卡、請執行卡都正常，張數接著舊的那位剩下的算': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    const first = await w.say(g)
    assert.equal((await w.use(g, first, OLD)).remaining, 9)
    const asked = await w.request(g, first, OLD)
    assert.ok(asked.id, JSON.stringify(asked))
    await w.db.query('update relay.room_members set read_seq = 1 where room_id = $1 and member = $2', [g, KEY])
    await w.report(W1, [])
    assert.equal(await w.seat(g), OLD, '關掉的時候還是他的位置')
    const between = await w.say(g), left = await w.cards(OLD)
    await w.report(W1, [ming2])
    assert.equal(await w.seat(g), NEW)
    assert.deepEqual(await w.cards(NEW), left)
    assert.equal(await w.cards(OLD), null, '不會留兩份')
    assert.equal((await w.use(g, between, NEW)).remaining, 8, '中間那一則由新的這位扣')
    const next = await w.say(g)
    assert.equal((await w.use(g, next, NEW)).remaining, 7)
    assert.deepEqual(await w.use(g, first, NEW), { remaining: 9, repeat: true }, '舊的那位扣過的同一則不會再扣一次')
    const again = await w.request(g, next, NEW)
    assert.ok(again.id, JSON.stringify(again))
    assert.deepEqual(await w.request(g, first, NEW), { error: 'already_requested' }, '同一則不會開第二張請求')
    assert.equal((await w.rpc('asn_relay_group_card_submit', { p_user: U2, p_node: M2, p_room: g, p_id: asked.id, p_submit: true, p_exec_default: 3 })).exec, 3, '舊的那位開的請求還送得出去')
    assert.equal((await w.use(g, first, NEW, 'exec')).remaining, 2)
    assert.deepEqual(await w.rows('select distinct partner_id from relay.room_wakes where room_id = $1', [g]), [{ partner_id: NEW }], '叫醒紀錄一起換')
    assert.equal(Number((await w.rows('select read_seq from relay.room_members where room_id = $1 and member = $2', [g, KEY]))[0].read_seq), 1, '讀到哪裡不動')
  },
  '同一個名字在兩個群組：兩邊都接上，張數還是同一份': async w => {
    await w.report(W1, [ming])
    const a = await w.group([KEY]), b = await w.group([KEY], '第二個', 2, 0)
    assert.deepEqual(await w.cards(OLD), [12, 3])
    await w.report(W1, [])
    await w.report(W1, [ming2])
    assert.deepEqual([await w.seat(a), await w.seat(b)], [NEW, NEW])
    assert.equal((await w.use(a, await w.say(a), NEW)).remaining, 11)
    assert.equal((await w.use(b, await w.say(b), NEW)).remaining, 10)
  },
  '新的這位自己已經有張數：取較多的那邊，不相加': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.report(W1, [win('小強', NEW, 'sess-bbbb-2')])
    await w.db.query('insert into relay.ai_cards(ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 4, 7), ($1, $4, $3, 5, 5)', [NEW, U2, W1, U3])
    await w.report(W1, [ming2])
    assert.equal(await w.seat(g), NEW)
    assert.deepEqual([await w.cards(NEW), await w.cards(NEW, U3)], [[9, 7], [5, 5]])
  },
  '舊的那位只是離線又回來：什麼都不換': async w => {
    await w.report(W1, [ming, hua])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.report(W1, [hua])
    await w.report(W1, [ming, hua])
    assert.equal(await w.seat(g), OLD)
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 8)
    assert.equal(await w.cards(MATE), null)
  },
  '新的那位關掉、舊的那位又接回同一個名字：位置和剩下的張數回到舊的那位': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    await w.report(W1, [ming2])
    assert.equal((await w.use(g, await w.say(g), NEW)).remaining, 9)
    await w.report(W1, [])
    await w.report(W1, [ming])
    assert.equal(await w.seat(g), OLD)
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 8)
    assert.equal(await w.cards(NEW), null)
  },
  '小明改名叫小華、同時另開一位小明，兩位都在線：位置跟著改名的那位走，新的不會佔到': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    await w.report(W1, [ming2, { ...ming, name: '小華' }])
    assert.equal(await w.seat(g, `${W1}~小華`), OLD)
    assert.equal(await w.seat(g), undefined)
    assert.deepEqual([await w.cards(OLD), await w.cards(NEW)], [[10, 3], null])
  },
  '舊的那位還開著、只是名字讓出來了：不把他的張數給拿到這個名字的人': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    await w.report(W1, [{ ...ming, name: '長'.repeat(61), released: true }, ming2])
    assert.equal((await w.rows('select current_name from relay.partners where partner_id = $1', [OLD]))[0].current_name, null)
    assert.equal(await w.seat(g), OLD)
    assert.deepEqual([await w.cards(OLD), await w.cards(NEW)], [[10, 3], null])
    assert.equal((await w.add(g)).error, undefined)
  },
  '群組裡原本就有的小華，在小明關掉後改名叫小明：她不佔兩個位置，張數各算各的': async w => {
    await w.report(W1, [ming, hua])
    const g = await w.group([KEY, `${W1}~小華`])
    await w.db.query('update relay.ai_cards set ask_cards = 1 where ai_partner = $1', [MATE])
    await w.report(W1, [{ ...hua, name: '小明' }])
    assert.deepEqual([await w.seat(g), await w.seat(g, `${W1}~小華`)], [OLD, MATE])
    assert.deepEqual([await w.cards(OLD), await w.cards(MATE)], [[10, 3], [1, 3]])
  },
  '兩位在同一個群組互換名字：各自的張數不動': async w => {
    await w.report(W1, [ming, hua])
    const g = await w.group([KEY, `${W1}~小華`])
    await w.db.query('update relay.ai_cards set ask_cards = 1 where ai_partner = $1', [OLD])
    await w.report(W1, [{ ...ming, name: '小華' }, { ...hua, name: '小明' }])
    assert.deepEqual([await w.cards(OLD), await w.cards(MATE)], [[1, 3], [10, 3]])
  },
  '換電腦接手之後，原本那台再開同名的：接手的那位張數不動': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.report(W1, [])
    await w.report(W2, [win('小明', MATE, 'sess-dddd-4')])
    assert.equal((await w.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: OLD, p_node: W2, p_name: '小明' })).partner_id, OLD)
    await w.report(W1, [ming2])
    assert.deepEqual([await w.cards(OLD), await w.cards(NEW)], [[9, 3], null])
    assert.equal((await w.rows('select count(*)::int n from relay.room_members where partner_id = $1', [NEW]))[0].n, 0)
  },
  '換電腦接手之後，在新電腦上名字又讓給別人：原本那台再開同名的也拿不到他的張數': async w => {
    await w.report(W1, [ming])
    await w.group([KEY])
    await w.report(W1, [])
    await w.report(W2, [win('小明', MATE, 'sess-dddd-4')])
    assert.equal((await w.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: OLD, p_node: W2, p_name: '小明' })).partner_id, OLD)
    await w.db.query('update relay.partners set current_name = null where partner_id = $1', [OLD])
    await w.report(W1, [ming2])
    assert.deepEqual([await w.cards(OLD), await w.cards(NEW)], [[10, 3], null])
  },
  '舊的那位改名後離線、群組裡的位置沒跟著改名：再開一位小明，他的張數還是他的': async w => {
    await w.report(W1, [ming, hua])
    const g = await w.group([KEY, `${W1}~小華`])
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [g, `${W1}~小華`])
    await w.report(W1, [{ ...ming, name: '小華' }])
    await w.report(W1, [ming2])
    assert.equal(await w.seat(g), OLD)
    assert.deepEqual([await w.cards(OLD), await w.cards(NEW)], [[10, 3], null])
  },
  '同一台換了新的再指定接班舊的那位：剩下的張數還在': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.report(W1, [ming2])
    assert.equal((await w.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: OLD, p_node: W1, p_name: '小明' })).partner_id, OLD)
    assert.equal(await w.seat(g), OLD)
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 8)
  },
  '別的群組、別的主人、別台同名的都不動': async w => {
    await w.report(W1, [ming, hua])
    await w.report(W2, [win('小明', 'p_' + '4'.repeat(20), 'sess-eeee-5')])
    await w.report(R3, [win('小明', OTHER, 'sess-ffff-6')])
    const g = await w.group([KEY, `${W2}~小明`]), h = await w.group([`${W1}~小華`], '別的群組')
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g, `${R3}~小明`])
    const before = await w.rows("select room_id, member, partner_id from relay.room_members where member <> $1 order by 1, 2", [KEY])
    await w.report(W1, [ming2, hua])
    assert.equal(await w.seat(g), NEW)
    assert.deepEqual(await w.rows("select room_id, member, partner_id from relay.room_members where member <> $1 order by 1, 2", [KEY]), before)
    assert.deepEqual([await w.cards(MATE), await w.cards('p_' + '4'.repeat(20))], [[10, 3], [10, 3]])
    assert.equal(await w.seat(h, `${W1}~小華`), MATE)
  },
  '電腦換了主人再開同名的：原本主人那位的張數不給新主人的': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    await w.report(W1, [])
    await w.db.query('update relay.nodes set tenant_id = $1, owner_user = $2 where id = $3', [T3, U3, W1])
    await w.report(W1, [ming2])
    assert.equal(await w.seat(g), OLD)
    assert.deepEqual([await w.cards(OLD), await w.cards(NEW)], [[10, 3], null])
  },
  '舊的成員列沒記編號：先補上目前這位，之後換人才接得到張數': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.db.query('update relay.room_members set partner_id = null where room_id = $1 and member = $2', [g, KEY])
    await w.report(W1, [ming])
    assert.equal(await w.seat(g), OLD)
    await w.report(W1, [ming2])
    assert.equal((await w.use(g, await w.say(g), NEW)).remaining, 8)
  },
  '主人先移出、換了新的一位再加回來：張數一樣接著算': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [g, KEY])
    await w.report(W1, [ming2])
    assert.equal((await w.add(g)).added, 1)
    assert.equal(await w.seat(g), NEW)
    assert.equal((await w.use(g, await w.say(g), NEW)).remaining, 8)
  },
  '接位置那一步出錯：名單照樣收，下一次回報再接上': async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    await w.db.exec('alter function relay.partner_cards_move(text, text) rename to partner_cards_move_off')
    assert.deepEqual((await w.report(W1, [ming2])).partners, [{ name: '小明', partner_id: NEW }])
    assert.deepEqual([await w.seat(g), await w.cards(OLD)], [OLD, [10, 3]], '一半都不留')
    await w.db.exec('alter function relay.partner_cards_move_off(text, text) rename to partner_cards_move')
    await w.report(W1, [ming2])
    assert.deepEqual([await w.seat(g), await w.cards(NEW)], [NEW, [10, 3]])
  },
}
for (const [name, run] of Object.entries(scenarios)) test(`#8151 ${name}`, { skip }, async () => { await useThenClose(await world(), run) })

test('#8151 已經壞掉的群組：前一版再按一次加入沒用；新版主人再按一次加入就修好，不多一行加入訊息', { skip }, async () => {
  await useThenClose(await world(null), async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    assert.equal((await w.use(g, await w.say(g), OLD)).remaining, 9)
    await w.report(W1, [])
    await w.report(W1, [ming2])
    assert.equal((await w.add(g)).added, 0)
    const s = await w.say(g)
    assert.deepEqual([await w.use(g, s, NEW), await w.request(g, s, NEW)], [{ error: 'not_member' }, { error: 'not_member' }], '前一版壞在這裡')
    await w.db.exec(mig)
    const last = (await w.rows('select last_seq from relay.rooms where id = $1', [g]))[0].last_seq
    assert.equal((await w.add(g)).added, 0)
    assert.equal((await w.rows('select last_seq from relay.rooms where id = $1', [g]))[0].last_seq, last)
    assert.equal((await w.use(g, s, NEW)).remaining, 8)
    assert.ok((await w.request(g, s, NEW)).id)
  })
})

test('#8151 已經壞掉的群組：更新後電腦下一次回報名單就接上，不用主人動手', { skip }, async () => {
  await useThenClose(await world(null), async w => {
    await w.report(W1, [ming])
    const g = await w.group([KEY])
    await w.report(W1, [ming2])
    const s = await w.say(g)
    assert.deepEqual(await w.use(g, s, NEW), { error: 'not_member' })
    await w.db.exec(mig)
    await w.report(W1, [ming2])
    assert.equal((await w.use(g, s, NEW)).remaining, 9)
  })
})

test('#8151 回復檔：兩支函式跟套用前一樣，新函式都不在', { skip }, async () => {
  await useThenClose(await world(null), async w => {
    const bodies = () => w.rows(`select p.oid::regprocedure::text f, regexp_replace(p.prosrc, '\\s*--[^\\n]*', '', 'g') s, p.proacl::text a from pg_proc p where p.oid = any($1::regprocedure[]) order by 1`, [KEPT_FNS])
    const before = await bodies()
    await w.db.exec(mig)
    assert.notDeepEqual(await bodies(), before)
    await w.db.exec(down)
    assert.deepEqual(await bodies(), before)
    for (const sig of NEW_FNS) assert.equal((await w.rows('select to_regprocedure($1)::text f', [sig.replace(', ', ',')]))[0].f, null)
  })
})
