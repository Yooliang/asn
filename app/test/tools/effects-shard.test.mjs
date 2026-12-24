import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadWorkflow, needsOf, stepsOf, textOf } from '../helpers/workflow-model.mjs'
import { EFFECT_SHARD_CATS, INCOMPLETE_MARK, compareMergedShards, finalizeEffects, parseShard, parseShardFiles, shardArgProblem, shardHasCat, validateShards } from '../smoke/shots/settings-effects-lib.mjs'
import { catOf, deskCats, effectScenarios, phoneCats } from '../smoke/shots/settings-effects-scope.mjs'

const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const WF = fs.readFileSync(path.join(appRoot, '../.github/workflows/asn-ui-shots.yml'), 'utf8').replace(/\r\n/g, '\n')
const golden = JSON.parse(fs.readFileSync(path.join(appRoot, 'test/golden/settings-effects.json'), 'utf8'))
const jobs = raw => loadWorkflow(raw, 'asn-ui-shots.yml').wf.jobs
const TOTAL = EFFECT_SHARD_CATS.length
const EVT = ['github', 'event_name'].join('.')
const PRC = ` && ${EVT} == 'pull_request'`
const SIF = "needs.changes.outputs.effects == 'true'" + PRC
const MIF = "${{ !cancelled() && needs.changes.outputs.effects == 'true'" + PRC + ' }}'

export const effectsWorkflowProblems = raw => {
  const p = []
  const j = jobs(raw)
  const shardJob = j['ui-shots-effects'], mergeJob = j['ui-shots-effects-merge'], shots = j['ui-shots'], gate = j['ui-shots-mobile-gate']
  if (!shardJob || !mergeJob || !shots || !gate) return ['找不到 ui-shots、ui-shots-effects、ui-shots-effects-merge、ui-shots-mobile-gate 其中之一']
  const shardCmd = stepsOf(shardJob).map(s => s.run).filter(Boolean).find(r => /settings-effects\.mjs/.test(r)) ?? ''
  const m = /--shard \$\{\{ matrix\.shard \}\}\/(\d+)/.exec(shardCmd)
  const matrix = shardJob.strategy?.matrix?.shard
  const count = Array.isArray(matrix) ? matrix.length : Number(String(matrix ?? '').split(',').filter(Boolean).length)
  if (!m) p.push('分片 job 的指令沒有 --shard ${{ matrix.shard }}/N')
  else if (Number(m[1]) !== count) p.push(`--shard 的總數 ${m[1]} 與 matrix 份數 ${count} 不一致`)
  if (count !== TOTAL) p.push(`matrix 份數 ${count} 與分片表的份數 ${TOTAL} 不一致`)
  if (String(shardJob.strategy?.['fail-fast']) !== 'false') p.push('分片 job 要 fail-fast: false')
  for (const [jobId, job] of [['ui-shots-effects', shardJob], ['ui-shots-effects-merge', mergeJob]]) {
    if (job['continue-on-error'] !== undefined) p.push(`${jobId} 不准 job 層級 continue-on-error（job 層級放行在 PR 檢查清單上仍是失敗）`)
    const stepId = jobId === 'ui-shots-effects' ? 'fx' : 'merge'
    const gated = stepsOf(job).find(s => s.id === stepId)
    if (String(gated?.['continue-on-error']) !== 'true') p.push(`${jobId} 的 ${stepId} 步驟要步驟層級 continue-on-error: true`)
    if (!String(job.if ?? '').includes("needs.changes.outputs.effects == 'true'")) p.push(`${jobId} 要依 changes 輸出決定跑不跑`)
    if (!String(job.if ?? '').includes(`${EVT} == 'pull_request'`)) p.push(`${jobId} 要只在 pull_request 事件才跑（手動連跑不連帶跑分片）`)
    if (!needsOf(job).includes('changes')) p.push(`${jobId} 要 needs changes`)
    if (/worktree|base_sha|\/base\b/.test(textOf(job))) p.push(`${jobId} 不需要基準版`)
  }
  if (!needsOf(mergeJob).includes('ui-shots-effects')) p.push('合併 job 要 needs 分片 job')
  if (String(mergeJob.if ?? '') !== MIF) p.push('合併 job 的 if 要是 !cancelled() && changes 輸出為 true（被取消的舊輪次不跑合併，分片失敗仍要回報）')
  const artifact = stepsOf(shardJob).find(s => String(s.uses ?? '').startsWith('actions/upload-artifact'))
  if (!Object.is(artifact?.with?.name, 'settings-effects-${{ github.run_id }}-${{ matrix.shard }}')) p.push('分片成品名要帶 run_id 與分片號')
  if (/settings-effects|ui-settings-effects/.test(textOf(shots))) p.push('ui-shots 不准再含設定項目效果紀錄（免得兩邊各跑一次）')
  const gateNeeds = needsOf(gate)
  for (const n of ['ui-shots-effects', 'ui-shots-effects-merge', 'ui-shots']) if (gateNeeds.includes(n)) p.push(`手機彙總不准 needs ${n}`)
  for (const [jobId, job] of Object.entries(j)) if (jobId !== 'ui-shots-effects-merge' && needsOf(job).includes('ui-shots-effects')) p.push(`${jobId} 不准 needs 分片 job`)
  return p
}

