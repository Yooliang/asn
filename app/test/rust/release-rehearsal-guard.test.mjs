// #1892 演練 workflow 的守門：只吃手動觸發、沒有 environment、沒有 secrets、權限只讀、不准略過冒煙／WezTerm、不開除錯記錄。
// #2782：先用 helpers/workflow-yaml.mjs 真正解析 YAML，再看解析後的結構（job、步驟、with、on、permissions），不再逐行比對文字。通則：
//   1. 註解由解析器處理（註解裡提到禁字不算違規，也不能拿註解充當正文）；2. 解析不了的寫法（不支援的語法）一律判失敗，不猜；flow-style 的 on／permissions／needs（[a, b]、{…}）一律判失敗；
//   3. 每條規則附「至少命中 N 次」計數，避免規則靜默失效（一律用 >=）；4. 每條規則附「壞例子」，證明規則會紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, parseFailure, flowProblems, topPermsProblems, usesOf, checkoutProblems, runProblems, stepsOf, isMap, textOf } from '../helpers/workflow-model.mjs'

const root = new URL('../../../', import.meta.url)
const REHEARSAL = '.github/workflows/asn-release-rehearsal.yml'

const listFiles = dir => {
  const base = new URL(dir, root)
  if (!fs.existsSync(base)) return []
  return fs.readdirSync(base, { recursive: true })
    .map(f => String(f).replaceAll('\\', '/'))
    .filter(f => /\.ya?ml$/.test(f))
    .map(f => `${dir}${f}`)
}
// 讀進來先把 CRLF 換成 LF：本機工作樹（autocrlf=true）是 CRLF，壞例子的多行 LF 字串與 includes 比對才找得到
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const wfOf = (raw, label = REHEARSAL) => loadWorkflow(raw, label).wf

/** 步驟裡 with.path 的每一行（單行或 | 區塊）；沒有回 [] */
const uploadPaths = step => (typeof step.with?.path === 'string' ? step.with.path.split('\n').map(x => x.trim()).filter(Boolean) : [])
const isUpload = step => (step.uses ?? '').includes('actions/upload-artifact@')

const SHOTS_GLOB = '${{ runner.temp }}/asn-smoke-shots/*.png'
const AAB_GLOBS = ['app/src-tauri/target/play/*.aab', 'app/src-tauri/target/play/SHA256SUMS.txt']

