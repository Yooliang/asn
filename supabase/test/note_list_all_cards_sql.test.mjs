import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222520000_note_list_all_cards.sql'
const PREV = '20261222500000_group_note_list_key.sql'
const FN = 'public.asn_relay_group_note_list'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = sql => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${FN}(`)
  assert.ok(i >= 0, FN)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}

test('#6060 靜態：以上一版為底改寫，回復檔換回上一版；不動權限與資料表', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && new RegExp(`create or replace function\\s+${FN.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1), PREV)
  assert.equal(fnOf(down), fnOf(readMigration(PREV)))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(sql, /\bgrant\b|\brevoke\b|drop |truncate|alter table|create table|delete from/i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const U3 = '33333333-3333-3333-3333-333333333333', U4 = '44444444-4444-4444-4444-444444444444'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const T3 = 'aaaaaaaa-0000-0000-0000-000000000003', T4 = 'aaaaaaaa-0000-0000-0000-000000000004'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'thr5d6', Q4 = 'fou7e8'
const PID = 'p_' + '1'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const AI = `${W1}~p01`, AI3 = `${Q3}~助手`
const hash = s => createHash('sha256').update(s).digest('hex')
const ALL = new RegExp(`${U1}|${U2}|${U3}|${U4}|~u:|~owner`)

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
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y'), ('${U4}', 'd@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '案主'), ('${T3}', '${U3}', '同事'), ('${T4}', '${U4}', '路人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '案主的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', '同事的電腦', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '電腦'),
      ('${Q4}', '路人的手機', 'k5', 'bell-q4', 'member', '${T4}', '${U4}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now()), ('${Q3}', '助手', 'claude', now());
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${W1}', 'p01'), ('${PID3}', '${T3}', '${Q3}', '助手');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [AI] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('n1'),
    p_invitee: null, p_perm: null, p_ai_note: '客戶', p_consent_version: null,
  })
  assert.ok((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: hash('n1') })).room_id)
  const join = (member, by, name, note = null, perm = null) => db.query("insert into relay.room_members(room_id, member, role, joined_via, invited_by, display_name, ai_note, perm) values ($1, $2, 'member', 'manual', $3, $4, $5, $6)", [g.id, member, by, name, note, perm])
  await join(`~u:${U3}`, U2, '同事', '老同事', 'view')
  await join(`~u:${U4}`, null, '路人')
  const notes = (user, node) => rpc('asn_relay_group_note_list', { p_user: user, p_node: node, p_room: g.id })
  const view = async tenant => (await db.query('select relay.room_members_view($1, $2::uuid) v', [g.id, tenant])).rows[0].v.filter(m => m.member_kind === 'human')
  return { db, g, notes, view, join }
}

const scenarios = {
  'AI 主人讀到群組裡每一位真人（不含自己）對自己 AI 剩幾張；鍵是成員清單那把、不露帳號編號': async w => {
    await w.db.query('insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 2, 0)', [PID, U3, W1])
    const mine = await w.notes(U1, PHN)
    assert.deepEqual(mine.notes.map(n => n.key), (await w.view(T1)).filter(m => !m.mine).map(m => m.key))
    assert.equal(mine.notes.length, 3)
    assert.ok(mine.notes.every(n => /^x:[0-9a-f-]{36}$/.test(n.key)), JSON.stringify(mine))
    assert.doesNotMatch(JSON.stringify(mine), ALL)
    assert.deepEqual(mine.notes.map(n => n.cards.map(c => [c.ai, c.partner_id, c.ask ?? null, c.exec ?? null])), [
      [[AI, PID, null, null]], [[AI, PID, 2, 0]], [[AI, PID, null, null]],
    ])
  },
  '身分備註與級別只給邀請人；別人邀的人只看得到名字與張數': async w => {
    const label = Object.fromEntries((await w.view(T1)).map(m => [m.key, m.name]))
    assert.deepEqual((await w.notes(U1, PHN)).notes.map(n => [label[n.key], n.invited_by_me, n.ai_note, n.perm]), [['案主', true, '客戶', null], ['同事', false, null, null], ['路人', false, null, null]])
    assert.deepEqual((await w.notes(U2, Q2)).notes.map(n => [n.name, n.invited_by_me, n.ai_note, n.perm, n.cards]), [['同事', true, '老同事', 'view', []]])
  },
  '自己在群組裡沒有 AI 時，只列自己邀的人': async w => {
    assert.deepEqual(await w.notes(U4, Q4), { notes: [] })
    assert.equal((await w.notes(U2, Q2)).notes.length, 1)
  },
  '別人帶進群的 AI 的主人也讀得到：群組建立者與其他人都列出、對他的 AI 剩幾張': async w => {
    await w.join(AI3, U3, '助手')
    await w.db.query('update relay.room_members set partner_id = $1 where room_id = $2 and member = $3', [PID3, w.g.id, AI3])
    const u3 = (await w.notes(U3, Q3)).notes
    const label = Object.fromEntries((await w.view(T3)).map(m => [m.key, m.name]))
    assert.deepEqual(u3.map(n => [label[n.key], n.invited_by_me, n.cards.map(c => c.partner_id)]), [['邀請人', false, [PID3]], ['案主', false, [PID3]], ['路人', false, [PID3]]])
    assert.doesNotMatch(JSON.stringify(u3), ALL)
  },
  '不是帳號成員鍵的真人（主人舊鍵 ~owner）不列，也不讓整支報錯': async w => {
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via, display_name) values ($1, '~owner', 'member', 'manual', '舊主人鍵')", [w.g.id])
    const u3 = await w.notes(U2, Q2)
    assert.deepEqual(u3.notes.map(n => n.name), ['同事'])
    assert.equal((await w.notes(U1, PHN)).notes.length, 3)
  },
  '已離開的人不列；拿別人的設備讀回 forbidden': async w => {
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `~u:${U4}`])
    assert.equal((await w.notes(U1, PHN)).notes.length, 2)
    assert.deepEqual(await w.notes(U1, Q2), { error: 'forbidden' })
  },
}

