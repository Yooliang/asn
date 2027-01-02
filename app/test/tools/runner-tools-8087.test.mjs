import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { shellCommands } from '../helpers/shell-commands.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'
import { CHECKED_KINDS, CHECKER, HEAD, KINDS, MUST, NICE, SELF, commandsOf, commandsUsedBy, literalSpawns, movableJobs, parseTools, preflightProblem, unregistered } from '../helpers/runner-tools.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const readRepo = p => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')
const LIST = 'ci/runner-tools.tsv'
const raw = readRepo(LIST)
const rows = parseTools(raw)
const wfDir = path.join(root, '.github/workflows')
const workflows = Object.fromEntries(fs.readdirSync(wfDir).filter(f => f.endsWith('.yml')).map(f => [f, readRepo(`.github/workflows/${f}`)]))
const jobs = movableJobs(workflows)
const aptList = readRepo('ci/apt-build-packages.txt').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))

const NO_PREFLIGHT = [
  'asn-backend-tests.yml:scope', 'asn-backend-tests.yml:edge-functions-gate',
  'asn-linux-build.yml:scope', 'asn-linux-build.yml:linux-build-gate',
  'asn-node-tests.yml:scope', 'asn-node-tests.yml:node-test-gate',
  'asn-ui-shots.yml:web-preview-gate', 'asn-ui-shots.yml:ui-shots-mobile-gate',
  'console-deploy.yml:scope', 'console-deploy.yml:console-gate',
  'site-deploy.yml:scope', 'site-deploy.yml:site-gate',
  'webapp-deploy.yml:scope', 'webapp-deploy.yml:webapp-gate',
  'liff-deploy.yml:scope', 'liff-deploy.yml:liff-gate',
  'wezterm-build.yml:scope', 'wezterm-build.yml:wezterm-gate',
]
const NOT_ON_LINUX_CI = ['powershell', 'schtasks.exe', 'taskkill', 'zig']
const ONLY_ON_GITHUB = ['tauri-driver']

test('清單的格式：七欄、種類與誰裝都認得、沒有重複、寫到的工作都是真的可以搬到自己機器的工作', () => {
  assert.equal(raw.split('\n')[0], HEAD.join('\t'))
  const ids = new Set(jobs.map(j => j.id))
  const bad = []
  const seen = new Set()
  for (const r of rows) {
    if (r.cells.length !== HEAD.length || r.cells.some(c => !c.trim() || c !== c.trim())) { bad.push(`第 ${r.line} 行欄數不對或有空格子（沒有就寫 -）`); continue }
    if (!KINDS.includes(r.kind)) bad.push(`第 ${r.line} 行的種類不認得：${r.kind}`)
    if (![MUST, NICE, SELF].includes(r.by)) bad.push(`第 ${r.line} 行的誰裝不認得：${r.by}`)
    if (r.by !== SELF && !CHECKED_KINDS.includes(r.kind)) bad.push(`第 ${r.line} 行：檢查腳本不會查「${r.kind}」，不能寫成機器要先裝好`)
    if (r.min !== '-' && !/^\d+(\.\d+)*$/.test(r.min)) bad.push(`第 ${r.line} 行的最低版本不是版本號：${r.min}`)
    for (const id of r.jobs) if (id !== '*' && !ids.has(id)) bad.push(`第 ${r.line} 行寫的工作不存在，或不能搬到自己的機器：${id}`)
    const key = [r.kind, r.tool, r.pkg, r.by].join('|')
    if (seen.has(key)) bad.push(`第 ${r.line} 行重複`)
    seen.add(key)
  }
  assert.deepEqual(bad, [])
  assert.ok(rows.length >= 30, `清單只剩 ${rows.length} 項`)
})

