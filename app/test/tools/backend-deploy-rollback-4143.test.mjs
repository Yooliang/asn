import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FUNCTION_DEPLOY, main, migrationCommand, PROBE_URL, SCHEMA_CHECK } from '../../../release/backend_deploy.mjs'
import { withRepo, M1, M2, DOWN, RELAY } from '../helpers/backend-deploy-repo.mjs'

test('#4143 supabase/ 有沒提交的改動就拒絕', () => withRepo(async r => {
  r.write('supabase/functions/relay/extra.ts', 'x')
  const out = await r.deploy(['fn', '--record-only'])
  assert.equal(out.code, 1)
  assert.match(out.text, /還沒提交/)
  assert.deepEqual(r.records('fn'), [])
}))

test('#4143 不在 origin/main 上的提交不能部署', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [RELAY]: 'export const v = 2' }, false)
  const out = await r.deploy(['fn'])
  assert.equal(out.code, 1)
  assert.match(out.text, /不在 origin\/main/)
  assert.deepEqual(out.commands, [])
  assert.equal(r.records('fn').length, 2)
}))

test('#4143 不是上一次部署的後代就拒絕；回退要另外給旗標', () => withRepo(async r => {
  const old = r.first
  r.commit({ [RELAY]: 'export const v = 2' })
  await r.baseline()
  r.git(['checkout', '--quiet', '--detach', old])
  const plain = await r.deploy(['fn'])
  assert.equal(plain.code, 1)
  assert.match(plain.text, /不是上一次部署.*的後代/)
  assert.deepEqual(plain.commands, [])

  const back = await r.deploy(['fn', '--rollback', old])
  assert.equal(back.code, 0, back.text)
  assert.ok(r.records('fn').includes(`done:${old}`))
}))

test('#4143 回退函式不對帳：資料庫比舊提交新、沒裝 pglite 也能回退', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [M2]: 'select 2;', [RELAY]: 'export const v = 2' })
  assert.equal((await r.deploy(['db', M2])).code, 0)
  assert.equal((await r.deploy(['fn'])).code, 0)
  r.git(['checkout', '--quiet', '--detach', r.first])
  fs.rmSync(path.join(r.work, 'node_modules'), { recursive: true })
  const out = await r.deploy(['fn', '--rollback', r.first], { fail: SCHEMA_CHECK })
  assert.equal(out.code, 0, out.text)
  assert.deepEqual(out.commands, [FUNCTION_DEPLOY])
  assert.deepEqual(out.probes, [PROBE_URL])
  assert.equal(r.records('fn').filter(x => x === `done:${r.first}`).length, 2)
}))

test('#4143 回退函式要在舊提交的工作目錄裡跑', () => withRepo(async r => {
  r.commit({ [RELAY]: 'export const v = 2' })
  await r.baseline()
  const out = await r.deploy(['fn', '--rollback', r.first])
  assert.equal(out.code, 1)
  assert.match(out.text, /舊提交的工作目錄/)
  assert.deepEqual(out.commands, [])
}))

test('#4143 回退資料庫：跑回復檔、記舊提交、自動撤銷', () => withRepo(async r => {
  await r.baseline()
  r.release()
  r.commit({ [M2]: 'select 2;', [DOWN]: 'select 0;' })
  assert.equal((await r.deploy(['db', M2])).code, 0)
  const out = await r.deploy(['db', '--rollback', r.first, DOWN])
  assert.equal(out.code, 0, out.text)
  assert.deepEqual(out.commands, [migrationCommand(DOWN)])
  assert.equal(r.records('db').filter(x => x === `done:${r.first}`).length, 2)
  assert.equal(r.records('db').filter(x => x === `start:${r.first}`).length, 3)
  assert.deepEqual(r.gate(), { state: 'unknown', release: false })
}))

test('#4143 上一筆沒做完就拒絕，--take-over 才接手', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [RELAY]: 'export const v = 2' })
  const failed = await r.deploy(['fn'], { fail: 'functions deploy' })
  assert.equal(failed.code, 2)
  assert.equal(r.records('fn').filter(x => x.startsWith('done:')).length, 1)
  const again = await r.deploy(['fn'])
  assert.equal(again.code, 1)
  assert.match(again.text, /只有開始、沒有完成/)
  assert.deepEqual(again.commands, [])
  assert.equal((await r.deploy(['fn', '--take-over'])).code, 0)
}))

test('#4143 寫完開始之後發現別人也開始了就停下', () => withRepo(async r => {
  await r.baseline()
  r.commit({ [RELAY]: 'export const v = 2' })
  const out = await r.deploy(['fn'], {
    now: () => {
      r.git(['push', '--quiet', 'origin', 'HEAD:refs/tags/backend-fn/20990101T000000000Z/start'])
      return new Date()
    },
  })
  assert.equal(out.code, 1)
  assert.match(out.text, /別人也開始部署/)
  assert.ok(!out.commands.includes(FUNCTION_DEPLOY))
}))

test('#4143 時鐘比上一筆慢，新的一筆仍排在最後', () => withRepo(async r => {
  await r.baseline()
  r.release()
  r.commit({ [RELAY]: 'export const v = 2' })
  const out = await r.deploy(['fn'], { now: () => new Date('2000-01-01T00:00:00Z') })
  assert.equal(out.code, 0, out.text)
  assert.deepEqual(r.gate(), { state: 'deployed', release: true })
}))

test('#4143 回退只收之前的提交與回復檔', () => withRepo(async r => {
  const same = r.commit({ [DOWN]: 'select 0;' })
  await r.baseline()
  const notOlder = await r.deploy(['fn', '--rollback', same])
  assert.equal(notOlder.code, 1)
  assert.match(notOlder.text, /之前的提交/)
  const wrongFile = await r.deploy(['db', '--rollback', r.first, M1])
  assert.equal(wrongFile.code, 1)
  assert.match(wrongFile.text, /不是 supabase\/rollback/)
  assert.deepEqual([...notOlder.commands, ...wrongFile.commands], [])
}))
