import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'
import { loadWorkflow, stepsOf, textOf, asList, envNameOf, sorted, usesProblems, checkoutProblems, pipefailProblems, runBlocks } from '../helpers/workflow-model.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/download-deploy.yml'
const PATHS = ['site_official/public/update/latest.json', 'site_download/**', 'release/download_site.mjs', '.github/workflows/download-deploy.yml']
const GATE = "steps.build.outputs.deploy == 'true'"
const BUILD_RUN = ['set -euo pipefail', 'if [ "$EVENT_NAME" = "schedule" ]; then', '  node release/download_site.mjs --skip-if-current', 'else', '  node release/download_site.mjs', 'fi', ''].join('\n')
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')

const check = raw => {
  const bad = [...secretUsageProblems(raw, allowedSecrets(FILE))]
  const { wf, error } = loadWorkflow(raw, FILE)
  if (error) return [...bad, error]
  if (Object.keys(wf.on).join() !== 'push,schedule,workflow_dispatch') bad.push('觸發事件只能是 push、schedule、workflow_dispatch')
  if (String(wf.on.push?.branches) !== 'main') bad.push('push 只能收 main')
  if (asList(wf.on.push?.paths).join() !== PATHS.join()) bad.push('push.paths 不是規定的四條')
  if (Object.keys(wf.jobs).join() !== 'download-deploy') bad.push('job 清單不對')
  const job = wf.jobs['download-deploy'] ?? {}
  if (job.if !== "github.ref == 'refs/heads/main'") bad.push('部署要限定 main')
  if (envNameOf(job) !== 'site-deploy') bad.push('environment 要是 site-deploy')
  if (job.permissions !== undefined) bad.push('job 層 permissions 不准另設')
  if (sorted(wf.perms ?? {}) !== 'actions: read, contents: read') bad.push('頂層權限只能是 actions: read、contents: read')
  bad.push(...usesProblems(wf, { min: 2 }), ...checkoutProblems(wf, 1), ...pipefailProblems(wf))
  if (runBlocks(wf).some(r => r.body.includes('${{'))) bad.push('run 區塊裡不准有 ${{')
  const runs = stepsOf(job).map(s => String(s.run ?? ''))
  const ifs = stepsOf(job).map(s => s.if ?? '').join('|')
  if (ifs !== ['', '', '', GATE, GATE, GATE, 'always()'].join('|')) bad.push('步驟的 if 只能是規定的那幾個，部署與核對不可關掉')
  const buildStep = stepsOf(job).find(s => s.id === 'build')
  if (String(buildStep?.run) !== BUILD_RUN) bad.push('排程才能略過（--skip-if-current），其餘一律組目錄')
  const build = runs.findIndex(r => r.includes('node release/download_site.mjs'))
  const deploy = runs.findIndex(r => r.includes('deploy --only hosting:asn-download --project asnmessenger'))
  const verify = runs.findIndex(r => r.includes('node release/download_site.mjs --verify-online'))
  if (!(build >= 0 && build < deploy && deploy < verify)) bad.push('順序要是：組目錄驗簽、部署下載站、線上核對')
  if (runs.join('\n').split(' deploy --only ').length !== 2) bad.push('只准部署一次、只准下載站')
  if (!textOf(job).includes('FIREBASE_TOOLS_VERSION')) bad.push('firebase-tools 版本要來自 FIREBASE_TOOLS_VERSION')
  if (!stepsOf(job).some(s => s.if === 'always()' && String(s.run).includes('rm -f "$RUNNER_TEMP/firebase-sa.json"'))) bad.push('要刪憑證暫存檔')
  if (/continue-on-error|\|\|\s*true\b|set \+e/.test(textOf(wf.doc))) bad.push('不准吞掉失敗')
  return bad
}

const wf = read(FILE)
const mutate = (from, to) => { assert.ok(wf.includes(from), `壞例子替換目標不存在：${from}`); return wf.replace(from, to) }

test('下載站部署 workflow 通過守門', () => {
  assert.deepEqual(check(wf), [])
})

test('壞例子：部署到別的站、拿掉組目錄驗簽、不限定 main、多用一個 secret 都會紅', () => {
  for (const bad of [
    mutate('--only hosting:asn-download', '--only hosting'),
    mutate('            node release/download_site.mjs --skip-if-current\n          else\n            node release/download_site.mjs\n', '            true\n          else\n            true\n'),
    mutate("    if: github.ref == 'refs/heads/main'\n", ''),
    mutate('          SA_JSON: ', '          X: ${{ secrets.OTHER }}\n          SA_JSON: '),
  ]) assert.ok(check(bad).length >= 1)
})

test('壞例子：latest.json 觸發路徑、部署步驟、線上核對、略過開關被拿掉或關掉都會紅', () => {
  const step = name => `      - name: ${name}\n        if: steps.build.outputs.deploy == 'true'\n`
  for (const bad of [
    mutate("      - 'site_official/public/update/latest.json'\n", ''),
    mutate(step('部署下載站'), '      - name: 部署下載站\n        if: false\n'),
    mutate(step('線上核對'), '      - name: 線上核對\n        if: false\n'),
    mutate('download_site.mjs --verify-online', 'download_site.mjs'),
    mutate('download_site.mjs --skip-if-current', 'download_site.mjs'),
    mutate('  actions: read\n', ''),
  ]) assert.ok(check(bad).length >= 1)
})

test('下載站的 Firebase 設定只指向 asn-download，官網設定沒有指向它', () => {
  assert.equal(JSON.parse(read('site_download/firebase.json')).hosting.site, 'asn-download')
  assert.equal(JSON.parse(read('site_official/firebase.json')).hosting.site, undefined)
})