/** 檢查一份演練檔（或共用 action）；回違規訊息陣列，空陣列＝通過。kind：'workflow' 才檢查觸發與權限 */
export const checkRehearsal = (raw, { kind = 'workflow' } = {}) => {
  const bad = [...secretUsageProblems(raw, [])] // 演練檔與共用 action 一個 secret 都不准用（GITHUB_TOKEN 例外）
  const { wf, error } = loadWorkflow(raw, kind === 'workflow' ? REHEARSAL : '共用 action')
  if (error) return [...bad, error]
  bad.push(...flowProblems(wf))
  const all = textOf(wf.doc)
  // 禁字
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG', 'pull_request_target']) if (all.includes(s)) bad.push(`不准出現 ${s}`)
  if (/\bset\s+-[A-Za-z]*x/.test(all) || /\b(?:ba|da|z)?sh\s+(?:-\S+\s+)*-[A-Za-z]*x/.test(all)) bad.push('不准 set -x／sh -x／bash -x（會把環境變數印進記錄）')
  // 共用 action 不准自己下載東西（下載走 release-ci.mjs 裡有來源證明的路徑）
  if (kind !== 'workflow') for (const s of ['curl', 'wget', 'Invoke-WebRequest']) if (new RegExp(`(^|[^\\w-])${s}(?![\\w-])`, 'i').test(all)) bad.push(`共用 action 不准出現 ${s}`)
  // 沒有 environment、沒有 secrets（名單是空的，GITHUB_TOKEN 例外；寫法與名稱由 secretUsageProblems 擋）、沒有寫入權限
  if (/^environment\s*:/m.test(all)) bad.push('不准掛 environment')
  if (/secrets\s*:\s*inherit/.test(all)) bad.push('不准 secrets: inherit')
  for (const m of all.matchAll(/^([a-z-]+):\s*write\b/gm)) bad.push(`不准寫入權限：${m[1]}: write`)
  if (/write-all/.test(all)) bad.push('不准 write-all')
  if (kind !== 'workflow') return bad

  // #2802 兩個 checkout 都不留憑證；run 區塊不內插 ${{ }}、不吞錯、整份不准 continue-on-error
  bad.push(...checkoutProblems(wf, 2), ...runProblems(wf, { min: 8 }))

  // 上傳：截圖只能是固定目錄的 *.png、if: failure()、保留 7 天；Android 的 AAB 上傳只能是 *.aab 與 SHA256SUMS.txt
  for (const [name, job] of Object.entries(wf.jobs)) {
    for (const step of stepsOf(job).filter(isUpload)) {
      const paths = uploadPaths(step)
      if (paths.some(p => p.includes('asn-smoke-shots'))) {
        if (paths.length !== 1 || paths[0] !== SHOTS_GLOB) bad.push(`job ${name} 截圖上傳的 path 只能是 ${SHOTS_GLOB}`)
        if (step.if !== 'failure()') bad.push(`job ${name} 截圖上傳只能在 if: failure() 時`)
        if (step.with?.['retention-days'] !== '7') bad.push(`job ${name} 截圖上傳要保留 7 天`)
      } else if (name === 'android') {
        for (const p of paths) if (!AAB_GLOBS.includes(p)) bad.push(`android 上傳的 glob 只能是 *.aab 與 SHA256SUMS.txt（截圖例外）：${p}`)
      }
    }
  }
  // android：拋棄式金鑰的目錄不准落在 target/play 底下（那裡的檔會被上傳）
  if (wf.jobs.android) for (const m of textOf(wf.jobs.android).matchAll(/ASN_PLAY_KEY_DIR=(\S*)/g)) if (/target\/play|src-tauri/.test(m[1])) bad.push(`拋棄式金鑰目錄不准在 target/play（或 src-tauri）底下：${m[1]}`)

  // 觸發：只有 workflow_dispatch
  if (!isMap(wf.on)) bad.push('找不到區塊寫法的 on:')
  else if (Object.keys(wf.on).join() !== 'workflow_dispatch') bad.push(`on: 只能有 workflow_dispatch，現在是 [${Object.keys(wf.on).join(', ')}]`)
  // 頂層 permissions 只有 contents: read
  bad.push(...topPermsProblems(wf))
  // 每個 job：有自己的 permissions 時只能是 contents: read
  for (const [name, job] of Object.entries(wf.jobs)) {
    if (job.permissions === undefined) continue
    const now = isMap(job.permissions) ? Object.entries(job.permissions).map(([k, v]) => `${k}: ${v}`).join('|') : String(job.permissions)
    if (now !== 'contents: read') bad.push(`job ${name} 的 permissions 只能是 contents: read`)
  }
  return bad
}

const rehearsal = read(REHEARSAL)
const actionFiles = listFiles('.github/actions/')

test('演練檔存在，掃描範圍涵蓋演練檔與 .github/actions/（至少命中數）', () => {
  assert.ok(rehearsal.length > 500, '演練檔不見了或是空的')
  assert.ok(actionFiles.length >= 1, `.github/actions/ 只找到 ${actionFiles.length} 個 yml，檢查規則可能失效`)
  assert.ok(Object.keys(wfOf(rehearsal).jobs).length >= 2, '演練檔至少要有 desktop 與 android 兩個 job')
})

test('演練檔通過全部守門', () => {
  assert.deepEqual(checkRehearsal(rehearsal), [])
})

test('.github/actions/ 底下的每個檔都沒有 secrets／environment／寫入權限／略過旗標', () => {
  for (const f of actionFiles) assert.deepEqual(checkRehearsal(read(f), { kind: 'action' }), [], f)
})

test('觸發只有 workflow_dispatch（至少命中 1 個 input）', () => {
  const on = wfOf(rehearsal).on
  assert.ok(isMap(on) && textOf(on).split('\n').length >= 5, 'on: 區塊讀不到，規則可能失效')
  assert.ok('workflow_dispatch' in on)
  assert.ok(isMap(on.workflow_dispatch.inputs) && 'target' in on.workflow_dispatch.inputs, '找不到 target input')
})

