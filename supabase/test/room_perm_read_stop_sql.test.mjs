import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224910000_room_perm_read_stop.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}
const lastDefiner = name => files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${name}(`)).at(-1)

const EDITS = {
  'relay.room_append': [
    ['is_seed, suppressed, from_perm)\n', 'is_seed, suppressed)\n'],
    ["coalesce(p_suppressed, '{}'),\n            case when p_kind is distinct from 'system' then (select rm.perm from relay.room_members rm where rm.room_id = p_room and rm.member = p_from) end);",
      "coalesce(p_suppressed, '{}'));"],
  ],
  'relay.room_reader_perm': [
    ["  select case when p_perm is null then '{}'::jsonb else jsonb_build_object('from_perm',\n           case when m.perm is not null and array_position(array['view', 'ask', 'do'], m.perm) < array_position(array['view', 'ask', 'do'], p_perm)\n                then m.perm else p_perm end) end\n      || case when",
      '  select case when'],
  ],
  'public.asn_relay_group_read': [
    ["    || case when v_ai then jsonb_build_object('room_perm', relay.node_cap_fresh(p_node, 'room_perm')) else '{}'::jsonb end\n", ''],
  ],
}

test('#6867 靜態：三支函式以最後一版為底，只拿掉級別那幾段；回復檔換回上一版；欄位與能力鍵不刪', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual(files.filter(f => f > F && Object.keys(EDITS).some(n => readMigration(f).toLowerCase().includes(`create or replace function ${n}(`))), [], '之後沒有別支再改這三支函式')
  for (const [name, reps] of Object.entries(EDITS)) {
    const prev = fnOf(readMigration(lastDefiner(name)), name)
    let want = prev
    for (const [a, b] of reps) { assert.equal(want.split(a).length, 2, `${name} 底稿只出現一次：${a}`); want = want.replace(a, b) }
    assert.equal(fnOf(mig, name), want, `${name} 除了這幾段，其餘與上一版逐字相同`)
    assert.equal(fnOf(down, name), prev, `${name} 回復檔換回上一版`)
  }
  assert.ok(mig.includes('revoke all on function relay.room_reader_perm(text, text, text, text) from public, anon, authenticated;'))
  assert.doesNotMatch(mig, /drop column|drop constraint|drop function|caps/i)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', R3 = 'thr5d6', M2 = 'mei4e5'
const AI = `${W1}~網站夥伴`, AI3 = `${R3}~路人AI`
const PID = 'p_' + '1'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const MEI = `~u:${U2}`

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world({ apply = true, sql = mig } = {}) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (apply) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${M2}', '小美的手機', 'k5', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI] })
  assert.ok(g.id, JSON.stringify(g))
  await db.query(`insert into relay.room_members(room_id, member, role, joined_via, perm, ai_note, invited_by, consent_at, consent_by, consent_version)
    values ($1, $2, 'member', 'manual', 'ask', '案主', $3, now(), $4, '2993-v9'), ($1, $5, 'member', 'manual', null, null, null, null, null, null)`, [g.id, MEI, U1, U2, AI3])
  const say = async (body, mentions = [AI]) => {
    const r = await rpc('asn_relay_room_post', { p_node: M2, p_agent: null, p_room: g.id, p_body: body, p_mentions: mentions, p_owner: false, p_signed_user: U2 })
    assert.ok(Number(r.seq) > 0, JSON.stringify(r))
    return Number(r.seq)
  }
  const read = (node, agent, signed = null) => rpc('asn_relay_group_read', {
    p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: signed,
  })
  const of = (r, seq) => r.messages.find(m => Number(m.seq) === seq)
  const stored = async seq => (await db.query('select from_perm from relay.room_messages where room_id = $1 and seq = $2', [g.id, seq])).rows[0].from_perm
  return { db, g, say, read, of, stored }
}

const scenarios = {
  '能問的成員發言：訊息上不再記級別': async w => {
    assert.equal(await w.stored(await w.say('首頁主視覺是哪一張？')), null)
  },
  '邀請人自己的 AI 讀群組：沒有級別、仍拿得到身分備註；回應沒有能力欄': async w => {
    const s = await w.say('首頁主視覺是哪一張？')
    const r = await w.read(W1, '網站夥伴')
    assert.equal('from_perm' in w.of(r, s), false)
    assert.equal(w.of(r, s).from_note, '案主')
    assert.equal('room_perm' in r, false)
  },
  '別人的 AI 讀群組：沒有級別，也拿不到身分備註': async w => {
    const s = await w.say('首頁主視覺是哪一張？', [AI3])
    const m = w.of(await w.read(R3, '路人AI'), s)
    assert.equal('from_perm' in m, false)
    assert.equal('from_note' in m, false)
  },
  '舊訊息上已記的級別也不回給 AI': async w => {
    const s = await w.say('舊訊息')
    await w.db.query("update relay.room_messages set from_perm = 'ask' where room_id = $1 and seq = $2", [w.g.id, s])
    assert.equal('from_perm' in w.of(await w.read(W1, '網站夥伴'), s), false)
  },
  '真人讀群組：沒有級別、身分備註與能力欄': async w => {
    const s = await w.say('首頁主視覺是哪一張？')
    const r = await w.read(P1, null, U1)
    assert.deepEqual(['from_perm', 'from_note'].filter(k => k in w.of(r, s)), [])
    assert.equal('room_perm' in r, false)
  },
  '扣卡結果照舊：被點名的 AI 讀得到 card_state': async w => {
    const s = await w.say('幫我看一下')
    assert.equal(w.of(await w.read(W1, '網站夥伴'), s).card_state, 'ask')
  },
}

test('#6867 實跑：不寫也不回級別與能力欄，身分備註只給邀請人的 AI，扣卡結果還在', { skip }, async () => {
  for (const [name, fn] of Object.entries(scenarios)) await fn(await world()).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('#6867 還原驗證：沒套這張時，只有「真人」「扣卡結果照舊」仍綠，其餘都紅', { skip }, async () => {
  const green = new Set(['真人讀群組：沒有級別、身分備註與能力欄', '扣卡結果照舊：被點名的 AI 讀得到 card_state'])
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await fn(await world({ apply: false })).then(() => 'green', () => 'red')
    assert.equal(outcome, green.has(name) ? 'green' : 'red', name)
  }
})

test('#6867 還原驗證：身分備註整段拆掉，或不看是不是邀請人名下的節點，各自打紅對應那條', { skip }, async () => {
  const noteCut = "  select case when m.ai_note is not null and public.asn_user_owns_node(m.invited_by, p_reader_node)\n              then jsonb_build_object('from_note', m.ai_note) else '{}'::jsonb end\n"
  const ownsCut = ' and public.asn_user_owns_node(m.invited_by, p_reader_node)'
  for (const [cut, to, red] of [
    [noteCut, "  select '{}'::jsonb\n", '邀請人自己的 AI 讀群組：沒有級別、仍拿得到身分備註；回應沒有能力欄'],
    [ownsCut, '', '別人的 AI 讀群組：沒有級別，也拿不到身分備註'],
  ]) {
    assert.equal(mig.split(cut).length, 2, cut)
    const sql = mig.replace(cut, to)
    for (const [label, fn] of Object.entries(scenarios)) {
      const outcome = await fn(await world({ sql })).then(() => 'green', () => 'red')
      assert.equal(outcome, label === red ? 'red' : 'green', `${cut.trim()}：${label}`)
    }
  }
})

test('#6867 回復檔：套完再回復，訊息又記級別、AI 讀得到級別與能力欄', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  const s = await w.say('回復後')
  assert.equal(await w.stored(s), 'ask')
  const r = await w.read(W1, '網站夥伴')
  assert.deepEqual({ perm: w.of(r, s).from_perm, note: w.of(r, s).from_note }, { perm: 'ask', note: '案主' })
  assert.equal(r.room_perm, false)
})
