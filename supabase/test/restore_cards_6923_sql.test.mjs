import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const FIXED = '20261224460000_partner_succeed_rooms.sql'
const ONEOFF = fs.readFileSync(new URL('../oneoff/20261228_restore_cards_6923.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const files = migrationFiles()
const before = files.filter(f => f < FIXED)
const after = files.filter(f => f >= FIXED)

test('#6923 靜態：一個交易、沒填上線時間就停、先算被清掉的張數再搬、最後才寫回，沒有註解', () => {
  assert.match(ONEOFF, /^begin;\nset local lock_timeout = '5s';\n/)
  assert.match(ONEOFF, /\ncommit;\n$/)
  assert.doesNotMatch(ONEOFF, /--/)
  assert.equal(ONEOFF.match(/^commit;$/gm).length, 1)
  assert.equal(ONEOFF.match(/null::timestamptz/g).length, 1)
  const at = k => ONEOFF.indexOf(k)
  const order = ['create temporary table fixed_at_6923', 'raise exception', "actor = 'oneoff-6923'", 'create temporary table gone_6923', 'create temporary table lost_6923',
    'update relay.room_members', 'select relay.partner_cards_move', 'insert into relay.ai_cards', 'insert into relay.room_card_log']
  for (const k of order) assert.ok(at(k) > 0, k)
  assert.deepEqual(order.map(at), order.map(at).toSorted((a, b) => a - b))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const P1 = 'phn7a1', OLD = 'old9b2', NEW = 'new3c4', WEB = 'webu2a'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`
const KEY_NEW = `${NEW}~網站夥伴二號`, KEY_OLD = `${OLD}~網站夥伴`
const KEPT = 'p_' + '1'.repeat(20), GONE = 'p_' + '2'.repeat(20)

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of before) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world({ cards = true, acceptLater = false, both = false, fresh = false } = {}) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${OLD}', '舊電腦', 'k2', 'bell-o', 'member', '${T1}', '${U1}', 'active', '舊電腦'),
      ('${NEW}', '新電腦', 'k3', 'bell-n', 'member', '${T1}', '${U1}', 'active', '新電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${NEW}', '網站夥伴二號', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${KEPT}', '${T1}', '${OLD}', '網站夥伴'), ('${GONE}', '${T1}', '${NEW}', '網站夥伴二號');`)
  const upgrade = async () => { for (const f of after) await db.exec(runnable(readMigration(f))) }
  if (fresh) await upgrade()
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: both ? [KEY_NEW, KEY_OLD] : [KEY_NEW] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c1'),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: cards ? 2 : null, p_exec_cards: cards ? 1 : null,
  })
  const accept = async () => assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  if (!acceptLater) await accept()
  const say = async (body, mentions = [KEY_NEW]) => (await db.query(`select relay.room_append($1, $2, 'member', $3, $4::text[], 'human', false, $5) s`, [g.id, INVITEE, body, mentions, U2])).rows[0].s
  const use = async (kind, seq, node = NEW, pid = GONE) => rpc('asn_relay_room_card_use', { p_node: node, p_partner_id: pid, p_room: g.id, p_seq: seq ?? await say('問一下'), p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
  const grantExec = (n, set = true) => rpc('asn_relay_group_card_grant', { p_user: U1, p_node: P1, p_room: g.id, p_member: INVITEE, p_ai_partner: GONE, p_kind: 'exec', p_count: n, p_max: 99, p_set: set, p_ask_default: 10, p_exec_default: 3 })
  const removeReadd = async () => {
    assert.equal((await rpc('asn_relay_group_ai_remove', { p_user: U1, p_node: P1, p_room: g.id, p_key: KEY_NEW })).ok, true)
    assert.equal((await rpc('asn_relay_group_ai_add', { p_user: U1, p_node: P1, p_room: g.id, p_keys: [KEY_NEW] })).added, 1)
  }
  const follow = () => db.query(`select relay.room_seats_follow($1::text[], '{}')`, [[KEY_NEW]])
  const pidOf = async () => (await db.query('select partner_id from relay.room_members where room_id = $1 and member = $2', [g.id, KEY_NEW])).rows[0].partner_id
  const logPids = async () => (await db.query('select distinct ai_partner from relay.room_card_log order by 1')).rows.map(r => r.ai_partner)
  const now = async () => (await db.query('select now()::text t')).rows[0].t
  const oneoff = async (sql, at = '2999-01-01 00:00+00') => db.exec(sql.replace('null::timestamptz', `'${at}'::timestamptz`))
  const cardsOf = async pid => {
    const r = (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [pid, U2])).rows[0]
    return r ? [r.ask_cards, r.exec_cards] : null
  }
  const succeed = async (node = NEW, name = '網站夥伴二號') => assert.deepEqual(await rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: KEPT, p_node: node, p_name: name }), { ok: true, partner_id: KEPT })
  return { db, g, rpc, accept, say, use, grantExec, removeReadd, follow, pidOf, logPids, now, oneoff, cardsOf, succeed, upgrade }
}

