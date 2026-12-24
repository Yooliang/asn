import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const DIR = new URL('../../../.github/workflows/', import.meta.url)
const VAR = 'UI_SHOTS_RUNS_ON'
const expr = label => `\${{ (github.event.pull_request.head.repo.fork && fromJSON('"${label}"')) || fromJSON(vars.${VAR} || '"${label}"') }}`

export const MOVABLE = Object.freeze({
  'asn-linux-build.yml': ['sql-tests', 'bridge-check', 'headless-test', 'android-check', 'android-kotlin', 'smoke-ui', 'rust-test', 'build'],
  'asn-backend-tests.yml': ['edge-functions-run'],
  'asn-node-tests.yml': ['node-test-run', 'plugin-tests', 'console-tests'],
  'asn-ui-shots.yml': ['ui-shots', 'web-preview', 'web-app', 'ui-shots-effects', 'ui-shots-repeat', 'ui-shots-mobile'],
  'asn-linux-desktop-check.yml': ['desktop-check'],
  'site-deploy.yml': ['site-dryrun'],
  'console-deploy.yml': ['console-dryrun'],
  'webapp-deploy.yml': ['webapp-dryrun'],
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
      if (usesVar && /\bgithub\.event\.pull_request\.head\.repo\.fork\b/.test(ro) === false) p.push(`${where} 少了 fork 的 PR 一律用 GitHub 機器的退路`)
      if (usesVar) {
        const label = /fromJSON\('"([\w.-]+)"'\)\)/.exec(ro)?.[1]
        if (!label || ro !== expr(label)) p.push(`${where} 的 runs-on 寫法不是固定的那一句（fork 退路與變數退路的標籤要一致）`)
      }
    }
    for (const name of movable) {
      const t = jobsOf(src)[name]
      if (!t) { p.push(`${file} 找不到 ${name}`); continue }
      if (!runsOn(active(t)).includes(`vars.${VAR}`)) p.push(`${file} 的 ${name} 的 runs-on 要讀 ${VAR}`)
      if (/worktree add/.test(active(t)) && !/find "\$GITHUB_WORKSPACE" -mindepth 1 -delete/.test(active(t))) p.push(`${file} 的 ${name} 要先清掉自架機器上留下的工作目錄`)
    }
  }
  return p
}

const FILES = Object.fromEntries(fs.readdirSync(DIR).filter(f => f.endsWith('.yml')).map(f => [f, read(f)]))

test('#6972 可搬到自架機器的工作：runs-on 讀同一個變數、fork 的 PR 固定用 GitHub 機器、沒用密鑰與寫入權限', () => {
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
  assert.ok(broken('asn-node-tests.yml', ub, `\${{ fromJSON(vars.${VAR} || '"ubuntu-24.04"') }}`) > 0, '拿掉 fork 退路')
  assert.ok(broken('asn-node-tests.yml', ub, ub.replace("'\"ubuntu-24.04\"') }}", "'\"ubuntu-22.04\"') }}")) > 0, '退路標籤不一致')
  const moved = (file, name, ro) => runsOnProblems({ ...FILES, [file]: FILES[file].replace(jobsOf(FILES[file])[name], jobsOf(FILES[file])[name].replace(/^ {4}runs-on: .*$/m, `    runs-on: ${ro}`)) }).length
  assert.ok(moved('asn-release.yml', 'attest', ub) > 0, '發版的工作搬走')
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
