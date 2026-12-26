import test from 'node:test'; import { packRunsOn, packRunsOnLong } from '../helpers/pack-runs-on.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs, pickFiles } from '../../../ci/run-root-tests.mjs'

const root = new URL('../../../', import.meta.url)
const wfDir = new URL('.github/workflows/', root)
const workflows = fs.readdirSync(wfDir).filter(f => /\.ya?ml$/.test(f)).map(f => [f, fs.readFileSync(new URL(f, wfDir), 'utf8')])
// 共用的本地 composite action（.github/actions/**/*.yml）也要掃：裡面的 uses: 一樣要鎖到完整 commit（#1892）
const actionsDir = new URL('.github/actions/', root)
const actionFiles = fs.existsSync(actionsDir)
  ? fs.readdirSync(actionsDir, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => /\.ya?ml$/.test(f)).map(f => [`actions/${f}`, fs.readFileSync(new URL(f, actionsDir), 'utf8')])
  : []

test('每個 workflow 的 uses: 都鎖到 40 位的 commit（本地 ./ 例外）', () => {
  assert.ok(workflows.length >= 3, '找到的 workflow 數不對，檢查規則可能失效')
  const bad = []
  let seen = 0
  assert.ok(actionFiles.length >= 1, '.github/actions/ 底下找不到任何 yml，掃描範圍可能失效')
  for (const [f, src] of [...workflows, ...actionFiles]) {
    for (const m of src.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      seen++
      const ref = m[1]
      if (ref.startsWith('./')) continue
      if (!/^[\w.-]+\/[\w.\/-]+@[0-9a-f]{40}$/.test(ref)) bad.push(`${f}: ${ref}`)
    }
  }
  assert.ok(seen >= 20, `uses: 只找到 ${seen} 個，檢查規則可能失效`)
  assert.deepEqual(bad, [])
})

test('android-kotlin 的 WRY 參數不寫死，從 tauri.conf.json 與 Cargo.toml 讀', () => {
  const src = workflows.find(([f]) => f === 'asn-linux-build.yml')[1]
  assert.ok(!/WRY_ANDROID_PACKAGE:\s*\S/.test(src) && !/WRY_ANDROID_LIBRARY:\s*\S/.test(src), '不能在 env: 寫死')
  assert.match(src, /require\('\.\/tauri\.conf\.json'\)\.identifier/)
  assert.match(src, /\[lib\\\]/)
})

