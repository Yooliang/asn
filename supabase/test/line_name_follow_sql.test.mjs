import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261226493000_line_name_follow.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const HOST = '11111111-1111-4111-8111-111111111111', GUEST = '22222222-2222-4222-8222-222222222222'
const LINE = 'U' + 'a'.repeat(32)
const hash = s => createHash('sha256').update(s).digest('hex')
const signature = 'asn_relay_line_name_follow(uuid, text)'

async function boot(upTo) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  await db.exec('alter table auth.users add column raw_user_meta_data jsonb')
  for (const f of upTo) await db.exec(runnable(readMigration(f)))
  return db
}
let applied = null
async function allApplied() {
  applied ??= boot(files).then(db => db.dumpDataDir('none'))
  return track(new PGlite({ loadDataDir: await applied }))
}

async function world(db, first = '小美') {
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const bootstrap = (user, name) => rpc('asn_account_bootstrap', { p_user: user, p_email: null, p_name: name })
  await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, 'host@x.y', '{}'), ($2, 'line-g@line.invalid', $3)`, [HOST, GUEST, first ? { full_name: first } : {}])
  await rpc('asn_relay_line_identity_bind', { p_line_user_id: LINE, p_user_id: GUEST, p_auth_email: 'line-g@line.invalid', p_consent_version: '4409-v1' })
  await bootstrap(HOST, '主人')
  await bootstrap(GUEST, first)
  for (const [node, user] of [['hostpc01', HOST], ['guest001', GUEST]]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine)
      select $1::text, '手機', $1::text, 'bell-' || $1::text, 'member', t.id, $2::uuid, 'active', '手機' from relay.tenants t where t.owner_user = $2::uuid`, [node, user])
  }
  for (const name of ['客服群', '第二群']) {
    const g = await rpc('asn_relay_group_create', { p_user: HOST, p_node: 'hostpc01', p_name: name, p_ai: [] })
    await rpc('asn_relay_group_invite_create', {
      p_user: HOST, p_node: 'hostpc01', p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(name),
      p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null,
    })
    const joined = await rpc('asn_relay_group_invite_accept', { p_user: GUEST, p_node: 'guest001', p_code_hash: hash(name) })
    assert.equal(joined.error, undefined)
  }
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0]
  return {
    db, rpc,
    login: async name => { await bootstrap(GUEST, name); return rpc('asn_relay_line_name_follow', { p_user_id: GUEST, p_line_name: name }) },
    rename: name => rpc('asn_account_name', { p_user: GUEST, p_name: name }),
    account: async () => (await one('select owner_name n from relay.tenants where owner_user = $1', [GUEST])).n,
    last: async () => (await one('select line_name n from relay.line_identities where user_id = $1', [GUEST])).n,
    rooms: async (user = GUEST) => (await db.query('select relay.room_display_name(m.room_id, m.member) n from relay.room_members m join relay.rooms r on r.id = m.room_id where m.user_id = $1 order by r.created_at', [user])).rows.map(r => r.n),
  }
}

test('#8152 靜態：只授權 service_role；時間戳只有一支；回復檔拿掉函式與欄位', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.ok(mig.includes(`revoke all on function public.${signature} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.${signature} to service_role;`))
  assert.ok(down.includes(`drop function if exists public.${signature};`))
  assert.ok(down.includes('drop column if exists line_name;'))
})

test('#8152 實跑：LINE 改名後再打開，帳號名與每個群組看到的都是新名字，別人的名字不動；再改一次照樣跟', { skip }, async () => {
  const w = await world(await allApplied())
  assert.deepEqual(await w.login('小美'), { changed: false })
  assert.deepEqual(await w.rooms(), ['小美', '小美'])
  assert.deepEqual(await w.login('陳美玲（會計）'), { changed: true })
  assert.deepEqual([await w.account(), await w.rooms()], ['陳美玲（會計）', ['陳美玲（會計）', '陳美玲（會計）']])
  assert.deepEqual(await w.login('Mei'), { changed: true })
  assert.deepEqual([await w.account(), await w.rooms(), await w.rooms(HOST)], ['Mei', ['Mei', 'Mei'], ['主人', '主人']])
})

