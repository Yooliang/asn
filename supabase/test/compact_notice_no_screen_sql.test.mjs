import { closeAtEnd } from './_pglite_close.mjs'
import { P, PC, S, T1, boot, one, read, rows, skip } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261229130000_compact_notice_no_screen.sql'
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const SIG = 'public.asn_relay_compact_notice(text,text,integer,text,text,integer,text,integer)'
const def = async db => (await rows(db, `select pg_get_functiondef('${SIG}'::regprocedure) d`, []))[0].d

async function world(only = () => true) {
  const db = await boot(only)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values ('${P(1)}', '${T1}', '${PC}', '小派', '${S(1)}', 'claude')`)
  return db
}
const headless = db => db.exec(`insert into relay.asn_presence(node, window_name, version, status, kind) values ('${PC}', 'asn-bridge', '0.4.26', 'online', 'headless')`)

async function mail(db, kind) {
  await db.exec(`delete from relay.messages where body like '%壓縮 3 次%'`)
  assert.equal((await one(db, 'public.asn_relay_compact_notice($1, $2, 3, $3, null, null, $4, 3)', [PC, '小派', kind, P(1)])).notify, 'sent', kind)
  return (await rows(db, `select body from relay.messages where body like '%壓縮 3 次%'`, []))[0].body
}

test('#8607 沒畫面的主機：信裡教的是那台做得到的做法，不叫人找不存在的設定頁', { skip }, async () => {
  const db = await world()
  await headless(db)
  assert.match(await mail(db, 'auto'), /新視窗在 ASN 的內建終端，從手機或電腦看。不想自動交接：在「.+」執行 asn-bridge remote handoff off。$/)
  for (const kind of ['remind_unknown', 'remind_off', 'remind_no_balance']) {
    const body = await mail(db, kind)
    assert.match(body, /到手機或電腦的 ASN，打開「小派」的選單，按「換班接手」。$/, kind)
    assert.doesNotMatch(body, /工作管理員|取消勾選|你在設定裡取消/, kind)
  }
  assert.match(await mail(db, 'remind_off'), /自動交接關著，或遠端管理沒開（換了你也看不到新視窗），所以只提醒。\n要換班，先確認「設定 → 安全性」/)
})

test('#8607 有畫面的電腦：每一種信跟改之前一個字都不差', { skip }, async () => {
  const [before, after] = [await world(f => f < F), await world()]
  for (const kind of ['auto', 'auto_noshow', 'remind_unknown', 'remind_off', 'remind_failed_retry', 'remind_no_balance']) assert.equal(await mail(after, kind), await mail(before, kind), kind)
})

test('#8607 退得乾淨、重複套不會壞', { skip }, async () => {
  const [before, db] = [await boot(f => f < F), await boot(() => true)]
  const now = await def(db)
  await db.exec(read(F))
  assert.equal(await def(db), now)
  await db.exec(down)
  assert.equal(await def(db), await def(before))
  await db.exec(down)
  await db.exec(read(F))
  assert.equal(await def(db), now)
})
