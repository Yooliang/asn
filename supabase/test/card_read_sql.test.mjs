import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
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

test('#5898 靜態：兩支以最後一版為底、多帶張數；新的兩個小函式不開給外部；回復檔換回原樣並拿掉小函式', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(F > '20261222110000_room_card_use.sql')
  for (const head of FNS) {
    const prev = fnOf(readMigration(lastDefiner(head)), head)
    assert.equal(fnOf(down, head), prev, head)
    const now = fnOf(mig, head)
    assert.notEqual(now, prev, head)
    assert.match(now, /ai_card_left/, head)
  }
  assert.doesNotMatch(mig, /function relay\.room_reader_perm\(/, '張數不再塞進權限那支')
  for (const sig of ['relay.room_card_ais(text, uuid)', 'relay.ai_card_left(text, text, uuid)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  assert.doesNotMatch(code(mig), /\b(10|99)\b/, '預設張數只在 Edge')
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
  const invite = c => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: P1, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: 'ask', p_ai_note: null, p_consent_version: '2993-v9', p_ask_cards: 10, p_exec_cards: 3,
  })
  await invite('c1')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash('c1') })).room_id, g.id)
  await invite('c3')
  assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U3, p_node: WEB3, p_code_hash: hash('c3') })).room_id, g.id)
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, `${R3}~路人AI`])
  await db.query("select relay.room_append($1, $2, 'member', '問一下', array[$3, $5, $6]::text[], 'human', false, $4)", [g.id, INVITEE, `${W1}~網站夥伴`, U2, `${W1}~另一位`, `${R3}~路人AI`])
  await db.query("select relay.room_append($1, $2, 'member', '我是阿凱', array[$3]::text[], 'human', false, $4)", [g.id, `~u:${U3}`, `${R3}~路人AI`, U3])
  const read = (node, agent, signed) => rpc('asn_relay_group_read', {
    p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: signed,
  })
  const notes = user => rpc('asn_relay_group_note_list', { p_user: user, p_node: user === U1 ? P1 : WEB3, p_room: g.id })
  const setCards = (ask, exec, partner = PID) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [partner, U2, W1, ask, exec])
  return { db, g, read, notes, setCards }
}

const lastFromInvitee = r => r.messages.filter(m => m.from_kind === 'human' && m.body === '問一下').at(-1)
const fromOwner = r => r.messages.filter(m => m.from_kind === 'human' && m.body === '我是阿凱').at(-1)
const byName = list => Object.fromEntries((list ?? []).map(c => [c.name, [c.ask, c.exec]]))
const pair = m => [m.from_ask_cards, m.from_exec_cards]
const names = list => Object.keys(byName(list)).sort()

