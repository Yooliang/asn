import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FUNCTION_DEPLOY, main, migrationCommand, PGLITE_VERSION, PROBE_URL, PROJECT_REF, SCHEMA_CHECK } from '../../../release/backend_deploy.mjs'
import { collectFacts, decideRelease, PACKS_PER_RELEASE } from '../../../release/release_gate.mjs'
import { MAIN_MUST_PASS } from '../../../release/tag_check.mjs'

const gitIn = cwd => args => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const M1 = 'supabase/migrations/20260101000000_one.sql'
const M2 = 'supabase/migrations/20260102000000_two.sql'
const M3 = 'supabase/migrations/20260103000000_three.sql'
const DOWN = 'supabase/rollback/20260102000000_two_down.sql'
const RELAY = 'supabase/functions/relay/index.ts'

async function withRepo(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-record-4143-'))
  try {
    gitIn(dir)(['init', '--quiet', '--bare', '--initial-branch=main', 'origin.git'])
    gitIn(dir)(['clone', '--quiet', 'origin.git', 'work'])
    const work = path.join(dir, 'work')
    const git = gitIn(work)
    const write = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
      fs.writeFileSync(path.join(work, file), text)
    }
    const commit = (files, push = true) => {
      for (const [file, text] of Object.entries(files)) write(file, text)
      git(['add', '.'])
      git(['commit', '--quiet', '-m', 'change'])
      if (push) git(['push', '--quiet', 'origin', 'main'])
      return git(['rev-parse', 'HEAD']).trim()
    }
    git(['checkout', '--quiet', '-B', 'main'])
    const first = commit({ '.gitignore': 'node_modules/\nsupabase/.temp/\n', [M1]: 'select 1;', [RELAY]: 'export const v = 1' })
    write('supabase/.temp/project-ref', PROJECT_REF)
    write('node_modules/@electric-sql/pglite/package.json', JSON.stringify({ version: PGLITE_VERSION }))

    const deploy = async (argv, { fail, status = 401, now } = {}) => {
      const commands = []
      const probes = []
      const out = []
      const code = await main({
        argv,
        cwd: work,
        run: command => {
          commands.push(command)
          if (fail && command.includes(fail)) throw new Error(`假指令失敗：${command}`)
        },
        probe: async url => {
          probes.push(url)
          return status
        },
        ...(now && { now }),
        log: s => out.push(s),
        warn: s => out.push(s),
      })
      return { code, commands, probes, text: out.join('\n') }
    }
    const records = side => git(['ls-remote', '--refs', '--tags', 'origin']).split('\n')
      .flatMap(line => {
        const hit = new RegExp(`^([0-9a-f]+)\\trefs/tags/backend-${side}/[^/]+/(start|done)$`).exec(line)
        return hit ? [`${hit[2]}:${hit[1]}`] : []
      })
    const baseline = async () => {
      for (const side of ['db', 'fn']) assert.equal((await deploy([side, '--record-only'])).code, 0, side)
    }
    const gate = () => {
      const facts = collectFacts({
        git,
        gh: args => args[0] === 'api' ? '[]' : JSON.stringify(MAIN_MUST_PASS.map((workflowName, i) => ({ workflowName, databaseId: i, status: 'completed', conclusion: 'success' }))),
      })
      const enough = Array.from({ length: PACKS_PER_RELEASE }, (_, i) => ({ number: i, files: ['app/ui/a.mjs'] }))
      return { state: facts.backend.state, release: decideRelease({ ...facts, packs: enough }).release }
    }
    const release = () => {
      git(['tag', 'v0.0.1'])
      git(['push', '--quiet', 'origin', 'v0.0.1'])
    }
    await body({ dir, work, git, write, commit, first, deploy, records, baseline, gate, release })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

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