const RUNS_ON = '${{ (github.event.pull_request.head.repo.fork && fromJSON(\'"ubuntu-24.04"\')) || fromJSON(vars.UI_SHOTS_RUNS_ON || \'"ubuntu-24.04"\') }}'

test('分片：三片涵蓋全部情境，無漏無重，同一類的電腦與手機在同一片', () => {
  assert.equal(effectScenarios.length, 23)
  const cats = new Set(effectScenarios.map(catOf))
  const flat = EFFECT_SHARD_CATS.flat()
  assert.equal(new Set(flat).size, flat.length, '同一類不能出現在兩片')
  assert.deepEqual([...cats].sort(), [...flat].sort(), '分片表的類別要等於全部情境的類別')
  const seen = []
  for (let index = 1; index <= TOTAL; index++) {
    const picked = effectScenarios.filter(s => shardHasCat({ index, total: TOTAL }, catOf(s)))
    assert.ok(picked.length > 0, `第 ${index} 片不能是空的`)
    seen.push(...picked.map(s => s.name))
  }
  assert.deepEqual([...seen].sort(), effectScenarios.map(s => s.name).sort())
  assert.equal(new Set(seen).size, seen.length)
  for (const cat of cats) {
    const owners = new Set(EFFECT_SHARD_CATS.map((l, i) => (l.includes(cat) ? i : -1)).filter(i => i >= 0))
    assert.equal(owners.size, 1, `${cat} 的電腦與手機要同一片`)
  }
  assert.ok(EFFECT_SHARD_CATS[0].includes('accounts') && EFFECT_SHARD_CATS[1].includes('me') && EFFECT_SHARD_CATS[2].includes('devices'), 'accounts、me、devices 各占一片')
})

test('分片參數：格式、範圍、搭配重錄或 --only 都報錯', () => {
  assert.deepEqual(parseShard('2/3'), { index: 2, total: 3 })
  for (const bad of ['0/3', '4/3', '1/2', 'x', '', '1/3/3']) assert.equal(parseShard(bad), null, bad)
  assert.equal(shardArgProblem({ shard: '', update: true, only: [] }), '')
  assert.equal(shardArgProblem({ shard: '1/3', update: false, only: [] }), '')
  assert.match(shardArgProblem({ shard: '1/3', update: true, only: [] }), /重錄 golden 不能搭配 --shard/)
  assert.match(shardArgProblem({ shard: '1/3', update: false, only: ['me'] }), /不能搭配 --only/)
  assert.match(shardArgProblem({ shard: '9/3', update: false, only: [] }), /--shard 要寫成/)
})

test('--shard 搭 ASN_GOLDEN_UPDATE=1 真的會結束碼 2 並說明，不碰 golden', () => {
  const before = fs.readFileSync(path.join(appRoot, 'test/golden/settings-effects.json'))
  const r = spawnSync(process.execPath, ['test/smoke/shots/settings-effects.mjs', '--shard', '1/3'], { cwd: appRoot, env: { ...process.env, ASN_GOLDEN_UPDATE: '1' }, encoding: 'utf8', timeout: 60000 })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /重錄 golden 不能搭配 --shard/)
  assert.ok(before.equals(fs.readFileSync(path.join(appRoot, 'test/golden/settings-effects.json'))))
})

