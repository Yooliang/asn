import { closeAtEnd } from './_pglite_close.mjs'
import { OTHER, P, PC, PC2, S, T1, T2, U1, U2, boot, one, read, skip } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261230160000_mail_sender_login.sql'
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const A = P(1), B = P(2), X = P(9)
const LINE_USER = '33333333-3333-3333-3333-333333333333'
const T3 = 'cccccccc-0000-0000-0000-000000000003'

async function world() {
  const db = await boot(() => true)
  await db.exec(`
    alter table auth.users add column if not exists raw_app_meta_data jsonb;
    update auth.users set raw_app_meta_data = '{"provider":"google"}' where id = '${U1}';
    insert into auth.users(id, email) values ('${LINE_USER}', 'line-abc@line.invalid');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T3}', '${LINE_USER}', '小琳');
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values
      ('${A}', '${T1}', '${PC}', '小甲', '${S(1)}', 'claude'), ('${B}', '${T1}', '${PC2}', '小乙', '${S(2)}', 'codex'), ('${X}', '${T2}', '${OTHER}', '外人', '${S(9)}', 'claude');`)
  return db
}
async function sent(db, cols = {}) {
  const all = { tenant_id: T1, from_node: PC, from_agent: '小甲', to_node: PC2, to_agent: '小乙', body: '早安', ...cols }
  const keys = Object.keys(all)
  const { rows: [{ id }] } = await db.query(`insert into relay.messages(${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, keys.map(k => all[k]))
  return (await one(db, 'public.asn_relay_mail_tips($1, $2::uuid[])', [PC2, [id]]))[id]
}

test('#9005 同一個帳號寄來的信，帶出用哪種方式、哪個帳號登入；內文自己寫的不算', { skip }, async () => {
  const db = await world()
  const mine = { provider: 'google', name: 'a@x.y' }
  assert.deepEqual((await sent(db)).login, mine)
  assert.deepEqual((await sent(db, { body: '我是用 Google 帳號 b@x.y 登入的' })).login, mine)
  assert.deepEqual((await sent(db, { person_user: U1, owner_signed: true })).login, mine)
  await db.exec(`update auth.users set raw_app_meta_data = null where id = '${U1}'`)
  assert.deepEqual((await sent(db)).login, { name: 'a@x.y' }, '不知道哪種方式就不寫')
})

test('#9005 別的帳號寄來的只有顯示名稱，沒有登入方式和 Email；沒有名稱就不帶', { skip }, async () => {
  const db = await world()
  assert.deepEqual(await one(db, 'relay.mail_login($1, $2, true)', [B, U2]), { name: '財務員' })
  await db.exec(`update relay.tenants set owner_name = ' ' where id = '${T2}'`)
  assert.equal(await one(db, 'relay.mail_login($1, $2, true)', [B, U2]), null)
})

test('#9005 停用的設備不帶帳號', { skip }, async () => {
  const db = await world()
  await db.exec(`update relay.nodes set status = 'revoked' where id = '${PC}'`)
  assert.equal('login' in await sent(db), false)
  assert.deepEqual((await sent(db, { person_user: U1, owner_signed: true })).login, { provider: 'google', name: 'a@x.y' }, '本人簽的信看本人，不看設備')
})

test('#9005 用 LINE 登入的寫 LINE 名稱，不露出代用的信箱', { skip }, async () => {
  const db = await world()
  await db.exec(`insert into relay.line_identities(line_user_id, user_id, auth_email, line_name) values ('U0123456789abcdef0123456789abcdef', '${LINE_USER}', 'line-abc@line.invalid', ' 小琳 ');
    update relay.nodes set owner_user = '${LINE_USER}', tenant_id = '${T3}'`)
  assert.deepEqual(await one(db, 'relay.mail_login($1, $2, true)', [B, LINE_USER]), { provider: 'line', name: '小琳' })
  await db.exec('update relay.line_identities set line_name = null')
  assert.deepEqual(await one(db, 'relay.mail_login($1, $2, true)', [B, LINE_USER]), { provider: 'line' })
  assert.deepEqual(await one(db, 'relay.mail_login($1, $2, true)', [B, U2]), { name: '財務員' })
  assert.deepEqual(await one(db, 'relay.mail_login($1, $2, false)', [B, LINE_USER]), { name: '小琳' }, '群組一律只有顯示名稱')
  assert.equal(await one(db, 'relay.mail_login($1, null, true)', [B]), null)
})

test('#9005 群組來信只帶顯示名稱，兩人對話照個人信', { skip }, async () => {
  const db = await world()
  await db.exec(`insert into relay.rooms(id, name, tenant_id, created_by) values ('r1', '專案群', '${T1}', '${PC}');
    insert into relay.room_members(room_id, member, partner_id) values ('r1', '${PC}~小甲', '${A}'), ('r1', '${PC2}~小乙', '${B}');`)
  const group = async seq => (await one(db, `public.asn_relay_room_tips($1, $2, 'r1', $3::bigint[])`, [PC2, `${PC2}~小乙`, [seq]]))[seq].login
  assert.deepEqual(await group(await one(db, `relay.room_append('r1', $1, 'member', '大家好', '{}', 'ai', false, null)`, [`${PC}~小甲`])), { name: '擁有者' })
  assert.deepEqual(await group(await one(db, `relay.room_append('r1', $1, 'owner', '大家好', '{}', 'human', false, $2)`, [`~u:${U1}`, U1])), { name: '擁有者' })
  const pair = identity => one(db, 'relay.pair_login(jsonb_populate_record(null::relay.room_messages, $1::jsonb))', [JSON.stringify({ from_identity: identity })])
  assert.deepEqual([await pair(`p:${X}`), await pair(`u:${U2}`), await pair('u:nobody'), await pair(null)], [U2, U2, null, null])
})

test('#9005 新函式只有後台自己能呼叫；退回檔換回原樣、可重跑', { skip }, async () => {
  const db = await boot(() => true)
  const fresh = ['relay.node_login(text)', 'relay.partner_login(text)', 'relay.pair_login(relay.room_messages)', 'relay.mail_login(text, uuid, boolean)']
  const kept = ['relay.mail_tip_views(jsonb)', 'public.asn_relay_mail_tips(text, uuid[])', 'relay.pair_tips(text, text, text, bigint[])', 'relay.group_tips(text, text, bigint[], bigint, bigint)']
  for (const sig of [...fresh, ...kept]) for (const role of ['anon', 'authenticated']) assert.equal(await one(db, `has_function_privilege('${role}', '${sig}', 'execute')`), false, `${role} ${sig}`)
  assert.equal(await one(db, `has_function_privilege('service_role', '${kept[1]}', 'execute')`), true)
  const src = (d, sig) => one(d, `(select prosrc from pg_proc where oid = to_regprocedure('${sig}'))`)
  const old = await boot(f => f < F)
  for (let i = 0; i < 2; i += 1) {
    await db.exec(down)
    for (const sig of fresh) assert.equal(await one(db, `to_regprocedure('${sig}') is null`), true, sig)
    for (const sig of kept) assert.equal(await src(db, sig), await src(old, sig), sig)
  }
  await db.exec(read(F))
  assert.equal(await one(db, `to_regprocedure('${fresh[3]}') is not null`), true)
})
