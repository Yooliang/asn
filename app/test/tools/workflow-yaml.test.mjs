// #2782 ①：發版守門用的 YAML 解析器（helpers/workflow-yaml.mjs）的單元測試。
// 只支援 .github/workflows 與 .github/actions 實際用到的語法；支援的寫法要解出正確的結構，不支援的寫法一律「失敗關閉」——
// 丟 WorkflowYamlError，訊息帶檔名（label）與行號，守門因此紅燈，不會略過、不會猜。
// 另外：真的每一份 .github/workflows/*.yml 與 .github/actions/**/*.yml 都要逐檔解析成功（以後有人寫了解析器不支援的語法，這裡會點名是哪個檔哪一行）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseWorkflowYaml, WorkflowYamlError } from '../helpers/workflow-yaml.mjs'
import { loadWorkflow, parseFailure, isMap, stepsOf } from '../helpers/workflow-model.mjs'
import { importSpecs } from '../helpers/import-specs.mjs'
import { BASH, JQ, posix, scopeStepRun, runScopeStep, runGateStep, needsJson } from '../helpers/workflow-pr-gate.mjs'
import { evaluate, extractMergeSha, pathsMatch } from '../../../ci/premerge-check.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const doc = (src, label) => parseWorkflowYaml(src, label).doc

test('支援：區塊 mapping／清單、純量一律是字串、空值是 null、引號只影響怎麼讀', () => {
  assert.deepEqual(doc('a: 1\nb: true\nc:\nd: \'x y\'\ne: "x\\ty"\nf: it\'s\ng: \'it\'\'s\'\n'), { a: '1', b: 'true', c: null, d: 'x y', e: 'x\ty', f: "it's", g: "it's" })
  assert.deepEqual(doc('jobs:\n  a:\n    steps:\n      - run: echo hi\n      - uses: x/y@abc\n        with:\n          k: v\n'), { jobs: { a: { steps: [{ run: 'echo hi' }, { uses: 'x/y@abc', with: { k: 'v' } }] } } })
  assert.deepEqual(doc('needs:\n  - a\n  - b\n'), { needs: ['a', 'b'] })
  assert.deepEqual(doc('needs:\n- a\n- b\nnext: 1\n'), { needs: ['a', 'b'], next: '1' }, 'key 底下與 key 同縮排的清單')
  assert.deepEqual(doc("'quoted key': 1\n\"dq\": 2\n"), { 'quoted key': '1', dq: '2' })
  assert.deepEqual(doc('on:\n  push:\n    tags:\n      - \'v*.*.*\'\n'), { on: { push: { tags: ['v*.*.*'] } } })
})

test('支援：整行註解與行尾註解（空白＋#）；井字號貼在文字中間或在引號裡不算註解', () => {
  assert.deepEqual(doc('# 頭\na: 1 # 尾\n  # 縮排的註解\nb: "x # y"\nc: x#y\nd: url#frag\n'), { a: '1', b: 'x # y', c: 'x#y', d: 'url#frag' })
  assert.deepEqual(doc('a: # 只有註解\n  b: 1\n'), { a: { b: '1' } })
})

test('支援：| 區塊純量（clip／strip／keep、縮排指示符），內容原樣保留、不剝註解', () => {
  assert.deepEqual(doc('r: |\n  a\n  # 不是註解\n    b\n\nnext: 1\n'), { r: 'a\n# 不是註解\n  b\n', next: '1' })
  assert.deepEqual(doc('r: |-\n  a\n  b\n'), { r: 'a\nb' })
  assert.deepEqual(doc('r: |+\n  a\n\n\nnext: 1\n'), { r: 'a\n\n\n', next: '1' })
  assert.deepEqual(doc('r: |2\n    a\n  b\n'), { r: '  a\nb\n' })
  assert.deepEqual(doc('r: |\n'), { r: '' })
  assert.deepEqual(doc('steps:\n  - run: |\n      set -euo pipefail\n      echo "${{ x }}" || true\n    shell: bash\n'), { steps: [{ run: 'set -euo pipefail\necho "${{ x }}" || true\n', shell: 'bash' }] })
})

test('支援：單行 flow 清單與 flow 對照（只收純量），並記下是哪個 key 用了 flow 寫法', () => {
  const r = parseWorkflowYaml("branches: [main, 'dev x']\nshard: [1, 2]\nm:\n  - { image: a, label: 'b c' }\non: [push]\nneeds: []\n")
  assert.deepEqual(r.doc, { branches: ['main', 'dev x'], shard: ['1', '2'], m: [{ image: 'a', label: 'b c' }], on: ['push'], needs: [] })
  assert.deepEqual([...r.flowKeys].sort(), ['branches', 'm', 'needs', 'on', 'shard'].map(k => (k === 'm' ? '（清單項目）' : k)).sort())
  assert.deepEqual(parseWorkflowYaml('permissions: {contents: read}\n').flowKeys, ['permissions'])
})

test('支援：空文件、只有註解的文件回 null；CRLF 與 BOM 照讀', () => {
  assert.equal(doc(''), null)
  assert.equal(doc('# 只有註解\n\n'), null)
  assert.deepEqual(doc('\uFEFFa: 1\r\nb:\r\n  - x\r\n'), { a: '1', b: ['x'] })
})