const old = (prep, opt = {}) => async (w, sql = ONEOFF) => {
  await prep.before?.(w)
  await w.succeed()
  if (opt.acceptLater) await w.accept()
  assert.equal(await w.cardsOf(GONE), null, '舊版接手把張數連帶刪掉')
  await prep.after?.(w)
  await w.upgrade()
  await prep.upgraded?.(w)
  return w.oneoff(sql)
}

const scenarios = {
  '邀請給 2／1，用過一張詢問卡：補回 1／1': [{}, { before: w => w.use('ask') }, [1, 1]],
  '邀請給 2／1，沒用過：補回 2／1': [{}, {}, [2, 1]],
  '邀請沒給，照預設建、用過一張：補回 9／3': [{ cards: false }, { before: w => w.use('ask') }, [9, 3]],
  '主人把執行卡改成 4 張再用一張：補回 2／3': [{}, { before: async w => { await w.grantExec(4); await w.use('exec') } }, [2, 3]],
  '主人加 3 張執行卡：補回 2／4': [{}, { before: w => w.grantExec(3, false) }, [2, 4]],
  '接手之後才接受 2／1 的邀請：補回 2／1': [{ acceptLater: true }, {}, [2, 1]],
  '從來沒有卡：不寫': [{ cards: false }, {}, null],
  '留下的編號已經有一份：詢問卡、執行卡各自取較大': [{}, {
    before: w => w.use('ask'),
    upgraded: w => w.db.query('insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 5, 0)', [KEPT, U2, NEW]),
  }, [5, 1]],
  '成員列和扣卡紀錄已被自動接上搬到留下的編號：照樣補回 1／1': [{}, {
    before: w => w.use('ask'),
    upgraded: async w => { await w.follow(); assert.equal(await w.pidOf(), KEPT); assert.deepEqual(await w.logPids(), [KEPT]) },
  }, [1, 1]],
  '自動接上之後受邀者又發言、照預設重建又扣一張：取較大，留 9／3': [{}, {
    before: w => w.use('ask'),
    upgraded: async w => { await w.follow(); await w.say('再問一下'); assert.deepEqual(await w.cardsOf(KEPT), [9, 3]) },
  }, [9, 3]],
  '同一位夥伴舊版接手兩次、兩邊各被清一次：取較大 4／2，不會整支中止': [{}, {
    before: w => w.use('ask'),
    after: async w => {
      await w.db.exec(`
        insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values ('${NEW2}', '第三台', 'k4', 'bell-n2', 'member', '${T1}', '${U1}', 'active', '第三台');
        insert into relay.roster(node, name, engine) values ('${NEW2}', '第三台', 'claude');
        insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${GONE2}', '${T1}', '${NEW2}', '第三台');
        update relay.roster set seen_at = now() - interval '1 day';`)
      const g2 = await w.rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '第二群', p_ai: [`${NEW2}~第三台`] })
      await w.rpc('asn_relay_group_invite_create', {
        p_user: U1, p_node: P1, p_kind: 'room', p_room: g2.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c2'),
        p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 4, p_exec_cards: 2,
      })
      assert.equal((await w.rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c2') })).room_id, g2.id)
      assert.deepEqual(await w.cardsOf(GONE2), [4, 2])
      await w.succeed(NEW2, '第三台')
      assert.equal(await w.cardsOf(GONE2), null)
    },
  }, [4, 2]],
}
const NEW2 = 'nw2d5e', GONE2 = 'p_' + '3'.repeat(20)