const NOISE = { path: 'zz.default-write', from: null, to: 1 }
const rawEntries = () => {
  const done = new Set()
  return golden.entries.map(e => {
    const hit = e.platform === 'desk' && ['accounts', 'me', 'devices'].includes(e.cat) && !done.has(e.cat)
    if (hit) done.add(e.cat)
    return { ...e, prefs: hit ? [...e.prefs, NOISE] : [...e.prefs] }
  })
}
const shardsOf = entries => EFFECT_SHARD_CATS.map((_, i) => {
  const shard = { index: i + 1, total: TOTAL }
  const scenarios = effectScenarios.filter(s => shardHasCat(shard, catOf(s))).map(s => s.name)
  const cats = new Set(effectScenarios.filter(s => shardHasCat(shard, catOf(s))).map(catOf))
  return JSON.parse(JSON.stringify({ version: golden.version, note: golden.note, shard: `${i + 1}/${TOTAL}`, scenarios, failed: [], deskCats, phoneCats, entries: entries.filter(e => cats.has(e.cat)) }))
})
const fullGolden = () => ({ ...golden, entries: finalizeEffects(rawEntries(), { deskCats, phoneCats }) })
const merge = (shards, extra = {}) => compareMergedShards({ golden: fullGolden(), shards, expectedScenarios: effectScenarios.map(s => s.name), ...extra })

test('合併：三片的原始紀錄合併後，比對結果與全量一致（預設值跟著寫要看全部分類才扣得準）', () => {
  const raw = rawEntries()
  assert.ok(raw.filter(e => e.prefs.includes(NOISE) || e.prefs.some(p => p.path === NOISE.path)).length >= 3, '前提：至少 3 筆帶底噪（分屬三片）')
  const full = finalizeEffects(raw, { deskCats, phoneCats })
  assert.equal(full.some(e => e.prefs.some(p => p.path === NOISE.path)), false, '前提：全量處理會把底噪扣掉')
  const r = merge(shardsOf(raw))
  assert.deepEqual(r.latest.entries, full)
  assert.equal(r.ok, true)
  const naive = EFFECT_SHARD_CATS.flatMap((_, i) => finalizeEffects(shardsOf(raw)[i].entries, { deskCats, phoneCats }))
  assert.notDeepEqual(naive.flatMap(e => e.prefs.filter(p => p.path === NOISE.path)), [], '各片自己扣會留下底噪，所以一定要合併後才扣')
})

const EXPECTED = effectScenarios.map(s => s.name)

test('先驗分片：齊全才算齊；缺一片、某片有失敗情境、情境數不符各自判未齊，且不做 golden 比對', () => {
  assert.equal(validateShards(shardsOf(rawEntries()), EXPECTED).complete, true)
  const missing = merge(shardsOf(rawEntries()).slice(0, 2))
  assert.equal(missing.incomplete, true)
  assert.equal(missing.ok, false)
  assert.equal(missing.cmp, null)
  assert.deepEqual(missing.missingShards, ['3/3'])
  assert.ok(missing.missingScenarios.length > 0)
  const failedShards = shardsOf(rawEntries())
  failedShards[1].failed = ['m-set-me-aero：沒有掛上']
  const failed = merge(failedShards)
  assert.equal(failed.incomplete, true)
  assert.equal(failed.cmp, null)
  assert.equal(failed.failed.length, 1)
  const fewer = shardsOf(rawEntries())
  fewer[0].scenarios = fewer[0].scenarios.slice(1)
  const count = merge(fewer)
  assert.equal(count.incomplete, true)
  assert.equal(count.cmp, null)
  assert.match(count.problems.join('\n'), /情境數 22 與全量 23 不符/)
  const dup = merge([...shardsOf(rawEntries()), shardsOf(rawEntries())[0]])
  assert.equal(dup.incomplete, true)
  assert.ok(dup.duplicateScenarios.length > 0 && dup.duplicateShards.length > 0)
  const noCats = shardsOf(rawEntries())
  delete noCats[0].deskCats
  assert.equal(merge(noCats).incomplete, true)
  assert.equal(merge([]).incomplete, true)
  assert.ok(INCOMPLETE_MARK.length > 0)
})

test('合併：齊全時效果被改動會被抓到；分類清單跟著原始資料走，不靠合併端自己算', () => {
  const changed = shardsOf(rawEntries())
  changed[2].entries[0].calls = [{ cmd: 'x_changed', args: null }]
  const r = merge(changed)
  assert.equal(r.incomplete, false)
  assert.equal(r.ok, false)
  assert.equal(r.cmp.changed.length, 1)
  const shifted = shardsOf(rawEntries()).map(s => ({ ...s, deskCats: [], phoneCats: [] }))
  const r2 = merge(shifted)
  assert.equal(r2.ok, false, '帶的分類清單不同，平台專屬標記就會不同，不能被合併端偷偷改回來')
})