/** 不支援的寫法：[說明, 原文, 預期出錯的行號, 訊息要含的字]；每一條都要丟 WorkflowYamlError（帶檔名與行號），不能回結果 */
const UNSUPPORTED = [
  ['錨點', 'a: &x 1\n', 1, '錨點'],
  ['別名', 'a: &x 1\nb: *x\n', 1, '錨點'],
  ['標籤', 'a: !!str 1\n', 1, '標籤'],
  ['合併鍵', 'base:\n  k: 1\nb:\n  <<: *base\n', 4, '不認得'],
  ['引號寫的合併鍵', 'b:\n  "<<": x\n', 2, '<<'],
  ['多文件（---）', 'a: 1\n---\nb: 2\n', 2, '文件標記'],
  ['文件結束標記（...）', 'a: 1\n...\n', 2, '文件標記'],
  ['%指令', '%YAML 1.2\na: 1\n', 1, '文件標記'],
  ['摺疊純量 >', 'a: >\n  x\n', 1, '摺疊純量'],
  ['跨行的引號字串', 'a: "x\n  y"\n', 1, '跨行'],
  ['跨行的純文字', 'a: x\n  y\n', 2, '縮排'],
  ['縮排用 tab', 'a:\n\tb: 1\n', 2, 'tab'],
  ['重複的 key', 'a: 1\nb: 2\na: 3\n', 3, '重複'],
  ['巢狀 flow', 'a: [[1], 2]\n', 1, '巢狀'],
  ['跨行的 flow', 'a: [1,\n  2]\n', 1, '同一行結束'],
  ['雙引號裡的 \\x 跳脫', 'a: "\\x41"\n', 1, '跳脫'],
  ['雙引號裡的 \\u 跳脫', 'a: "\\u0041"\n', 1, '跳脫'],
  ['純文字裡的「: 」', 'a: b: c\n', 1, '純文字'],
  ['引號後面還有東西', "a: 'x' y\n", 1, '多的內容'],
  ['清單裡直接接清單', 'a:\n  - - x\n', 2, '清單'],
  ['清單項目直接用區塊純量', 'a:\n  - |\n    x\n', 2, '區塊純量'],
  ['不認得的區塊純量標頭', 'a: |x\n  y\n', 1, '標頭'],
  ['第一行縮排', '  a: 1\n', 1, '第一行'],
  ['縮排對不上', 'a:\n    b: 1\n  c: 2\n', 3, '縮排'],
  ['不是 key 也不是清單', 'just text\n', 1, '不認得'],
  ['清單項目夾在 key 之間', 'a: 1\n- b\n', 2, '清單項目夾在'],
  ['flow 對照的項目不是 key: 值', 'a: { x }\n', 1, 'flow 的 mapping'],
  ['flow 空項目', 'a: [1,, 2]\n', 1, '空項目'],
  ['__proto__ 當 key', '__proto__: 1\n', 1, '__proto__'],
]

test('不支援的寫法一律失敗關閉：丟 WorkflowYamlError，訊息與屬性都帶檔名與行號（至少 25 種）', () => {
  assert.ok(UNSUPPORTED.length >= 25)
  for (const [why, src, line, word] of UNSUPPORTED) {
    assert.throws(() => parseWorkflowYaml(src, 'x/demo.yml'), e => {
      assert.ok(e instanceof WorkflowYamlError, `${why}：要丟 WorkflowYamlError`)
      assert.equal(e.label, 'x/demo.yml', why)
      assert.equal(e.line, line, `${why}：行號`)
      assert.ok(e.message.includes('x/demo.yml') && e.message.includes(`第 ${line} 行`), `${why}：訊息要帶檔名與行號：${e.message}`)
      assert.ok(e.message.includes(word), `${why}：訊息要提到「${word}」：${e.message}`)
      return true
    }, why)
  }
})

test('巢狀太深也失敗關閉，不會堆疊溢位', () => {
  const deep = Array.from({ length: 60 }, (_, i) => `${' '.repeat(i * 2)}k${i}:`).join('\n') + ' v\n'
  assert.throws(() => parseWorkflowYaml(deep, 'deep.yml'), e => e instanceof WorkflowYamlError && /巢狀太深/.test(e.message))
})

test('loadWorkflow：解析失敗不丟錯、回 error 訊息（守門把它當違規）；成功回 wf；最上層不是 mapping 也算失敗', () => {
  const bad = loadWorkflow('a: &x 1\n', 'w.yml')
  assert.equal(bad.wf, undefined)
  assert.match(bad.error, /YAML 解析失敗（w\.yml，第 1 行）/)
  assert.match(parseFailure([bad.error]), /YAML 解析失敗/)
  assert.equal(parseFailure(['別的違規']), undefined)
  assert.match(loadWorkflow('- a\n- b\n', 'list.yml').error, /最上層不是 mapping/)
  const ok = loadWorkflow('on:\n  push:\njobs:\n  a:\n    steps:\n      - run: x\n', 'ok.yml')
  assert.equal(ok.error, undefined)
  assert.deepEqual(Object.keys(ok.wf.jobs), ['a'])
  assert.equal(stepsOf(ok.wf.jobs.a).length, 1)
})