const scenarios = {
  '受邀者讀到群組裡每個別人的 AI 各剩幾張；還沒建立、主人也沒設預設的回空（Edge 補預設）': async w => {
    const mc = (await w.read(WEB, null, U2)).my_cards
    assert.ok(mc.every(c => typeof c.ai === 'string' && c.ai.length > 0), JSON.stringify(mc))
    assert.deepEqual(byName(mc), { 網站夥伴: [10, 3], 另一位: [10, 3], 路人AI: [null, null] })
  },
  'AI 主人帳號上設了預設：還沒建立的讀到主人的預設': async w => {
    await w.db.query('update relay.tenants set card_ask_default = 4, card_exec_default = 0 where id = $1', [T3])
    assert.deepEqual(byName((await w.read(WEB, null, U2)).my_cards).路人AI, [4, 0])
    assert.deepEqual(pair(lastFromInvitee(await w.read(R3, '路人AI', null))), [4, 0])
  },
  '某個 AI 扣過以後只有它那一份變，另一個 AI 還是自己的張數': async w => {
    await w.setCards(7, 0)
    assert.deepEqual(byName((await w.read(WEB, null, U2)).my_cards), { 網站夥伴: [7, 0], 另一位: [10, 3], 路人AI: [null, null] })
    assert.deepEqual(byName((await w.notes(U1)).notes.find(n => n.member === INVITEE).cards), { 網站夥伴: [7, 0], 另一位: [10, 3] })
    assert.deepEqual(pair(lastFromInvitee(await w.read(W1, '網站夥伴', null))), [7, 0])
    assert.deepEqual(pair(lastFromInvitee(await w.read(W1, '另一位', null))), [10, 3])
  },
  'AI 主人自己讀：自己的 AI 不列（不限）；AI 讀主人自己的話沒有張數': async w => {
    assert.deepEqual(names((await w.read(WEB3, null, U3)).my_cards), ['另一位', '網站夥伴'].sort())
    assert.deepEqual(names((await w.read(P1, null, U1)).my_cards), ['路人AI'])
    const own = fromOwner(await w.read(R3, '路人AI', null))
    assert.ok(own, '讀得到阿凱那則')
    assert.equal('from_ask_cards' in own, false)
    assert.equal((await w.read(W1, '網站夥伴', null)).my_cards, undefined, 'AI 讀時沒有 my_cards')
  },
  '邀請人讀得到他邀的人對自己每個 AI 的張數與夥伴代號，群組裡別的成員讀不到': async w => {
    const mine = (await w.notes(U1)).notes.find(n => n.member === INVITEE)
    assert.deepEqual(mine.cards.map(c => [c.ai, c.name, c.partner_id, c.ask, c.exec]).sort((a, b) => a[2].localeCompare(b[2])),
      [[`${W1}~網站夥伴`, '網站夥伴', PID, 10, 3], [`${W1}~另一位`, '另一位', PID2, 10, 3]])
    assert.equal('ask_cards' in mine, false, '成員列不再記張數')
    assert.deepEqual((await w.notes(U3)).notes, [])
  },
  '別人的 AI 讀到問話的人對它自己剩幾張': async w => {
    assert.deepEqual(pair(lastFromInvitee(await w.read(R3, '路人AI', null))), [null, null])
    await w.db.query("insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 1, 2)", [PID3, U2, R3])
    assert.deepEqual(pair(lastFromInvitee(await w.read(R3, '路人AI', null))), [1, 2])
  },
  '沒有夥伴編號的 AI 不列出（它扣不了也補不了）': async w => {
    await w.db.query('delete from relay.partners where partner_id = $1', [PID2])
    await w.db.query('update relay.room_members set partner_id = null where room_id = $1 and member = $2', [w.g.id, `${W1}~另一位`])
    assert.deepEqual(names((await w.read(WEB, null, U2)).my_cards), ['網站夥伴', '路人AI'].sort())
    assert.deepEqual(names((await w.notes(U1)).notes.find(n => n.member === INVITEE).cards), ['網站夥伴'])
  },
  '離開群組的 AI 不再列出': async w => {
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `${W1}~另一位`])
    assert.deepEqual(names((await w.read(WEB, null, U2)).my_cards), ['網站夥伴', '路人AI'].sort())
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(sql)))(fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}

test('#5898 實跑：人對每個別人的 AI 讀得到剩幾張；AI 讀問話的人對它剩幾張；主人自己的 AI 不列', { skip }, async () => {
  await run(mig)
})

test('#5898 還原驗證：拿掉「不列 AI 主人自己的 AI」，主人自己讀那條會紅', { skip }, async () => {
  const cut = mig.replace("\n     and relay.ai_owner(split_part(a.member, '~', 1)) is distinct from p_user", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['AI 主人自己讀：自己的 AI 不列（不限）；AI 讀主人自己的話沒有張數']))
})

test('#5898 還原驗證：不看主人帳號上的預設，主人設了預設那條會紅', { skip }, async () => {
  const cut = mig.replace("jsonb_build_object('ask', coalesce(c.ask_cards, t.card_ask_default), 'exec', coalesce(c.exec_cards, t.card_exec_default))", "jsonb_build_object('ask', c.ask_cards, 'exec', c.exec_cards)")
  assert.notEqual(cut, mig)
  await run(cut, new Set(['AI 主人帳號上設了預設：還沒建立的讀到主人的預設']))
})

test('#5898 還原驗證：拿掉「要有夥伴編號」，沒編號的 AI 那條會紅', { skip }, async () => {
  const cut = mig.replace('\n     and coalesce(a.partner_id, relay.room_member_partner(a.member)) is not null', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['沒有夥伴編號的 AI 不列出（它扣不了也補不了）']))
})

test('#5898 還原驗證：沒套本 migration 時，讀得到張數的情境都會紅', { skip }, async () => {
  await run('', new Set(Object.keys(scenarios)))
})
