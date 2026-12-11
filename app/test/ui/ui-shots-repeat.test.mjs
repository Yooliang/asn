import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import { parseShotArgs, shotScenarios } from '../smoke/shots/ui-shots-lib.mjs'
import { REPEAT_PROBES, applyRepeatProbe, diffStats, exactScenarios, formatRepeatReport, parseProbeName, parseRepeatCount, repeatProbeSource, repeatStateSource, summarizeRounds } from '../smoke/shots/ui-shots-repeat.mjs'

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

test('精確比對：m-msg-ref 只命中一個，不命中 -modern、-line；子串寫法仍命中三個（舊行為不變）', () => {
  const pool = shotScenarios(SCENARIOS, [], { includeUnstable: true })
  assert.deepEqual(exactScenarios(pool, 'm-msg-ref').map(s => s.name), ['m-msg-ref'])
  assert.deepEqual(shotScenarios(SCENARIOS, ['m-msg-ref'], { includeUnstable: true }).map(s => s.name).sort(), ['m-msg-ref', 'm-msg-ref-line', 'm-msg-ref-modern'])
})

test('精確比對：不存在的名稱要報錯；不穩情境沒加 includeUnstable 也要報錯', () => {
  const pool = shotScenarios(SCENARIOS, [], { includeUnstable: true })
  assert.throws(() => exactScenarios(pool, 'm-msg-re'), /沒有對到任何情境/)
  assert.throws(() => exactScenarios(shotScenarios(SCENARIOS, [], {}), 'm-msg-ref'), /include-unstable/)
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

const sha1 = s => crypto.createHash('sha1').update(s).digest('hex')

test('新探針名稱：接受三個新名稱、拒絕未知，預設仍是 none', () => {
  for (const n of ['pillround', 'raf', 'pillraf']) assert.equal(parseProbeName(n), n)
  assert.throws(() => parseProbeName('pillceil'), /--probe/)
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b']).probe, 'none')
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b', '--probe', 'pillraf']).probe, 'pillraf')
})

test('舊探針來源與改動前逐位元組相同（以改動前 origin/main 的雜湊為準）', () => {
  assert.equal(sha1(repeatProbeSource('none')), 'da39a3ee5e6b4b0d3255bfef95601890afd80709')
  assert.equal(sha1(repeatProbeSource('blur')), '0c9ec762fb6acba9c30c64635fddc7724652b96d')
  assert.equal(sha1(repeatProbeSource('noring')), '6566213d550cb4a3ba5af6e52fe155b40d4d459b')
  assert.equal(sha1(repeatProbeSource('snap')), '24d0fec229bd9967bc83f58cd321a264b56b3f80')
})

test('新探針來源含預期動作', () => {
  const pill = repeatProbeSource('pillround')
  assert.match(pill, /\.l-day/)
  assert.match(pill, /Math\.ceil/)
  assert.match(pill, /setProperty\('width', w \+ 'px', 'important'\)/)
  assert.match(pill, /margin-left/)
  assert.match(pill, /margin-right/)
  const raf = repeatProbeSource('raf')
  assert.match(raf, /document\.fonts\.ready/)
  assert.match(raf, /i < 3; i\+\+\) await frame/)
  assert.match(raf, /setTimeout\(r, 300\)/)
  assert.match(raf, /i < 2; i\+\+\) await frame/)
  const both = repeatProbeSource('pillraf')
  assert.ok(both.includes(pill) && both.includes(raf))
})

const fakePill = (w, ml, mr) => {
  const style = {}
  return { style: { setProperty: (k, v, p) => { style[k] = [v, p] } }, got: style, getClientRects: () => [1], getBoundingClientRect: () => ({ width: w }), cs: { marginLeft: ml, marginRight: mr } }
}
const runPill = pills => {
  const ctx = { document: { querySelectorAll: () => pills }, getComputedStyle: e => e.cs }
  return vm.runInNewContext(repeatProbeSource('pillround'), ctx)
}

test('pillround 行為：小數寬度進位成整數並加 important，邊界取整', () => {
  const p = fakePill(97.34, '146.33px', '146.33px')
  assert.equal(runPill([p]), true)
  assert.deepEqual(p.got.width, ['98px', 'important'])
  assert.deepEqual(p.got['margin-left'], ['146px', 'important'])
  assert.deepEqual(p.got['margin-right'], ['146px', 'important'])
  const whole = fakePill(100, '0px', '0px')
  runPill([whole])
  assert.deepEqual(whole.got.width, ['100px', 'important'])
})