/** 真的 workflow 與共用 action 檔 */
const realFiles = () => [
  ...fs.readdirSync(new URL('.github/workflows/', root)).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/workflows/${f}`),
  ...fs.readdirSync(new URL('.github/actions/', root), { recursive: true }).map(String).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/actions/${f.replaceAll('\\', '/')}`),
]

test('真的檔：每一份 .github/workflows/*.yml 與 .github/actions 的 yml 都逐檔解析成功（至少 10 個檔）；失敗時點名檔與行號', () => {
  const files = realFiles()
  assert.ok(files.length >= 10, `只找到 ${files.length} 個檔，規則可能失效`)
  for (const f of files) {
    const r = loadWorkflow(read(f), f)
    assert.equal(r.error, undefined, `${f}：${r.error}`)
    assert.ok(isMap(r.wf.doc), f)
    if (f.startsWith('.github/workflows/')) {
      assert.ok(Object.keys(r.wf.jobs).length >= 1, `${f} 解析後沒有 job`)
      assert.ok(isMap(r.wf.doc.on) || Array.isArray(r.wf.doc.on) || typeof r.wf.doc.on === 'string', `${f} 沒有 on:`)
    } else {
      assert.ok(isMap(r.wf.doc.runs), `${f} 沒有 runs:`)
    }
  }
})

test('真的檔：主線失敗通知監看的每個名稱，都對得上某支 workflow 的 name:（改名後不會靜默失效）', () => {
  const docs = realFiles().filter(f => f.startsWith('.github/workflows/')).map(f => loadWorkflow(read(f), f).wf.doc)
  const titleOf = d => d['name']
  const names = new Set(docs.map(titleOf))
  const watched = docs.find(d => titleOf(d) === 'ASN 主線失敗通知').on.workflow_run.workflows
  assert.ok(Array.isArray(watched) && watched.length >= 4, '監看清單讀不到或少於 4 個')
  for (const n of watched) assert.ok(names.has(n), `監看名稱「${n}」沒有對應的 workflow name:`)
})

