import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FUNCTION_DEPLOY, main, migrationCommand, PROBE_URL, SCHEMA_CHECK } from '../../../release/backend_deploy.mjs'
import { collectFacts } from '../../../release/release_gate.mjs'
import { withRepo, M1, M2, DOWN, RELAY } from '../helpers/backend-deploy-repo.mjs'

test('#4143 建基準：兩邊 --record-only 只對帳、不部署、不在本機建標籤', () => withRepo(async r => {
  const db = await r.deploy(['db', '--record-only'])
  const fn = await r.deploy(['fn', '--record-only'])
  assert.deepEqual([db.code, fn.code], [0, 0])
  assert.deepEqual([db.commands, fn.commands], [[SCHEMA_CHECK], [SCHEMA_CHECK]])
  assert.deepEqual(fn.probes, [])
  assert.deepEqual(r.records('db').sort(), [`done:${r.first}`, `start:${r.first}`])
  assert.deepEqual(r.records('fn').sort(), [`done:${r.first}`, `start:${r.first}`])
  assert.equal(r.git(['tag', '-l']), '')
}))

test('#4143 沒有紀錄就不能真的部署', () => withRepo(async r => {
  for (const argv of [['db', M1], ['fn']]) {
    const out = await r.deploy(argv)
    assert.equal(out.code, 1)
    assert.deepEqual(out.commands, [])
  }
  assert.deepEqual([...r.records('db'), ...r.records('fn')], [])
}))

test('#4143 閘：兩邊都部署了才放行，只部署一邊或落後不放行', () => withRepo(async r => {
  await r.baseline()
  r.release()
  const target = r.commit({ [M2]: 'select 2;', [RELAY]: 'export const v = 2' })
  assert.deepEqual(r.gate(), { state: 'not-deployed', release: false })

  const db = await r.deploy(['db', M2])
  assert.equal(db.code, 0, db.text)
  assert.deepEqual(db.commands, [migrationCommand(M2), SCHEMA_CHECK])
  assert.deepEqual(r.gate(), { state: 'not-deployed', release: false })

  const fn = await r.deploy(['fn'])
  assert.equal(fn.code, 0, fn.text)
  assert.deepEqual(fn.commands, [SCHEMA_CHECK, FUNCTION_DEPLOY])
  assert.deepEqual(fn.probes, [PROBE_URL])
  assert.ok(r.records('fn').includes(`done:${target}`))
  assert.deepEqual(r.gate(), { state: 'deployed', release: true })

  r.commit({ 'supabase/functions/_shared/a_test.ts': 'x', 'supabase/functions/relay/README.md': 'x' })
  assert.deepEqual(r.gate(), { state: 'deployed', release: true })
  r.commit({ [RELAY]: 'export const v = 3' })
  assert.deepEqual(r.gate(), { state: 'not-deployed', release: false })
}))

test('#4143 閘：只有開始、撤銷、沒有紀錄、讀不到標籤都是無法確認', () => withRepo(async r => {
  r.release()
  r.commit({ [RELAY]: 'export const v = 2' })
  assert.deepEqual(r.gate(), { state: 'unknown', release: false })

  r.git(['push', '--quiet', 'origin', 'HEAD:refs/tags/backend-fn/20260101T000000000Z/start'])
  assert.deepEqual(r.gate(), { state: 'unknown', release: false })

  r.git(['push', '--quiet', 'origin', 'HEAD:refs/tags/backend-fn/20260101T000000000Z/done'])
  assert.deepEqual(r.gate(), { state: 'deployed', release: true })

  assert.equal((await r.deploy(['revoke', 'fn'])).code, 0)
  assert.deepEqual(r.gate(), { state: 'unknown', release: false })

  let reads = 0
  const facts = collectFacts({
    git: args => {
      if (args[0] === 'ls-remote' && ++reads > 1) throw new Error('連不到遠端')
      return r.git(args)
    },
    gh: () => '[]',
  })
  assert.equal(reads, 2)
  assert.equal(facts.backend.state, 'unknown')
}))

test('#4143 回退函式後，上一版之後函式有改動就擋下', () => withRepo(async r => {
  await r.baseline()
  r.release()
  r.commit({ [RELAY]: 'export const v = 2' })
  assert.equal((await r.deploy(['fn'])).code, 0)
  r.git(['checkout', '--quiet', '--detach', r.first])
  assert.equal((await r.deploy(['fn', '--rollback', r.first])).code, 0)
  r.git(['checkout', '--quiet', 'main'])
  assert.deepEqual(r.gate(), { state: 'not-deployed', release: false })
}))

test('#4143 上一版以來沒改後台：沒有紀錄照放行，撤銷過就擋', () => withRepo(async r => {
  r.release()
  assert.deepEqual(r.gate(), { state: 'none', release: true })
  await r.baseline()
  assert.deepEqual(r.gate(), { state: 'none', release: true })
  for (const side of ['db', 'fn']) {
    assert.equal((await r.deploy(['revoke', side])).code, 0)
    assert.deepEqual(r.gate(), { state: 'unknown', release: false }, side)
    assert.equal((await r.deploy([side, '--record-only', '--take-over'])).code, side === 'db' ? 0 : 1)
  }
}))

test('#4143 上一版以來沒改後台：回退函式就擋', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [RELAY]: 'export const v = 2' })
  assert.equal((await r.deploy(['fn'])).code, 0)
  r.release()
  assert.deepEqual(r.gate(), { state: 'none', release: true })
  r.git(['checkout', '--quiet', '--detach', r.first])
  assert.equal((await r.deploy(['fn', '--rollback', r.first])).code, 0)
  r.git(['checkout', '--quiet', 'main'])
  assert.deepEqual(r.gate(), { state: 'not-deployed', release: false })
}))

test('#4143 上一版以來沒改後台：回退資料庫就擋', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;', [DOWN]: 'select 0;' })
  assert.equal((await r.deploy(['db', M2])).code, 0)
  r.release()
  assert.deepEqual(r.gate(), { state: 'none', release: true })
  assert.equal((await r.deploy(['db', '--rollback', r.first, DOWN])).code, 0)
  assert.deepEqual(r.gate(), { state: 'unknown', release: false })
}))