test('機敏檢查：分片腳本先跑 findSecrets 再寫出原始紀錄，workflow 的上傳步驟排在錄製步驟之後', () => {
  const src = fs.readFileSync(path.join(appRoot, 'test/smoke/shots/settings-effects.mjs'), 'utf8')
  const block = src.slice(src.indexOf('if (shard) {'), src.indexOf('const latest = {'))
  const scan = block.indexOf('findSecrets(rawText)'), exit = block.indexOf('process.exit(1)'), write = block.indexOf('fs.writeFileSync(rawFile')
  assert.ok(scan > 0 && exit > scan && write > exit, 'findSecrets、發現就結束、才寫檔，順序不能變')
  const steps = stepsOf(jobs(WF)['ui-shots-effects'])
  const run = steps.findIndex(s => /settings-effects\.mjs --shard/.test(String(s.run ?? '')))
  const up = steps.findIndex(s => String(s.uses ?? '').startsWith('actions/upload-artifact'))
  assert.ok(run >= 0 && up > run, '上傳步驟要在錄製（含機敏檢查）步驟之後')
})

test('下載：各片放自己的子目錄，不用 merge-multiple；匯總 job 沒動到畫面時略過', () => {
  const j = jobs(WF)['ui-shots-effects-merge']
  const dl = stepsOf(j).find(s => String(s.uses ?? '').startsWith('actions/download-artifact'))
  assert.ok(dl, '合併 job 要下載各片')
  assert.notEqual(String(dl.with?.['merge-multiple']), 'true')
  assert.equal(dl.with?.pattern, 'settings-effects-${{ github.run_id }}-*')
  assert.equal(String(j.if), MIF)
  assert.ok(needsOf(j).includes('changes') && needsOf(j).includes('ui-shots-effects'))
})

const runMerge = shardFiles => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-fx-merge-test-'))
  const out = path.join(dir, 'out')
  shardFiles.forEach((text, i) => { const d = path.join(dir, `settings-effects-1-${i + 1}`); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'settings-effects-raw.json'), text) })
  const r = spawnSync(process.execPath, ['test/smoke/shots/settings-effects-merge.mjs', '--in', dir, '--out', out], { cwd: appRoot, encoding: 'utf8', timeout: 60000 })
  const wrote = fs.existsSync(path.join(out, 'settings-effects.json'))
  fs.rmSync(dir, { recursive: true, force: true })
  return { ...r, wrote }
}

test('壞檔：原始檔讀不到、JSON 壞、內容不是物件都算分片未齊，說明是哪一個檔與原因', () => {
  const r = parseShardFiles([{ file: 'a.json', text: '{"scenarios":[]}' }, { file: 'b.json', text: '{壞掉' }, { file: 'c.json', error: 'ENOENT' }, { file: 'd.json', text: '[1]' }])
  assert.equal(r.shards.length, 1)
  assert.deepEqual(r.unreadable.map(u => u.file), ['b.json', 'c.json', 'd.json'])
  assert.match(r.unreadable[0].reason, /不是正確的 JSON/)
  assert.match(r.unreadable[1].reason, /讀不到.*ENOENT/)
})

test('合併腳本：某片 JSON 壞掉不丟例外，印分片未齊與檔案、結束碼 1、不寫出結果', () => {
  const good = shardsOf(rawEntries()).map(s => JSON.stringify(s))
  const r = runMerge([good[0], '{壞掉', good[2]])
  assert.equal(r.status, 1)
  assert.match(r.stderr, new RegExp(INCOMPLETE_MARK))
  assert.match(r.stderr, /settings-effects-1-2/)
  assert.match(r.stderr, /不是正確的 JSON/)
  assert.doesNotMatch(r.stderr, /at .*\.mjs:\d+/, '不能是未捕捉的例外堆疊')
  assert.equal(r.wrote, false)
})

test('合併腳本：合併後出現疑似金鑰先印出並結束碼 1，不寫出結果', () => {
  const shards = shardsOf(rawEntries())
  shards[0].entries[0].label = 'someone.real@gmail.com'
  const r = runMerge(shards.map(s => JSON.stringify(s)))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /疑似金鑰／真實帳號/)
  assert.doesNotMatch(r.stderr + r.stdout, new RegExp(INCOMPLETE_MARK))
  assert.equal(r.wrote, false)
  const src = fs.readFileSync(path.join(appRoot, 'test/smoke/shots/settings-effects-merge.mjs'), 'utf8')
  assert.ok(src.indexOf('findSecrets(JSON.stringify(r.latest))') < src.indexOf('fs.writeFileSync(path.join(out'), '先掃機敏才寫檔')
})