test('#6923 實跑：舊版接手清掉的張數補回原數，寫到留下的編號', { skip }, async () => {
  for (const [name, [opt, prep, want]] of Object.entries(scenarios)) {
    const w = await world(opt)
    await useThenClose(w, async () => {
      await old(prep, opt)(w)
      assert.deepEqual(await w.cardsOf(KEPT), want, name)
      assert.equal(await w.pidOf(), KEPT, `${name}：成員列指回留下的編號`)
      assert.ok(!(await w.logPids()).includes(GONE), `${name}：扣卡紀錄指回留下的編號`)
    })
  }
})

test('#6923 實跑：最後一行換成 rollback 只列不改', { skip }, async () => {
  const w = await world()
  await useThenClose(w, async () => {
    await old({ before: w => w.use('ask') })(w, ONEOFF.replace(/\ncommit;\n$/, '\nrollback;\n'))
    assert.equal(await w.cardsOf(KEPT), null)
    assert.equal(await w.pidOf(), GONE)
    assert.deepEqual(await w.logPids(), [GONE])
  })
})

test('#6923 實跑：沒填上線時間就整支停下，什麼都不改', { skip }, async () => {
  const w = await world()
  await useThenClose(w, async () => {
    await w.use('ask')
    await w.succeed()
    await w.upgrade()
    await assert.rejects(w.db.exec(ONEOFF), /20261224460000_partner_succeed_rooms\.sql 部署到正式庫的時間/)
    await w.db.exec('rollback')
    assert.equal(await w.cardsOf(KEPT), null)
    assert.equal(await w.pidOf(), GONE)
  })
})

test('#6923 實跑：上線時間之後的新版接手不碰，撞號留在舊編號的扣卡紀錄不會被拿來多補', { skip }, async () => {
  const w = await world({ both: true, fresh: true })
  await useThenClose(w, async () => {
    await w.say('兩位都看一下', [KEY_NEW, KEY_OLD])
    assert.deepEqual([await w.cardsOf(GONE), await w.cardsOf(KEPT)], [[1, 1], [1, 1]])
    const fixedAt = await w.now()
    await w.succeed()
    await w.say('再問一下')
    assert.deepEqual(await w.cardsOf(KEPT), [0, 1])
    assert.deepEqual(await w.logPids(), [KEPT, GONE])
    await w.oneoff(ONEOFF, fixedAt)
    assert.deepEqual(await w.cardsOf(KEPT), [0, 1])
    assert.deepEqual(await w.logPids(), [KEPT, GONE])
  })
})

test('#6923 實跑：AI 移出再加回後才接手，邀請給的卡不自動補，列出來給人看', { skip }, async () => {
  const w = await world()
  await useThenClose(w, async () => {
    const results = await old({ before: w => w.removeReadd() })(w)
    assert.equal(await w.cardsOf(KEPT), null)
    const why = results.flatMap(r => r.rows).filter(r => r.why).map(r => [r.why, r.ask_cards, r.exec_cards])
    assert.deepEqual(why, [['邀請比 AI 這次加入群組早，可能是移出再加回，沒有自動補', 2, 1]])
  })
})

