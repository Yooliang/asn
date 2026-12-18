import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { DOWN, installTools, M1, M2, M3, RELAY, withRepo } from '../helpers/backend-deploy-repo.mjs'
import { FAKE_KEY, main, planBackend, runBackend, SETUP_COMMANDS } from '../../../release/backend_auto.mjs'
import { BACKEND_EVERY_MS, BACKEND_FAILED_MESSAGE, backendRound, blockedMessage, deployedMessage, gateOpenMessage } from '../../../release/backend_launch.mjs'
import { main as deployMain, migrationCommand, PROJECT_REF, TOOLS_DIR } from '../../../release/backend_deploy.mjs'
import { destructiveParts } from '../../../release/migration_risk.mjs'
import { MAIN_LINE_MUST_PASS } from '../../../release/tag_check.mjs'

const runsAs = conclusion => JSON.stringify(MAIN_LINE_MUST_PASS.map((workflowName, i) => ({ workflowName, databaseId: i, status: 'completed', conclusion })))
const ghFor = green => args => runsAs(green(args[args.indexOf('--commit') + 1]) ? 'success' : 'failure')

function auto(repo, { green = () => true, fail, status = 401, dryRun = false, revoke, via = runBackend } = {}) {
  const commands = []
  const probes = []
  const logs = []
  const run = command => {
    commands.push(command)
    if (fail && command.includes(fail)) throw new Error(`假指令失敗：${command}`)
  }
  const write = (cwd, file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
    fs.writeFileSync(path.join(cwd, file), text)
  }
  const exec = (command, cwd) => {
    commands.push(command)
    if (command.startsWith('npm ')) installTools((file, text) => write(cwd, file, text))
    else write(cwd, 'supabase/.temp/project-ref', PROJECT_REF)
  }
  const result = via({
    git: repo.git, gh: ghFor(green), log: s => logs.push(s), warn: s => logs.push(s), dryRun, exec,
    tmpRoot: repo.dir,
    deploy: opts => revoke && opts.argv[0] === 'revoke' ? revoke() : deployMain({ ...opts, run, probe: async () => 401 }),
    probe: async (url, headers) => {
      probes.push(headers.authorization ?? '')
      if (status instanceof Error) throw status
      return status
    },
  })
  return result.then(r => ({ ...r, commands, probes, text: logs.join('\n') }))
}