const linuxBuildWf = () => loadWorkflow(read('.github/workflows/asn-linux-build.yml'), 'asn-linux-build.yml').wf
const scopeRun = () => scopeStepRun(linuxBuildWf().jobs.scope)
const runScope = (event, files, fail = false, checkedOut = true) => runScopeStep(linuxBuildWf().jobs.scope, event, files, fail, checkedOut)
const ALL = { windows: 'true', android: 'true', smoke: 'true', sql: 'true', core: 'true', rust: 'true' }
const NONE = { windows: 'false', android: 'false', smoke: 'false', sql: 'true', core: 'true', rust: 'true' }
const OFF = { windows: 'false', android: 'false', smoke: 'false', sql: 'false', core: 'false', rust: 'false' }
const SCOPE_TABLE = [
  ['push main', 'push', ['docs/x.md'], ALL],
  ['gh 失敗', 'pull_request', ['app/ui/x.mjs'], ALL, true],
  ['沒有檔名', 'pull_request', [], ALL],
  ['只改 docs', 'pull_request', ['docs/開發紀律.md'], OFF],
  ['只改 Rust', 'pull_request', ['app/src-tauri/src/x.rs'], { ...NONE, windows: 'true', sql: 'false' }],
  ['只改手機專案', 'pull_request', ['app/src-tauri/gen/android/app/x.kt'], { ...NONE, android: 'true', sql: 'false' }],
  ['Cargo 設定', 'pull_request', ['app/src-tauri/Cargo.lock'], { ...NONE, windows: 'true', android: 'true', sql: 'false' }],
  ['只改 Rust 的其他資料夾與測試檔：sql 不跑', 'pull_request', ['app/src-tauri/src/bridge/core.rs', 'app/src-tauri/tests/fixtures/term-screens/a.txt', 'app/src-tauri/src/inbox_mode/partner_tests.rs'], { ...NONE, windows: 'true', sql: 'false' }],
  ['Rust 加後台檔：sql 照跑', 'pull_request', ['app/src-tauri/src/x.rs', 'supabase/migrations/1.sql'], { ...NONE, windows: 'true', sql: 'true' }],
  ['Rust 加文件：sql 不跑（文件不是 SQL 測試讀的，#3437）', 'pull_request', ['app/src-tauri/src/x.rs', 'docs/a.md'], { ...NONE, windows: 'true', sql: 'false' }],
  ['SQL 測試讀 link.rs', 'pull_request', ['app/src-tauri/src/secret_remote/link.rs'], { ...NONE, windows: 'true', sql: 'true' }],
  ['SQL 測試讀 device_login.rs', 'pull_request', ['app/src-tauri/src/agent_setup/device_login.rs'], { ...NONE, windows: 'true', sql: 'true' }],
  ['SQL 測試讀 claude_login.rs', 'pull_request', ['app/src-tauri/src/agent_setup/claude_login.rs'], { ...NONE, windows: 'true', sql: 'true' }],
  ['SQL 測試讀 device_relay.rs', 'pull_request', ['app/src-tauri/src/device/device_relay.rs'], { ...NONE, windows: 'true', sql: 'true' }],
  ['SQL 測試讀 inbox_mode.rs', 'pull_request', ['app/src-tauri/src/inbox_mode.rs'], { ...NONE, windows: 'true', sql: 'true' }],
  ['同名不同路徑不誤判', 'pull_request', ['app/src-tauri/src/bridge/link.rs', 'app/src-tauri/src/x/inbox_mode.rs'], { ...NONE, windows: 'true', sql: 'false' }],
  ['只改畫面頁面：sql 不跑（#3437）', 'pull_request', ['app/ui/pages/x.mjs'], { ...NONE, rust: 'false', smoke: 'true', sql: 'false' }],
  ['只改畫面共用層裡 SQL 測試會匯入的檔：sql 照跑（#3437）', 'pull_request', ['app/ui/lib/chat/chat-note.mjs'], { ...NONE, rust: 'false', smoke: 'true', sql: 'true' }],
  ['只改畫面共用層裡 SQL 測試碰不到的檔：sql 不跑（#3437）', 'pull_request', ['app/ui/lib/x.mjs'], { ...NONE, rust: 'false', smoke: 'true', sql: 'false' }],
  ['只改通知種類登記表：sql 與 rust 照跑、其餘不跑（SQL 測試與 Rust 測試都會讀，#3437）', 'pull_request', ['docs/通知種類.md'], NONE],
  ['只改用量供應商文件：sql 照跑、其餘不跑（SQL 測試會讀，core 覆寫不准蓋掉，#3437）', 'pull_request', ['docs/design/USAGE-VENDORS.md'], { ...OFF, sql: 'true' }],
  ['只改後台函式共用檔：sql 照跑、其餘不跑（SQL 測試會匯入，core 覆寫不准蓋掉，#3437）', 'pull_request', ['supabase/functions/_shared/partners.ts'], { ...OFF, sql: 'true' }],
  ['只改冒煙測試資料', 'pull_request', ['app/test/smoke/x.mjs'], { ...NONE, rust: 'false', smoke: 'true', sql: 'false' }],
  ['只改冒煙會讀的 Rust 指令登記：冒煙要跑（#3437）', 'pull_request', ['app/src-tauri/src/lib.rs'], { ...NONE, windows: 'true', smoke: 'true', sql: 'false' }],
  ['只改冒煙用的假後台：冒煙要跑（#3437）', 'pull_request', ['app/test/fake-relay.mjs'], { ...NONE, smoke: 'true', sql: 'false' }],
  ['只改截圖工具：這支不管的資料夾，整支都不跑', 'pull_request', ['relay/asn/scripts/smoke-ui.mjs'], OFF],
  ['已不存在的 relay/asn/scripts 跟核心檔一起改：不觸發冒煙（#4888 死樣式）', 'pull_request', ['app/test/ui/x.test.mjs', 'relay/asn/scripts/smoke/x.mjs', 'relay/asn/scripts/ui-shots/x.mjs', 'relay/asn/scripts/settings-effects/x.mjs'], { ...NONE, sql: 'true' }],
  ['只改官網：這支不管的資料夾，整支都不跑', 'pull_request', ['site_official/public/index.html'], OFF],
  ['只改後台網址設定的原始檔：要跑冒煙', 'pull_request', ['shared/backend-config.mjs'], { ...NONE, smoke: 'true' }],
  ['只改別的 workflow', 'pull_request', ['.github/workflows/site-deploy.yml'], OFF],
  ['文件加畫面：照常跑', 'pull_request', ['docs/a.md', 'app/ui/x.mjs'], { ...NONE, smoke: 'true' }],
  ['只改 prep.mjs', 'pull_request', ['release/prep.mjs'], { ...NONE, smoke: 'true', sql: 'false' }],
  ['app/package.json', 'pull_request', ['app/package.json'], { ...NONE, smoke: 'true', sql: 'false' }],
  ['app/package-lock.json', 'pull_request', ['app/package-lock.json'], { ...NONE, smoke: 'true', sql: 'false' }],
  ['build/ 底下', 'pull_request', ['build/x.mjs'], { ...NONE, windows: 'true', smoke: 'true', sql: 'false' }],
  ['ci/retry-external.sh', 'pull_request', ['ci/retry-external.sh'], { ...NONE, windows: 'true' }],
  ['只改測試：sql 不跑（#3437）', 'pull_request', ['app/test/ui/x.test.mjs'], { ...NONE, rust: 'false', sql: 'false' }],
  ['搬出 app/ui（舊檔名也算）', 'pull_request', ['docs/moved.md', 'app/ui/pages/old.mjs'], { ...NONE, rust: 'false', smoke: 'true', sql: 'false' }],
  ['本檔', 'pull_request', ['.github/workflows/asn-linux-build.yml'], ALL],
  ['shared 底下其他資料檔：不跑冒煙', 'pull_request', ['shared/test-vectors/a.json'], NONE],
  ['長得像但不是（app/uix、builder/）', 'pull_request', ['app/uix/a.js', 'builder/a'], NONE],
  ['長得像但不是（builder/、appx/）：整支都不跑', 'pull_request', ['builder/a', 'appx/b'], OFF],
  ['畫面檔名帶引號與命令替換', 'pull_request', ['app/ui/$(touch PWNED3)".js'], { ...NONE, smoke: 'true' }],
  ['檔名帶引號與命令替換只當字串', 'pull_request', ['docs/$(touch PWNED).md', 'docs/"; touch PWNED2; echo ".md'], OFF],
]
test('scope：「檔名清單 → core／rust／windows／android／smoke／sql」的表（假 gh 實跑那段 shell；樣式寫漏或改壞會紅）', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  assert.match(scopeRun(), /previous_filename/, '列檔要同時取改名前的舊檔名')
  for (const [label, event, files, want, fail] of SCOPE_TABLE) {
    const { got, extra } = runScope(event, files, fail)
    assert.deepEqual(got, want, label)
    assert.deepEqual(extra, [], `${label}：檔名被當成命令執行了（多出檔案 ${extra.join('、')}）`)
  }
})

