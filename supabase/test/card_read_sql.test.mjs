import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222120000_card_read.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const fnOf = (sql, head) => {
  const i = sql.indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  const open = sql.indexOf('$function$', i)
  return code(sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length))
}
const lastDefiner = head => files.filter(f => f < F && readMigration(f).includes(`create or replace function ${head}(`)).at(-1)
const FNS = ['public.asn_relay_group_read', 'public.asn_relay_group_note_list']

test('#5898 靜態：兩支以最後一版為底、只多帶張數；新的兩個小函式不開給外部；回復檔換回原樣並拿掉小函式', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > '20261222110000_room_card_use.sql')
  for (const head of FNS) {
    const prev = fnOf(readMigration(lastDefiner(head)), head)
    assert.equal(fnOf(down, head), prev, head)
    const now = fnOf(mig, head)
    assert.notEqual(now, prev, head)
    const removed = prev.split('\n').filter(l => !now.split('\n').includes(l))
    assert.ok(removed.length <= 1, `${head} 只改一行：${removed.join(' / ')}`)
    assert.match(now, /room_card_left/, head)
  }
  assert.doesNotMatch(mig, /function relay\.room_reader_perm\(/, '張數不再塞進權限那支')
  for (const sig of ['relay.room_card_ais(text, text)', 'relay.room_card_left(text, text, text)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a', WEB3 = 'webu3c', R3 = 'thr5d6'
const hash = s => createHash('sha256').update(s).digest('hex')
const INVITEE = `~u:${U2}`
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)

async function world(sql = mig) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via) values
      ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login'),
      ('${WEB3}', 'LINE', 'web:y', 'bell-web3', 'web', 'member', 'LINE', 'active', '${T3}', '${U3}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [`${W1}~網站夥伴`, `${W1}~另一位`] })
  const invite = (c, perm) => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: perm, p_ai_note: null, p_consent_version: perm === 'view' ? null : '2993-v9', p_ask_cards: perm === 'view' ? null : 10, p_exec_cards: perm === 'view' ? null : 3,
  })
  await invite('c1', 'ask')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  await invite('c3', 'view')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })).room_id, g.id)
  await db.query("select relay.room_append($1, $2, 'member', '問一下', array[$3, $5]::text[], 'human', false, $4)", [g.id, INVITEE, `${W1}~網站夥伴`, U2, `${W1}~另一位`])
  const read = (node, agent, signed) => rpc('asn_relay_group_read', {
    p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: signed,
  })
  const notes = user => rpc('asn_relay_group_note_list', { p_user: user, p_node: user === U1 ? P1 : WEB3, p_room: g.id })
  const setCards = (ask, exec, partner = PID) => db.query(`insert into relay.room_cards (room_id, member, ai_node, ai_partner, ask_cards, exec_cards) values ($1, $2, $3, $4, $5, $6)
    on conflict (room_id, member, ai_node, ai_partner) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [g.id, INVITEE, W1, partner, ask, exec])
  return { db, g, read, notes, setCards }
}

const lastFromInvitee = r => r.messages.filter(m => m.from_kind === 'human' && m.body === '問一下').at(-1)
const byName = list => Object.fromEntries((list ?? []).map(c => [c.name, [c.ask, c.exec]]))
const pair = m => [m.from_ask_cards, m.from_exec_cards]

const scenarios = {
  '受邀者讀自己對每個 AI 各剩幾張；沒用過的是起始張數': async w => {
    const mc = (await w.read(WEB, null, U2)).my_cards
    assert.equal(mc.length, 2)
    assert.ok(mc.every(c => typeof c.ai === 'string' && c.ai.length > 0), JSON.stringify(mc))
    assert.deepEqual(byName(mc), { 網站夥伴: [10, 3], 另一位: [10, 3] })
  },
  '某個 AI 扣過以後只有它那一列變，另一個 AI 還是自己的張數': async w => {
    await w.setCards(7, 0)
    assert.deepEqual(byName((await w.read(WEB, null, U2)).my_cards), { 網站夥伴: [7, 0], 另一位: [10, 3] })
    assert.deepEqual(byName((await w.notes(U1)).notes.find(n => n.member === INVITEE).cards), { 網站夥伴: [7, 0], 另一位: [10, 3] })
    assert.deepEqual(pair(lastFromInvitee(await w.read(W1, '網站夥伴', null))), [7, 0])
    assert.deepEqual(pair(lastFromInvitee(await w.read(W1, '另一位', null))), [10, 3])
  },
  '只看的受邀者沒有張數；主人與 AI 讀不到 my_cards': async w => {
    assert.equal((await w.read(WEB3, null, U3)).my_cards, undefined)
    assert.equal((await w.read(P1, null, U1)).my_cards, undefined)
    assert.equal((await w.read(W1, '網站夥伴', null)).my_cards, undefined)
  },
  '邀請人讀得到他邀的人對每個 AI 的張數與 AI 的夥伴代號，群組裡別的成員讀不到': async w => {
    const mine = (await w.notes(U1)).notes.find(n => n.member === INVITEE)
    assert.deepEqual([mine.ask_cards, mine.exec_cards], [10, 3], '起始張數')
    assert.deepEqual(mine.cards.map(c => [c.ai, c.name, c.partner_id, c.ask, c.exec]).sort((a, b) => a[2].localeCompare(b[2])),
      [[`${W1}~網站夥伴`, '網站夥伴', PID, 10, 3], [`${W1}~另一位`, '另一位', PID2, 10, 3]])
    assert.equal((await w.notes(U1)).notes.find(n => n.member === `~u:${U3}`).cards, null, '只看的人沒有卡片')
    assert.deepEqual((await w.notes(U3)).notes, [])
  },
  '邀請人的 AI 在那則信上看得到自己那一份，而且是讀取當下的值': async w => {
    assert.deepEqual(pair(lastFromInvitee(await w.read(W1, '網站夥伴', null))), [10, 3])
    await w.setCards(4, 1)
    assert.deepEqual(pair(lastFromInvitee(await w.read(W1, '網站夥伴', null))), [4, 1])
  },
  '不是邀請人的設備讀不到張數，受邀者的清單也不列它': async w => {
    await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [w.g.id, `${R3}~路人AI`])
    const m = lastFromInvitee(await w.read(R3, '路人AI', null))
    assert.ok(m, '別人的 AI 也讀得到這則')
    assert.equal(m.from_ask_cards, undefined)
    assert.equal(m.from_exec_cards, undefined)
    assert.deepEqual(Object.keys(byName((await w.read(WEB, null, U2)).my_cards)).sort(), ['另一位', '網站夥伴'])
  },
  '沒有夥伴編號的 AI 不列出（它扣不了也補不了）': async w => {
    await w.db.query('delete from relay.partners where partner_id = $1', [PID2])
    await w.db.query('update relay.room_members set partner_id = null where room_id = $1 and member = $2', [w.g.id, `${W1}~另一位`])
    assert.deepEqual(Object.keys(byName((await w.read(WEB, null, U2)).my_cards)), ['網站夥伴'])
    assert.deepEqual(byName((await w.notes(U1)).notes.find(n => n.member === INVITEE).cards), { 網站夥伴: [10, 3] })
    assert.equal(lastFromInvitee(await w.read(W1, '另一位', null)).from_ask_cards, undefined)
  },
  '離開群組的 AI 不再列出': async w => {
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `${W1}~另一位`])
    assert.deepEqual(Object.keys(byName((await w.read(WEB, null, U2)).my_cards)), ['網站夥伴'])
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await fn(await world(sql)).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}

test('#5898 實跑：受邀者、邀請人、邀請人的 AI 各讀得到張數，別人讀不到', { skip }, async () => {
  await run(mig)
})

test('#5898 還原驗證：拿掉「只算邀請人的 AI」，別人的設備那條會紅', { skip }, async () => {
  const cut = mig.replace("\n     and public.asn_user_owns_node(m.invited_by, split_part(a.member, '~', 1))", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['不是邀請人的設備讀不到張數，受邀者的清單也不列它']))
})

test('#5898 還原驗證：餘額不分 AI（同一台電腦的列互相套用），只有一個 AI 扣過那條會紅', { skip }, async () => {
  const cut = mig.replace(' and c.ai_partner = coalesce(a.partner_id, relay.room_member_partner(a.member))', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['某個 AI 扣過以後只有它那一列變，另一個 AI 還是自己的張數']))
})

test('#5898 還原驗證：受邀者那份拿掉「只讀自己那一列」，只看的受邀者那條會紅', { skip }, async () => {
  const cut = mig.replace(' and m.member = v_key and ', ' and ')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只看的受邀者沒有張數；主人與 AI 讀不到 my_cards']))
})

test('#5898 還原驗證：沒套本 migration 時，讀得到張數的情境會紅', { skip }, async () => {
  await run('', new Set(['受邀者讀自己對每個 AI 各剩幾張；沒用過的是起始張數', '某個 AI 扣過以後只有它那一列變，另一個 AI 還是自己的張數',
    '邀請人讀得到他邀的人對每個 AI 的張數與 AI 的夥伴代號，群組裡別的成員讀不到', '邀請人的 AI 在那則信上看得到自己那一份，而且是讀取當下的值',
    '不是邀請人的設備讀不到張數，受邀者的清單也不列它', '離開群組的 AI 不再列出', '沒有夥伴編號的 AI 不列出（它扣不了也補不了）']))
})

test('#5898 還原驗證：拿掉「要有夥伴編號」，沒編號的 AI 那條會紅', { skip }, async () => {
  const cut = mig.replace("\n     and coalesce(a.partner_id, relay.room_member_partner(a.member)) is not null", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['沒有夥伴編號的 AI 不列出（它扣不了也補不了）']))
})