const run = async (sql, red) => {
  const reds = []
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(sql)))(fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (outcome === 'red') reds.push(name)
  }
  if (red) assert.deepEqual(reds.sort(), [...red].sort())
}

test('#6060 情境：AI 主人看每位真人剩幾張、身分備註只給邀請人', { skip }, async () => run(mig))

test('#6060 還原驗證：沒套這張（只列自己邀的人），別人邀的人看不到', { skip }, async () => {
  await run('', new Set(['不是帳號成員鍵的真人（主人舊鍵 ~owner）不列，也不讓整支報錯', 'AI 主人讀到群組裡每一位真人（不含自己）對自己 AI 剩幾張；鍵是成員清單那把、不露帳號編號', '身分備註與級別只給邀請人；別人邀的人只看得到名字與張數', '別人帶進群的 AI 的主人也讀得到：群組建立者與其他人都列出、對他的 AI 剩幾張', '已離開的人不列；拿別人的設備讀回 forbidden']))
})

test('#6060 還原驗證：身分備註不分邀請人一律回，別人邀的人的備註外流', { skip }, async () => {
  const cut = mig.replace("'ai_note', case when h.mine then h.ai_note end", "'ai_note', h.ai_note")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['身分備註與級別只給邀請人；別人邀的人只看得到名字與張數']))
})

test('#6060 還原驗證：級別不分邀請人一律回，別人邀的人的級別外流', { skip }, async () => {
  const cut = mig.replace("'perm', case when h.mine then h.perm end", "'perm', h.perm")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['身分備註與級別只給邀請人；別人邀的人只看得到名字與張數']))
})

test('#6060 還原驗證：不看自己有沒有 AI，沒 AI 的人也列出全部真人', { skip }, async () => {
  const cut = mig.replace('and (h.mine or exists (', 'and (true or exists (')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['不是帳號成員鍵的真人（主人舊鍵 ~owner）不列，也不讓整支報錯', '身分備註與級別只給邀請人；別人邀的人只看得到名字與張數', '自己在群組裡沒有 AI 時，只列自己邀的人']))
})

test('#6060 還原驗證：不排除自己，自己也被列進去', { skip }, async () => {
  const cut = mig.replace('     where h.user_id is distinct from p_user\n       and', '     where')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['不是帳號成員鍵的真人（主人舊鍵 ~owner）不列，也不讓整支報錯', 'AI 主人讀到群組裡每一位真人（不含自己）對自己 AI 剩幾張；鍵是成員清單那把、不露帳號編號', '身分備註與級別只給邀請人；別人邀的人只看得到名字與張數', '別人帶進群的 AI 的主人也讀得到：群組建立者與其他人都列出、對他的 AI 剩幾張', '已離開的人不列；拿別人的設備讀回 forbidden']))
})

test('#6060 還原驗證：不限帳號成員鍵，主人舊鍵 ~owner 也被列成一列', { skip }, async () => {
  const cut = mig.replace("m.left_at is null and m.member ~ '^~u:[0-9a-f-]{36}$') h", "m.left_at is null and (m.member like '~u:%' or m.member = '~owner')) h")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['不是帳號成員鍵的真人（主人舊鍵 ~owner）不列，也不讓整支報錯']))
})

test('#6060 回復檔：套完再回復，回到只列自己邀的人', { skip }, async () => {
  const w = await world(mig + '\n' + down)
  assert.deepEqual((await w.notes(U1, PHN)).notes.map(n => n.ai_note), ['客戶'])
})