test('頂層與每個 job 的 permissions 都只有 contents: read（至少 3 處）', () => {
  const w = wfOf(rehearsal)
  const all = [w.perms, ...Object.values(w.jobs).map(j => j.permissions)].filter(p => p !== undefined)
  assert.ok(all.length >= 3, `permissions: 只找到 ${all.length} 處`)
  for (const p of all) assert.deepEqual(p, { contents: 'read' })
})

test('每個第三方 action 與本地 action 都有用到（至少命中數）', () => {
  const uses = usesOf(wfOf(rehearsal))
  assert.ok(uses.length >= 10, 'uses: 數量不對')
  assert.ok(uses.filter(u => /^\.\/\.github\/actions\/[\w-]+$/.test(u)).length >= 2, '共用 action 沒被兩個 job 用到')
})

test('desktop：checkout 前關 autocrlf、checkout 不留憑證、帶 GH_TOKEN 驗來源證明、跑 release-ci.mjs', () => {
  const w = wfOf(rehearsal)
  const desktop = textOf(w.jobs.desktop ?? null)
  assert.ok(w.jobs.desktop, '找不到 desktop job')
  assert.match(desktop, /runs-on:\s*windows-latest/)
  const iCrlf = desktop.indexOf('git config --global core.autocrlf false')
  const iCheckout = desktop.indexOf('actions/checkout@')
  assert.ok(iCrlf >= 0 && iCheckout >= 0 && iCrlf < iCheckout, 'autocrlf 要在 checkout 之前關')
  assert.match(desktop, /node \.\.\/release\/release-ci\.mjs/)
  assert.match(desktop, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/)
  assert.ok([...textOf(w.doc).matchAll(/persist-credentials:\s*false/g)].length >= 2, '兩個 job 的 checkout 都要 persist-credentials: false')
})

test('upload-artifact 的名稱帶 run_attempt 且 overwrite: true（重跑不撞名；至少 3 處）', () => {
  const uploads = Object.values(wfOf(rehearsal).jobs).flatMap(j => stepsOf(j)).filter(isUpload)
  assert.ok(uploads.length >= 3, `upload-artifact 只找到 ${uploads.length} 處`)
  for (const u of uploads) {
    assert.match(String(u.with?.name), /^\S*\$\{\{\s*github\.run_attempt\s*\}\}/, JSON.stringify(u).slice(0, 80))
    assert.equal(u.with?.overwrite, 'true')
  }
})

test('android：NDK_HOME 與 ring 編譯器環境同一版、不帶 --upload、不放金鑰', () => {
  const j = wfOf(rehearsal).jobs.android
  assert.ok(j, '找不到 android job')
  const android = textOf(j)
  for (const k of ['NDK_HOME=', 'CC_aarch64_linux_android=', 'AR_aarch64_linux_android=', 'CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=']) assert.ok(android.includes(k), `缺 ${k}`)
  assert.match(android, /node \.\.\/release\/release-play\.mjs\s*$/m)
  assert.doesNotMatch(android, /--upload|play-upload|ASN_PLAY_SA_FILE/)
})

// ---- 壞例子：每條規則都要真的會紅 ----
const good = rehearsal
const mutate = (from, to) => {
  assert.ok(good.includes(from), `壞例子的替換目標不存在：${from}`)
  return good.replace(from, to)
}
const flagged = (src, re, opts) => {
  const p = checkRehearsal(src, opts)
  assert.equal(parseFailure(p), undefined, '壞例子本身要是合法的 YAML（否則只是被解析失敗擋下，沒測到那條規則）')
  return p.some(m => re.test(m))
}

test('壞例子：加 pull_request 觸發會紅', () => {
  assert.ok(flagged(mutate('on:\n  workflow_dispatch:', 'on:\n  pull_request:\n  workflow_dispatch:'), /只能有 workflow_dispatch/))
  assert.ok(flagged(mutate('on:\n  workflow_dispatch:', 'on:\n  push:\n  workflow_dispatch:'), /只能有 workflow_dispatch/))
})