const linuxBuild = () => loadWorkflow(read('.github/workflows/asn-linux-build.yml'), 'asn-linux-build.yml').wf
const CORE_SAMPLES = ['docs/開發紀律.md', 'docs/release/a.md', 'docs/releasex.md', 'site/a.html', 'site_official/public/index.html', 'shared/backend-config.mjs', 'relay/asn/scripts/smoke-ui.mjs', 'supabase/functions/x/index.ts', 'supabase/functions/_shared/login_domains.json', 'supabase/functions/_shared/secret_remote.ts', 'supabase/functions/_shared/other.ts', 'supabase/migrations/1.sql', 'supabase/rollback/1.sql', 'supabase/test/a.test.mjs', 'supabase/tools/a.mjs', 'supabase/config.toml', '.github/workflows/asn-linux-build.yml', '.github/workflows/site-deploy.yml', 'ci/run-root-tests.mjs', 'ci/retry-external.sh', 'ci/x/y.mjs', 'release/a.mjs', 'build/a.mjs', 'plugins/a/b.json', 'deploy/a.sh', 'app/a.mjs', 'shared/a.json', 'README.md', 'patches/wezterm/a.patch']
test('#3893 PR 不再用路徑篩選觸發，改由 scope 的 core 決定；core 認的檔跟推主線的路徑清單一模一樣（兩邊不准分家）', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  const on = linuxBuild().doc.on
  assert.equal(on.pull_request, null, 'pull_request 底下不准再寫條件，每張 PR 都要觸發，閘才會回報')
  const pushPaths = on.push.paths
  assert.ok(pushPaths.length >= 15 && pushPaths.includes('app/**'), `推主線的路徑清單讀不到：${pushPaths}`)
  const samples = [...CORE_SAMPLES, ...pushPaths.map(p => p.replace('**', 'x/y.txt'))]
  for (const f of samples) {
    const want = pathsMatch(pushPaths, f) ? 'true' : 'false'
    assert.equal(runScope('pull_request', [f]).got.core, want, `${f}：推主線會${want === 'true' ? '' : '不'}跑，PR 的 core 要一樣`)
  }
})

test('#3893 scope 取不出程式或判斷失敗時，core 當成在範圍', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  assert.equal(runScope('pull_request', ['docs/a.md']).got.core, 'false')
  assert.equal(runScope('pull_request', ['docs/a.md'], false, false).got.core, 'true')
})

test('#3893 純文件 PR 只跑 scope 和閘、不取出完整程式：合併前檢查從 scope 的紀錄拿到這輪測的合併提交，判可合', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  const { got, log } = runScope('pull_request', ['docs/開發紀律.md'])
  assert.deepEqual(got, OFF)
  const merge = 'c'.repeat(40)
  assert.equal(extractMergeSha(log, 1), merge, `scope 的紀錄沒有這輪的合併提交：${log}`)
  assert.equal(extractMergeSha(log, 2), null, '別張 PR 的不算')
  assert.equal(runScope('push', ['app/a.mjs']).log.includes(merge), false, '推主線不印')
  const head = 'a'.repeat(40), mainTip = 'b'.repeat(40)
  const result = evaluate({ prHeadSha: head, mainTip, workflows: [{ name: 'ASN Linux 建置', shouldRun: true, run: { status: 'completed', conclusion: 'success' }, merge: { sha: extractMergeSha(log, 1), parents: [mainTip, head] } }] })
  assert.deepEqual(result.reasons, [])
  assert.equal(result.ok, true)
})

