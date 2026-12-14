// 補開窗權限測試（後台）：開窗函式 asn_relay_launch（10 參數版）的兩個檢查
//   ①誰能開窗：發起的節點要是在線的（active），而且（角色是擁有者，或簽章的人擁有這個節點與它的租戶）；否則回 forbidden、不建列。
//   ②同租戶：目標節點要在發起者的租戶、而且是 active；否則回 not_found、不建列。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈。
import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, PC, PC2, OTHER, U1, U2, T1, skip } from './_partner_sync_boot.mjs'

closeAtEnd()
const LAUNCHER = { profiles: [{ id: 'claude', engine: 'claude', mode: 'window' }], cwd_allow: ['C:/x'], launch_model: true, max_per_hour: 200 }

async function setup() {
  const db = await boot(() => true)
  await db.query(`update relay.nodes set launcher = $1::jsonb where id in ($2, $3)`, [JSON.stringify(LAUNCHER), PC, OTHER])
  // 第三台、同租戶：用來證明「同租戶的別台」可以當目標
  await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster, launcher)
    values ('ten3x3', '第三台', 'k3', 'bell-3', 'member', $1, $2, 'active', '電腦', 'windows', true, $3::jsonb)`, [T1, U1, JSON.stringify(LAUNCHER)])
  const launch = (actor, node, signed) =>
    one(db, `public.asn_relay_launch($1, $2, 'claude', $3, 'C:/x', null, $4, null, null, null)`, [actor, node, `w${Math.random().toString(36).slice(2, 8)}`, signed])
  const launches = async () => (await rows(db, `select count(*)::int c from relay.launches`))[0].c
  return { db, launch, launches }
}

test('誰能開窗：簽章的人擁有發起節點與租戶，就能開；建出一列，記下發起者與租戶', { skip }, async () => {
  const { db, launch, launches } = await setup()
  const r = await launch(PC2, PC, U1)
  assert.ok(r.id && r.bell_topic === 'bell-pc')
  assert.equal(await launches(), 1)
  const [l] = await rows(db, `select requested_by, node, tenant_id from relay.launches`)
  assert.deepEqual(l, { requested_by: PC2, node: PC, tenant_id: T1 })
})

test('誰能開窗：角色是擁有者的節點，不帶簽章也能開', { skip }, async () => {
  const { db, launch, launches } = await setup()
  await db.query(`update relay.nodes set role = 'owner' where id = $1`, [PC2])
  const r = await launch(PC2, PC, null)
  assert.ok(r.id)
  assert.equal(await launches(), 1)
})

test('誰能開窗：一般節點沒簽章（簽章是空的）被拒絕 forbidden，沒建列', { skip }, async () => {
  const { launch, launches } = await setup()
  assert.deepEqual(await launch(PC2, PC, null), { error: 'forbidden' })
  assert.equal(await launches(), 0)
})

test('誰能開窗：簽章的人不是這個節點的擁有者（別人的簽章）被拒絕 forbidden，沒建列', { skip }, async () => {
  const { launch, launches } = await setup()
  assert.deepEqual(await launch(PC2, PC, U2), { error: 'forbidden' })
  assert.equal(await launches(), 0)
})

test('誰能開窗：節點屬於簽章的人、但租戶不屬於他，被拒絕 forbidden，沒建列', { skip }, async () => {
  const { db, launch, launches } = await setup()
  await db.query(`update relay.nodes set owner_user = $1 where id = $2`, [U2, PC2])
  assert.deepEqual(await launch(PC2, PC, U2), { error: 'forbidden' })
  assert.equal(await launches(), 0)
})

test('誰能開窗：發起的節點已停用（不是 active），連擁有者角色與本人簽章都被拒絕 forbidden，沒建列', { skip }, async () => {
  const { db, launch, launches } = await setup()
  await db.query(`update relay.nodes set status = 'revoked', role = 'owner' where id = $1`, [PC2])
  assert.deepEqual(await launch(PC2, PC, U1), { error: 'forbidden' })
  assert.deepEqual(await launch(PC2, PC, null), { error: 'forbidden' })
  assert.equal(await launches(), 0)
})

test('誰能開窗：發起的節點不存在，被拒絕 forbidden，沒建列', { skip }, async () => {
  const { launch, launches } = await setup()
  assert.deepEqual(await launch('nope00', PC, U1), { error: 'forbidden' })
  assert.equal(await launches(), 0)
})

test('同租戶：目標節點在別的租戶，被拒絕 not_found，沒建列（本人簽章、有擁有者角色也一樣）', { skip }, async () => {
  const { db, launch, launches } = await setup()
  assert.deepEqual(await launch(PC2, OTHER, U1), { error: 'not_found' })
  await db.query(`update relay.nodes set role = 'owner' where id = $1`, [PC2])
  assert.deepEqual(await launch(PC2, OTHER, null), { error: 'not_found' })
  assert.equal(await launches(), 0)
})

test('同租戶：反過來，別租戶的擁有者也不能對這個租戶的節點開窗', { skip }, async () => {
  const { launch, launches } = await setup()
  assert.deepEqual(await launch(OTHER, PC, U2), { error: 'not_found' })
  assert.equal(await launches(), 0)
})

test('同租戶：同租戶的另一台可以開，建出的列記的是發起者的租戶', { skip }, async () => {
  const { db, launch, launches } = await setup()
  const r = await launch(PC2, 'ten3x3', U1)
  assert.equal(r.bell_topic, 'bell-3')
  assert.equal(await launches(), 1)
  assert.equal((await rows(db, `select tenant_id from relay.launches`))[0].tenant_id, T1)
})

test('同租戶：目標節點已停用，也是 not_found，沒建列', { skip }, async () => {
  const { db, launch, launches } = await setup()
  await db.query(`update relay.nodes set status = 'revoked' where id = $1`, [PC])
  assert.deepEqual(await launch(PC2, PC, U1), { error: 'not_found' })
  assert.equal(await launches(), 0)
})