test('#6923 還原驗證：不寫回、或不認已被自動接上搬走的列，都補不回原數', { skip }, async () => {
  const insAt = ONEOFF.indexOf('insert into relay.ai_cards')
  const noWrite = ONEOFF.slice(0, insAt) + 'commit;\n'
  const noMoved = ONEOFF.replace(/\n\s+or \(m\.partner_id = g\.new_id [^\n]*\);\n/, ';\n').replace(/ or \(l\.ai_partner = g\.new_id [^\n]*\)\n/, '\n')
  assert.equal(noMoved.split('\n').length, ONEOFF.split('\n').length - 1)
  assert.notEqual(noMoved, ONEOFF)
  const [opt, prep] = scenarios['成員列和扣卡紀錄已被自動接上搬到留下的編號：照樣補回 1／1']
  for (const bad of [noWrite, noMoved]) {
    const w = await world(opt)
    await useThenClose(w, async () => {
      await old(prep, opt)(w, bad)
      assert.equal(await w.cardsOf(KEPT), null)
    })
  }
})

test('#6923 實跑：自動接上之後才接受的邀請不算進被清掉的，列出來給人看', { skip }, async () => {
  const w = await world({ acceptLater: true })
  await useThenClose(w, async () => {
    await w.succeed()
    await w.upgrade()
    await w.follow()
    await w.accept()
    await w.say('問一下')
    assert.deepEqual(await w.cardsOf(KEPT), [1, 1])
    const results = await w.oneoff(ONEOFF)
    assert.deepEqual(await w.cardsOf(KEPT), [1, 1])
    const why = results.flatMap(r => r.rows).filter(r => r.why).map(r => [r.why, r.ask_cards, r.exec_cards])
    assert.deepEqual(why, [['成員列已被自動接上搬走，邀請在接手之後才接受，分不出有沒有給到，沒有自動補', 2, 1]])
  })
})