test('壞例子：flow-style 的 on／permissions／needs 一律紅', () => {
  assert.ok(flagged('on: [workflow_dispatch]\npermissions:\n  contents: read\n', /flow-style 的 on/))
  assert.ok(flagged('on:\n  workflow_dispatch:\npermissions: {contents: read}\n', /flow-style 的 permissions/))
  assert.ok(flagged('jobs:\n  a:\n    needs: [b, c]\n', /flow-style 的 needs/))
})

test('#2802 壞例子：任一個 checkout 留憑證、加 continue-on-error、run 內插 ${{ }} 都會紅', () => {
  assert.equal(good.split('persist-credentials: false').length - 1, 2)
  for (let i = 0; i < 2; i++) {
    let n = 0
    const src = good.replace(/persist-credentials: false/g, m => (n++ === i ? 'persist-credentials: true' : m))
    assert.ok(flagged(src, /checkout 沒有 persist-credentials: false/), `第 ${i + 1} 個`)
  }
  assert.ok(flagged(mutate('    timeout-minutes: 90', '    continue-on-error: true\n    timeout-minutes: 90'), /continue-on-error/))
  assert.ok(flagged(`${good}\n      - run: echo "\${{ github.ref_name }}"\n`, /run 內不准/))
})

test('壞例子：掛 environment 會紅', () => {
  assert.ok(flagged(mutate('    timeout-minutes: 90', '    timeout-minutes: 90\n    environment: release'), /environment/))
})

test('壞例子：引用 secrets.ASN_X 會紅，GITHUB_TOKEN 與註解裡的不算', () => {
  assert.ok(flagged(mutate('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.ASN_X }}'), /secrets\.ASN_X/))
  assert.ok(flagged(mutate('    timeout-minutes: 90', '    timeout-minutes: 90\n    environment: release'), /environment/))
  assert.ok(!flagged(mutate('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}'), /secrets/))
  assert.ok(!flagged(`${good}\n# secrets.ASN_X 只是註解\n`, /secrets/))
  assert.ok(flagged(`${good}\n    secrets: inherit\n`, /secrets: inherit/))
})

test('壞例子：頂層 permissions 多了或換成別的會紅；job 層加寫入權限會紅', () => {
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\njobs:', 'permissions:\n  contents: read\n  id-token: write\n\njobs:'), /寫入權限|頂層 permissions/))
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\njobs:', 'permissions:\n  contents: write\n\njobs:'), /contents: write/))
  assert.ok(flagged(mutate('    timeout-minutes: 90\n    permissions:\n      contents: read', '    timeout-minutes: 90\n    permissions:\n      contents: read\n      actions: read'), /job desktop 的 permissions/))
  assert.ok(flagged(mutate('permissions:\n  contents: read\n\njobs:', 'permissions: write-all\n\njobs:'), /write-all|頂層/))
})

test('壞例子：--skip-smoke／ASN_SKIP_WEZTERM／ACTIONS_STEP_DEBUG／set -x／pull_request_target 都會紅，註解裡提到不算', () => {
  for (const s of ['--skip-smoke', 'ASN_SKIP_WEZTERM', 'ACTIONS_STEP_DEBUG', 'pull_request_target']) {
    assert.ok(flagged(`${good}\n      - run: echo ${s}\n`, new RegExp(s.replace(/[-]/g, '\\$&'))), s)
    assert.ok(!flagged(`${good}\n# ${s}\n`, new RegExp(s.replace(/[-]/g, '\\$&'))), `${s} 在註解裡不該算`)
  }
  assert.ok(flagged(`${good}\n      - run: set -x\n`, /set -x/))
  assert.ok(flagged(`${good}\n      - run: set -euxo pipefail\n`, /set -x/))
  assert.ok(!flagged(`${good}\n      - run: set -euo pipefail\n`, /set -x/))
})