test('identifier、Kotlin 套件路徑、MainActivity 的 package 三者一致；[lib] name 存在', () => {
  const tauri = new URL('app/src-tauri/', root)
  const id = JSON.parse(fs.readFileSync(new URL('tauri.conf.json', tauri), 'utf8')).identifier
  assert.match(id, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/)
  const main = fs.readFileSync(new URL(`gen/android/app/src/main/java/${id.replaceAll('.', '/')}/MainActivity.kt`, tauri), 'utf8')
  assert.match(main, new RegExp(`^package ${id.replaceAll('.', '\\.')}\\s*$`, 'm'))
  const cargo = fs.readFileSync(new URL('Cargo.toml', tauri), 'utf8')
  const lib = cargo.split(/\r?\n\[/).find(s => s.startsWith('lib]'))
  assert.match(lib ?? '', /^name\s*=\s*"[a-z][a-z0-9_]*"/m)
})

// WezTerm 自建的 release 不能被標成整個 repo 的 Latest（否則 repo 首頁和 releases/latest 會指到 WezTerm，而不是 ASN）。
// 光帶 --latest=false 不夠：repo 沒有別的正式 release 時 GitHub 仍會把它當成 Latest（11-10 asn.1 第一次發佈就是這樣），所以一律建成預發行
test('wezterm-build 的每一處 gh release create 都帶 --latest=false 與 --prerelease', () => {
  const scriptsDir = new URL('build/wezterm/', root)
  const files = [
    ['wezterm-build.yml', fs.readFileSync(new URL('wezterm-build.yml', wfDir), 'utf8')],
    ...fs.readdirSync(scriptsDir).filter(f => /^wezterm-.*\.sh$/.test(f)).map(f => [f, fs.readFileSync(new URL(f, scriptsDir), 'utf8')]),
  ]
  let seen = 0
  const bad = []
  for (const [f, src] of files) {
    for (const line of releaseCreateLines(src)) {
      seen++
      if (!/--latest=false\b/.test(line) || !/--prerelease\b/.test(line)) bad.push(`${f}: ${line.trim().slice(0, 80)}`)
    }
  }
  assert.ok(seen >= 1, '找不到任何 gh release create，檢查規則可能失效')
  assert.deepEqual(bad, [])
})

// 取出每一處 gh release create 的整條指令（接上以反斜線結尾的續行；LF 與 CRLF 都行；註解行不算）
function releaseCreateLines(src) {
  return src.replace(/\\\r?\n/g, ' ').split(/\r?\n/).filter(l => /gh\s+release\s+create\b/.test(l) && !/^\s*#/.test(l))
}

test('releaseCreateLines：LF、CRLF 的續行都接得起來，旗標在第二行也判得出來', () => {
  for (const eol of ['\n', '\r\n']) {
    const withFlag = ['gh release create v1 \\', '  --latest=false \\', '  a.zip'].join(eol)
    const without = ['gh release create v1 \\', '  --title x \\', '  a.zip'].join(eol)
    const l1 = releaseCreateLines(withFlag)
    const l2 = releaseCreateLines(without)
    assert.equal(l1.length, 1)
    assert.match(l1[0], /--latest=false/)
    assert.equal(l2.length, 1)
    assert.doesNotMatch(l2[0], /--latest=false/)
  }
  assert.equal(releaseCreateLines('# gh release create x').length, 0)
})

// #1973 冒煙測試是獨立 job（與 build 並行）：搬出去不能變成「沒人跑冒煙」，也不能在 build 裡又跑一次。
const linuxBuildWf = () => workflows.find(([f]) => f === 'asn-linux-build.yml')[1].replace(/\r\n/g, '\n')
const jobText = (src, name) => {
  const m = src.match(new RegExp(String.raw`^  ${name}:\n([\s\S]*?)(?=^  [A-Za-z0-9_-]+:\n|(?![\s\S]))`, 'm'))
  return m ? m[1] : null
}
const shardCount = smoke => { const m = smoke.match(/^\s+shard: \[([^\]]*)\]/m); return m ? m[1].split(',').filter(x => x.trim()).length : 0 }
const smokeJobProblems = src => {
  const problems = []
  const smoke = jobText(src, 'smoke-ui')
  const build = jobText(src, 'build')
  if (smoke === null) problems.push('沒有 smoke-ui job')
  else {
    if (!/^\s+run: node test\/smoke\/smoke-ui\.mjs --shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\} --manifest=.+$/m.test(smoke)) problems.push('smoke-ui job 沒有用 --shard=<片>/<總片數> 與 --manifest 跑 node test/smoke/smoke-ui.mjs')
    if (/--only|continue-on-error|\|\| true/.test(smoke)) problems.push('smoke-ui job 不准只跑部分情境或吞掉失敗')
    // #1975：4 片並行、fail-fast: false（一片紅其他片照跑完）、每片都上傳清單（不論紅綠）
    if (shardCount(smoke) !== 4) problems.push('smoke-ui job 的 matrix.shard 不是 4 片')
    if (!/^\s+fail-fast: false\s*$/m.test(smoke)) problems.push('smoke-ui job 沒有 fail-fast: false')
    if (!/if: always\(\)\n\s+uses: actions\/upload-artifact@[^\n]*\n\s+with:\n\s+name: smoke-manifest-\$\{\{ matrix\.shard \}\}/.test(smoke)) problems.push('smoke-ui job 沒有（不論紅綠都）上傳本片的情境清單')
    if (!/node \.\.\/release\/prep\.mjs/.test(smoke)) problems.push('smoke-ui job 沒有先跑 prep.mjs（沒有 ui/vendor）')
    if (!/apt-install\.sh[^\n]*fonts-droid-fallback/.test(smoke) || !/fc-list :lang=zh/.test(smoke)) problems.push('smoke-ui job 沒有安裝並檢查中文字型（冒煙靠它量長名字省略號）')
    if ((smoke.match(/^\s+needs:.*$/gm) ?? []).some(l => !/^\s+needs: scope\s*$/.test(l))) problems.push('smoke-ui job 不能 needs 別的 job（要和 build 並行；只准 needs: scope）')
  }
  const gate = jobText(src, 'smoke-ui-gate')
  if (gate === null) problems.push('沒有 smoke-ui-gate 彙總 job')
  else {
    if (!/^    needs: (smoke-ui|\[scope, smoke-ui\])\s*$/m.test(gate)) problems.push('smoke-ui-gate 沒有 needs: smoke-ui')
    if (!/^    if: (always\(\)|\$\{\{ always\(\) && needs\.scope\.outputs\.smoke == 'true' \}\})\s*(#.*)?$/m.test(gate)) problems.push('smoke-ui-gate 沒有 if: always()（分片紅了就不會跑，守門等於消失）')
    const n = gate.match(/smoke-shard-gate\.mjs[^\n]*--shards (\d+)/)?.[1]
    if (Number(n) !== shardCount(smoke ?? '')) problems.push(`smoke-ui-gate 的 --shards（${n}）和 matrix 片數（${shardCount(smoke ?? '')}）不一致`)
    if (!/needs\.smoke-ui\.result/.test(gate) || !/!= "success"/.test(gate)) problems.push('smoke-ui-gate 沒有檢查分片本身是否全部成功')
    if (!/download-artifact@[0-9a-f]{40}/.test(gate) || !/smoke-manifest-\*/.test(gate)) problems.push('smoke-ui-gate 沒有下載各片清單')
    if (/continue-on-error|\|\| true/.test(gate.replace(/continue-on-error: true   # 一份都沒有[^\n]*/, '').replace(/\|\| rc=1/g, ''))) problems.push('smoke-ui-gate 不准吞掉失敗')
  }
  if (build === null) problems.push('沒有 build job')
  else if (/smoke-ui\.mjs|smoke:ui/.test(build)) problems.push('build job 不該再跑冒煙（已搬到 smoke-ui）')
  return problems
}

test('#1973 smoke-ui 是獨立 job：跑整支 smoke-ui.mjs、先 prep、不 needs build；build 不再重複跑冒煙', () => {
  assert.deepEqual(smokeJobProblems(linuxBuildWf()), [])
})

test('#1973 守門本身會紅：拿掉 smoke-ui job、或 build 又跑冒煙、或只跑部分情境，都要被抓到', () => {
  const src = linuxBuildWf()
  const smoke = jobText(src, 'smoke-ui')
  assert.ok(smoke)
  const without = src.replace(`  smoke-ui:\n${smoke}`, '')
  assert.ok(smokeJobProblems(without).some(p => /沒有 smoke-ui job/.test(p)))
  const dup = src.replace('      - name: 上傳成品', '      - name: 冒煙\n        run: node test/smoke/smoke-ui.mjs\n\n      - name: 上傳成品')
  assert.ok(smokeJobProblems(dup).some(p => /build job 不該再跑冒煙/.test(p)))
  const nofont = src.replace('no-install-recommends fonts-droid-fallback', 'no-install-recommends fonts-dejavu-core')
  assert.ok(smokeJobProblems(nofont).some(p => /中文字型/.test(p)))
  const partial = src.replace('--manifest=', '--only m-signed-in --manifest=')
  assert.ok(smokeJobProblems(partial).length > 0)
})

test('#1975 冒煙分片守門：matrix 4 片、fail-fast: false、每片上傳清單、彙總 job 一定跑且檢查分片結果；拿掉任何一項都要被抓到', () => {
  const src = linuxBuildWf()
  const has = (s, re) => smokeJobProblems(s).some(p => re.test(p))
  const mut = (a, b) => { assert.ok(src.includes(a), `找不到要改的文字：${a}`); return src.replace(a, b) }
  const mutSmoke = (a, b) => { const j = jobText(src, 'smoke-ui'); assert.ok(j.includes(a), `smoke-ui 裡找不到要改的文字：${a}`); return src.replace(j, j.replace(a, b)) }
  for (const [x, y, re] of [['shard: [1, 2, 3, 4]', 'shard: [1, 2, 3]', /不是 4 片|不一致/], ['fail-fast: false\n      matrix:', 'fail-fast: true\n      matrix:', /fail-fast/]]) assert.ok(has(mutSmoke(x, y), re))
  assert.ok(has(mut('        if: always()\n        uses: actions/upload-artifact', '        uses: actions/upload-artifact'), /上傳本片/))
  assert.ok(has(src.replace(/^  smoke-ui-gate:\n[\s\S]*?(?=^  build:)/m, ''), /沒有 smoke-ui-gate/))
  assert.ok(has(mut("    if: ${{ always() && needs.scope.outputs.smoke == 'true' }}", "    if: ${{ needs.scope.outputs.smoke == 'true' }}"), /if: always/))
  assert.ok(has(mut('--shards 4', '--shards 3'), /不一致/))
  assert.ok(has(mut('!= "success"', '!= "never"'), /分片本身/))
})

const PR_SKIP = /^\s+if: \$\{\{ github\.event_name != 'pull_request' \}\}\s*(#.*)?$/
const PR_SKIP_HEAD = "    if: ${{ github.event_name != 'pull_request' }}\n"

const splitJobProblems = src => {
  const problems = []
  const RUST = /^\s+if: \$\{\{ needs\.scope\.outputs\.rust == 'true' \}\}\s*$/
  const RUST_PACK = /^    if: \$\{\{ needs\.scope\.outputs\.rust == 'true' && \(github\.event_name != 'pull_request' \|\| startsWith\(github\.head_ref, 'pack\/'\)\) \}\}\s*$/
  const WINDOWS = /^\s+if: \$\{\{ needs\.scope\.outputs\.windows == 'true' \}\}\s*(#.*)?$/
  const SCOPED = { 'bridge-check': RUST, 'headless-test': RUST, 'android-check': RUST, 'rust-check': RUST, 'rust-test': RUST_PACK, 'windows-check': WINDOWS, 'windows-real': WINDOWS, 'android-kotlin': /^\s+if: \$\{\{ needs\.scope\.outputs\.android == 'true' \}\}\s*(#.*)?$/, 'smoke-ui': /^\s+if: \$\{\{ needs\.scope\.outputs\.smoke == 'true' \}\}\s*(#.*)?$/, 'sql-tests': /^\s+if: \$\{\{ needs\.scope\.outputs\.sql == 'true' \}\}\s*(#.*)?$/ }
  for (const j of ['smoke-ui', 'windows-check', 'windows-real', 'android-kotlin', 'sql-tests', 'bridge-check', 'headless-test', 'android-check', 'rust-check', 'rust-test', 'build']) {
    const t = jobText(src, j)
    const okIf = SCOPED[j] ?? PR_SKIP
    if (t !== null && (t.match(/^    if:.*$/gm) ?? []).some(l => !okIf.test(l))) problems.push(`${j} job 層級的 if: 只准是「PR 不跑」或讀 scope（${j} 在主線層必須照跑）`)
    if (t !== null && SCOPED[j] && !/^    needs: scope\s*$/m.test(t)) problems.push(`${j} 要 needs: scope`)
    if (t !== null && SCOPED[j] && !/^    if:/m.test(t)) problems.push(`${j} 沒有 job 層級的 if:（要讀 scope 的輸出）`)
  }
  const scope = jobText(src, 'scope')
  if (scope === null) problems.push('沒有 scope job（決定平台專屬 job 要不要在 PR 跑）')
  else if (!/^\s+win=true; adr=true; smk=true; sql=true; core=true; rust=true\s*$/m.test(scope) ||!/if \[ "\$EVENT" = "pull_request" \]; then/.test(scope)) problems.push('scope 預設必須是 core／rust／windows／android／smoke／sql 都 true，只有 PR 才會改成 false（push main 要全跑）')
  for (const n of ['sql', 'core', 'rust']) if (scope !== null && !(scope.includes(`\n      ${n}: \${{ steps.s.outputs.${n} }}\n`) && scope.includes(`echo "${n}=$${n}" >> "$GITHUB_OUTPUT"`))) problems.push(`scope 沒有把 ${n} 輸出出來（outputs 的 ${n} 與寫進 GITHUB_OUTPUT 的名字要一致）`)
  if (scope !== null && !/^\s+if \[ "\$core" = false \]; then win=false; adr=false; smk=false; if ! printf '%s\\n' "\$files" \| grep -Eq '\^\(docs\/\(通知種類\|design\/USAGE-VENDORS\)\\\.md\$\|supabase\/\)'; then sql=false; fi; fi\s*$/m.test(scope)) problems.push('scope 在沒動到這支要管的檔時，windows／android／smoke 要一起是 false，sql 只在沒動到 docs/通知種類.md、docs/design/USAGE-VENDORS.md 與 supabase/ 時才是 false（SQL 測試會讀／匯入）')
  const rc = jobText(src, 'rust-check')
  if (rc === null) problems.push('沒有 rust-check job')
  if (rc !== null && !/^\s+if: \$\{\{ github\.event_name == 'pull_request' \}\}\n\s+run: \|\n\s+node \.\.\/release\/prep\.mjs\n\s+cargo check --tests --manifest-path src-tauri\/Cargo\.toml/m.test(rc)) problems.push('rust-check 沒有 PR 層的 Rust 編譯檢查（prep.mjs ＋ cargo check --tests）')
  const rust = jobText(src, 'rust-test')
  const build = jobText(src, 'build')
  if (rust === null) problems.push('沒有 rust-test job')
  if (build === null) problems.push('沒有 build job')
  if (rust === null || build === null) return problems
  for (const [name, text] of [['rust-check', rc], ['rust-test', rust], ['build', build]]) {
    if (text === null) continue
    if ((text.match(/^ {4}needs:.*$/gm) ?? []).some(l => !(name !== 'build' && /^ {4}needs: scope\s*$/.test(l)))) problems.push(`${name} job 不能 needs 別的 job（要並行）`)
    if (!/uses: Swatinem\/rust-cache@/.test(text)) problems.push(`${name} job 沒有 rust-cache`)
    if (!/apt-install\.sh/.test(text)) problems.push(`${name} job 沒有走 apt-install.sh 安裝系統依賴`)
    if (!/^\s+run: npm ci\s*$/m.test(text)) problems.push(`${name} job 沒有 npm ci`)
    // 失敗不能被吞掉：job 層級的 continue-on-error 會讓單元測試紅了、PR 還是綠的（小悠 #2019 一審）
    if (/^\s*continue-on-error:/m.test(text)) problems.push(`${name} job 不准有 continue-on-error（測試失敗要讓 job 變紅）`)
  }
  const NO_IF = /(?!)/
  if (!/^\s+if: \$\{\{ github\.event_name == 'pull_request' \}\}\n\s+run: node \.\.\/release\/prep\.mjs\s*$/m.test(rust)) problems.push('rust-test 在合併包要先跑 prep.mjs（沒有 npm test 幫忙產 ui/vendor）')
  // rust-test 的單元測試三步（npm test、test:rust、keyring）不准被條件略過或吞掉失敗：if:、continue-on-error、|| true（含 || 換行接 true）、set +e／set +eu
  for (const [re, okIf] of [[/^\s+run: (?:[^\n]*[;&|]\s*)?npm test\b/m, PR_SKIP], [/^\s+run: (?:[^\n]*[;&|]\s*)?npm run test:rust\b/m, NO_IF], [/keystore::linux -- --ignored/, NO_IF]]) {
    const i = rust.search(re)
    if (i < 0) continue   // 少了這一步，下面「少了…」那條會報
    const start = rust.lastIndexOf('\n      - ', i)
    const next = rust.indexOf('\n      - ', i)
    const step = rust.slice(start < 0 ? 0 : start, next < 0 ? rust.length : next)
    const label = step.trim().split('\n')[0]
    if ((step.match(/^\s+if:.*$/gm) ?? []).some(l => !okIf.test(l))) problems.push(`rust-test 的單元測試步驟不准有 if:（會被略過）：${label}`)
    if (/^\s+continue-on-error:/m.test(step)) problems.push(`rust-test 的單元測試步驟不准 continue-on-error：${label}`)
    if (/\|\|\s*(?:true|:)\b|\|\|\s*\n\s*true\b|\bset\s+\+[a-z]*e/.test(step)) problems.push(`rust-test 的單元測試步驟不准 || true／set +e（會吞掉失敗）：${label}`)
  }
  // rust-test：Node 單元測試 → Rust 單元測試 → keyring 整合測試，順序不能變（npm test 的 pretest 先產 ui/vendor，之後才 cargo test）
  const order = [/^\s+run: npm test\s*$/m, /^\s+run: npm run test:rust\s*$/m, /keystore::linux -- --ignored/]
  const at = order.map(re => rust.search(re))
  if (at.some(i => i < 0)) problems.push('rust-test 少了 npm test、npm run test:rust 或 keyring 整合測試')
  else if (at[0] > at[1] || at[1] > at[2]) problems.push('rust-test 的順序要是 npm test → test:rust → keyring')
  if (/cargo check|rust-dead-code/.test(rust)) problems.push('rust-test 不該再跑編譯檢查或死碼棘輪（在 rust-check）')
  if (/npm run build|xvfb-run|upload-artifact/.test(rust)) problems.push('rust-test 不該做打包、端到端或上傳成品（那是 build 的事）')
  // build：打包、端到端、上傳成品；不再重複跑單元測試
  if (!/npm run build/.test(build)) problems.push('build 沒有打包（npm run build）')
  if (!/xvfb-run -a node --test .*test\/ui\/e2e\.test\.mjs/.test(build)) problems.push('build 沒有端到端測試')
  if (!/uses: actions\/upload-artifact@/.test(build)) problems.push('build 沒有上傳成品')
  if (/^\s+run: npm test\s*$/m.test(build) || /npm run test:rust|keystore::linux/.test(build)) problems.push('build 不該再跑單元測試或 keyring（已搬到 rust-test）')
  return problems
}

test('#1977 rust-check、rust-test 與 build 是並行 job，各自步驟齊全、不重複', () => {
  assert.deepEqual(splitJobProblems(linuxBuildWf()), [])
})

test('#1977 守門本身會紅：拿掉 rust-test、串起兩個 job、少一步、順序顛倒、build 又跑單元測試，都要被抓到', () => {
  const src = linuxBuildWf()
  const rust = jobText(src, 'rust-test')
  assert.ok(rust)
  assert.ok(splitJobProblems(src.replace(`  rust-test:\n${rust}`, '')).some(p => /沒有 rust-test job/.test(p)))
  const buildHead = `  build:\n${PR_SKIP_HEAD}    runs-on: ${packRunsOn('ubuntu-24.04')}\n`
  assert.ok(src.includes(buildHead), '找不到 build 開頭，壞例子無從替換')
  assert.ok(splitJobProblems(src.replace(buildHead, `  build:\n    needs: rust-test\n${PR_SKIP_HEAD}    runs-on: ${packRunsOn('ubuntu-24.04')}\n`)).some(p => /needs/.test(p)))
  assert.ok(splitJobProblems(src.replace(buildHead, buildHead.replace(PR_SKIP_HEAD, '    if: ${{ github.ref != \'refs/heads/main\' }}\n'))).some(p => /只准是「PR 不跑」/.test(p)), '整套 job 的 if: 被改成別的條件')
  assert.ok(splitJobProblems(src.replace("needs.scope.outputs.windows == 'true'", "needs.scope.outputs.android == 'true'")).some(p => /windows-check job 層級/.test(p)), 'windows-check 讀錯 scope 輸出')
  assert.ok(splitJobProblems(src.replace('win=true; adr=true; smk=true', 'win=false; adr=false; smk=false')).some(p => /scope 預設/.test(p)), 'scope 預設被改成 false')
  assert.ok(splitJobProblems(src.replace("if ! printf '%s\\n' \"$files\" | grep -Eq '^(docs/(通知種類|design/USAGE-VENDORS)\\.md$|supabase/)'; then sql=false; fi; ", 'sql=false; ')).some(p => /通知種類/.test(p)), 'core 不跑時把 sql 一併關掉、拿掉通知種類與 supabase/ 保留要被抓到')
  assert.ok(splitJobProblems(src.replace('|supabase/', '')).some(p => /通知種類/.test(p)), 'core 覆寫拿掉 supabase/ 保留要被抓到（只改後台函式 sql 會被誤關）')
  assert.ok(splitJobProblems(src.replace('(通知種類|design/USAGE-VENDORS)\\.md$|supabase/', '通知種類\\.md$|supabase/')).some(p => /通知種類/.test(p)), 'core 覆寫拿掉用量供應商文件保留要被抓到（只改該文件 sql 會被誤關）')
  assert.ok(splitJobProblems(src.replace("if: ${{ needs.scope.outputs.smoke == 'true' }}", "if: ${{ needs.scope.outputs.windows == 'true' }}")).some(p => /smoke-ui job 層級/.test(p)), 'smoke-ui 條件寫錯')
  assert.ok(splitJobProblems(src.replace('    needs: scope\n    if: ${{ needs.scope.outputs.smoke', '    if: ${{ needs.scope.outputs.smoke')).some(p => /smoke-ui 要 needs: scope/.test(p)), 'smoke-ui 沒有 needs: scope')
  assert.ok(splitJobProblems(src.replace('    needs: scope\n    if: ${{ needs.scope.outputs.android', '    if: ${{ needs.scope.outputs.android')).some(p => /android-kotlin 要 needs: scope/.test(p)), 'android-kotlin 沒有 needs: scope')
  assert.ok(splitJobProblems(src.replace("needs.scope.outputs.sql == 'true'", "needs.scope.outputs.windows == 'true'")).some(p => /sql-tests job 層級/.test(p)), 'sql-tests 讀錯 scope 輸出')
  assert.ok(splitJobProblems(src.replace('    needs: scope\n    if: ${{ needs.scope.outputs.sql', '    if: ${{ needs.scope.outputs.sql')).some(p => /sql-tests 要 needs: scope/.test(p)), 'sql-tests 沒有 needs: scope')
  assert.ok(splitJobProblems(src.replace("    if: ${{ needs.scope.outputs.sql == 'true' }}\n", '')).some(p => /sql-tests 沒有 job 層級的 if/.test(p)), 'sql-tests 拿掉 if')
  assert.ok(splitJobProblems(src.replace('echo "sql=$sql" >> "$GITHUB_OUTPUT"', 'echo "sq=$sql" >> "$GITHUB_OUTPUT"')).some(p => /沒有把 sql 輸出出來/.test(p)), 'scope 輸出名寫錯')
  assert.ok(splitJobProblems(src.replace('smk=true; sql=true', 'smk=true; sql=false')).some(p => /scope 預設/.test(p)), 'scope 的 sql 預設被改成 false')
  assert.ok(splitJobProblems(src.replace('cargo check --tests', 'cargo check')).some(p => /PR 層的 Rust 編譯檢查/.test(p)), 'rust-check 少了 cargo check --tests')
  assert.ok(splitJobProblems(src.replace('run: npm run test:rust', 'run: echo skip')).some(p => /少了/.test(p)))
  assert.ok(splitJobProblems(src.replace('keystore::linux -- --ignored', 'keystore::linux --')).some(p => /少了/.test(p)))
  const swapped = src.replace('        run: npm test\n', '        run: npm run test:rust\n').replace('        run: npm run test:rust\n\n      - name: 系統金鑰庫', '        run: npm test\n\n      - name: 系統金鑰庫')
  assert.ok(splitJobProblems(swapped).some(p => /順序/.test(p)), '順序顛倒要被抓到')
  const dup = src.replace('      - name: 建置 deb 與 AppImage', '      - name: 重複的 Rust 測試\n        run: npm run test:rust\n\n      - name: 建置 deb 與 AppImage')
  assert.ok(splitJobProblems(dup).some(p => /build 不該再跑單元測試/.test(p)))
  assert.ok(splitJobProblems(src.replace('        run: npm run build\n', '        run: echo\n').replace(/npm run build/g, 'echo')).some(p => /build 沒有打包/.test(p)))
  const RUST_PACK_IF = "${{ needs.scope.outputs.rust == 'true' && (github.event_name != 'pull_request' || startsWith(github.head_ref, 'pack/')) }}"
  const head = `  rust-test:\n    needs: scope\n    if: ${RUST_PACK_IF}\n    runs-on: ` + packRunsOnLong('ubuntu-24.04') + "\n"
  assert.ok(src.includes(head), '找不到 rust-test 開頭，壞例子無從替換')
  assert.ok(splitJobProblems(src.replace(head, head.replace('needs: scope', 'needs: [scope, build]'))).some(p => /rust-test job 不能 needs/.test(p)), 'rust-test 等 build')
  assert.ok(splitJobProblems(src.replace(RUST_PACK_IF, RUST_PACK_IF.replace("startsWith(github.head_ref, 'pack/')", "startsWith(github.head_ref, 'x/')"))).some(p => /rust-test job 層級/.test(p)), 'rust-test 在合併包不跑')
  assert.ok(splitJobProblems(src.replace(RUST_PACK_IF, "${{ needs.scope.outputs.rust == 'true' && github.event_name == 'pull_request' }}")).some(p => /rust-test job 層級/.test(p)), 'rust-test 在主線不跑')
  assert.ok(splitJobProblems(src.replace(`  rust-check:\n${jobText(src, 'rust-check')}`, '')).some(p => /沒有 rust-check job/.test(p)), '拿掉 rust-check')
  assert.ok(splitJobProblems(src.replace("        if: ${{ github.event_name == 'pull_request' }}\n        run: node ../release/prep.mjs\n", '        run: echo\n')).some(p => /要先跑 prep/.test(p)), 'rust-test 拿掉 prep')
  assert.ok(splitJobProblems(src.replace(/(  windows-real:\n    needs: scope\n    if: [^\n]*)outputs\.windows/, '$1outputs.android')).some(p => /windows-real job 層級/.test(p)), 'windows-real 讀錯 scope 輸出')
  for (const j of ['bridge-check', 'headless-test', 'android-check', 'rust-check']) {
    const t = jobText(src, j)
    assert.ok(t, `找不到 ${j}`)
    const viaJob = (from, to) => src.replace(t, t.replace(from, to))
    assert.ok(splitJobProblems(viaJob("    if: ${{ needs.scope.outputs.rust == 'true' }}\n", '')).some(p => new RegExp(`${j} 沒有 job 層級的 if`).test(p)), `${j} 拿掉 if`)
    assert.ok(splitJobProblems(viaJob('outputs.rust', 'outputs.windows')).some(p => new RegExp(`${j} job 層級`).test(p)), `${j} 讀錯 scope 輸出`)
    assert.ok(splitJobProblems(viaJob('    needs: scope\n', '')).some(p => new RegExp(`${j} 要 needs: scope`).test(p)), `${j} 沒有 needs: scope`)
  }
  for (const n of ['core', 'rust']) assert.ok(splitJobProblems(src.replace(`echo "${n}=$${n}" >> "$GITHUB_OUTPUT"`, () => `echo "x${n}=$${n}" >> "$GITHUB_OUTPUT"`)).some(p => p.includes(`沒有把 ${n} 輸出出來`)), `scope 的 ${n} 輸出名寫錯`)
  assert.ok(splitJobProblems(src.replace('core=true; rust=true', 'core=true; rust=false')).some(p => /scope 預設/.test(p)), 'scope 的 rust 預設被改成 false')
  assert.ok(splitJobProblems(src.replace('sql=true; core=true', 'sql=true; core=false')).some(p => /scope 預設/.test(p)), 'scope 的 core 預設被改成 false')
  assert.ok(splitJobProblems(src.replace("then sql=false; fi; fi", 'then true; fi; fi')).some(p => /通知種類/.test(p)), 'core 是 false 且沒動到通知種類與 supabase/ 時 sql 沒跟著關')
  assert.ok(splitJobProblems(src.replace(head, head + '    continue-on-error: true\n')).some(p => /rust-test job 不准有 continue-on-error/.test(p)), 'rust-test job 層級 continue-on-error')
  assert.ok(splitJobProblems(src.replace(buildHead, `  build:\n    continue-on-error: true\n${PR_SKIP_HEAD}    runs-on: ${packRunsOn('ubuntu-24.04')}\n`)).some(p => /build job 不准有 continue-on-error/.test(p)), 'build job 層級 continue-on-error')
  const viaRust = (from, to) => { assert.ok(rust.includes(from), `rust-test 裡找不到：${from.trim()}`); return src.replace(rust, rust.replace(from, () => to)) }
  for (const cmd of ['        run: npm test\n', '        run: npm run test:rust\n']) {
    assert.ok(splitJobProblems(viaRust(cmd, cmd + '        continue-on-error: true\n')).some(p => /步驟不准 continue-on-error/.test(p)), `${cmd.trim()} 加 continue-on-error`)
    assert.ok(splitJobProblems(viaRust(cmd, cmd.replace('        run:', '        if: always()\n        run:'))).some(p => /不准有 if:/.test(p)), `${cmd.trim()} 加 if:`)
    assert.ok(splitJobProblems(viaRust(cmd, cmd.replace('\n', ' || true\n'))).some(p => /\|\| true／set \+e/.test(p)), `${cmd.trim()} 加 || true`)
    assert.ok(splitJobProblems(viaRust(cmd, cmd.replace('        run: ', '        run: set +e; '))).some(p => /\|\| true／set \+e/.test(p)), `${cmd.trim()} 加 set +e`)
  }
  const kr = 'cargo test --locked --lib keystore::linux -- --ignored --test-threads=1'
  assert.ok(splitJobProblems(viaRust(kr, kr + ' || true')).some(p => /\|\| true／set \+e/.test(p)), 'keyring 加 || true')
  assert.ok(splitJobProblems(viaRust(kr, 'set +e; ' + kr)).some(p => /\|\| true／set \+e/.test(p)), 'keyring 加 set +e')
  assert.ok(splitJobProblems(viaRust('        working-directory: app/src-tauri\n', '        working-directory: app/src-tauri\n        if: always()\n')).some(p => /不准有 if:/.test(p)), 'keyring 步驟加 if:')
})

// #2370 Node 測試會讀到幾乎整個 repo 的檔（relay、tools、site、supabase、docs…），用 paths 清單挑著跑一定會漏（#2360 只改手冊、main 紅了沒人知道）。
// 所以另有一支只跑 Node 測試的 workflow：每張 PR、每次推 main 都跑，不准篩路徑。
const NODE_WF = 'asn-node-tests.yml'
const nodeTestsProblems = src => {
  const t = src.replace(/\r\n/g, '\n').replace(/^\s*#.*$/gm, '')
  const problems = []
  const on = t.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1] ?? ''
  if (!/^  pull_request:\s*$/m.test(on)) problems.push('沒有每張 PR 都觸發（pull_request: 底下不能再設條件）')
  if (!/^  push:\n    branches: \[main\]\s*$/m.test(on)) problems.push('沒有推 main 就觸發')
  if (/\b(paths|paths-ignore|branches-ignore|types):/.test(on)) problems.push('觸發條件不准篩路徑或事件類型')
  if (!/^permissions:\n  contents: read\s*$/m.test(t)) problems.push('權限要是只讀')
  if (!/^concurrency:\n[\s\S]*?^  cancel-in-progress: /m.test(t)) problems.push('沒有 concurrency／cancel-in-progress')
  if (!/uses: \.\/\.github\/actions\/asn-node-setup\s*$/m.test(t)) problems.push('沒有用共用的 Node 環境步驟')
  if (!/^\s+run: npm test\s*$/m.test(t)) problems.push('沒有跑整套 npm test')
  if (!/working-directory: app\s*$/m.test(t)) problems.push('npm test 沒有在 app 跑')
  const scoped = t.replace(/^ {4}if: \$\{\{ !cancelled\(\) && \(needs\.scope\.outputs\.(?:plugins|console) == 'true' \|\| needs\.scope\.result == 'failure'\) \}\}$/gm, '').replace(/^ {4}if: always\(\)$/m, '')
  if (/continue-on-error|\|\| true|set \+e|^\s+(?:-\s+)?if:/m.test(scoped)) problems.push('不准略過步驟或吞掉失敗（只准 plugins／console 兩組 job 層級看 scope 的 if 與彙總 job 的 always()，#3437）')
  if (/\bcargo\b/.test(t)) problems.push('這支只跑 Node 測試，不跑 cargo')
  return problems
}

test('#2370 有一支每張 PR、每次推 main 都跑整套 Node 測試的 workflow', () => {
  const src = workflows.find(([f]) => f === NODE_WF)?.[1]
  assert.ok(src, `找不到 .github/workflows/${NODE_WF}`)
  assert.deepEqual(nodeTestsProblems(src), [])
})

test('#2370 守門自我測試：拿掉或改鬆任一條件都要紅', () => {
  const src = (workflows.find(([f]) => f === NODE_WF)?.[1] ?? '').replace(/\r\n/g, '\n')
  const broken = (from, to) => { assert.ok(src.includes(from), `找不到要改的段落：${from}`); return nodeTestsProblems(src.replace(from, to)).length }
  assert.ok(broken('  pull_request:\n', "  pull_request:\n    paths:\n      - 'relay/**'\n") > 0, 'PR 加路徑篩選')
  assert.ok(broken('    timeout-minutes: 25\n', "    timeout-minutes: 25\n    if: github.event_name == 'pull_request'\n") > 0, 'node-test 加 job 層級 if'); assert.ok(broken("needs.scope.outputs.plugins == 'true'", "needs.scope.outputs.plugins == 'false'") > 0, 'plugins 的 scope 條件改鬆'); assert.ok(broken('    if: always()\n', '    if: success()\n') > 0, '彙總 job 的 if 改掉'); assert.ok(broken('      - name: 單元測試（Node）\n', "      - name: 單元測試（Node）\n        if: always()\n") > 0, '步驟加 if')
  assert.ok(broken('  pull_request:\n', '') > 0, '拿掉 PR 觸發')
  assert.ok(broken('    branches: [main]\n', '') > 0, '拿掉推 main')
  assert.ok(broken('run: npm test', 'run: npm test || true') > 0, '吞掉失敗')
  assert.ok(broken('run: npm test', 'run: node --test test/one.test.mjs') > 0, '只跑部分')
  assert.ok(broken('run: npm test', 'run: npm test && npm run test:rust && cargo test') > 0, '混進 cargo')
  assert.ok(broken('    timeout-minutes:', '    continue-on-error: true\n    timeout-minutes:') > 0, 'continue-on-error')
  assert.ok(broken('cancel-in-progress:', 'x-cancel:') > 0, '拿掉 cancel-in-progress')
  assert.ok(broken('  contents: read', '  contents: write') > 0, '權限放寬')
})

// ---- 12-04 目錄整理（#2479 4b）：workflow 的 run: 指令與 paths: 寫的 repo 內路徑都要真的存在 ----
// 搬檔後最容易漏的是寫在指令裡的路徑（node scripts/x.mjs、bash .github/scripts/y.sh、paths: 的 glob）：寫錯了要等到 CI 真的跑才紅。
// 沒有 YAML 套件可用，照縮排切段：job 的 defaults.run.working-directory 與 step 自己的 working-directory 都算進去。
const CHECKOUT_DIRS = /^(?:new|base)\//   // asn-ui-shots 把 PR 與基準各 checkout 到 new/、base/，裡面就是整個 repo
const LEGACY_DIRS = new Set(['scripts', 'tools'])   // 目錄整理時解散的舊資料夾：指令裡再出現就是漏改
const NOT_EXPECTED = new Set(['app/src-tauri/gen/android/app/google-services.json'])   // 這一步是確認「不能存在」
const RUN_PATH_RE = /(?<![\w$/.{}@~-])(\$GITHUB_WORKSPACE\/|(?:\.{1,2}\/)*)((?:[\w.@-]+\/)*[\w.@-]+\.(?:mjs|cjs|js|sh|json|txt|ya?ml|md|toml|rs))(?![\w./@-])/g

const globRegExp = g => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\u0000/g, '(?:.*/)?')}$`)

function globHasFile(glob, repo) {
  const segs = glob.split('/')
  const at = segs.findIndex(s => s.includes('*'))
  if (at < 0) return fs.existsSync(new URL(glob, repo))
  const dir = new URL(at ? `${segs.slice(0, at).join('/')}/` : '', repo)
  if (!fs.existsSync(dir)) return false
  const rest = segs.slice(at)
  if (rest.length === 1 && rest[0] === '**') return fs.readdirSync(dir).length > 0
  const re = globRegExp(rest.join('/'))
  return fs.readdirSync(dir, { recursive: rest.length > 1 }).some(f => re.test(String(f).replaceAll('\\', '/')))
}

// step 的 run 內容（單行或 | 區塊；區塊裡的註解行不算）。body 的 step 欄位固定縮 8 格
function runText(body) {
  const lines = body.split('\n')
  const i = lines.findIndex(l => /^ {8}run:/.test(l))
  if (i < 0) return ''
  const first = lines[i].replace(/^ {8}run:\s*/, '')
  if (!/^[|>][+-]?\s*$/.test(first)) return first
  const out = []
  for (const l of lines.slice(i + 1)) {
    if (l.trim() && !/^ {9,}/.test(l)) break
    if (!/^\s*#/.test(l)) out.push(l)
  }
  return out.join('\n')
}

/** 回 { bad: 找不到的路徑說明, paths: 檢查了幾條 paths, runs: 檢查了幾個 run 內路徑 } */
function workflowPathProblems(file, text, repo = root) {
  const src = text.replace(/\r\n/g, '\n')
  const lines = src.split('\n')
  const bad = new Set()
  let paths = 0
  let runs = 0
  lines.forEach((line, i) => {
    if (!/^\s+paths:\s*$/.test(line)) return
    for (const l of lines.slice(i + 1)) {
      if (/^\s*#/.test(l)) continue
      const m = l.match(/^\s+-\s+['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/)
      if (!m) break
      const glob = m[1].replace(/^!/, '')
      paths++
      if (!globHasFile(glob, repo)) bad.add(`${file}: paths 的 ${glob} 沒有對到任何檔`)
    }
  })
  const jobsAt = src.search(/^jobs:\s*$/m)
  const jobs = jobsAt < 0 ? [] : src.slice(jobsAt).split(/^ {2}(?=[\w-]+:\s*$)/m).slice(1)
  for (const job of jobs) {
    const [head, ...steps] = job.split(/^ {6}- /m)
    const jobWd = head.match(/^ {4}defaults:\n {6}run:\n(?: {8}[\w-]+:.*\n)*? {8}working-directory:\s*(\S+)/m)?.[1] ?? ''
    for (const step of steps) {
      const body = `        ${step}`
      const wd = (body.match(/^ {8}working-directory:\s*(.+?)\s*$/m)?.[1] ?? jobWd).replace(/^['"]|['"]$/g, '').replace(CHECKOUT_DIRS, '')
      const baseUrl = !wd || wd.includes('${{') ? repo : new URL(`${wd}/`, repo)
      // working-directory 是跑起來才有的資料夾（下載的成品、解壓縮的目錄）：只檢查 $GITHUB_WORKSPACE 開頭的路徑
      const wdReal = baseUrl === repo ? !wd : fs.existsSync(baseUrl)
      let moved = false   // run 區塊裡出現過 cd：之後的相對路徑不知道在哪個資料夾，不檢查
      for (const line of runText(body).split('\n')) {
        if (/^\s*(?:echo|printf)\s/.test(line)) continue   // 訊息文字裡的路徑不是指令要讀的檔
        if (/(?:^|[\s;&(])cd\s+\S/.test(line)) moved = true
        for (const m of line.matchAll(RUN_PATH_RE)) {
          const [, anchor, rel] = m
          const fromRoot = anchor === '$GITHUB_WORKSPACE/'
          if (/(?:>>?|\btee(?:\s+-\w+)*)\s*["']?$/.test(line.slice(0, m.index))) continue   // 輸出檔：要被產生出來的，不用事先存在
          if (!rel.includes('/') && !anchor) continue   // 只有檔名、沒有資料夾的（LICENSE.md、SUMS.txt…）多半是跑起來才有的檔
          if (!fromRoot && (moved || !wdReal)) continue
          const target = fromRoot ? rel.replace(CHECKOUT_DIRS, '') : anchor + rel
          const there = fromRoot || !wd ? repo : baseUrl
          const first = target.replace(/^(?:\.{1,2}\/)+/, '').split('/')[0]
          // 要檢查的：明確從根或用 ./ ../ 開頭的、腳本檔（.mjs／.sh）、第一層是搬走的舊資料夾或倉庫裡真有的資料夾（上游原始碼、成品資料夾不算）
          const worth = fromRoot || anchor || /\.(?:mjs|cjs|js|sh)$/.test(rel) || LEGACY_DIRS.has(first) || fs.existsSync(new URL(first, repo)) || fs.existsSync(new URL(first, there))
          if (!worth || NOT_EXPECTED.has(target)) continue
          runs++
          if (!fs.existsSync(new URL(target, there))) bad.add(`${file}: run 裡的 ${anchor}${rel} 找不到（${wd && !fromRoot ? `working-directory：${wd}` : '倉庫根目錄'}）`)
        }
      }
    }
  }
  return { bad: [...bad], paths, runs }
}

test('#2479 4b workflow 的 run: 指令與 paths: 寫的 repo 內路徑都存在（算進 working-directory）', () => {
  const all = workflows.map(([f, src]) => workflowPathProblems(f, src))
  assert.ok(all.reduce((n, r) => n + r.paths, 0) >= 30, 'paths 檢查數太少，掃描規則可能失效')
  assert.ok(all.reduce((n, r) => n + r.runs, 0) >= 40, 'run 內路徑檢查數太少，掃描規則可能失效')
  assert.deepEqual(all.flatMap(r => r.bad), [])
})

test('#2479 4b 路徑守門自我測試：假 workflow 缺檔、paths 對不到、真 workflow 被改回舊路徑都要紅', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-wf-paths-'))
  try {
    for (const f of ['release/ok.mjs', 'app/package.json']) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
      fs.writeFileSync(path.join(dir, f), '')
    }
    const repo = pathToFileURL(`${dir}${path.sep}`)
    const wf = [
      'on:', '  pull_request:', '    paths:', "      - 'release/**'", "      - 'gone/**'",
      'jobs:', '  a:', '    runs-on: ubuntu-24.04', '    defaults:', '      run:', '        working-directory: app', '    steps:',
      '      - name: 對的', '        run: node ../release/ok.mjs --cfg package.json',
      '      - name: 缺檔', '        run: |', '          # 註解裡的 ci/skip.sh 不算', '          node ../release/missing.mjs', '          bash "$GITHUB_WORKSPACE/ci/nothing.sh"',
      '      - name: 別的資料夾', '        working-directory: release', '        run: node ./ok.mjs && node ./nope.mjs',
      '      - name: 跑起來才有的資料夾', '        working-directory: installer-in', '        run: sha256sum -c SUMS.txt',
    ].join('\n')
    const r = workflowPathProblems('fake.yml', wf, repo)
    assert.deepEqual(r.bad.sort(), [
      'fake.yml: paths 的 gone/** 沒有對到任何檔',
      'fake.yml: run 裡的 $GITHUB_WORKSPACE/ci/nothing.sh 找不到（倉庫根目錄）',
      'fake.yml: run 裡的 ./nope.mjs 找不到（working-directory：release）',
      'fake.yml: run 裡的 ../release/missing.mjs 找不到（working-directory：app）',
    ].sort())
    assert.deepEqual([r.paths, r.runs], [2, 5], '註解行與跑起來才有的資料夾不檢查')
    const real = workflows.find(([f]) => f === 'asn-linux-build.yml')[1].replace(/\r\n/g, '\n')
    assert.deepEqual(workflowPathProblems('asn-linux-build.yml', real).bad, [])
    assert.ok(workflowPathProblems('asn-linux-build.yml', real.replace('node ../release/prep.mjs', 'node scripts/prep.mjs')).bad.length > 0, '改回舊路徑要紅')
    assert.ok(workflowPathProblems('asn-linux-build.yml', real.replace("      - 'ci/**'\n", "      - 'ci-old/**'\n")).bad.length > 0, 'paths 指到不存在的資料夾要紅')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// ---- #2820 supabase/test 的每一支 *.test.mjs 都要被某個 CI 選到 ----
// 14 支測試曾經沒有任何 CI 會跑、壞了也沒人知道。這裡用 run-root-tests.mjs 自己匯出的 parseArgs／pickFiles 算（不複製挑檔規則），
// 再加上 node 指令逐支點名的 supabase/test/<檔>。release/local_sign_publish.mjs 的 runTests 是發版當下才跑、不是 CI，不算。
const supaTestNames = () => fs.readdirSync(new URL('supabase/test/', root)).filter(f => f.endsWith('.test.mjs'))
const wfLines = src => src.replace(/\r\n/g, '\n').split('\n').filter(l => !/^\s*#/.test(l) && /\bnode\b/.test(l))
function unselectedSupabaseTests(sources, names) {
  const picked = new Set()
  for (const src of sources) {
    for (const line of wfLines(src)) {
      const call = /ci\/run-root-tests\.mjs((?:\s+\S+)*)\s*$/.exec(line.replace(/\$\{\{.*?\}\}/g, 'X'))
      if (call) { const a = parseArgs(call[1].split(/\s+/).filter(Boolean)); pickFiles(names, a.filters, a.excludes).forEach(f => picked.add(f)) }
      for (const m of line.matchAll(/supabase\/test\/([\w.-]+\.test\.mjs)/g)) picked.add(m[1])
    }
  }
  return names.filter(f => !picked.has(f))
}
const NOT_IN_CI_BEFORE_2820 = ['approve_page', 'device_name_one_source_1881_1882', 'edge_tts_drm', 'github_legacy', 'github_release', 'guard_1808_ci_downloads', 'guard_1808_wezterm', 'roadmap_page', 'site_download_keep', 'site_layout', 'site_play_link_2203', 'site_predeploy', 'update_urls_guard', 'zip_lite'].map(n => `${n}.test.mjs`)

test('#2820 supabase/test 底下每一支 *.test.mjs 都被某個 CI 選到', () => {
  const names = supaTestNames()
  assert.ok(names.length >= 100, `只找到 ${names.length} 支，掃描範圍可能失效`)
  const missing = unselectedSupabaseTests(workflows.map(([, s]) => s), names)
  assert.deepEqual(missing, [], `這幾支測試沒有任何 CI 會跑：${missing.join('、')}。補法：檔名不含 _sql 的會被 asn-node-tests.yml 的「非 SQL 的後端測試」自動選到；若是被別的片段排除了，就在某個 workflow 用 node --test supabase/test/<檔名> 逐支點名`)
})

test('#2820 守門自我測試：那一步被拿掉或改窄、或多了沒人跑的新檔，都要被抓到', () => {
  const names = supaTestNames()
  const node = workflows.find(([f]) => f === NODE_WF)[1].replace(/\r\n/g, '\n')
  const withNode = text => workflows.map(([f, s]) => (f === NODE_WF ? text : s))
  assert.ok(node.includes('--exclude=_sql,login_domains'), '找不到要改的那一步')
  assert.deepEqual(unselectedSupabaseTests(withNode(node), names), [])
  const narrowed = unselectedSupabaseTests(withNode(node.replace('--exclude=_sql,login_domains', '_sql')), names)
  for (const f of NOT_IN_CI_BEFORE_2820) assert.ok(narrowed.includes(f), `--exclude 改成只剩 _sql 時 ${f} 要被點名`)
  const removed = unselectedSupabaseTests(withNode(node.split('\n').filter(l => !l.includes('ci/run-root-tests.mjs')).join('\n')), names)
  for (const f of NOT_IN_CI_BEFORE_2820) assert.ok(removed.includes(f), `整步拿掉時 ${f} 要被點名`)
  assert.deepEqual(unselectedSupabaseTests(withNode(node), [...names, 'zz_new_thing.test.mjs']), [], '新的非 SQL 檔自動被那一步選到')
  assert.ok(unselectedSupabaseTests(withNode(node.replace('--exclude=_sql,login_domains', '--exclude=_sql,login_domains,zz_')), [...names, 'zz_new_thing.test.mjs']).includes('zz_new_thing.test.mjs'), '被多排除一個片段的新檔要被抓到')
  assert.deepEqual(unselectedSupabaseTests(withNode(node), [...names, 'zz_new_sql.test.mjs']), [], '_sql 檔由 sql-tests 跑，不算漏')
  const named = node.replace('--exclude=_sql,login_domains', '--exclude=_sql,login_domains,zz_') + '      - run: node --test supabase/test/zz_new_thing.test.mjs\n'
  assert.deepEqual(unselectedSupabaseTests(withNode(named), [...names, 'zz_new_thing.test.mjs']), [], '逐支點名的算被選到')
})