async function sameNode(sessions) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${NEW}', '新電腦', 'k3', 'bell-n', 'member', '${T1}', '${U1}', 'active', '新電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${NEW}', '網站夥伴二號', 'claude'), ('${NEW}', '網站夥伴', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session) values
      ('${KEPT}', '${T1}', '${NEW}', '網站夥伴', ${sessions ? "'sessaaaa1'" : 'null'}), ('${GONE}', '${T1}', '${NEW}', '網站夥伴二號', ${sessions ? "'sessbbbb2'" : 'null'});`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const room = async (key, code, ask, exec) => {
    const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: code, p_ai: [key] })
    await rpc('asn_relay_group_invite_create', {
      p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(code),
      p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: ask, p_exec_cards: exec,
    })
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash(code) })).room_id, g.id)
    return g.id
  }
  const use = async (r, key, pid) => {
    const s = (await db.query(`select relay.room_append($1, $2, 'member', '問一下', $3::text[], 'human', false, $4) s`, [r, INVITEE, [key], U2])).rows[0].s
    return rpc('asn_relay_room_card_use', { p_node: NEW, p_partner_id: pid, p_room: r, p_seq: s, p_kind: 'ask', p_ask_default: 10, p_exec_default: 3 })
  }
  const cardsOf = async pid => (await db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [pid, U2])).rows.map(r => [r.ask_cards, r.exec_cards])[0] ?? null
  const succeed = async () => {
    await db.query(`update relay.roster set seen_at = now() - interval '1 day' where name = '網站夥伴'`)
    assert.deepEqual(await rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: P1, p_predecessor: KEPT, p_node: NEW, p_name: '網站夥伴二號' }), { ok: true, partner_id: KEPT })
  }
  const upgrade = async () => { for (const f of after) await db.exec(runnable(readMigration(f))) }
  const oneoff = () => db.exec(ONEOFF.replace('null::timestamptz', "'2999-01-01 00:00+00'::timestamptz"))
  return { db, room, use, cardsOf, succeed, upgrade, oneoff }
}

const rowsOf = results => results.flatMap(r => r.rows)

test('#6923 實跑：同一台電腦換視窗接手，留下編號自己的扣卡紀錄不會被當成舊編號的', { skip }, async () => {
  const w = await sameNode(true)
  await useThenClose(w, async () => {
    await w.room(`${NEW}~網站夥伴二號`, 'c2', 2, 1)
    const r1 = await w.room(`${NEW}~網站夥伴`, 'c1', 5, 1)
    await w.use(r1, `${NEW}~網站夥伴`, KEPT)
    await w.succeed()
    for (const i of [1, 2]) assert.equal((await w.use(r1, `${NEW}~網站夥伴`, KEPT)).remaining, 4 - i)
    assert.deepEqual(await w.cardsOf(KEPT), [2, 1])
    await w.upgrade()
    await w.oneoff()
    assert.deepEqual(await w.cardsOf(KEPT), [2, 1])
  })
})

test('#6923 實跑：同一台電腦換視窗接手、留下編號的成員列被改成同一把鍵，分不出來就不自動補，列出來給人看', { skip }, async () => {
  const w = await sameNode(false)
  await useThenClose(w, async () => {
    await w.room(`${NEW}~網站夥伴二號`, 'c2', 2, 1)
    const r1 = await w.room(`${NEW}~網站夥伴`, 'c1', 5, 1)
    await w.use(r1, `${NEW}~網站夥伴`, KEPT)
    await w.succeed()
    await w.upgrade()
    const why = rowsOf(await w.oneoff()).filter(r => r.why?.startsWith('同一台')).map(r => [r.why, r.ask_cards, r.exec_cards])
    assert.deepEqual(await w.cardsOf(KEPT), [4, 1])
    assert.deepEqual(why, [['同一台電腦換視窗接手，成員列已不指舊編號，分不出是誰的，沒有自動補', 5, 1]])
  })
})

test('#6923 實跑：受邀者帳號已不在，略過那個人並列出筆數，不會整支中止', { skip }, async () => {
  const w = await sameNode(true)
  await useThenClose(w, async () => {
    await w.room(`${NEW}~網站夥伴二號`, 'c2', 2, 1)
    await w.succeed()
    await w.upgrade()
    await w.db.query('delete from auth.users where id = $1', [U2])
    const skipped = rowsOf(await w.oneoff()).find(r => r.what === 'lost_6923 受邀者帳號已刪，不補')
    assert.equal(Number(skipped.n), 1)
  })
})

test('#6923 實跑：正式跑完會在張數紀錄留一筆「改成」，之後受邀者再用卡、有人再跑一次就停下，用掉的不會被補回', { skip }, async () => {
  const w = await world()
  await useThenClose(w, async () => {
    await old({ before: w => w.use('ask') })(w)
    assert.deepEqual(await w.cardsOf(KEPT), [1, 1])
    const marks = (await w.db.query("select card, action, remaining, ai_partner, member from relay.room_card_log where actor = 'oneoff-6923' order by card")).rows
    assert.deepEqual(marks, [
      { card: 'ask', action: 'set', remaining: 1, ai_partner: KEPT, member: INVITEE },
      { card: 'exec', action: 'set', remaining: 1, ai_partner: KEPT, member: INVITEE },
    ])
    await w.say('再問一下')
    assert.deepEqual(await w.cardsOf(KEPT), [0, 1])
    await assert.rejects(w.oneoff(ONEOFF), /已經正式跑過一次/)
    await w.db.exec('rollback')
    assert.deepEqual(await w.cardsOf(KEPT), [0, 1])
  })
})

test('#6923 實跑：先換成 rollback 看過名單，再正式跑一次照樣補得上', { skip }, async () => {
  const w = await world()
  await useThenClose(w, async () => {
    await old({ before: w => w.use('ask') })(w, ONEOFF.replace(/\ncommit;\n$/, '\nrollback;\n'))
    assert.equal(await w.cardsOf(KEPT), null)
    await w.oneoff(ONEOFF)
    assert.deepEqual(await w.cardsOf(KEPT), [1, 1])
  })
})