test('#8152 實跑：自己另外取過的名字不會被蓋；取的剛好和後來的 LINE 名字一樣也不會', { skip }, async () => {
  const w = await world(await allApplied())
  await w.login('小美')
  await w.rename('美玲')
  const rooms = await w.rooms()
  for (const name of ['陳美玲（會計）', '美玲', '阿美', '美玲姊']) {
    assert.deepEqual(await w.login(name), { changed: false }, name)
    assert.deepEqual([await w.account(), await w.rooms()], ['美玲', rooms], name)
  }
})

test('#8152 實跑：自己把名字改回現在的 LINE 名字，之後又跟著變', { skip }, async () => {
  const w = await world(await allApplied())
  await w.login('小美')
  await w.rename('美玲')
  await w.login('阿美')
  await w.rename('阿美')
  assert.deepEqual(await w.login('美美'), { changed: true })
  assert.equal(await w.account(), '美美')
})

test('#8152 實跑：某個群組裡和帳號名不同的名字不動', { skip }, async () => {
  const w = await world(await allApplied())
  await w.login('小美')
  await w.db.query(`update relay.room_members m set display_name = '社長' from relay.rooms r where r.id = m.room_id and r.name = '第二群' and m.user_id = $1`, [GUEST])
  await w.login('Mei')
  assert.deepEqual((await w.rooms()).sort(), ['Mei', '社長'])
})

test('#8152 實跑：沒有紀錄的舊帳號，和這次一樣就開始跟；分不出來的先不蓋、從這次開始記；還是預設名的換成 LINE 名字', { skip }, async () => {
  const forget = w => w.db.exec('update relay.line_identities set line_name = null')
  const same = await world(await allApplied())
  await forget(same)
  assert.deepEqual(await same.login('小美'), { changed: false })
  assert.deepEqual(await same.login('Mei'), { changed: true })

  const unsure = await world(await allApplied())
  await forget(unsure)
  for (const name of ['Mei', 'Mei2']) {
    assert.deepEqual(await unsure.login(name), { changed: false })
    assert.deepEqual([await unsure.account(), await unsure.last()], ['小美', name])
  }

  const blank = await world(await allApplied(), null)
  assert.equal(await blank.account(), '朋友')
  assert.deepEqual(await blank.login('小美'), { changed: true })
  assert.deepEqual([await blank.account(), await blank.rooms()], ['小美', ['小美', '小美']])
})

test('#8152 實跑：很長、全是表情的照帳號名的規則；空的不動；格式不對、沒綁 LINE 的不寫', { skip }, async () => {
  const w = await world(await allApplied())
  await w.login('小美')
  const long = '長'.repeat(39) + ' 尾巴'
  for (const [name, want] of [['😀🎉', '😀🎉'], [long, '長'.repeat(39)], ['  Mei  ', 'Mei']]) {
    assert.deepEqual(await w.login(name), { changed: true }, name)
    assert.deepEqual([await w.account(), await w.last(), (await w.rooms())[0]], [want, want, want], name)
  }
  for (const name of [null, '', '   ']) assert.deepEqual(await w.login(name), { changed: false }, String(name))
  assert.deepEqual([await w.account(), await w.last()], ['Mei', 'Mei'])
  const follow = (user, name) => w.rpc('asn_relay_line_name_follow', { p_user_id: user, p_line_name: name })
  assert.deepEqual(await follow(GUEST, 'a\u0007b'), { error: 'bad_request' })
  assert.deepEqual(await follow(null, '小美'), { error: 'bad_request' })
  assert.deepEqual(await follow(HOST, '小美'), { changed: false })
  assert.deepEqual([await w.account(), await w.rooms(HOST)], ['Mei', ['主人', '主人']])
})

test('#8152 遷移：從建帳號時 LINE 帶來的名字補紀錄，沒改過名的接著跟、自己改過的不蓋；回復檔套得上', { skip }, async () => {
  for (const [own, want] of [[null, '新名字'], ['美玲', '美玲']]) {
    const w = await world(await boot(files.filter(f => f < F)))
    if (own) await w.rename(own)
    await w.db.exec(runnable(mig))
    assert.deepEqual([await w.last(), await w.account()], ['小美', own ?? '小美'])
    await w.login('新名字')
    assert.equal(await w.account(), want)
    if (!own) continue
    await w.db.exec(runnable(down))
    await assert.rejects(w.login('小美'), /does not exist/)
    await assert.rejects(w.last(), /line_name/)
  }
})
