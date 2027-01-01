import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, read, skip, one, T1, PC, PC2 } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = files.find(f => f.endsWith('_node_resident.sql'))
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const CLOUD = PC2
const CAPS = 'public.asn_relay_set_node_caps(text, jsonb)', LIST = 'public.asn_relay_list(uuid, boolean)'
const LIST_END = `    )) order by n.id), '[]'::jsonb)`
const boot = async (upTo = f => f <= F) => {
  const db = await bootBase(upTo)
  await db.query(`update relay.nodes set kind = 'cloud' where id = $1`, [CLOUD])
  return db
}
const defOf = (db, sig) => one(db, 'pg_get_functiondef($1::regprocedure)', [sig])
const aclOf = async (db, sig) => (await db.query('select proacl::text r from pg_proc where oid = $1::regprocedure', [sig])).rows[0].r
const caps = (db, node, c) => one(db, `public.asn_relay_set_node_caps($1, $2::jsonb)`, [node, JSON.stringify(c)])
const row = async (db, node) => (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(n => n.id === node)

test('#7375 靜態：不整支重寫別人也在改的函式、沒有註釋、回復檔最後才拿掉欄位', () => {
  assert.equal(files.filter(f => f.endsWith('_node_resident.sql')).length, 1)
  assert.match(mig, /^alter table relay\.nodes add column if not exists resident boolean;$/m)
  assert.ok(down.indexOf('drop column if exists resident;') > down.lastIndexOf('$caps$;'))
  assert.deepEqual(destructiveParts(mig), [])
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /create\s+or\s+replace\s+function/i)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
})

test('#7375 實跑：兩支函式其他部分逐字沿用當下那一版，權限不變；回復檔逐字換回去', { skip }, async () => {
  const db = await boot(f => f < F)
  const before = [await defOf(db, CAPS), await defOf(db, LIST), await aclOf(db, CAPS), await aclOf(db, LIST)]
  await db.exec(mig)
  const [capsNow, listNow] = [await defOf(db, CAPS), await defOf(db, LIST)]
  assert.equal(capsNow.replace("'residency', ", '').replace(/ {2}if \(p_caps ->> 'residency'\)[\s\S]*? {2}end if;\n/, ''), before[0])
  assert.equal(before[1].split(LIST_END).length, 2)
  assert.equal(listNow.replace(/ \|\| case when n\.kind = 'cloud' and n\.resident is not null then [^\n]*? else '\{\}'::jsonb end order by n\.id/, ' order by n.id'), before[1])
  assert.deepEqual([await aclOf(db, CAPS), await aclOf(db, LIST)], before.slice(2))
  await db.exec(mig)
  assert.deepEqual([await defOf(db, CAPS), await defOf(db, LIST)], [capsNow, listNow])
  await db.exec(down)
  assert.deepEqual([await defOf(db, CAPS), await defOf(db, LIST)], before.slice(0, 2))
})

test('#7375 實跑：別張把新能力接在清單最後面，先套後套都接得上，也都退得回去', { skip }, async () => {
  const db = await boot(f => f < F)
  const before = await defOf(db, CAPS)
  const addLast = async () => db.exec((await defOf(db, CAPS)).replace("'dm_sync')", "'dm_sync', 'other_new')"))
  const dropLast = async () => db.exec((await defOf(db, CAPS)).replace(", 'other_new')", ')'))
  await addLast(); await db.exec(mig)
  const both = await defOf(db, CAPS)
  assert.deepEqual(await caps(db, CLOUD, { residency: 2, other_new: 1 }), { ok: true })
  await dropLast(); await db.exec(down)
  assert.equal(await defOf(db, CAPS), before)
  await db.exec(mig); await addLast()
  assert.equal(await defOf(db, CAPS), both)
  await db.exec(down); await dropLast()
  assert.equal(await defOf(db, CAPS), before)
})

