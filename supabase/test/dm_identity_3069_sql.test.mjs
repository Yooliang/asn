import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readMigration } from '../tools/schema-lib.mjs'
import { dmFixture, one, U1, ME, HIM, AI1, AI2, PHN, PC, W1, W2, WEB, CLD, Q2, QW, P1 } from './_dm_fixture.mjs'

closeAtEnd()
const F = '20261224020000_dm_identity.sql'
const { open, skip } = await dmFixture()
const idOf = db => (node, agent = null, user = null) => one(db, 'select relay.dm_identity($1, $2, $3)', [node, agent, user])

test('#3069 同一個人不管從手機、瀏覽器、桌機的畫面還是代稱來，身分都一樣', { skip }, async () => {
  const { db } = await open()
  const id = idOf(db)
  const alias = await one(db, `select public.asn_person_alias('${U1}')`)
  for (const [node, agent, user] of [
    [PHN], [PHN, ''], [PHN, '  '], [WEB], [WEB, 'web'], [PHN, '很久以前的畫面名'], [PC, '桌機的畫面'],
    [PC, alias], [W1, alias], [CLD, alias], [PHN, alias],
    [PC, null, U1], [W1, 'p01', U1], [null, null, U1],
  ]) assert.equal(await id(node, agent, user), ME, JSON.stringify([node, agent, user]))
  assert.equal(await id(Q2), HIM)
  assert.notEqual(await id(QW, alias), ME, '別的帳號底下的設備拿著別人的代稱不會變成那個人')
})

test('#3069 夥伴用編號：改名、換機器後身分不變，舊名字七天內還認得', { skip }, async () => {
  const { db } = await open()
  const id = idOf(db)
  assert.equal(await id(W1, 'p01'), AI1)
  assert.equal(await id(W2, 'p02'), AI2)
  await db.exec(`update relay.partners set current_name = '新名字' where partner_id = '${P1}'; insert into relay.partner_names(partner_id, name) values ('${P1}', 'p01');`)
  assert.equal(await id(W1, '新名字'), AI1)
  assert.equal(await id(W1, 'p01'), AI1)
  await db.exec(`update relay.partners set node = '${W2}' where partner_id = '${P1}'`)
  assert.equal(await id(W2, '新名字'), AI1)
})

test('#3069 查不到夥伴編號就用設備加視窗名；雲端代理回報的在線名字不算人；格式存不進去的回空的', { skip }, async () => {
  const { db } = await open()
  const id = idOf(db)
  assert.equal(await id(W1, 'loose'), 'n:wrk9b2/loose')
  assert.equal(await id(W1), `n:${W1}`)
  assert.equal(await id(CLD, '黑輪'), 'n:cld2e5/黑輪')
  await db.exec(`update relay.asn_presence set kind = null where node = '${CLD}'`)
  assert.equal(await id(CLD, '黑輪'), 'n:cld2e5/黑輪', '舊版雲端代理沒回報種類也一樣')
  assert.equal(await id(CLD), `n:${CLD}`)
  assert.equal(await id('gone99', 'x'), 'n:gone99/x', '已經不在的設備，舊信仍要分得出是誰')
  assert.equal(await id(W1, '長'.repeat(121)), null)
  assert.equal(await id(null, 'p01'), null)
  for (const x of [await id(W1, 'loose'), await id(W1), await id(PHN), await id(W1, 'p01')]) assert.equal(await one(db, 'select relay.dm_identity_ok($1)', [x]), true)
})

test('#3069 換身分的函式一般角色叫不動；回復檔拿得掉', { skip }, async () => {
  const { db } = await open()
  await db.exec('grant usage on schema relay to anon, authenticated')
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    try { await assert.rejects(db.query(`select relay.dm_identity('${W1}', 'p01', null)`), /permission denied/) } finally { await db.exec('reset role') }
  }
  await db.exec(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`))
  assert.equal(await one(db, `select to_regprocedure('relay.dm_identity(text, text, uuid)')`), null)
})