const runGate = needs => runGateStep(linuxBuild().jobs['linux-build-gate'], needs)
const needsOf = needsJson
const GATE_TABLE = [
  ['純文件 PR：scope 成功、其餘全略過', { scope: 'success', 'rust-test': 'skipped', 'sql-tests': 'skipped' }, 0],
  ['有跑的都成功', { scope: 'success', 'rust-test': 'success', 'smoke-ui': 'skipped' }, 0],
  ['有一項失敗', { scope: 'success', 'rust-test': 'failure', 'sql-tests': 'success' }, 1, /rust-test：failure/],
  ['有一項被取消', { scope: 'success', 'smoke-ui-gate': 'cancelled' }, 1, /smoke-ui-gate：cancelled/],
  ['scope 自己失敗，其餘因此全略過', { scope: 'failure', 'rust-test': 'skipped' }, 1, /scope：failure/],
  ['scope 被略過', { scope: 'skipped', 'rust-test': 'skipped' }, 1, /scope：skipped/],
  ['沒有 scope 的結果', { 'rust-test': 'success' }, 1, /scope：沒有結果/],
]
test('#3893 linux-build-gate：成功或略過才算過，失敗、取消、scope 沒成功都紅，讀不到結果也紅（用真的 jq 跑那段 shell）', { skip: BASH && JQ ? false : '找不到 bash 或 jq' }, () => {
  for (const [label, results, code, says] of GATE_TABLE) {
    const r = runGate(needsOf(results))
    assert.equal(r.code, code, label)
    if (says) assert.match(r.text, says, label)
  }
  const job = linuxBuild().jobs['linux-build-gate']
  const scoped = JSON.parse(stepsOf(job)[0].env.SCOPED)
  assert.deepEqual(Object.keys(scoped).sort(), job.needs.filter(n => n !== 'scope').sort(), '每個要等的工作都要登記看哪個範圍')
  for (const [jobId, out] of Object.entries(scoped)) {
    assert.ok(String(linuxBuild().jobs[jobId].if).includes(`needs.scope.outputs.${out} == 'true'`), `${jobId} 登記的範圍跟它自己的 if 不一致`)
    const needs = on => JSON.stringify({ scope: { result: 'success', outputs: { [out]: on } }, [jobId]: { result: 'skipped', outputs: {} } })
    const pack = { HEAD_REF: 'pack/auto-1' }
    assert.equal(runGateStep(job, needs('false'), pack).code, 0, `${jobId} 不在範圍`)
    const r = runGateStep(job, needs('true'), pack)
    assert.equal(r.code, 1, `${jobId} 該跑卻被略過要紅`)
    assert.ok(r.text.includes(`${jobId}：該跑卻被略過`), r.text)
    assert.equal(runGateStep(job, needs('true'), { HEAD_REF: 'fix/pack/x' }).code, jobId === 'rust-test' ? 0 : 1, `${jobId} 單張 PR`)
  }
  for (const bad of ['', '不是 json']) {
    const r = runGate(bad)
    assert.equal(r.code, 1, `NEEDS 是「${bad}」`)
    assert.match(r.text, /讀不到前面各項的結果/)
  }
})

test('#2834 scope 列檔的 jq 表達式：用真的 jq 跑含改名的 PR 檔案清單，新舊檔名都列出、沒改名的不多出空行', { skip: JQ ? false : '找不到 jq' }, () => {
  const expr = (scopeRun().match(/--jq '([^']+)'/) || [])[1]
  assert.ok(expr, 'scope 的 gh api 要帶 --jq 表達式')
  const page = [{ filename: 'docs/moved.md', previous_filename: 'app/ui/pages/old.mjs', status: 'renamed' }, { filename: 'app/test/ui/x.test.mjs', status: 'modified' }, { filename: 'docs/新.md', previous_filename: null, status: 'added' }]
  const r = spawnSync(JQ, ['-r', expr], { input: JSON.stringify(page), encoding: 'utf8' })
  assert.equal(r.status, 0, `jq 結束碼 ${r.status}：${r.stderr}`)
  assert.deepEqual(r.stdout.split('\n').filter(l => l !== ''), ['docs/moved.md', 'app/ui/pages/old.mjs', 'app/test/ui/x.test.mjs', 'docs/新.md'])
  assert.doesNotMatch(r.stdout, /^null$/m, '沒有舊檔名的不能印出 null')
})

const SQL_SELECT = /_sql|login_domains/
const sqlTestFiles = () => fs.readdirSync(new URL('supabase/test/', root)).filter(f => f.endsWith('.test.mjs') && SQL_SELECT.test(f.toLowerCase())).map(f => `supabase/test/${f}`)
const codeOnly = src => src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).map(l => l.replace(/\s\/\/.*$/, '')).join('\n')
const SQL_READS_RUST = ['app/src-tauri/src/agent_setup/claude_login.rs', 'app/src-tauri/src/agent_setup/device_login.rs', 'app/src-tauri/src/device/device_relay.rs', 'app/src-tauri/src/inbox_mode.rs', 'app/src-tauri/src/secret_remote/link.rs']

