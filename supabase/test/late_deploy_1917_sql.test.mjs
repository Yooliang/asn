import { boot, files, read, rows, skip } from './_partner_sync_boot.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()

const LATE = ['cloud_partner_ops'].flatMap(name => files.filter(f => f.endsWith(`_${name}.sql`))).sort()

const functions = async db => Object.fromEntries((await rows(db, `
  select p.oid::regprocedure::text fn, p.proacl::text acl, pg_get_functiondef(p.oid) def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'relay') and p.prokind = 'f'`)).map(r => [r.fn, r]))

test('#1917 實跑：主線的先部署、這幾支後補，函式和照號碼順序套的一模一樣', { skip }, async () => {
  assert.ok(LATE.length > 0)
  const inOrder = await boot(() => true)
  const late = await boot(f => !LATE.includes(f))
  for (const f of LATE) await late.exec(read(f))
  const [a, b] = [await functions(inOrder), await functions(late)]
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort())
  for (const fn of Object.keys(a)) {
    assert.equal(b[fn].acl, a[fn].acl, fn)
    assert.equal(b[fn].def, a[fn].def, fn)
  }
})

test('#1917 實跑：照號碼順序套完之後，這幾支改的東西都還在，沒有被排在後面的整支重寫蓋掉', { skip }, async () => {
  const db = await boot(() => true)
  const before = await functions(db)
  for (const f of LATE) {
    await db.exec(read(f))
    const now = await functions(db)
    for (const fn of Object.keys(now)) assert.equal(before[fn]?.def, now[fn].def, `${f} 改的 ${fn} 被後面的檔蓋掉了，檔號要換到它後面`)
  }
})
