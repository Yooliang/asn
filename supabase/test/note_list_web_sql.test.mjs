import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222520000_note_list_all_cards.sql'
const FN = 'public.asn_relay_group_note_list'
const mig = readMigration(F)
const files = migrationFiles()

test('#6737 靜態：網頁放行時核對的是讀取函式的最新定義', () => {
  assert.equal(files.filter(f => new RegExp(`create or replace function\\s+${FN.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1), F)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const U3 = '33333333-3333-3333-3333-333333333333', U5 = '55555555-5555-5555-5555-555555555555'
const U6 = '66666666-6666-6666-6666-666666666666'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'thr5d6'
const PID = 'p_' + '1'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const AI = `${W1}~p01`, AI3 = `${Q3}~助手`
const S1 = 'bbbbbbbb-0000-4000-8000-000000000001', S5 = 'bbbbbbbb-0000-4000-8000-000000000005'
const hash = s => createHash('sha256').update(s).digest('hex')
const KEY = /^x:[0-9a-f-]{36}$/

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y'), ('${U5}', 'e@x.y'), ('${U6}', 'f@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '案主'), ('${T3}', '${U3}', '同事');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '案主的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${Q3}', '同事的電腦', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '電腦');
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
  let order = 0
  const join = (member, by, label, note = null, perm = null) => db.query("insert into relay.room_members(room_id, member, role, joined_via, invited_by, display_name, ai_note, perm, joined_at) values ($1, $2, 'member', 'manual', $3, $4, $5, $6, now() + make_interval(secs => $7))", [g.id, member, by, label, note, perm, ++order])
  await join(`~u:${U3}`, U2, '同事', '老同事', 'view')
  await join(`~u:${U6}`, U2, '沒有帳號空間的人', '私下備註', 'view')
  await join(`~u:${U5}`, U1, '網頁訪客', '網頁上認識')
  await join(AI3, U3, '助手')
  await db.query('update relay.room_members set partner_id = $1 where room_id = $2 and member = $3', [PID3, g.id, AI3])
  const webNode = async (user, session) => {
    const t = await rpc('asn_relay_web_touch', { p_user: user, p_session: session, p_device_hash: hash(session), p_label: '瀏覽器', p_create: true })
    assert.ok(t.node?.id, JSON.stringify(t))
    return t.node.id
  }
  const notes = (user, node) => rpc('asn_relay_group_note_list', { p_user: user, p_node: node, p_room: g.id })
  return { db, g, notes, webNode }
}

const ids = r => [U1, U2, U3, U5, U6, T1, T2, T3, Q2, Q3, PID3, AI3, '~u:', '~owner'].filter(s => JSON.stringify(r).includes(s))

const scenarios = {
  '網頁節點讀得到：每列的鍵都是成員清單那把，整份回應不含帳號、帳號空間、別人的節點與 AI': async w => {
    const web = await w.webNode(U1, S1)
    const r = await w.notes(U1, web)
    assert.equal(r.error, undefined, JSON.stringify(r))
    assert.equal(r.notes.length, 4)
    assert.ok(r.notes.every(n => KEY.test(n.key)), JSON.stringify(r))
    assert.deepEqual(ids(r), [])
    assert.ok(!JSON.stringify(r).includes(web))
  },
  '網頁讀到的和手機讀到的一樣': async w => {
    assert.deepEqual(await w.notes(U1, await w.webNode(U1, S1)), await w.notes(U1, PHN))
  },
  '別人邀的人身分備註與級別一律空，只有自己邀的人帶身分備註': async w => {
    const r = await w.notes(U1, await w.webNode(U1, S1))
    assert.deepEqual(r.notes.map(n => [n.name, n.invited_by_me, n.ai_note, n.perm]), [
      ['案主', true, '客戶', null], ['同事', false, null, null], ['沒有帳號空間的人', false, null, null], ['網頁訪客', true, '網頁上認識', null],
    ])
    assert.ok(!/老同事|私下備註|"view"/.test(JSON.stringify(r)), JSON.stringify(r))
  },
  '只列自己 AI 的張數，別人帶進來的 AI 不出現': async w => {
    await w.db.query('insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 2, 0), ($4, $2, $5, 7, 7)', [PID, U2, W1, PID3, Q3])
    const r = await w.notes(U1, await w.webNode(U1, S1))
    assert.deepEqual(r.notes.map(n => n.cards.map(c => [c.ai, c.partner_id])), Array(4).fill([[AI, PID]]))
    assert.deepEqual(r.notes.map(n => n.cards[0].ask ?? null), [2, null, null, null])
  },
  '只用網頁登入、群組裡沒有自己 AI 的人：只列自己邀的人，這裡是空的': async w => {
    assert.deepEqual(await w.notes(U5, await w.webNode(U5, S5)), { notes: [] })
  },
  '拿別人的網頁節點讀回 forbidden': async w => {
    assert.deepEqual(await w.notes(U2, await w.webNode(U1, S1)), { error: 'forbidden' })
  },
}

const run = async (sql, red) => {
  const reds = []
  for (const [label, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(sql)))(fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${label}：${e.message}`
      throw e
    })
    if (outcome === 'red') reds.push(label)
  }
  if (red) assert.deepEqual(reds.sort(), [...red].sort())
}
const cut = (from, to) => {
  const sql = mig.replace(from, to)
  assert.notEqual(sql, mig, from)
  return sql
}
const NO_IDS = '網頁節點讀得到：每列的鍵都是成員清單那把，整份回應不含帳號、帳號空間、別人的節點與 AI'
const NOTES = '別人邀的人身分備註與級別一律空，只有自己邀的人帶身分備註'
const MINE = '只列自己 AI 的張數，別人帶進來的 AI 不出現'

test('#6737 情境：網頁路線讀成員張數不露帳號編號、別人邀的人備註與級別空、只列自己 AI', { skip }, async () => run(''))

test('#6737 還原驗證：鍵不換成員清單那把，帳號編號外流', { skip }, async () => {
  await run(cut("relay.room_ext_key(p_room, h.member, v_reader, v_rt)", 'h.member'), new Set([NO_IDS]))
})

test('#6737 還原驗證：讀的人沒有帳號空間時，沒有帳號空間的成員露出原始鍵', { skip }, async () => {
  await run(cut('v_reader := relay.member_tenant(v_me, v_rt);', 'v_reader := null;'), new Set([NO_IDS]))
})

test('#6737 還原驗證：身分備註不分邀請人一律回', { skip }, async () => {
  await run(cut("'ai_note', case when h.mine then h.ai_note end", "'ai_note', h.ai_note"), new Set([NOTES]))
})

test('#6737 還原驗證：級別不分邀請人一律回', { skip }, async () => {
  await run(cut("'perm', case when h.mine then h.perm end", "'perm', h.perm"), new Set([NOTES]))
})

test('#6737 還原驗證：張數不限自己的 AI，別人的 AI 也列出', { skip }, async () => {
  await run(cut("\n                          and relay.ai_owner(split_part(x.member, '~', 1)) = p_user) a", ') a'), new Set([NO_IDS, MINE]))
})