test('#3437 sql-tests 讀的 Rust 檔：掃描 SQL 測試與它匯入的程式碼，讀 src-tauri 的只有登記的五個檔（新增讀取會紅）', () => {
  const entries = sqlTestFiles()
  assert.ok(entries.length > 150, `掃描範圍失效：只有 ${entries.length} 支`)
  const seen = new Set(entries)
  const walkImports = file => {
    for (const spec of importSpecs(read(file)).filter(x => x.startsWith('.'))) {
      const target = path.posix.join(path.posix.dirname(file), spec)
      if (!seen.has(target) && /\.(m?js|ts)$/.test(target) && fs.existsSync(new URL(target, root))) { seen.add(target); walkImports(target) }
    }
  }
  entries.forEach(walkImports)
  const readers = [...seen].filter(f => /src-tauri/.test(codeOnly(read(f))))
  assert.deepEqual(readers.sort(), ['supabase/test/login_domains_consistency.test.mjs', 'supabase/test/roster_drop_bad_entry_sql.test.mjs'], '讀 Rust 檔的 SQL 測試變了：要同步 asn-linux-build.yml scope 的 sql 樣式與 SQL_READS_RUST')
  const named = new Set()
  for (const f of ['supabase/test/login_domains_consistency.test.mjs', 'supabase/test/roster_drop_bad_entry_sql.test.mjs']) {
    for (const m of codeOnly(read(f)).matchAll(/['"`]((?:\.\.\/\.\.\/)?(?:app\/src-tauri\/src\/)?[\w/]+\.rs)['"`]/g)) named.add(`app/src-tauri/src/${m[1].replace(/^(\.\.\/\.\.\/)?(app\/src-tauri\/src\/)?/, '')}`)
  }
  assert.deepEqual([...named].sort(), SQL_READS_RUST, 'SQL 測試讀的 Rust 檔清單與登記不符')
  for (const f of SQL_READS_RUST) assert.ok(fs.existsSync(new URL(f, root)), `${f}：檔案不存在`)
})

const shotsRun = () => stepsOf(loadWorkflow(read('.github/workflows/asn-ui-shots.yml'), 'asn-ui-shots.yml').wf.jobs.changes).find(s => s.id === 'diff').run
const shotsDecisionAfter = (change, before = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-scope-'))
  try {
    const repo = path.join(dir, 'repo')
    fs.mkdirSync(repo)
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' })
      assert.equal(r.status, 0, `git ${args.join(' ')}：${r.stderr}`)
      return r.stdout.trim()
    }
    const write = file => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
      fs.writeFileSync(path.join(repo, file), `${file}\n`.repeat(5))
    }
    const commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'x') }
    git('init', '-q')
    git('config', 'core.quotepath', 'true')
    git('config', 'diff.renames', 'true')
    for (const f of ['ci/scope.mjs', 'ci/premerge-check.mjs', 'build/lib/root.mjs']) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true })
      fs.copyFileSync(new URL(f, root), path.join(repo, f))
    }
    before.forEach(write)
    commit()
    const base = git('rev-parse', 'HEAD')
    change({ write, git, mkdir: d => fs.mkdirSync(path.join(repo, d), { recursive: true }) })
    commit()
    const out = path.join(dir, 'out')
    const r = spawnSync(BASH, ['-c', shotsRun()], { cwd: repo, encoding: 'utf8', env: { ...process.env, EVENT: 'pull_request', BASE_SHA: base, GITHUB_OUTPUT: posix(out) } })
    assert.equal(r.status, 0, `changes 結束碼 ${r.status}：${r.stderr}`)
    return Object.fromEntries(fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => l.split('=')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const shotsOutputs = files => shotsDecisionAfter(({ write }) => files.forEach(write))
const shotsDecision = files => `run=${shotsOutputs(files).run}`

const relativeImportsOf = (file, seen = new Set(), source = read) => {
  for (const spec of importSpecs(source(file)).filter(s => s.startsWith('.'))) {
    const target = path.posix.join(path.posix.dirname(file), spec)
    if (!seen.has(target)) { seen.add(target); relativeImportsOf(target, seen, source) }
  }
  return [...seen]
}

const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

test('#3258 畫面比對：prep.mjs 本身、它相對匯入的檔（連帶匯入）、打包入口與相依清單，改了都要跑比對', skipWithoutBash, () => {
  const imports = relativeImportsOf('release/prep.mjs')
  assert.ok(imports.includes('build/lib/root.mjs') && imports.includes('app/ui/lib/avatar/avatar-styles.mjs'), `匯入推導失效：${imports.join('、')}`)
  assert.match(read('release/prep.mjs'), /'\.\.\/build', 'dicebear-entry\.mjs'/, '打包入口換了：下面的清單要跟著改')
  for (const f of ['release/prep.mjs', ...imports, 'build/dicebear-entry.mjs', 'app/package.json', 'app/package-lock.json']) {
    assert.ok(fs.existsSync(new URL(f, root)), `${f}：檔案不存在`)
    assert.equal(shotsDecision([f]), 'run=true', `${f}：會改到 ui/vendor 或畫面，要跑比對`)
  }
})

test('#3745 Linux 建置的冒煙條件：prep 從後端網址設定檔取後端網址，改那個檔要跑冒煙（#4380 起原始檔在 shared/）', () => {
  const pattern = new RegExp(/grep -Eq '([^']+)'; then smk=true/.exec(read('.github/workflows/asn-linux-build.yml'))[1])
  assert.match('shared/backend-config.mjs', pattern)
  assert.doesNotMatch('site_official/public/index.html', pattern)
})

test('#3258 畫面比對：不影響畫面輸入的檔不跑比對', skipWithoutBash, () => {
  for (const f of ['docs/開發紀律.md', 'app/test/ui/x.test.mjs', 'supabase/functions/x/index.ts', 'release/tag_check.mjs', 'build/wezterm-pins.json', 'app/src-tauri/Cargo.lock', 'app/src-tauri/src/bridge/core.rs', 'app/src-tauri/tests/fixtures/term-screens/a.txt']) {
    assert.equal(shotsDecision(['docs/a.md', f]), 'run=false', f)
  }
})