test('#5203 上層資料夾有 package.json 時，準備指令裝的套件仍落在部署用的那份主線裡', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-setup-'))
  try {
    const home = path.join(base, 'home')
    const tree = path.join(home, 'tmp', 'deploy')
    const tools = path.join(tree, TOOLS_DIR)
    const pkg = path.join(base, 'probe')
    const env = { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' }
    fs.mkdirSync(tools, { recursive: true })
    fs.mkdirSync(pkg)
    fs.writeFileSync(path.join(home, 'package.json'), '{"name":"someone-home","version":"1.0.0"}')
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"asn-setup-probe","version":"1.0.0"}')
    const dependencies = { 'asn-setup-probe': `file:${path.relative(tools, pkg).replaceAll('\\', '/')}` }
    fs.writeFileSync(path.join(tools, 'package.json'), JSON.stringify({ name: 'probe-tools', version: '1.0.0', dependencies }))
    execSync('npm install --package-lock-only', { cwd: tools, stdio: 'pipe', env })
    execSync(SETUP_COMMANDS[0], { cwd: tree, stdio: 'pipe', env })
    assert.ok(fs.existsSync(path.join(tools, 'node_modules', 'asn-setup-probe', 'package.json')), '套件要裝在部署用的那份裡')
    assert.ok(!fs.existsSync(path.join(home, 'node_modules')), '不能裝到上層')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('#3790 沒有新的後台改動：什麼都不跑', () => withRepo(async repo => {
  await repo.baseline()
  const r = await auto(repo)
  assert.equal(r.status, 'idle')
  assert.deepEqual(r.commands, [])
}))

test('#3790 後台檔進主線且檢查全綠：先資料庫、再函式、再煙測，紀錄照舊，發版閘放行', () => withRepo(async repo => {
  await repo.baseline()
  repo.release()
  const sha = repo.commit({ [M2]: 'create table two (id int);', [RELAY]: 'export const v = 2' })
  assert.equal(repo.gate().state, 'not-deployed')
  const r = await auto(repo)
  assert.equal(r.status, 'deployed')
  assert.equal(r.sha, sha)
  assert.deepEqual(r.commands.slice(0, 2), SETUP_COMMANDS)
  const at = text => r.commands.findIndex(c => c.includes(text))
  assert.ok(at(migrationCommand(M2)) > 1 && at('functions deploy relay') > at(migrationCommand(M2)), r.commands.join('\n'))
  assert.deepEqual(r.probes, ['', `Bearer ${FAKE_KEY}`])
  assert.ok(repo.records('db').includes(`done:${sha}`) && repo.records('fn').includes(`done:${sha}`))
  assert.deepEqual(repo.gate(), { state: 'deployed', release: true })
  assert.equal((await auto(repo)).status, 'idle')
  assert.equal(repo.git(['worktree', 'list']).trim().split('\n').length, 1, '暫時工作樹要清掉')
}))

test('#3790 最新提交還沒綠：部署最近一個全綠且含改動的提交', () => withRepo(async repo => {
  await repo.baseline()
  const older = repo.commit({ [M2]: 'create table two (id int);' })
  repo.commit({ [M3]: 'create table three (id int);' })
  const r = await auto(repo, { green: sha => sha === older })
  assert.equal(r.status, 'deployed')
  assert.equal(r.sha, older)
  assert.ok(!r.commands.some(c => c.includes(M3)))
}))

test('#3790 主線檢查沒過：不部署', () => withRepo(async repo => {
  await repo.baseline()
  repo.commit({ [M2]: 'create table two (id int);' })
  const r = await auto(repo, { green: () => false })
  assert.equal(r.status, 'waiting')
  assert.deepEqual(r.commands, [])
}))

test('#3790 套 migration 失敗：停下、函式不部署、下一輪不自動重套', () => withRepo(async repo => {
  await repo.baseline()
  repo.commit({ [M2]: 'create table two (id int);', [RELAY]: 'export const v = 2' })
  const first = await auto(repo, { fail: M2 })
  assert.equal(first.status, 'failed')
  assert.ok(!first.commands.some(c => c.includes('functions deploy')))
  const again = await auto(repo)
  assert.equal(again.status, 'blocked')
  assert.match(again.reason, /部署紀錄不完整/)
  assert.deepEqual(again.commands, [])
}))

for (const [name, status, reason] of [['不是 401', 200, /401/], ['呼叫不到', new Error('連不上'), /沒有回應：連不上/]]) {
  test(`#3790 部署後煙測${name}：算失敗，紀錄撤銷，發版閘不放行、下一輪不自己重來`, () => withRepo(async repo => {
    await repo.baseline()
    repo.release()
    repo.commit({ [M2]: 'create table two (id int);' })
    const r = await auto(repo, { status })
    assert.equal(r.status, 'failed')
    assert.match(r.reason, reason)
    assert.equal(repo.gate().state, 'unknown')
    const again = await auto(repo)
    assert.equal(again.status, 'blocked')
    assert.deepEqual(again.commands, [])
  }))
}

for (const [name, revoke] of [['回非 0', async () => 1], ['丟錯', async () => { throw new Error('推不上去') }]]) {
  test(`#3790 煙測沒過、撤銷紀錄又${name}：閘沒關上，群組要講發版會照常放行`, () => withRepo(async repo => {
    await repo.baseline()
    repo.release()
    repo.commit({ [M2]: 'create table two (id int);' })
    const r = await auto(repo, { status: 500, revoke, via: async deps => ({ code: await main([], deps) }) })
    assert.equal(r.code, 1)
    assert.deepEqual(repo.gate(), { state: 'deployed', release: true })
    const d = daemon([{ status: r.code, stdout: r.text, stderr: '' }])
    d.step()
    assert.deepEqual(d.posts, [gateOpenMessage('資料庫')])
  }))
}

test('#3790 會刪資料的 migration、改舊 migration：停下來不碰正式庫', () => withRepo(async repo => {
  await repo.baseline()
  const before = repo.records('db')
  repo.commit({ [M2]: 'drop table one;', [DOWN]: 'create table one (id int);' })
  const drop = await auto(repo)
  assert.equal(drop.status, 'blocked')
  assert.match(drop.reason, /two\.sql 會刪掉資料表或型別，要擁有者同意/)
  assert.deepEqual(drop.commands, [])
  assert.deepEqual(repo.records('db'), before)
  repo.commit({ [M1]: 'select 2;' })
  assert.match(planBackend({ git: repo.git, sha: repo.git(['rev-parse', 'HEAD']).trim() }).blocked.join(), /被改或刪掉/)
}))

test('#3790 只報告：不建工作樹、不部署', () => withRepo(async repo => {
  await repo.baseline()
  repo.commit({ [M2]: 'create table two (id int);' })
  const r = await auto(repo, { dryRun: true })
  assert.equal(r.status, 'would-deploy')
  assert.deepEqual(r.commands, [])
}))

test('#3790 會刪資料的判斷：看會不會執行到，不看函式本體、註解與字串', () => {
  for (const sql of [
    'create or replace function f() returns void language plpgsql as $function$ begin delete from t where x; end; $function$;',
    'drop function f(); drop policy p on t; drop trigger if exists g on t; drop index i; alter table t drop constraint c;',
    'alter table t alter column a drop not null; alter table t alter column a drop default;',
    'revoke insert, truncate on t from anon; create trigger g before truncate on t execute function f();',
    "-- drop table t\n/* truncate t */ select 'delete from t';",
    'update t set a = 1 where b;',
  ]) assert.deepEqual(destructiveParts(sql), [], sql)
  for (const [sql, part] of [
    ['drop table if exists t;', '刪掉資料表或型別'],
    ['truncate t;', '清空資料表'],
    ['do $mig$ begin delete from t where id = 1; end $mig$;', '刪資料列'],
    ["select cron.schedule('p', '1 3 * * *', $$ delete from t where at < now() $$);", '刪資料列'],
    ["select cron.schedule('p', '1 3 * * *', 'delete from t where at < now() - interval ''1 day''');", '刪資料列'],
    ['alter table t drop column a;', '刪欄位'],
    ['alter table t drop a;', '刪欄位'],
    ['alter table t alter column a type int;', '改欄位型別'],
    ['update t set a = null;', '整欄改寫資料'],
  ]) assert.ok(destructiveParts(sql).includes(part), sql)
})

function daemon(results, sent = () => true) {
  const posts = []
  const options = []
  const logs = []
  let now = 0
  const deps = { now: () => now, log: s => logs.push(s) }
  const step = () => {
    now += BACKEND_EVERY_MS
    backendRound({}, deps, (message, extra) => { posts.push(message); options.push(extra); return sent() }, { run: () => results.shift() })
  }
  return { posts, options, logs, step }
}
const ok = stdout => ({ status: 0, stdout, stderr: '' })

test('#3790 常駐程式：閘沒關上的那一句貼不出去要下一輪再貼，貼出去就不重貼，也不另貼固定句', () => {
  const answers = [false, true]
  const d = daemon([{ status: 1, stdout: 'ASN_BACKEND_GATE_OPEN relay 函式\n', stderr: '' }, ok(''), ok('')], () => answers.shift() ?? true)
  for (let i = 0; i < 3; i++) d.step()
  assert.deepEqual(d.posts, [gateOpenMessage('relay 函式'), gateOpenMessage('relay 函式')])
  assert.ok(d.options.every(o => !o?.noAlert), '貼不出去要掛警示')
})

test('#3790 常駐程式：部署成功貼一次；失敗貼一次不重貼；卡住連兩輪同原因才講', () => {
  const d = daemon([
    ok('ASN_BACKEND_DEPLOYED 1234abcd 資料庫、relay 函式\n'),
    { status: 1, stdout: '', stderr: 'token sbp_abcdef123' }, { status: 1, stdout: '', stderr: 'x' },
    ok('ASN_BACKEND_BLOCKED 某支要擁有者同意\n'), ok('ASN_BACKEND_BLOCKED 某支要擁有者同意\n'), ok('ASN_BACKEND_BLOCKED 某支要擁有者同意\n'),
  ])
  for (let i = 0; i < 6; i++) d.step()
  assert.deepEqual(d.posts, [deployedMessage('1234abcd', '資料庫、relay 函式'), BACKEND_FAILED_MESSAGE, blockedMessage('某支要擁有者同意')])
  assert.ok(!d.logs.join('\n').includes('sbp_abcdef123'), 'log 不留金鑰樣式的字串')
})

test('#3790 常駐程式每輪把後台部署接在開版本 PR 前面', () => {
  const src = fs.readFileSync(new URL('../../../release/auto_publish.mjs', import.meta.url), 'utf8')
  assert.match(src, /if \(opts\.releasePr\) backendRound\([^\n]*\r?\n\s*if \(opts\.releasePr\) releasePrRound\(/)
})
