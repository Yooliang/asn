import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { PACK_COND, SAME_REPO, PACK_VAR, PACK_LONG_VAR, packRunsOn, packRunsOnLong } from '../helpers/pack-runs-on.mjs'

const DIR = new URL('../../../.github/workflows/', import.meta.url)
const VAR = PACK_VAR
const EVT = ['github', 'event_name'].join('.')
const expr = packRunsOn

export const MOVABLE = Object.freeze({
  'asn-backend-tests.yml': ['scope', 'edge-functions-run', 'edge-functions-gate', 'cloud-skill-doc', 'owner-names-guard'],
  'asn-linux-build.yml': ['scope', 'sql-tests', 'bridge-check', 'headless-test', 'android-check', 'android-kotlin', 'smoke-ui', 'smoke-ui-gate', 'rust-check', 'rust-test', 'build', 'linux-build-gate'],
  'asn-linux-desktop-check.yml': ['desktop-check'],
  'asn-node-tests.yml': ['scope', 'node-test-run', 'plugin-tests', 'console-tests', 'node-test-gate'],
  'asn-pr-checklist.yml': ['pr-checklist'],
  'asn-ui-shots.yml': ['changes', 'ui-shots', 'web-preview', 'web-app', 'web-preview-gate', 'ui-shots-effects', 'ui-shots-effects-merge', 'ui-shots-mobile', 'ui-shots-mobile-gate', 'ui-shots-repeat'],
  'console-deploy.yml': ['scope', 'console-dryrun', 'console-gate'],
  'site-deploy.yml': ['scope', 'site-dryrun', 'site-gate'],
  'webapp-deploy.yml': ['scope', 'webapp-dryrun', 'webapp-gate'],
  'liff-deploy.yml': ['scope', 'liff-dryrun', 'liff-gate'],
  'wezterm-build.yml': ['scope', 'wezterm-gate'],
})

export const LONG = Object.freeze({
  'asn-linux-build.yml': ['rust-test', 'linux-build-gate'],
  'asn-ui-shots.yml': ['ui-shots', 'ui-shots-effects', 'ui-shots-effects-merge'],
})

const read = file => fs.readFileSync(new URL(file, DIR), 'utf8').replace(/\r\n/g, '\n')
export const jobsOf = src => {
  const at = src.indexOf('\njobs:\n')
  const body = at < 0 ? '' : src.slice(at + 1)
  const out = {}
  const re = /^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:\n|(?![\s\S]))/gm
  for (let m; (m = re.exec(body));) out[m[1]] = m[0]
  return out
}
const active = t => t.split('\n').filter(l => !/^\s*#/.test(l)).join('\n')
const runsOn = t => /^ {4}runs-on: (.*)$/m.exec(t)?.[1]?.trim() ?? ''
const SECRET_OR_WRITE = /\bsecrets\.(?!GITHUB_TOKEN\b)\w+|^\s+[\w-]+: write\b/m

export const runsOnProblems = files => {
  const p = []
  for (const [file, src] of Object.entries(files)) {
    if (/self-hosted|gcp-trial/.test(active(src))) p.push(`${file} 不准寫死 self-hosted／gcp-trial，只能走變數 ${VAR}`)
    const movable = MOVABLE[file] ?? []
    if (movable.length) {
      const head = active(src.split('\njobs:\n')[0])
      if (!/^permissions:\n {2}contents: read\n/m.test(head)) p.push(`${file} 開頭一定要寫 permissions: contents: read（沒寫會用 repo 預設，可能是寫入），這個檔有工作要搬到自架機器`)
      if (SECRET_OR_WRITE.test(head)) p.push(`${file} 開頭（permissions 或 env）用到密鑰或寫入權限，這個檔的工作不准搬到自架機器`)
    }
    for (const [name, text] of Object.entries(jobsOf(src))) {
      const t = active(text), ro = runsOn(t), usesVar = ro.includes(`vars.${VAR}`)
      const where = `${file} 的 ${name}`
      if (usesVar && !movable.includes(name)) p.push(`${where} 不在可以搬到自架機器的名單上，runs-on 不准讀 ${VAR}`)
      if (usesVar && SECRET_OR_WRITE.test(t)) p.push(`${where} 用到密鑰或寫入權限，不准搬到自架機器`)
      if (usesVar && !ro.includes(PACK_COND)) p.push(`${where} 少了「本倉庫的合併包或版號合回分支，或主線 push」的條件，其餘一律用 GitHub 機器`)
      if (usesVar) {
        const label = /\|\| fromJSON\('"([\w.-]+)"'\) \}\}$/.exec(ro)?.[1]
        const long = (LONG[file] ?? []).includes(name)
        if (label && !long && ro.includes(PACK_LONG_VAR)) p.push(`${where} 不在長任務名單上，runs-on 不准讀 ${PACK_LONG_VAR}`)
        else if (!label || ro !== (long ? packRunsOnLong : expr)(label)) p.push(`${where} 的 runs-on 寫法不是固定的那一句（兩個退路的標籤要一致）`)
      }
    }
    for (const name of movable) {
      const t = jobsOf(src)[name]
      if (!t) { p.push(`${file} 找不到 ${name}`); continue }
      if (!runsOn(active(t)).includes(`vars.${VAR}`)) p.push(`${file} 的 ${name} 的 runs-on 要讀 ${VAR}`)
      if (/worktree add/.test(active(t)) && !/find "\$GITHUB_WORKSPACE" -mindepth 1 -delete/.test(active(t))) p.push(`${file} 的 ${name} 要先清掉自架機器上留下的工作目錄`)
    }
  }
  const sql = jobsOf(files['asn-linux-build.yml'] ?? '')['sql-tests'] ?? ''
  if (!active(sql).includes(`      max-parallel: \${{ ${PACK_COND} && fromJSON(vars.PACK_SQL_PARALLEL || '4') || 4 }}`)) p.push('asn-linux-build.yml 的 sql-tests 要有 max-parallel：合併包與主線讀 PACK_SQL_PARALLEL，沒設或其他一律 4（條件與 runs-on 同一句）')
  if (!active(sql).includes(`          ROOT_TESTS_JOBS: \${{ ${PACK_COND} && vars.PACK_SQL_JOBS || '' }}`)) p.push('asn-linux-build.yml 的 sql-tests 要帶 ROOT_TESTS_JOBS：合併包與主線讀 PACK_SQL_JOBS，沒設就空字串（條件與 runs-on 同一句）')
  for (const [file, src] of Object.entries(files)) {
    for (const line of active(src).split('\n')) {
      if (/key: apt-cache-/.test(line) && !line.includes('${{ runner.environment }}')) p.push(`${file} 的系統套件快取鍵要帶 runner.environment，自家機器與 GitHub 機器的快取不能混用：${line.trim()}`)
    }
  }
  const rel = jobsOf(files['asn-release-linux.yml'] ?? '').linux ?? ''
  if (!/uses: actions\/cache\/save@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+path: \$\{\{ runner\.temp \}\}\/apt-cache\n\s+key: \$\{\{ steps\.aptcache\.outputs\.cache-primary-key \}\}/.test(active(rel))) p.push('asn-release-linux.yml 的 linux 要存系統套件快取（GitHub 機器那一份），不然發版永遠是冷的')
  return p
}

