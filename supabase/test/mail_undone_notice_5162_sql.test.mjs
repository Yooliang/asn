import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readMigration } from '../tools/schema-lib.mjs'
import { all, dmFixture, one, W1, P1, P2, P9 } from './_dm_fixture.mjs'

closeAtEnd()
const FILE = '20261226482000_mail_undone_notice.sql'
const down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()
const world = async opts => {
  const w = await open(opts)
  const tell = (x = {}) => w.rpc('asn_relay_mail_undone_notice', { p_node: W1, p_kind: 'gave_up', p_count: 2, p_hours: null, p_partner_id: P1, ...x })
  const bodies = async () => (await all(w.db, `select distinct body from relay.messages where kind = 'notice:mail_undone'`)).map(r => r.body)
  return { ...w, tell, bodies }
}

test('#5162 夥伴的信沒做完：三種情況各一句白話，名字用後台登記的，寄給這台的擁有者', { skip }, async () => {
  for (const [ask, said] of [
    [{}, '家用機：「p01」有 2 封信一直沒做完\n已經交給它好幾次，每次都沒有做完，不會再自動重送。到它的對話看是哪幾封，還需要的話請它再做一次。'],
    [{ p_kind: 'behind', p_count: 3, p_hours: 168 }, '家用機：「p01」有 3 封信超過 7 天沒處理\n到它的對話看看是不是卡住了，再請它處理；不用做的，直接跟它說不用做。'],
    [{ p_kind: 'no_reply', p_count: 1, p_hours: 2 }, '家用機：「p01」有 1 封等回覆的信超過 2 小時沒回\n信已經交給它了。到它的對話看看是不是卡住了，或請它先回。'],
    [{ p_partner_id: null }, '家用機：有夥伴有 2 封信一直沒做完\n已經交給它好幾次，每次都沒有做完，不會再自動重送。到它的對話看是哪幾封，還需要的話請它再做一次。'],
  ]) {
    const w = await world()
    assert.equal((await w.tell(ask)).notify, 'sent')
    assert.deepEqual(await w.bodies(), [said])
  }
})

test('#5162 夥伴的信沒做完：別台、別人的夥伴、不合格式都不寄；沒有這台回 forbidden', { skip }, async () => {
  const w = await world()
  for (const x of [{ p_partner_id: P2 }, { p_partner_id: P9 }]) assert.equal((await w.tell(x)).error, 'not_found')
  for (const x of [{ p_partner_id: 'p01' }, { p_kind: 'x' }, { p_kind: null }, { p_count: 0 }, { p_count: null }, { p_hours: 2 }, { p_kind: 'behind' }, { p_kind: 'behind', p_hours: 0 }, { p_kind: 'behind', p_hours: 2161 }]) {
    assert.equal((await w.tell(x)).error, 'bad_request', JSON.stringify(x))
  }
  assert.equal((await w.tell({ p_node: '沒有這台' })).error, 'forbidden')
  assert.deepEqual(await w.bodies(), [])
})

test('#5162 夥伴的信沒做完：同一台一小時最多 6 則，本人關掉就不寄', { skip }, async () => {
  const w = await world()
  const got = []
  for (let i = 0; i < 7; i++) got.push((await w.tell()).notify)
  assert.deepEqual(got, [...Array(6).fill('sent'), 'rate_limited'])
  const off = await world()
  await off.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"notice_adjust": {"mail_undone": -100}}'::jsonb`)
  assert.equal((await off.tell()).notify, 'skipped')
})

test('#5162 夥伴的信沒做完：只有後台服務能呼叫；回復檔把函式與預設層級一起拿掉', { skip }, async () => {
  const w = await world()
  for (const role of ['anon', 'authenticated']) {
    await w.db.exec(`set role ${role}`)
    await assert.rejects(() => w.tell(), /permission denied/, role)
    await w.db.exec('reset role')
  }
  assert.deepEqual(await all(w.db, `select priority, adjustable from relay.notice_priority where topic = 'mail_undone'`), [{ priority: 50, adjustable: true }])
  await w.db.exec(down)
  await assert.rejects(() => w.tell(), /does not exist/)
  assert.equal(await one(w.db, `select count(*)::int from relay.notice_priority where topic = 'mail_undone'`), 0)
})