test('workflow：機敏擋關步驟在上傳之前，且只有成功時才上傳；摘要與擋關的比對字樣跟腳本印的一致', () => {
  for (const [jobName, upload] of [['ui-shots-effects', 'actions/upload-artifact'], ['ui-shots-effects-merge', 'actions/upload-artifact']]) {
    const steps = stepsOf(jobs(WF)[jobName])
    const gate = steps.findIndex(s => /^機敏內容擋關$/.test(s.name))
    const up = steps.findIndex(s => String(s.uses ?? '').startsWith(upload))
    assert.ok(gate >= 0 && up > gate, `${jobName}：機敏擋關要在上傳之前`)
    assert.equal(steps[up].if, 'success()', `${jobName}：只有成功時才上傳`)
    assert.match(steps[gate].run, /exit 1/)
    assert.match(steps[gate].run, /疑似金鑰／真實帳號/)
    assert.equal(steps[gate].if, 'always()')
  }
})

test('merge job：只讀 JSON、不開瀏覽器，依賴鏈不含 node_modules 與 ui/vendor，所以不裝依賴也不產生 vendor', () => {
  const steps = stepsOf(jobs(WF)['ui-shots-effects-merge'])
  const text = steps.map(s => String(s.run ?? '')).join('\n')
  assert.doesNotMatch(text, /npm ci|prep\.mjs/)
})

test('workflow：設定項目效果紀錄獨立成分片 job＋合併 job，原 ui-shots 不再含，只報告、不進彙總', () => {
  assert.deepEqual(effectsWorkflowProblems(WF), [])
})

test('workflow 守門自我測試：改壞任一條都要紅（改的是記憶體裡的文字）', () => {
  const broken = (from, to) => { assert.ok(WF.includes(from), `找不到要改的段落：${from}`); return effectsWorkflowProblems(WF.replace(from, to)).length }
  assert.ok(broken('shard: [1, 2, 3]', 'shard: [1, 2]') > 0, 'matrix 少一份')
  assert.ok(broken('    if: ' + SIF + '\n    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3]', "    if: needs.changes.outputs.effects == 'true'\n    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3]") > 0, '分片 job 拿掉 pull_request 事件條件')
  assert.ok(broken(MIF, "${{ !cancelled() && needs.changes.outputs.effects == 'true' }}") > 0, '合併 job 拿掉 pull_request 事件條件')
  assert.ok(broken('--shard ${{ matrix.shard }}/3', '--shard ${{ matrix.shard }}/2') > 0, '--shard 總數不一致')
  assert.ok(broken('        id: fx\n        continue-on-error: true\n', '        id: fx\n') > 0, '錄製步驟沒有步驟層級 continue-on-error')
  assert.ok(broken('    if: ' + SIF + '\n    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3]', '    if: ' + SIF + '\n    continue-on-error: true\n    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3]') > 0, '分片 job 加回 job 層級 continue-on-error')
  assert.ok(broken('        id: merge\n        continue-on-error: true\n', '        id: merge\n') > 0, '合併步驟沒有步驟層級 continue-on-error')
  assert.ok(broken('    if: ' + MIF + '\n', '    if: ' + MIF + '\n    continue-on-error: true\n') > 0, '合併 job 加回 job 層級 continue-on-error')
  assert.ok(broken('if: ' + MIF, 'if: ' + MIF.replace('!cancelled()', 'always()')) > 0, '合併 job 改回 always()')
  assert.ok(broken('if: ' + MIF, "if: needs.changes.outputs.effects == 'true'") > 0, '合併 job 拿掉 !cancelled()')
  assert.ok(broken('needs: [changes, ui-shots-mobile]', 'needs: [changes, ui-shots-mobile, ui-shots-effects]') > 0, '手機彙總 needs 了效果分片')
  assert.ok(broken('name: settings-effects-${{ github.run_id }}-${{ matrix.shard }}', 'name: settings-effects-${{ github.run_id }}') > 0, '成品名沒帶分片號')
  assert.ok(broken('      - name: 報告寫進摘要\n        if: always()\n        shell: bash\n        run: |\n          # 工具自己壞了', '      - name: 設定項目效果紀錄（只報告）\n        id: fx\n        working-directory: new/app\n        shell: bash\n        run: node test/smoke/shots/settings-effects.mjs\n\n      - name: 報告寫進摘要\n        if: always()\n        shell: bash\n        run: |\n          # 工具自己壞了') > 0, '把效果紀錄步驟加回 ui-shots')
  assert.ok(broken('            ${{ runner.temp }}/ui-hit-targets/hit-targets.json\n', '            ${{ runner.temp }}/ui-hit-targets/hit-targets.json\n            ${{ runner.temp }}/ui-settings-effects/settings-effects.json\n') > 0, 'ui-shots 又上傳效果紀錄')
})