const FILES = Object.fromEntries(fs.readdirSync(DIR).filter(f => f.endsWith('.yml')).map(f => [f, read(f)]))

test('#6972 可搬到自架機器的工作：runs-on 讀同一個變數、其餘一律用 GitHub 機器、沒用密鑰與寫入權限', () => {
  assert.deepEqual(runsOnProblems(FILES), [])
})

test('#6972 守門自我測試：改壞任一條都要紅（改的是記憶體裡的文字）', () => {
  const broken = (file, from, to) => {
    assert.ok(FILES[file].includes(from), `找不到要改的段落：${from}`)
    return runsOnProblems({ ...FILES, [file]: FILES[file].replace(from, to) }).length
  }
  const ub = expr('ubuntu-24.04')
  assert.ok(broken('asn-node-tests.yml', ub, 'self-hosted') > 0, '寫死 self-hosted')
  assert.ok(broken('asn-node-tests.yml', ub, 'ubuntu-24.04') > 0, '拿掉變數')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace("(startsWith(github.head_ref, 'pack/') || startsWith(github.head_ref, 'release/')) && ", '')) > 0, '拿掉「合併包」條件')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace(" || startsWith(github.head_ref, 'release/')", '')) > 0, '拿掉「發版線」條件')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace(SAME_REPO, '')) > 0, '拿掉只認本倉庫的條件')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace(` || (${EVT} == 'push' && github.ref == 'refs/heads/main')`, '')) > 0, '拿掉主線 push 的條件')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace("github.ref == 'refs/heads/main'", "github.ref == 'refs/heads/x'")) > 0, '主線條件改成別的分支')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace(`${EVT} == 'pull_request' && `, '')) > 0, '拿掉事件條件')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace("'\"ubuntu-24.04\"') }}", "'\"ubuntu-22.04\"') }}")) > 0, '退路標籤不一致')
  const moved = (file, name, ro) => runsOnProblems({ ...FILES, [file]: FILES[file].replace(jobsOf(FILES[file])[name], jobsOf(FILES[file])[name].replace(/^ {4}runs-on: .*$/m, `    runs-on: ${ro}`)) }).length
  assert.ok(broken('asn-linux-build.yml', 'vars.PACK_SQL_PARALLEL', 'vars.OTHER') > 0, '資料庫測試同時跑的份數不讀變數')
  assert.ok(broken('asn-linux-build.yml', 'apt-cache-${{ runner.os }}-${{ runner.environment }}-', 'apt-cache-${{ runner.os }}-') > 0, '系統套件快取鍵沒分開機器種類')
  assert.ok(broken('asn-release-linux.yml', 'apt-cache-${{ runner.os }}-${{ runner.environment }}-', 'apt-cache-${{ runner.os }}-') > 0, '發版還原的快取鍵沒分開機器種類')
  assert.ok(broken('asn-release-linux.yml', 'actions/cache/save@', 'actions/cache/restore@') > 0, '發版沒存系統套件快取')
  assert.ok(broken('asn-linux-build.yml', 'ROOT_TESTS_JOBS: ', 'ROOT_TESTS_OFF: ') > 0, '資料庫測試拿掉每份同時跑的支數')
  assert.ok(broken('asn-linux-build.yml', 'vars.PACK_SQL_JOBS', 'vars.OTHER') > 0, '每份同時跑的支數不讀變數')
  assert.ok(broken('asn-linux-build.yml', "vars.PACK_SQL_PARALLEL || '4') || 4", "vars.PACK_SQL_PARALLEL || '4') || 2") > 0, '其他一律 4 被改掉')
  assert.ok(broken('asn-linux-build.yml', "      max-parallel: ${{ ((", "      max-parallel: ${{ (github.head_ref == 'x' && ((") > 0, '同時跑的份數條件和 runs-on 不是同一句')
  assert.ok(broken('asn-linux-build.yml', '      max-parallel:', '      max-parallel-off:') > 0, '拿掉資料庫測試同時跑的份數')
  assert.ok(moved('asn-release.yml', 'attest', ub) > 0, '發版的工作搬走')
  for (const j of ['windows-check', 'windows-real']) assert.ok(moved('asn-linux-build.yml', j, expr('windows-latest')) > 0, `Windows 的 ${j} 搬走`)
  assert.ok(moved('wezterm-build.yml', 'cycle-test', ub) > 0, 'ubuntu-22.04 的工作搬走')
  assert.ok(moved('console-deploy.yml', 'console-deploy', expr('ubuntu-latest')) > 0, '有密鑰的部署工作搬走')
  assert.ok(moved('asn-issue-status.yml', 'merged', ub) > 0, '單的狀態自動換搬走')
  assert.ok(broken('asn-node-tests.yml', '  plugin-tests:\n', '  plugin-tests:\n    env:\n      K: ${{ secrets.SOMETHING }}\n') > 0, '搬走的工作用到密鑰')
  assert.ok(broken('asn-node-tests.yml', '  plugin-tests:\n', '  plugin-tests:\n    permissions:\n      contents: write\n') > 0, '搬走的工作有寫入權限')
  assert.ok(broken('console-deploy.yml', 'permissions:\n  contents: read\n', 'permissions:\n  contents: write\n') > 0, '檔案開頭改成寫入')
  assert.ok(broken('console-deploy.yml', 'permissions:\n  contents: read\n', 'permissions:\n  contents: read\n  issues: write\n') > 0, '檔案開頭加寫入權限')
  assert.ok(broken('console-deploy.yml', 'permissions:\n  contents: read\n', '') > 0, '檔案開頭沒寫 permissions')
  assert.ok(broken('site-deploy.yml', 'permissions:\n  contents: read\n', 'permissions:\n  contents: read\nenv:\n  K: ${{ secrets.SOMETHING }}\n') > 0, '檔案開頭的 env 帶密鑰')
  assert.ok(broken('asn-ui-shots.yml', 'find "$GITHUB_WORKSPACE" -mindepth 1 -delete', 'true') > 0, '拿掉工作目錄清理')
})

test('#7062 長任務讀 PACK_RUNS_ON_LONG：改壞會紅', () => {
  const swap = (file, name, ro) => runsOnProblems({ ...FILES, [file]: FILES[file].replace(jobsOf(FILES[file])[name], jobsOf(FILES[file])[name].replace(/^ {4}runs-on: .*$/m, () => `    runs-on: ${ro}`)) })
  const long = packRunsOnLong('ubuntu-24.04')
  assert.deepEqual(swap('asn-linux-build.yml', 'rust-test', long), [])
  assert.match(swap('asn-linux-build.yml', 'rust-test', expr('ubuntu-24.04')).join(), /rust-test 的 runs-on 寫法不是固定的那一句/)
  assert.match(swap('asn-ui-shots.yml', 'ui-shots-effects', long.replace('vars.PACK_RUNS_ON && ', '')).join(), /ui-shots-effects 的 runs-on 寫法不是固定的那一句/)
  assert.match(swap('asn-linux-build.yml', 'sql-tests', long).join(), /sql-tests 不在長任務名單上/)
})