test('可以搬到自己機器的工作，取完程式碼的下一步就對清單；沒取程式碼的工作只准用每台都要有的工具', () => {
  const bad = []
  for (const { id, job } of jobs) {
    const why = preflightProblem(job)
    if (!why && NO_PREFLIGHT.includes(id)) bad.push(`${id} 已經有檢查，從 NO_PREFLIGHT 拿掉`)
    if (!why) continue
    if (!NO_PREFLIGHT.includes(id)) { bad.push(`${id}：${why}`); continue }
    const missing = unregistered(id, commandsUsedBy(job, readRepo), rows.filter(r => r.by === MUST && r.jobs.includes('*')))
    if (missing.length) bad.push(`${id} 不會先檢查，用到的 ${missing.join('、')} 要在清單寫成「${MUST}」、用在 *`)
  }
  assert.deepEqual(bad, [])
  const whole = jobs.filter(({ job }) => JSON.stringify(job.steps).includes(`${CHECKER}\\" --all`)).map(j => j.id)
  assert.deepEqual(whole, ['asn-node-tests.yml:node-test-run'], '每張 PR 與每個合併包都會跑的那個工作要對整份清單，只在主線跑的打包才不會到主線才發現缺工具')
})

test('workflow 與它呼叫的 ci 腳本用到的指令，都登記在清單上而且寫了是哪個工作', () => {
  const bad = []
  let seen = 0
  for (const { id, job } of jobs) {
    const used = commandsUsedBy(job, readRepo)
    seen += used.length
    for (const c of unregistered(id, used, rows)) bad.push(`${id} 用到 ${c}，${LIST} 沒有登記`)
  }
  assert.ok(seen > 150, `只掃到 ${seen} 個指令，掃描可能失效`)
  assert.deepEqual(bad, [])
})

test('測試與建置腳本直接寫名字啟動的程式，都登記在清單上', () => {
  const found = literalSpawns(root, ['app/test', 'build', 'ci', 'supabase/test', 'site_console', 'site_demo', 'site_webapp', 'plugins', 'release'])
  assert.ok(found.size >= 10, `只掃到 ${found.size} 種，掃描可能失效`)
  const known = new Set(rows.flatMap(commandsOf))
  assert.deepEqual([...found].filter(([c]) => !known.has(c) && !NOT_ON_LINUX_CI.includes(c) && !ONLY_ON_GITHUB.includes(c)).map(([c, files]) => `${c}：${files[0]}`), [])
})

test('同一個套件不會一邊寫機器先裝好、一邊由工作自己裝；寫工作自己裝的系統套件真的有人裝', () => {
  const listed = rows.find(r => r.kind === '套件清單').jobs
  const twice = rows.filter(r => r.by === MUST && !r.jobs.includes('*') && r.jobs.every(j => listed.includes(j)) && r.pkg.split(' ').every(p => aptList.includes(p)))
  assert.deepEqual(twice.map(r => `${r.tool}：ci/apt-build-packages.txt 已經會裝，把「${MUST}」改成「${SELF}」`), [])
  const inWorkflows = Object.values(workflows).join('\n')
  const orphan = rows.filter(r => r.by === SELF && /^[a-z0-9.+-]+$/.test(r.pkg) && r.pkg !== '-').filter(r => !aptList.includes(r.pkg) && !new RegExp(`apt-install\\.sh[^\\n]*\\s${r.pkg.replaceAll('.', '\\.')}(?![\\w-])`).test(inWorkflows))
  assert.deepEqual(orphan.map(r => `${r.tool}：找不到哪裡裝 ${r.pkg}`), [])
})

test('守門自我測試：新指令沒登記、拿掉檢查那一步、檢查沒排在最前面，都抓得到', () => {
  const file = 'asn-linux-build.yml'
  const swap = (from, to) => {
    assert.ok(workflows[file].includes(from), from)
    return Object.fromEntries(movableJobs({ [file]: workflows[file].replace(from, to) }).map(j => [j.id, j.job]))
  }
  const added = swap('          node ../build/build-hooks-exe.mjs\n', '          node ../build/build-hooks-exe.mjs\n          rsync -a a b | zipinfo -1 x\n')
  assert.deepEqual(unregistered(`${file}:build`, commandsUsedBy(added[`${file}:build`], readRepo), rows), ['rsync', 'zipinfo'])
  const step = '      - name: 開跑前檢查機器工具\n        run: bash "$GITHUB_WORKSPACE/ci/check-runner-tools.sh"\n'
  assert.match(preflightProblem(swap(step, '')[`${file}:sql-tests`]), /下一步不是/)
  assert.match(preflightProblem(swap(step, `      - run: echo\n${step}`)[`${file}:sql-tests`]), /下一步不是/)
  assert.match(preflightProblem(swap(step, step.replace('run: bash', 'run: true || bash'))[`${file}:sql-tests`]), /沒有跑/)
  assert.match(preflightProblem(swap(step, step.replace('        run:', '        if: false\n        run:'))[`${file}:sql-tests`]), /不准有這個條件/)
  assert.match(preflightProblem(swap(step, step.replace('        run:', '        continue-on-error: true\n        run:'))[`${file}:sql-tests`]), /continue-on-error/)
  const less = rows.filter(r => r.tool !== 'jq')
  assert.deepEqual(unregistered(`${file}:linux-build-gate`, commandsUsedBy(jobs.find(j => j.id === `${file}:linux-build-gate`).job, readRepo), less), ['jq'])
})