test('#7375 實跑：函式的內容跟預期不同時停下來報錯，不靜靜略過', { skip }, async () => {
  const changed = async (sig, was, now, why) => {
    const db = await boot(f => f < F)
    await db.exec((await defOf(db, sig)).replace(was, now))
    await assert.rejects(db.exec(mig), why)
  }
  await changed(CAPS, "'ask_show', ", "'ask_here', ", /節點能力的內容和預期不同/)
  await changed(LIST, ')) order by n.id)', ')) order by n.id desc)', /asn_relay_list 的內容和預期不同/)
})

test('#7375 實跑：從沒回報過的節點，名單沒有這一欄', { skip }, async () => {
  const db = await boot()
  assert.equal('resident' in await row(db, CLOUD), false)
  assert.deepEqual(await caps(db, CLOUD, { cloud_presence: 1 }), { ok: true })
  assert.equal('resident' in await row(db, CLOUD), false)
})

test('#7375 實跑：回報工作時才在，離線很久之後名單仍讀得到，在線判斷不變', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, CLOUD, { cloud_presence: 1, residency: 2 }), { ok: true })
  await db.query(`update relay.nodes set caps_at = now() - interval '9 days', last_seen_at = now() - interval '9 days' where id = $1`, [CLOUD])
  const n = await row(db, CLOUD)
  assert.equal(n.resident, false)
  assert.equal(n.online, false)
  assert.equal(n.presence, 'idle')
})

test('#7375 實跑：改報常駐值就換，沒帶這個鍵或帶了不認得的值就留著上次的', { skip }, async () => {
  const db = await boot()
  await caps(db, CLOUD, { cloud_presence: 1, residency: 2 })
  await caps(db, CLOUD, { cloud_presence: 1 })
  assert.equal((await row(db, CLOUD)).resident, false)
  await caps(db, CLOUD, { cloud_presence: 1, residency: 1 })
  assert.equal((await row(db, CLOUD)).resident, true)
  assert.deepEqual(await caps(db, CLOUD, { cloud_presence: 1, residency: 9 }), { ok: true })
  assert.equal((await row(db, CLOUD)).resident, true)
})

test('#7375 實跑：電腦送這個鍵不會被記下來，之後變成雲端也沒有舊值；停用的節點不記', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, PC, { residency: 2 }), { ok: true })
  assert.equal('resident' in await row(db, PC), false)
  await db.query(`update relay.nodes set kind = 'cloud' where id = $1`, [PC])
  assert.equal('resident' in await row(db, PC), false)
  await db.query(`update relay.nodes set resident = false, kind = 'desktop' where id = $1`, [PC])
  assert.equal('resident' in await row(db, PC), false)
  await db.query(`update relay.nodes set status = 'revoked' where id = $1`, [CLOUD])
  assert.deepEqual(await caps(db, CLOUD, { residency: 2 }), { error: 'not_found' })
  assert.equal((await db.query(`select resident from relay.nodes where id = $1`, [CLOUD])).rows[0].resident, null)
})

test('#7375 實跑：壞值整包不收，也不會記到一半', { skip }, async () => {
  const db = await boot()
  for (const bad of [{ residency: 0 }, { residency: '2' }, { residency: true }, { residency: 2, evil: 1 }]) {
    assert.deepEqual(await caps(db, CLOUD, bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.equal('resident' in await row(db, CLOUD), false)
})

test('#7375 實跑：套了回復檔，這個鍵又被擋、存過的也清掉，名單照舊；再套新版回來', { skip }, async () => {
  const db = await boot()
  await caps(db, CLOUD, { cloud_presence: 1, residency: 2 })
  await db.exec(down)
  assert.deepEqual((await db.query(`select caps from relay.nodes where id = $1`, [CLOUD])).rows[0].caps, { cloud_presence: 1 })
  assert.deepEqual(await caps(db, CLOUD, { residency: 2 }), { error: 'bad_request' })
  assert.equal('resident' in await row(db, CLOUD), false)
  await db.exec(mig)
  assert.deepEqual(await caps(db, CLOUD, { residency: 2 }), { ok: true })
  assert.equal((await row(db, CLOUD)).resident, false)
})
