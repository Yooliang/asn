import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { migrationCommand, SCHEMA_CHECK } from '../../../release/backend_deploy.mjs'
import { withRepo, M1, M2, M3, RELAY } from '../helpers/backend-deploy-repo.mjs'

test('#4143 套完 migration 對帳不過就不寫完成', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;' })
  const out = await r.deploy(['db', M2], { fail: SCHEMA_CHECK })
  assert.equal(out.code, 2)
  assert.deepEqual(out.commands, [migrationCommand(M2), SCHEMA_CHECK])
  assert.equal(r.records('db').filter(x => x.startsWith('done:')).length, 1)
}))

test('#4143 缺 pglite 時套 migration 之前就停下', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;' })
  fs.rmSync(path.join(r.work, 'node_modules'), { recursive: true })
  const out = await r.deploy(['db', M2])
  assert.equal(out.code, 1)
  assert.match(out.text, /pglite/)
  assert.deepEqual(out.commands, [])
  assert.equal(r.records('db').length, 2)
}))

test('#4143 對帳不過、部署失敗、套用失敗都不寫完成', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;', [M3]: 'select 3;', [RELAY]: 'export const v = 2' })
  const check = await r.deploy(['fn'], { fail: SCHEMA_CHECK })
  assert.equal(check.code, 2)
  assert.deepEqual(check.commands, [SCHEMA_CHECK])
  assert.equal(r.records('fn').length, 2)

  const db = await r.deploy(['db', M2, M3], { fail: M2 })
  assert.equal(db.code, 2)
  assert.deepEqual(db.commands, [migrationCommand(M2)])
  assert.equal(r.records('db').filter(x => x.startsWith('done:')).length, 1)
}))

test('#4143 不帶金鑰沒有回 401 就不寫完成', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [RELAY]: 'export const v = 2' })
  const out = await r.deploy(['fn'], { status: 200 })
  assert.equal(out.code, 1)
  assert.match(out.text, /應該回 401，實際回 200/)
  assert.equal(r.records('fn').filter(x => x.startsWith('done:')).length, 1)
}))

test('#4143 列出的 migration 要剛好等於新增的', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;', [M3]: 'select 3;' })
  for (const argv of [['db', M2], ['db', M1, M2, M3], ['db', '--record-only', M3]]) {
    const out = await r.deploy(argv)
    assert.equal(out.code, 1, argv.join(' '))
    assert.match(out.text, /對不上/)
    assert.deepEqual(out.commands, [])
  }
  assert.equal(r.records('db').length, 2)
  const done = await r.deploy(['db', '--record-only', M3, M2])
  assert.equal(done.code, 0, done.text)
  assert.deepEqual(done.commands, [SCHEMA_CHECK])
}))

test('#4143 照檔名順序一支一支套', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;', [M3]: 'select 3;' })
  const out = await r.deploy(['db', M3, M2])
  assert.deepEqual(out.commands, [migrationCommand(M2), migrationCommand(M3), SCHEMA_CHECK])
}))

test('#4143 舊的 migration 被改過就不能直接套', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M1]: 'select 11;', [M2]: 'select 2;' })
  const out = await r.deploy(['db', M2])
  assert.equal(out.code, 1)
  assert.match(out.text, /被改或刪掉/)
  assert.deepEqual(out.commands, [])
}))

test('#4143 函式有紀錄之後不能只記不部署', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [RELAY]: 'export const v = 2' })
  const out = await r.deploy(['fn', '--record-only'])
  assert.equal(out.code, 1)
  assert.match(out.text, /第一筆基準/)
  assert.equal(r.records('fn').length, 2)
}))

test('#4143 沒連結專案或缺 pglite 時講清楚、不寫紀錄', () => withRepo(async r => {
  fs.rmSync(path.join(r.work, 'node_modules'), { recursive: true })
  const noPglite = await r.deploy(['fn', '--record-only'])
  assert.equal(noPglite.code, 1)
  assert.match(noPglite.text, /pglite 0\.5\.13/)
  fs.rmSync(path.join(r.work, 'supabase/.temp'), { recursive: true })
  const unlinked = await r.deploy(['db', '--record-only'])
  assert.equal(unlinked.code, 1)
  assert.match(unlinked.text, /沒有連到專案/)
  assert.deepEqual([...r.records('db'), ...r.records('fn')], [])
}))