test('從 shell 原文找出指令：管線、代換、條件、迴圈、包一層的都算，字串、樣式、函式、here-doc 內容不算', () => {
  const of = s => shellCommands(s).used
  assert.deepEqual(of('A=1 B="$(uname -s)" foo x | bar && ! baz; (qux) &'), ['bar', 'baz', 'foo', 'qux', 'uname'])
  assert.deepEqual(of("echo 'rm -rf | jq' \"date $(id -u) ls\""), ['echo', 'id'])
  assert.deepEqual(of('if a; then b; elif c; then d; else e; fi\nwhile f; do g; done < <(h)'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  assert.deepEqual(of('for x in one two; do go "$x"; done\nfor ((i = 0; i < 3; i++)); do up; done'), ['go', 'up'])
  assert.deepEqual(of('case "$x" in\n  a|b) one ;;\n  *) two ;;\nesac\nthree'), ['one', 'three', 'two'])
  assert.deepEqual(of('helper() {\n  real\n}\nhelper'), ['real'])
  assert.deepEqual(of('cat <<EOF\nnotacommand here\nEOF\nafter'), ['after', 'cat'])
  assert.deepEqual(of('env -u TOKEN node x\nsudo -n apt-get y\nxvfb-run -a -s "-screen 0" node z\ntimeout 5 curl u'), ['apt-get', 'curl', 'env', 'node', 'sudo', 'timeout', 'xvfb-run'])
  assert.deepEqual(of("dbus-run-session -- sh -ec 'printf x | keyring >/dev/null; cargo test -- --ignored'"), ['cargo', 'dbus-run-session', 'keyring', 'printf', 'sh'])
  assert.deepEqual(of('bash ci/retry.sh "說明" -- npm run build 2>&1 | tee log'), ['bash', 'npm', 'tee'])
  assert.deepEqual(of('[[ "$a" == b/* ]] && ok # note\nAPT=(sudo apt-get -y)\n"${APT[@]}" update'), ['ok'])
})

const linux = { skip: process.platform === 'win32' }
const PLAIN = ['bash', 'dirname', 'tee', 'paste']
const setup = (tools, lines) => {
  const dir = tmpDir('asn-runner-tools-')
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  for (const t of PLAIN) fs.symlinkSync(spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim(), path.join(bin, t))
  for (const [name, body] of Object.entries(tools)) fs.writeFileSync(path.join(bin, name), `#!${path.join(bin, 'bash')}\n${body}\n`, { mode: 0o755 })
  const list = path.join(dir, 'list.tsv')
  fs.writeFileSync(list, [HEAD, ...lines].map(l => l.join('\t')).join('\n') + '\n')
  return (args, env = {}) => {
    const r = spawnSync(path.join(bin, 'bash'), [path.join(root, CHECKER), '--list', list, ...args], { encoding: 'utf8', env: { PATH: bin, HOME: dir, ...env } })
    return { code: r.status, out: r.stdout + r.stderr }
  }
}
const row = (name, by = MUST, where = '*', { kind = '指令', pkg = `${name}-pkg`, min = '-' } = {}) => [kind, name, pkg, by, min, where, '說明']

test('#8087 缺的一次全部講出來：指令名、套件名都有，結束碼 1；建議的只提醒，工作自己裝的不管', linux, () => {
  const run = setup({ here: 'exit 0' }, [row('here'), row('file'), row('jq'), row('zstd', NICE), row('deno', SELF)])
  const r = run(['--all'])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /這台機器有 2 項不合/)
  assert.match(r.out, /找不到 file（套件：file-pkg）/)
  assert.match(r.out, /找不到 jq（套件：jq-pkg）/)
  assert.match(r.out, /要裝：file-pkg jq-pkg/)
  assert.match(r.out, /::warning::[^\n]*zstd/)
  assert.doesNotMatch(r.out, /deno|找不到 here/)
  const ok = setup({ here: 'exit 0' }, [row('here'), row('zstd', NICE)])(['--all'])
  assert.equal(ok.code, 0, ok.out)
})

test('#8087 在工作裡跑時只看那個工作要的；工作名從 GitHub 給的環境變數讀', linux, () => {
  const run = setup({}, [row('file', MUST, 'a.yml:build'), row('jq', MUST, 'a.yml:gate,b.yml:build'), row('dirname')])
  const gh = (wf, job) => ({ GITHUB_WORKFLOW_REF: `o/r/.github/workflows/${wf}@refs/heads/main`, GITHUB_JOB: job })
  const build = run([], gh('a.yml', 'build'))
  assert.equal(build.code, 1, build.out)
  assert.match(build.out, /找不到 file/)
  assert.doesNotMatch(build.out, /jq/)
  assert.equal(run([], gh('a.yml', 'other')).code, 0)
  assert.match(run(['--job', 'b.yml:build']).out, /找不到 jq/)
})

test('#8087 一組指令少哪個講哪個；幾個名字擇一的有一個就過；版本太舊、環境變數沒設、root、要密碼都會停', linux, () => {
  const sum = path.join(tmpDir('asn-runner-summary-'), 's.md')
  const cases = [
    [{ cp: '', mv: '' }, row('cp mv rm'), /找不到 rm（/],
    [{}, row('chrome|chromium'), /找不到 chrome（/],
    [{ git: 'echo git version 2.9.5' }, row('git', MUST, '*', { min: '2.28' }), /git 的版本 2\.9\.5 太舊，至少要 2\.28/],
    [{}, row('NDK_HOME/bin/clang', MUST, '*', { kind: '路徑' }), /環境變數 NDK_HOME 沒有設/],
    [{ id: 'echo 0' }, row('一般使用者', MUST, '*', { kind: '帳號', pkg: '-' }), /現在用 root 在跑，要換成一般帳號。/],
    [{ sudo: 'exit 1' }, row('sudo', MUST, '*', { kind: '免密碼' }), /sudo 要輸入密碼或不能用/],
  ]
  for (const [tools, line, want] of cases) {
    const r = setup(tools, [line])(['--all'], { GITHUB_STEP_SUMMARY: sum })
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, want)
    assert.match(fs.readFileSync(sum, 'utf8'), want)
  }
  const pass = [
    [{ chromium: '' }, row('chrome|chromium')],
    [{ git: 'echo git version 2.43.0' }, row('git', MUST, '*', { min: '2.28' })],
    [{ git: 'echo git version 3.0' }, row('git', MUST, '*', { min: '2.28' })],
    [{ id: 'echo 1001' }, row('一般使用者', MUST, '*', { kind: '帳號', pkg: '-' })],
    [{ sudo: 'exit 0' }, row('sudo', MUST, '*', { kind: '免密碼' })],
  ]
  for (const [tools, line] of pass) {
    const r = setup(tools, [line])(['--all'])
    assert.equal(r.code, 0, r.out)
  }
})

test('#8087 清單讀不到、空的、沒說是哪個工作，都不當作通過', linux, () => {
  assert.equal(setup({}, [])(['--all']).code, 2)
  assert.equal(setup({}, [row('x')])([]).code, 2)
  assert.equal(setup({}, [row('x')])(['--all', '--list', '/no/such/list']).code, 2)
  assert.match(setup({}, [row('x', MUST, '*', { kind: '沒聽過' })])(['--all']).out, /不認得的種類/)
})
