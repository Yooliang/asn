import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { IDENT } from '../helpers/release-line-repo.mjs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import { DEMO_BASES, DEMO_SKINS, DEPLOYED_FILE, PREVIEW_GATE, checkedProblems, decide, jobTitle, main, previewJobName, readJobs, readOnline } from '../../../ci/demo_deploy.mjs'
import { DEMO_DEPLOY_RE, demoScopeOf } from '../../../ci/scope.mjs'

const root = new URL('../../../', import.meta.url)
const fixture = name => JSON.parse(fs.readFileSync(new URL(`../fixtures/demo-deploy/${name}`, import.meta.url), 'utf8'))
const PUSH = fixture('push-main-50730170367.json')
const PR = fixture('pull-request-50730642592.json')
const withJob = (title, patch) => PUSH.jobs.map(j => (jobTitle(j) === title ? { ...j, ...patch } : j))

const repo = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-deploy-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const git = args => spawnSync('git', [...IDENT, ...args], { cwd: dir, encoding: 'utf8' })
  const ok = args => { const r = git(args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
  ok(['init', '--quiet', '-b', 'main'])
  const commit = (file, text = file) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
    ok(['add', '-A'])
    ok(['commit', '--quiet', '-m', file])
    return ok(['rev-parse', 'HEAD'])
  }
  const move = (from, to) => { fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true }); ok(['mv', from, to]); ok(['commit', '--quiet', '-m', `mv ${to}`]); return ok(['rev-parse', 'HEAD']) }
  const publish = () => ok(['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  return { dir, git, ok, commit, move, publish }
}

test('#3878 外觀名單與工作名：和 ui-shots 的 matrix、彙總工作名只有一份', () => {
  const { wf } = loadWorkflow(fs.readFileSync(new URL('.github/workflows/asn-ui-shots.yml', root), 'utf8'), 'asn-ui-shots.yml')
  assert.deepEqual(wf.jobs['web-preview'].strategy.matrix.skin, DEMO_SKINS)
  assert.equal(wf.jobs['web-preview-gate'].name, PREVIEW_GATE)
  for (const s of DEMO_SKINS) assert.equal(wf.jobs['web-preview'].name.replace('${{ matrix.skin }}', s), previewJobName(s))
  const up = stepsOf(wf.jobs['web-preview']).find(s => /^actions\/upload-artifact@/.test(s.uses ?? ''))
  assert.equal(up.with.name, 'demo-dist')
  assert.match(up.if, /^github\.event_name\s==\s'push'\s&&\smatrix\.skin\s==\s'aero'$/)
  assert.equal(up.with['if-no-files-found'], 'error')
  assert.equal(up.with.overwrite, 'true', '重跑時同名照樣上傳')
  assert.equal(up.with['retention-days'], '7')
  const steps = stepsOf(wf.jobs['web-preview'])
  assert.ok(steps.indexOf(up) > steps.findIndex(s => /site_demo\/check\.mjs/.test(s.run ?? '')), '檢查通過之後才上傳')
})

test('#3878 主線檢查：真的推 main 那一輪三套與彙總都 success 才算過；PR 略過的那一輪、失敗、少一筆、多一筆都講明', () => {
  assert.deepEqual(checkedProblems(PUSH.jobs), [])
  const pr = checkedProblems(PR.jobs)
  assert.equal(pr.length, 3)
  for (const s of DEMO_SKINS) assert.ok(pr.some(p => p.includes(previewJobName(s)) && p.includes('0 筆')), s)
  assert.match(checkedProblems(withJob(previewJobName('line'), { conclusion: 'failure' })).join(), /（line）」不是 success（failure）/)
  assert.match(checkedProblems(withJob(PREVIEW_GATE, { conclusion: 'cancelled' })).join(), /「預覽站瀏覽器檢查」不是 success（cancelled）/)
  assert.match(checkedProblems(withJob(previewJobName('aero'), { status: 'in_progress', conclusion: null })).join(), /不是 success（in_progress）/)
  assert.match(checkedProblems(PUSH.jobs.filter(j => jobTitle(j) !== previewJobName('modern'))).join(), /（modern）」有 0 筆/)
  assert.match(checkedProblems([...PUSH.jobs, PUSH.jobs.find(j => jobTitle(j) === PREVIEW_GATE)]).join(), /「預覽站瀏覽器檢查」有 2 筆/)
})

test('#3878 讀工作清單：讀這一次嘗試、一頁讀完才算數，讀不到、不是 JSON、編號不對都丟錯', () => {
  const asked = []
  const gh = body => args => { asked.push(args); return { status: 0, stdout: typeof body === 'string' ? body : JSON.stringify(body), stderr: '' } }
  assert.equal(readJobs(gh(PUSH), { repo: 'o/r', runId: '50730170367', attempt: '2' }).length, PUSH.jobs.length)
  assert.deepEqual(asked.at(-1), ['api', 'repos/o/r/actions/runs/50730170367/attempts/2/jobs?per_page=100'])
  assert.throws(() => readJobs(gh({ ...PUSH, total_count: 120 }), { repo: 'o/r', runId: '1', attempt: '1' }), /沒讀完（11／120）/)
  assert.throws(() => readJobs(gh('<html>'), { repo: 'o/r', runId: '1', attempt: '1' }), /不是合法的 JSON/)
  assert.throws(() => readJobs(gh({ total_count: 0 }), { repo: 'o/r', runId: '1', attempt: '1' }), /看不出有哪些工作/)
  assert.throws(() => readJobs(() => ({ status: 1, stdout: '', stderr: 'HTTP 403' }), { repo: 'o/r', runId: '1', attempt: '1' }), /讀不到那一輪的工作清單：HTTP 403/)
  assert.throws(() => readJobs(gh(PUSH), { repo: 'o/r', runId: '1;rm', attempt: '1' }), /編號或嘗試次數不對/)
  assert.throws(() => readJobs(gh(PUSH), { repo: 'o/r', runId: '1', attempt: '' }), /編號或嘗試次數不對/)
})

const answer = (status, text = '') => async () => ({ ok: status >= 200 && status < 300, status, text: async () => text, body: { cancel: async () => {} } })

test('#3878 讀線上記的提交：404 當第一次、其他錯誤與看不懂的內容都丟錯', async () => {
  const sha = 'a'.repeat(40)
  const asked = []
  assert.deepEqual(await readOnline(async (url, o) => { asked.push(url); return answer(200, `${sha}\n`)() }, 1), { sha })
  assert.equal(asked[0], `${DEMO_BASES[0]}/${DEPLOYED_FILE}?t=1`)
  assert.deepEqual(await readOnline(answer(404), 1), { missing: true })
  await assert.rejects(readOnline(answer(503), 1), /讀不到線上的 deployed\.txt：.* 回 HTTP 503/)
  for (const s of [401, 403, 410]) await assert.rejects(readOnline(answer(s), 1), new RegExp(`回 HTTP ${s}`), String(s))
  await assert.rejects(readOnline(async () => { throw new Error('ECONNRESET') }, 1), /連不上/)
  await assert.rejects(readOnline(answer(200, '<html>not found</html>'), 1), /不是一個提交/)
})

test('#3878 判斷：真的 git 倉庫上逐條走過', t => {
  const r = repo(t)
  const base = r.commit('README.md')
  const docs = r.commit('docs/a.md')
  const ui = r.commit('app/ui/x.mjs')
  const fbv = r.commit('release/FIREBASE_TOOLS_VERSION', '15.35.0\n')
  r.ok(['checkout', '--quiet', '-b', 'side', base])
  const side = r.commit('docs/side.md')
  r.ok(['checkout', '--quiet', 'main'])
  const moved = r.move('app/ui/x.mjs', 'docs/x.mjs')
  r.publish()
  r.ok(['checkout', '--quiet', '-b', 'later', moved])
  const later = r.commit('site_demo/later.mjs')
  r.ok(['checkout', '--quiet', 'main'])
  const git = r.git
  assert.throws(() => decide({ git, head: side, online: { missing: true } }), /不在主線上/)
  assert.throws(() => decide({ git, head: 'x', online: { missing: true } }), /提交不對/)
  assert.deepEqual(decide({ git, head: docs, online: { missing: true } }).deploy, true)
  assert.equal(decide({ git, head: docs, online: { sha: docs } }).deploy, false)
  assert.equal(decide({ git, head: docs, online: { sha: 'f'.repeat(40) } }).deploy, true)
  assert.match(decide({ git, head: docs, online: { sha: ui } }).why, /更新的提交/)
  assert.equal(decide({ git, head: docs, online: { sha: ui } }).deploy, false)
  assert.equal(decide({ git, head: docs, online: { sha: base } }).deploy, false, '只改文件不部署')
  assert.match(decide({ git, head: docs, online: { sha: base } }).why, /沒有改到 demo 站/)
  assert.equal(decide({ git, head: ui, online: { sha: docs } }).deploy, true, '改到畫面要部署')
  assert.match(decide({ git, head: ui, online: { sha: docs } }).why, /app\/ui\/x\.mjs/)
  assert.equal(decide({ git, head: fbv, online: { sha: ui } }).deploy, true, '改到部署管線本身也要部署')
  assert.equal(decide({ git, head: moved, online: { sha: fbv } }).deploy, true, '從畫面搬出去也算改到（舊路徑）')
  assert.equal(decide({ git, head: docs, online: { sha: side } }).deploy, true, '線上的不是祖先')
  assert.match(decide({ git, head: moved, online: { sha: later } }).why, /不在主線上/, '線上是較新但沒進主線的分支：照樣蓋回主線')
  assert.equal(decide({ git, head: moved, online: { sha: later }, recheck: true }).deploy, true)
  assert.equal(decide({ git, head: docs, online: { sha: base }, recheck: true }).deploy, true, '部署前再查只看新舊，不再看範圍')
  assert.equal(decide({ git, head: docs, online: { sha: ui }, recheck: true }).deploy, false)
  const broken = args => (args[0] === 'merge-base' ? { status: 128, stdout: '', stderr: 'fatal: bad object' } : git(args))
  assert.throws(() => decide({ git: broken, head: docs, online: { missing: true } }), /git merge-base 失敗：fatal: bad object/)
  const noDiff = args => (args.includes('diff') ? { status: 128, stdout: '', stderr: 'fatal: bad revision' } : git(args))
  assert.throws(() => decide({ git: noDiff, head: ui, online: { sha: docs } }), /git diff 失敗/)
})

test('#3878 範圍：預覽站範圍或部署管線本身的檔才算，空清單不算', () => {
  for (const f of ['site_demo/build.mjs', 'app/ui/pages/list/list.html', '.github/workflows/demo-deploy.yml', 'ci/demo_deploy.mjs', 'release/FIREBASE_TOOLS_VERSION', 'release/online_checks.mjs', '.github/workflows/asn-ui-shots.yml']) assert.equal(demoScopeOf([f]).deploy, true, f)
  for (const f of ['docs/a.md', 'supabase/functions/x.ts', 'release/prep2.mjs', 'site_console/public/app.js', '.github/workflows/console-deploy.yml']) assert.equal(demoScopeOf([f]).deploy, false, f)
  assert.equal(demoScopeOf([]).deploy, false)
  assert.equal(demoScopeOf(['', ' ']).deploy, false)
  assert.ok(DEMO_DEPLOY_RE.test('ci/demo_deploy.mjs'))
})

test('#3878 命令列：plan、recheck、verify 三種模式照判斷輸出，出錯回 1 並講明', async t => {
  const r = repo(t)
  const base = r.commit('README.md')
  const ui = r.commit('site_demo/lib/x.mjs')
  r.publish()
  const lines = []
  const logs = []
  const gh = body => () => ({ status: 0, stdout: JSON.stringify(body), stderr: '' })
  const env = { GITHUB_REPOSITORY: 'o/r', RUN_ID: '7', RUN_ATTEMPT: '1', HEAD_SHA: ui }
  const deps = (o = {}) => ({ git: r.git, gh: gh(PUSH), fetchFn: answer(200, base), now: () => 1, sleep: async () => {}, out: s => lines.push(s), log: s => logs.push(s), ...o })
  const sums = []
  assert.equal(await main(['plan'], env, deps({ summary: s => sums.push(s) })), 0)
  assert.deepEqual(lines, ['deploy=true'])
  assert.match(sums.join(), /判斷：要部署，從線上的 [0-9a-f]{8} 起改到 1 個 demo 站的檔/)
  assert.equal(await main(['plan'], env, deps({ fetchFn: answer(500), summary: s => sums.push(s) })), 1)
  assert.match(sums.at(-1), /出錯：讀不到線上的 deployed\.txt/)
  assert.equal(await main(['plan'], env, deps({ fetchFn: answer(200, ui) })), 0)
  assert.equal(lines.at(-1), 'deploy=false')
  lines.length = 0
  assert.equal(await main(['plan'], env, deps({ gh: gh(PR) })), 1)
  assert.deepEqual(lines, [], '沒過就不輸出')
  assert.match(logs.at(-1), /主線的預覽站檢查沒有全部通過/)
  assert.match(logs.at(-1), new RegExp(ui.slice(0, 8)))
  assert.equal(await main(['plan'], env, deps({ fetchFn: answer(500) })), 1)
  assert.equal(await main(['recheck'], env, deps({ gh: () => { throw new Error('recheck 不該讀工作清單') } })), 0)
  assert.equal(lines.at(-1), 'deploy=true')
  assert.equal(await main([], env, deps()), 1)
  assert.match(logs.at(-1), /不認得的模式/)

  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-dist-'))
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dist, 'index.html'), '<title>示範</title>')
  let calls = 0
  const asked = new Set()
  const online = stale => async url => { calls++; asked.add(url.replace(/\?t=\d+$/, '')); const text = url.includes(DEPLOYED_FILE) ? (calls <= stale ? base : ui) : '<title>示範</title>'; return answer(200, text)() }
  assert.equal(await main(['verify', dist], env, deps({ fetchFn: online(2) })), 0, 'CDN 慢一點也會等到')
  assert.match(logs.at(-1), /線上核對通過（第 2 次）/)
  assert.deepEqual([...asked].sort(), DEMO_BASES.flatMap(b => [`${b}/${DEPLOYED_FILE}`, `${b}/index.html`]).sort(), '兩個網址都要核對')
  calls = 0
  assert.equal(await main(['verify', dist], env, deps({ fetchFn: online(1000) })), 1)
  assert.match(logs.at(-1), /線上核對沒過：.*這次部署的提交/)
  assert.equal(await main(['verify', dist], env, deps({ fetchFn: async () => answer(200, ui)() })), 1, '首頁不同也不過')
  assert.equal(await main(['verify'], env, deps()), 1)
})