test('#3398 畫面比對：表外路徑與被畫面工具匯入的檔，一律跑比對（失敗關閉）', skipWithoutBash, () => {
  for (const f of ['build/lib/file-out.mjs', 'app/package.json.bak', 'app/unknown/x.bin', 'unknown-top/x.mjs', 'app/src-tauri/tests/fixtures/codex-models/debug-models.json', 'app/src-tauri/src/lib.rs', 'app/src-tauri/tests/fixtures/agy-models/sample.txt', 'app/test/fake-relay.mjs', 'app/test/smoke/lib/cdp-lib.mjs', 'ci/other.mjs', '.github/workflows/asn-linux-build.yml', 'app/ui/lib/x.mjs', 'app/ui/parts/x.mjs', 'app/ui/themes/x.css', 'app/ui/shells/x.mjs', 'shared/x.json']) {
    assert.equal(shotsDecision(['docs/a.md', f]), 'run=true', f)
  }
})

test('#3398 設定項目效果紀錄：只有設定效果相關的改動才跑，其他畫面改動不跑', skipWithoutBash, () => {
  const effectsOf = f => shotsOutputs(['docs/a.md', f]).effects
  for (const f of ['app/ui/lib/settings/x.mjs', 'app/ui/parts/setting-home.mjs', 'app/test/golden/settings-effects.json', 'app/test/smoke/shots/settings-effects.mjs', 'ci/other.mjs']) assert.equal(effectsOf(f), 'true', f)
  for (const f of ['app/ui/img/logo.svg', 'app/test/golden/hit-targets-baseline.json', 'app/test/tools/hit-targets.test.mjs', 'docs/x.md']) assert.equal(effectsOf(f), 'false', f)
  assert.deepEqual(shotsOutputs(['app/test/golden/settings-effects.json']), { run: 'false', effects: 'true', preview: 'false' })
  assert.deepEqual(shotsOutputs(['app/ui/img/logo.svg']), { run: 'true', effects: 'false', preview: 'true' })
})

test('#3259 畫面比對：把檔案從共用畫面路徑搬到外面也要跑比對（舊路徑不能被改名偵測吃掉）', skipWithoutBash, () => {
  const moved = shotsDecisionAfter(({ git, mkdir }) => { mkdir('lib'); git('mv', 'app/ui/x.mjs', 'lib/x.mjs') }, ['app/ui/x.mjs'])
  assert.equal(moved.run, 'true')
})

test('#3259 畫面比對：非英數檔名不會因為被引號跳脫而比不到', skipWithoutBash, () => {
  assert.equal(shotsDecision(['app/ui/畫面.mjs']), 'run=true')
})

test('#3280 畫面比對的臨時倉庫不吃本機的提交簽章設定', skipWithoutBash, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-sign-'))
  const before = process.env.GIT_CONFIG_GLOBAL
  try {
    const config = path.join(dir, 'gitconfig')
    fs.writeFileSync(config, '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = asn-no-such-signer\n')
    process.env.GIT_CONFIG_GLOBAL = config
    assert.equal(shotsDecision(['app/ui/x.mjs']), 'run=true')
  } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = before
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#3259 畫面比對：匯入推導吃得下多行、雙引號與只匯入副作用的寫法', () => {
  const sources = { 'release/a.mjs': 'import {\n  one,\n  two,\n} from "../build/b.mjs"\nimport \'./c.mjs\'\n', 'build/b.mjs': 'export {\n  x,\n} from \'./d.mjs\'\n' }
  assert.deepEqual(relativeImportsOf('release/a.mjs', new Set(), f => sources[f] ?? '').sort(), ['build/b.mjs', 'build/d.mjs', 'release/c.mjs'])
})

/** 獨立的數法（不經解析器）：每個 `steps:` 底下、縮排比它多 2（或同縮排的簡寫清單）的「- 」行各算一個步驟 */
const rawStepCount = raw => {
  const lines = raw.split('\n')
  let n = 0
  lines.forEach((l, i) => {
    const m = /^( *)steps:\s*(#.*)?$/.exec(l)
    if (!m) return
    const base = m[1].length
    for (let j = i + 1; j < lines.length; j++) {
      const s = lines[j]
      if (s.trim() === '' || /^\s*#/.test(s)) continue
      const ind = /^ */.exec(s)[0].length
      const item = s.trimStart().startsWith('- ')
      if (ind <= base && !(ind === base && item)) break
      if (item && (ind === base + 2 || ind === base)) n++
    }
  })
  return n
}

test('真的檔：解析後的步驟數與原文獨立數出來的一致（每個步驟都讀到，沒有被吃掉），全部至少 100 個步驟', () => {
  let total = 0
  for (const f of realFiles()) {
    const raw = read(f)
    const { wf } = loadWorkflow(raw, f)
    const parsed = Object.values(wf.jobs).reduce((a, j) => a + stepsOf(j).length, 0) + stepsOf(wf.doc.runs).length
    total += parsed
    assert.equal(parsed, rawStepCount(raw), `${f}：解析出 ${parsed} 個步驟，原文數出 ${rawStepCount(raw)} 個`)
  }
  assert.ok(total >= 100, `全部只讀到 ${total} 個步驟，規則可能失效`)
})

test('壞例子：獨立數法本身抓得到差異（解析器少讀一個步驟時這條測試會紅）', () => {
  const src = 'jobs:\n  a:\n    steps:\n      - run: x\n      - run: y\n'
  assert.equal(rawStepCount(src), 2)
  assert.equal(stepsOf(doc(src).jobs.a).length, 2)
  assert.notEqual(stepsOf(doc('jobs:\n  a:\n    steps:\n      - run: x\n').jobs.a).length, rawStepCount(src))
})
