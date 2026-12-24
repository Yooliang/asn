import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import { parseShotArgs, shotScenarios, UNSTABLE_SCENARIOS } from '../smoke/shots/ui-shots-lib.mjs'
import { applyRepeatProbe, diffStats, exactScenarios, formatRepeatReport, parseProbeName, parseRepeatCount, repeatProbeSource, repeatStateSource, summarizeRounds } from '../smoke/shots/ui-shots-repeat.mjs'

const EVT = ['github', 'event_name'].join('.')
const EVT_RE = 'github\\.event_name'
const WF = fs.readFileSync(new URL('../../../.github/workflows/asn-ui-shots.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const jobText = (src, key) => {
  const m = src.match(new RegExp(`^  ${key}:\\n([\\s\\S]*?)(?=^  [\\w-]+:\\n|(?![\\s\\S]))`, 'm'))
  return m ? m[0] : ''
}
const img = (w, h, paint = {}) => {
  const data = new Uint8Array(w * h * 4).fill(255)
  for (const [k, v] of Object.entries(paint)) data[Number(k) * 4] = v
  return { width: w, height: h, data }
}

export const repeatWorkflowProblems = src => {
  const p = []
  const on = src.split('\njobs:')[0]
  for (const k of ['only:', 'repeat:', 'probe:', 'include_unstable:']) if (!on.includes(`      ${k}`)) p.push(`workflow_dispatch 缺輸入 ${k}`)
  if (!/only:\n\s+description: .*\n\s+required: true/.test(on)) p.push('only 必須必填')
  if (!/repeat:[\s\S]*?default: '20'/.test(on)) p.push('repeat 預設要 20')
  if (!/probe:[\s\S]*?default: none/.test(on)) p.push('probe 預設要 none')
  if (!/include_unstable:[\s\S]*?default: true/.test(on)) p.push('include_unstable 預設要 true')
  const rep = jobText(src, 'ui-shots-repeat')
  if (!rep) p.push('找不到 ui-shots-repeat job')
  else {
    if (!new RegExp(`\\n    if: ${EVT_RE} == 'workflow_dispatch'\\n`).test(rep)) p.push('ui-shots-repeat 只能在 workflow_dispatch 跑')
    if (/secrets\./.test(rep)) p.push('連跑 job 不准用 secrets')
    if (/--exact "\$ONLY"/.test(rep) === false) p.push('連跑要用 --exact 精確比對')
    if (/--only/.test(rep)) p.push('連跑不准用子字串的 --only')
  }
  for (const key of ['ui-shots', 'ui-shots-mobile']) {
    if (!new RegExp(`\\n    if: needs\\.changes\\.outputs\\.run == 'true' && ${EVT_RE} == 'pull_request'\\n`).test(jobText(src, key))) p.push(`${key} 要限定 pull_request`)
  }
  if (!new RegExp(`\\n    if: always\\(\\) && ${EVT_RE} == 'pull_request'\\n`).test(jobText(src, 'ui-shots-mobile-gate'))) p.push('彙總要限定 pull_request')
  if (!/name: ui-shots-repeat-\${{ github\.run_id }}/.test(rep)) p.push('artifact 名稱要含 run 編號')
  if (!/^permissions:\n  contents: read$/m.test(src)) p.push('權限要最小化')
  return p
}

const RUNS_ON = '${{ (github.event.pull_request.head.repo.fork && fromJSON(\'"ubuntu-24.04"\')) || fromJSON(vars.UI_SHOTS_RUNS_ON || \'"ubuntu-24.04"\') }}'

test('精確比對：list-msg-ref 只命中一個，不命中 -modern、-line；子串寫法仍命中三個（舊行為不變）', () => {
  const pool = shotScenarios(SCENARIOS, [], {})
  assert.deepEqual(exactScenarios(pool, 'list-msg-ref').map(s => s.name), ['list-msg-ref'])
  assert.deepEqual(shotScenarios(SCENARIOS, ['list-msg-ref'], { includeUnstable: true }).map(s => s.name).sort(), ['list-msg-ref', 'list-msg-ref-line', 'list-msg-ref-modern'])
})

test('精確比對：不存在的名稱要報錯；不穩情境沒加 includeUnstable 也要報錯', () => {
  const pool = shotScenarios(SCENARIOS, [], { includeUnstable: true })
  assert.throws(() => exactScenarios(pool, 'list-msg-re'), /沒有對到任何情境/)
  const name = 'list-msg-ref'
  UNSTABLE_SCENARIOS[name] = '測試暫放的排除原因'
  try {
    assert.throws(() => exactScenarios(shotScenarios(SCENARIOS, [], {}), name), /include-unstable/)
    assert.deepEqual(exactScenarios(shotScenarios(SCENARIOS, [], { includeUnstable: true }), name).map(s => s.name), [name])
  } finally {
    delete UNSTABLE_SCENARIOS[name]
  }
  assert.deepEqual(exactScenarios(shotScenarios(SCENARIOS, [], {}), name).map(s => s.name), [name])
})

test('參數：預設值與邊界', () => {
  const o = parseShotArgs(['--base', 'a', '--new', 'b'])
  assert.equal(o.exact, '')
  assert.equal(o.repeat, 1)
  assert.equal(o.probe, 'none')
  const r = parseShotArgs(['--base', 'a', '--new', 'b', '--exact', 'm-msg-ref', '--repeat', '40', '--probe', 'snap'])
  assert.deepEqual([r.exact, r.repeat, r.probe], ['m-msg-ref', 40, 'snap'])
  assert.throws(() => parseRepeatCount('201'), /1～200/)
  assert.throws(() => parseRepeatCount('0'), /1～200/)
  assert.throws(() => parseRepeatCount('2.5'), /1～200/)
  assert.throws(() => parseProbeName('plus'), /--probe/)
})

test('探針預設 none：不執行任何頁面指令，行為與舊版相同', async () => {
  assert.equal(repeatProbeSource('none'), '')
  const calls = []
  const S = (...a) => { calls.push(['S', ...a]) }
  const ev = (...a) => { calls.push(['ev', ...a]) }
  assert.equal(await applyRepeatProbe(S, 'none', ev), false)
  assert.deepEqual(calls, [])
  assert.match(repeatProbeSource('blur'), /blur/)
  assert.match(repeatProbeSource('noring'), /focus-visible/)
  assert.match(repeatProbeSource('snap'), /Math\.round/)
  assert.match(repeatStateSource(), /getAnimations/)
})

test('探針 blur：失焦後把游標移到角落', async () => {
  const calls = []
  await applyRepeatProbe((m, p) => { calls.push([m, p.type]) }, 'blur', () => { calls.push(['ev']) })
  assert.deepEqual(calls, [['ev'], ['Input.dispatchMouseEvent', 'mouseMoved']])
})

test('差異統計：數量、座標範圍、尺寸不同', () => {
  assert.deepEqual(diffStats(img(4, 4), img(4, 4)), { count: 0, sizeMismatch: '', maxDelta: 0, minX: null, maxX: null, minY: null, maxY: null })
  const s = diffStats(img(4, 4), img(4, 4, { 5: 250, 14: 200 }))
  assert.deepEqual([s.count, s.minX, s.maxX, s.minY, s.maxY, s.maxDelta], [2, 1, 2, 1, 3, 55])
  assert.match(diffStats(img(4, 4), img(5, 4)).sizeMismatch, /4x4 對 5x4/)
})

test('連跑統計：差異輪數、事件率、總範圍、沒截圖的輪不算進分母', () => {
  const ok = { count: 0, sizeMismatch: '', maxDelta: 0, minX: null, maxX: null, minY: null, maxY: null }
  const bad = (minX, maxX, minY, maxY) => ({ count: 3, sizeMismatch: '', maxDelta: 4, minX, maxX, minY, maxY })
  const sm = summarizeRounds([{ label: 'a', stats: ok }, { label: 'b', stats: bad(10, 20, 5, 9) }, { label: 'c', stats: bad(2, 30, 7, 8) }, { label: 'd', stats: null }])
  assert.deepEqual([sm.total, sm.measured, sm.missing, sm.diffRounds], [4, 3, 1, 2])
  assert.equal(sm.rate, 2 / 3)
  assert.deepEqual(sm.box, { minX: 2, maxX: 30, minY: 5, maxY: 9 })
  const md = formatRepeatReport({ name: 'm-x', probe: 'none', repeat: 4, sections: [{ title: '基準 vs 新版', entries: [{ label: '第1輪', stats: ok }, { label: '第2輪', stats: bad(10, 20, 5, 9) }] }] })
  assert.ok(md.split('\n').includes('量測結果｜情境 m-x｜本次輪數 2｜差異輪數 1'))
  assert.match(md, /有差異輪數 1／2（事件率 50\.0%）/)
  assert.match(md, /x 10～20、y 5～9/)
})

test('workflow 結構守門：目前的檔通過', () => assert.deepEqual(repeatWorkflowProblems(WF), []))

test('workflow 守門自我測試：拿掉任一條件都要紅（改記憶體裡的文字）', () => {
  const broken = (from, to) => { assert.ok(WF.includes(from), `找不到：${from}`); return repeatWorkflowProblems(WF.replace(from, to)).length }
  assert.ok(broken(`    if: ${EVT} == 'workflow_dispatch'\n`, '') > 0, '連跑 job 拿掉 if')
  assert.ok(broken('--exact "$ONLY"', '--only "$ONLY"') > 0, '改回子字串')
  assert.ok(broken(`if: needs.changes.outputs.run == 'true' && ${EVT} == 'pull_request'\n    runs-on: ${RUNS_ON}\n    timeout-minutes: 45\n    steps:`, "if: needs.changes.outputs.run == 'true'\n    runs-on: " + RUNS_ON + "\n    timeout-minutes: 45\n    steps:") > 0, '報告 job 在手動觸發也跑')
  assert.ok(broken(`needs: [changes, ui-shots-mobile]\n    if: always() && ${EVT} == 'pull_request'\n`, 'needs: [changes, ui-shots-mobile]\n    if: always()\n') > 0, '彙總在手動觸發也跑')
  assert.ok(broken("        default: '20'", "        default: '1'") > 0, '預設輪數')
  assert.ok(broken('        default: none', '        default: blur') > 0, '預設探針')
  assert.ok(broken('        required: true', '        required: false') > 0, 'only 非必填')
  assert.ok(broken('permissions:\n  contents: read', 'permissions:\n  contents: write') > 0, '權限放寬')
})