test('pillround 行為：看不到的膠囊不動', () => {
  const p = fakePill(97.34, '1px', '1px')
  p.getClientRects = () => []
  runPill([p])
  assert.deepEqual(p.got, {})
})

test('raf 探針：依序等字型、三輪畫格、三百毫秒、兩輪畫格', async () => {
  const log = []
  const ctx = {
    document: { fonts: { ready: Promise.resolve().then(() => log.push('fonts')) } },
    requestAnimationFrame: f => { log.push('raf'); setImmediate(f) },
    setTimeout: (f, ms) => { log.push(`t${ms}`); setImmediate(f) },
  }
  assert.equal(await vm.runInNewContext(repeatProbeSource('raf'), ctx), true)
  assert.deepEqual(log, ['fonts', 'raf', 'raf', 'raf', 't300', 'raf', 'raf'])
})

test('新探針走 applyRepeatProbe：送出一次頁面指令且不動滑鼠', async () => {
  for (const n of ['pillround', 'raf', 'pillraf']) {
    const calls = []
    assert.equal(await applyRepeatProbe((...a) => { calls.push(['S', ...a]) }, n, (S, src, wait) => { calls.push(['ev', src, wait]) }), true)
    assert.deepEqual(calls, [['ev', repeatProbeSource(n), true]])
  }
})

test('狀態來源：膠囊、字型、圖層提示欄位；沒有膠囊時為空', () => {
  const src = repeatStateSource()
  const mk = pill => {
    const doc = {
      querySelectorAll: () => [],
      querySelector: s => (s === '.l-day' ? pill : null),
      activeElement: null,
      scrollingElement: null,
      documentElement: {},
      getAnimations: () => [],
      fonts: { status: 'loaded' },
    }
    return JSON.parse(JSON.stringify(vm.runInNewContext(src, { document: doc, getComputedStyle: () => ({ visibility: 'visible', transform: 'none', willChange: 'auto', isolation: 'auto', contain: 'none', overflowY: '' }), window: { devicePixelRatio: 1, innerWidth: 390 } })))
  }
  const withPill = mk({ getBoundingClientRect: () => ({ x: 14.5, y: 84.25, width: 97.34, height: 20 }) })
  assert.deepEqual(withPill.pill, { x: 14.5, y: 84.25, width: 97.34, height: 20 })
  assert.equal(withPill.dpr, 1)
  assert.equal(withPill.innerWidth, 390)
  assert.equal(withPill.fontsStatus, 'loaded')
  assert.deepEqual(withPill.layerHints, { transform: 'none', willChange: 'auto', isolation: 'auto', contain: 'none' })
  const none = mk(null)
  assert.equal(none.pill, null)
  assert.equal(none.layerHints, null)
})

test('workflow 輸入：probe 選項含三個新名稱，且與探針清單一致，輸入走環境變數加雙引號', () => {
  const on = WF.split('\njobs:')[0]
  const opts = on.match(/probe:[\s\S]*?options:\n((?:\s+- \w+\n)+)/)[1].split('\n').map(l => l.replace(/^\s+- /, '')).filter(Boolean)
  assert.deepEqual(opts, REPEAT_PROBES)
  for (const n of ['pillround', 'raf', 'pillraf']) assert.ok(opts.includes(n))
  assert.ok(WF.includes('PROBE: ${{ inputs.probe }}'))
  assert.ok(WF.includes('--probe "$PROBE"'))
  assert.equal(/run:[^\n]*\$\{\{ inputs\.probe/.test(WF), false)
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
  assert.ok(broken(`if: needs.changes.outputs.run == 'true' && ${EVT} == 'pull_request'\n    runs-on: ubuntu-24.04\n    timeout-minutes: 45\n    steps:`, "if: needs.changes.outputs.run == 'true'\n    runs-on: ubuntu-24.04\n    timeout-minutes: 45\n    steps:") > 0, '報告 job 在手動觸發也跑')
  assert.ok(broken(`    if: always() && ${EVT} == 'pull_request'\n`, '    if: always()\n') > 0, '彙總在手動觸發也跑')
  assert.ok(broken("        default: '20'", "        default: '1'") > 0, '預設輪數')
  assert.ok(broken('        default: none', '        default: blur') > 0, '預設探針')
  assert.ok(broken('        required: true', '        required: false') > 0, 'only 非必填')
  assert.ok(broken('permissions:\n  contents: read', 'permissions:\n  contents: write') > 0, '權限放寬')
})