test('android：上傳的 glob 只有 *.aab 與 SHA256SUMS.txt，金鑰目錄在 RUNNER_TEMP（至少命中數）', () => {
  const android = wfOf(rehearsal).jobs.android
  const ups = stepsOf(android).filter(isUpload)
  assert.ok(ups.length >= 2, 'android 的 upload-artifact 步驟數不對，規則可能失效')
  const all = ups.flatMap(uploadPaths)
  for (const g of AAB_GLOBS) assert.ok(all.includes(g), `沒有上傳 ${g}`)
  assert.ok(all.includes(SHOTS_GLOB), '沒有失敗時上傳截圖的步驟')
  assert.match(textOf(android), /ASN_PLAY_KEY_DIR=\$RUNNER_TEMP\//)
  assert.match(textOf(android), /sha256sum \*\.aab > SHA256SUMS\.txt/)
})

test('壞例子：金鑰目錄落在 target/play、上傳多帶別的檔、截圖上傳放寬都會紅', () => {
  const shotTail = '/asn-smoke-shots/*.png\n          if-no-files-found: ignore\n          retention-days: 7\n          overwrite: true\n\n      - name: 清掉'
  assert.ok(flagged(mutate('ASN_PLAY_KEY_DIR=$RUNNER_TEMP/rehearsal-play-key', 'ASN_PLAY_KEY_DIR=app/src-tauri/target/play/key'), /拋棄式金鑰目錄/))
  assert.ok(flagged(mutate('            app/src-tauri/target/play/SHA256SUMS.txt\n', '            app/src-tauri/target/play/SHA256SUMS.txt\n            app/src-tauri/target/play/*\n'), /android 上傳的 glob/))
  assert.ok(flagged(mutate('app/src-tauri/target/play/*.aab', 'app/src-tauri/target/**'), /android 上傳的 glob/))
  assert.ok(flagged(mutate('        if: failure()\n        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2\n        with:\n          name: asn-rehearsal-smoke-shots-android', '        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2\n        with:\n          name: asn-rehearsal-smoke-shots-android'), /if: failure\(\)/))
  assert.ok(flagged(mutate(shotTail, shotTail.replace('*.png', '*')), /截圖上傳的 path/))
  assert.ok(flagged(mutate(shotTail, shotTail.replace('retention-days: 7', 'retention-days: 30')), /保留 7 天/))
})

test('壞例子：sh -x／bash -x 會紅，一般的 sh／bash 不會', () => {
  for (const c of ['sh -x script.sh', 'bash -x script.sh', 'bash -ex script.sh', 'bash -e -x s.sh']) assert.ok(flagged(`${good}\n      - run: ${c}\n`, /set -x/), c)
  for (const c of ['sh script.sh', 'bash -e script.sh', 'bash "$GITHUB_WORKSPACE/ci/apt-install.sh" --no-install-recommends fonts-noto-cjk']) assert.ok(!flagged(`${good}\n      - run: ${c}\n`, /set -x/), c)
})

// 共用 action 的步驟縮排是 4 格「- 」、6 格鍵（見 .github/actions/asn-node-setup/action.yml），壞例子接在最後一個步驟後面
test('壞例子：共用 action 裡出現 curl／wget／Invoke-WebRequest 會紅，註解與別的詞不算', () => {
  const act = read(actionFiles[0])
  for (const c of ['curl -sSL https://x', 'wget https://x', 'Invoke-WebRequest https://x']) {
    assert.ok(flagged(`${act}\n    - run: ${c}\n`, /共用 action 不准出現/, { kind: 'action' }), c)
    assert.ok(!flagged(`${act}\n# ${c}\n`, /共用 action 不准出現/, { kind: 'action' }), `${c} 在註解裡不該算`)
  }
  assert.ok(!flagged(`${act}\n    - run: echo curly-wget_x\n`, /共用 action 不准出現/, { kind: 'action' }))
  assert.deepEqual(checkRehearsal(act, { kind: 'action' }), [])
})

test('壞例子：共用 action 裡出現 secrets／environment／contents: write 會紅', () => {
  const act = actionFiles.length ? read(actionFiles[0]) : ''
  assert.ok(act.length > 0)
  assert.ok(flagged(`${act}\n      env:\n        K: \${{ secrets.ASN_X }}\n`, /secrets\.ASN_X/, { kind: 'action' }))
  assert.ok(flagged(`${act}\n      environment: release\n`, /environment/, { kind: 'action' }))
  assert.ok(flagged(`${act}\npermissions:\n  contents: write\n`, /contents: write/, { kind: 'action' }))
})
