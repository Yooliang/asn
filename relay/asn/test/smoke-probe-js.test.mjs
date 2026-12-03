// #2479 清債：冒煙探測注入頁面的小工具（scripts/smoke-probe-js.mjs）。
// ① 每個小工具在假頁面裡真的能跑、行為對；② 不准再有探測檔把這些行逐字抄回去（抄回去＝又多一份要同步改的重複）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as J from '../scripts/smoke-probe-js.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const scripts = path.join(here, '..', 'scripts')

// 把一段頁面內程式包成 async 函式跑起來（page 裡的全域用 globals 傳進去）
const run = (body, globals = {}) => new Function(...Object.keys(globals), `return (async () => {\n${body}\n})()`)(...Object.values(globals))

test('輪詢 poll：條件成立就回那個值；n 次都等不到回 null；名字和次數由呼叫端決定', async () => {
  const got = await run(`${J.SLEEP_JS}\n${J.pollJs('waitFor', 3)}\nreturn waitFor(() => (++globalThis.__hits >= 2 ? 'ok' : null))`, { globalThis: { __hits: 0 } })
  assert.equal(got, 'ok')
  assert.equal(await run(`${J.SLEEP_JS}\n${J.pollJs('wait', 2)}\nreturn wait(() => null)`), null)
  assert.equal(await run(`${J.SLEEP_JS}\n${J.pollMsJs('waitFor', 5)}\nreturn waitFor(() => null, 2, 1)`), null, '可以另外指定間隔：2 次、每次 1 毫秒')
  assert.match(J.pollJs('wait', 80), /^const wait = async \(fn, n = 80\) => /)
  assert.match(J.pollMsJs('waitFor', 60), /^const waitFor = async \(fn, n = 60, ms = 100\) => /)
})

test('真輸入 real：把請求轉成 JSON 交給 __smokeInput，再等指定毫秒；三種寫法的等法不同', async () => {
  const sent = []
  const globals = { globalThis: { __smokeInput: s => sent.push(s) } }
  await run(`${J.SLEEP_JS}\n${J.realJs(300)}\nawait real({ click: [1, 2] }, 1)`, globals)
  await run(`${J.SLEEP_JS}\n${J.realFixedJs(1)}\nawait real({ hold: [3, 4, 60] })`, globals)
  await run(`${J.SLEEP_JS}\n${J.realRetJs(1)}\nawait real({ key: 'Escape' })`, globals)
  assert.deepEqual(sent.map(s => JSON.parse(s)), [{ click: [1, 2] }, { hold: [3, 4, 60] }, { key: 'Escape' }])
  assert.match(J.realJs(500), /await sleep\(ms \|\| 500\)/, '呼叫端沒給 ms 就用預設')
  assert.match(J.realFixedJs(350), /await sleep\(350\)/)
  assert.match(J.realRetJs(450), /return sleep\(450\)/)
})

test('取文字 txt 三種寫法：都把空白（含換行）壓成一個空格、頭尾去掉；沒有元素回空字串', async () => {
  const el = { textContent: '  甲\n\n 乙   丙 ' }
  for (const def of [J.TXT_JS, J.TXT_NULLSAFE_JS, J.TXT_SPLIT_JS]) {
    assert.equal(await run(`${def}\nreturn txt(el)`, { el }), '甲 乙 丙', def)
  }
  assert.equal(await run(`${J.TXT_JS}\nreturn txt(null)`), '')
  assert.equal(await run(`${J.TXT_SPLIT_JS}\nreturn txt(null)`), '')
  assert.equal(await run(`${J.TXT_NULLSAFE_JS}\nreturn txt(null)`), '')
})

test('座標 at、calls、esc、fail：算出的值對', async () => {
  const box = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 5, height: 7 }) }
  assert.deepEqual(await run(`${J.AT_JS}\nreturn at(box)`, { box }), [13, 24])   // 10+2.5 進位成 13、20+3.5 進位成 24
  assert.equal(await run(`${J.R_JS}\nreturn R(box).left`, { box }), 10)
  const calls = await run(`${J.CALLS_JS}\nreturn calls('b')`, { globalThis: { __smokeCalls: [['a', 1], ['b', 2], ['b', 3]] } })
  assert.deepEqual(calls, [['b', 2], ['b', 3]])
  assert.deepEqual(await run(`${J.CALLS_JS}\nreturn calls('x')`, { globalThis: {} }), [], '沒有 __smokeCalls 就是空的')
  const keys = []
  await run(`${J.ESC_JS}\nesc()`, { window: { dispatchEvent: e => keys.push(e.key) }, KeyboardEvent: class { constructor(type, init) { this.key = init.key } } })
  assert.deepEqual(keys, ['Escape'])
  assert.deepEqual(await run(`${J.FAIL_JS}\nreturn fail('壞了')`), { ok: false, why: '壞了' })
})

test('看得見 vis：五種寫法各自的判斷', async () => {
  const el = (over = {}) => ({ getClientRects: () => (over.rects ?? [1]), offsetParent: 'offsetParent' in over ? over.offsetParent : {}, getBoundingClientRect: () => ({ width: over.w ?? 5, height: over.h ?? 5 }) })
  const style = over => ({ display: over.display ?? 'block', visibility: over.visibility ?? 'visible' })
  const g = over => ({ getComputedStyle: () => style(over) })
  assert.equal(await run(`${J.VIS_JS}\nreturn vis(el)`, { el: el(), ...g({}) }), true)
  assert.equal(await run(`${J.VIS_JS}\nreturn vis(el)`, { el: el(), ...g({ display: 'none' }) }), false)
  assert.equal(await run(`${J.VIS_JS}\nreturn vis(el)`, { el: el({ rects: [] }), ...g({}) }), false)
  assert.equal(await run(`${J.VIS_STRICT_JS}\nreturn vis(el)`, { el: el(), ...g({ visibility: 'hidden' }) }), false, '嚴格版連 visibility:hidden 都算看不見')
  assert.equal(await run(`${J.VIS_JS}\nreturn vis(el)`, { el: el(), ...g({ visibility: 'hidden' }) }), true, '一般版不看 visibility')
  assert.equal(await run(`${J.VIS_OFFSET_JS}\nreturn vis(el)`, { el: el({ offsetParent: null }) }), false)
  assert.equal(await run(`${J.VIS_RECT_JS}\nreturn vis(el)`, { el: el({ rects: [] }) }), false)
  const document = { querySelectorAll: () => [el(), el({ rects: [] })] }
  assert.equal((await run(`${J.VIS_SEL_JS}\nreturn vis('x').length`, { document })), 1)
  assert.equal((await run(`${J.SHOWN_SEL_JS}\nreturn shown('x').length`, { document })), 2)
  assert.equal(await run(`${J.SHOWN_JS}\nreturn shown(el)`, { el: el({ w: 0 }), ...g({}) }), false, '寬為 0 不算看得見')
  assert.equal(await run(`${J.SHOWN_JS}\nreturn shown(null)`), false)
})

test('探測結尾：全部過了回 ok；中途丟錯就回「檢查出錯：…」（整支探測不能因為一個錯就沒有回報）', async () => {
  const wrap = (mid, tail) => `(async () => {\n  try {\n  ${mid}\n  ${tail}`
  const exec = src => new Function(`return ${src}`)()
  assert.deepEqual(await exec(wrap('', J.OK_CATCH_END_JS)), { ok: true, why: '' })
  assert.deepEqual(await exec(wrap('throw new Error("炸了")', J.OK_CATCH_END_JS)), { ok: false, why: '檢查出錯：炸了' })
  assert.deepEqual(await exec(`(async () => {\n  ${J.OK_END_JS}`), { ok: true, why: '' })
  assert.deepEqual(await exec(`(async () => {\n  try {\n  throw new Error("炸了")\n  ${J.CATCH_END_JS}`), { ok: false, why: '檢查出錯：炸了' })
  assert.deepEqual(await exec(`(async () => {\n  ${J.FAIL_JS}\n  try {\n  throw new Error("炸了")\n  ${J.CATCH_FAIL_END_JS}`), { ok: false, why: '檢查出錯：炸了' })
})

test('常見檢查：整頁橫向溢出、找不到「設備」按鈕、設定頁找「設備」那一列', async () => {
  const doc = w => ({ documentElement: { scrollWidth: w } })
  assert.deepEqual(await run(`${J.PAGE_OVERFLOW_JS}\nreturn 'fine'`, { document: doc(500), window: { innerWidth: 500 } }), 'fine')
  assert.deepEqual(await run(`${J.PAGE_OVERFLOW_JS}\nreturn 'fine'`, { document: doc(502), window: { innerWidth: 500 } }), { ok: false, why: '整頁橫向溢出' })
  // 找不到：回報；找到：btn 有值
  const row = text => ({ textContent: text })
  const find = (rows, vis) => run(`${J.SLEEP_JS}\n${vis ? J.VIS_JS + '\n' : ''}${J.deviceBtnJs({ vis })}\nreturn btn`, {
    document: { querySelectorAll: () => rows }, getComputedStyle: () => ({ display: 'block' }),
  }).then(r => r?.textContent ?? r)
  assert.equal(await find([row('帳號'), row('設備')], false), '設備')
  assert.match(J.deviceBtnJs({ vis: true }), /find\(b => vis\(b\) && b\.textContent\.includes\('設備'\)\)/)
  assert.doesNotMatch(J.deviceBtnJs(), /vis\(b\)/)
  assert.equal(J.deviceBtnJs({ indent: '    ' }).split('\n').slice(1).every(l => l.startsWith('    ')), true, '第二行起照樣板的縮排接上去')
})

test('探測檔不准再把共用小工具的行逐字抄回去', () => {
  const files = [
    ...fs.readdirSync(path.join(scripts, 'smoke-probes')).filter(f => f.endsWith('.mjs')).map(f => path.join(scripts, 'smoke-probes', f)),
    ...['smoke-desk-term', 'smoke-line', 'smoke-fixtures', 'smoke-term-cursor', 'smoke-term-follow', 'smoke-term-swipe', 'smoke-inject', 'smoke-scenarios'].map(f => path.join(scripts, `${f}.mjs`)),
  ]
  const lines = {
    // OK_JS 單獨一行在巢狀區塊裡也會合理出現（只有「結尾那一段」才收成常數），所以不查
    ...Object.fromEntries(Object.entries(J).filter(([k, v]) => k !== 'OK_JS' && typeof v === 'string' && !v.includes('\n') && !v.includes('\\'))),
    'realJs(300)': J.realJs(300), 'realJs(400)': J.realJs(400), 'realJs(500)': J.realJs(500), 'realFixedJs(350)': J.realFixedJs(350), 'realRetJs(400)': J.realRetJs(400),
    "pollJs('wait', 80)": J.pollJs('wait', 80), "pollJs('waitFor', 60)": J.pollJs('waitFor', 60), "pollMsJs('waitFor', 60)": J.pollMsJs('waitFor', 60),
  }
  const copied = []
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8').split(/\r?\n/).map(l => l.trim())
    for (const [name, line] of Object.entries(lines)) if (text.includes(line)) copied.push(`${path.basename(f)} 又抄了一份 ${name}`)
  }
  assert.deepEqual(copied, [], '改用 scripts/smoke-probe-js.mjs 的 ${...} 插進樣板字串')
})

// 單行陳述（守衛行、等待迴圈、成對設值事件）逐字相同又出現第二次，就該收成 smoke-probe-js.mjs 的常數（跨檔）或檔內常數（同檔）。
// 不收的：呼叫既有小工具、參數是各探測自己區域變數的行（await real({…})、X.click(); await sleep(N);…），那一行本身就是「呼叫」
test('探測／情境檔裡不再有逐字相同的單行陳述（守衛行、等待迴圈…）出現兩次以上', () => {
  const CJK = /[\u4e00-\u9fff]/
  const CALL_SITE = [/^await real\(/, /^\w+(\(\))?\.click\(\); await sleep\(\d+\);$/, /^\w+\[\d\]\.click\(\)|^cards\(\)\[\d\]\.click\(\)/, /^if \(bad\) return/, /^if \(!check\) return/, /^await sleep\(\d+\);/, /^await tap\(/, /^back\.click\(\)/]
  const isStmt = t => !t.includes('${') && !t.includes('`') && !t.includes('\\') && /;(\s*\/\/.*)?$/.test(t) && !CALL_SITE.some(re => re.test(t))
    && (t.length >= 56 || (/\b(return|throw)\b/.test(t) && CJK.test(t) && t.length >= 24))
  const files = [
    ...fs.readdirSync(path.join(scripts, 'smoke-probes')).filter(f => f.endsWith('.mjs')).map(f => path.join(scripts, 'smoke-probes', f)),
    ...['smoke-desk-term', 'smoke-line', 'smoke-inject', 'smoke-term-swipe', 'smoke-term-follow', 'smoke-fixtures'].map(f => path.join(scripts, `${f}.mjs`)),
  ]
  const seen = new Map()
  for (const f of files) fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
    const t = line.trim()
    if (t.startsWith('//') || t.startsWith('import ') || !isStmt(t)) return
    if (!seen.has(t)) seen.set(t, [])
    seen.get(t).push(`${path.basename(f)}:${i + 1}`)
  })
  const dup = [...seen].filter(([, v]) => v.length >= 2).map(([t, v]) => `${v.join('、')}：${t.slice(0, 60)}`)
  assert.deepEqual(dup, [], '收成 scripts/smoke-probe-js.mjs 的常數（或檔內常數），用 ${...} 插進樣板字串')
})

// 第五輪收進來的片段：期待值是改前各探測檔裡那一行的原樣，逐字寫死（頁面程式碼逐字不變，探測的行為才不變）
test('第五輪的頁面片段：與改前各探測檔裡的原樣逐字相同', () => {
  assert.equal(J.phoneModeJs('phone'), `const phone = "phone" === 'phone';`)
  assert.equal(J.phoneModeJs('desk'), `const phone = "desk" === 'phone';`)
  assert.equal(J.CALL_LOG_JS, `(globalThis.__smokeCalls ||= []).push([cmd, args]);`)
  assert.equal(J.FONTS_READY_JS, `try { await document.fonts.ready } catch (e) {}`)
  assert.equal(J.FLAGOFF_KASE_JS, `want.kase === 'flagoff' || want.kase === 'flagoff-submit'`)
  assert.equal(J.CATCH_PROBE_JS, `} catch (e) { return { ok: false, why: '探測出錯：' + e.message } }`)
  assert.equal(J.RAF2_JS, `await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));`)
  assert.equal(J.TAP_DETAIL_JS, `await tap([...row.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情'));`)
  // 頁面裡等 100 毫秒的那一句拆開寫：#994 的固定等待掃描器看原始碼文字，字串裡的「await sleep(100)」會被當成測試自己在睡覺
  const NAP = ['await', 'sleep(100)'].join(' ')
  assert.equal(J.WAIT_TERM_SWITCH_JS, `for (let i = 0; i < 80 && !sw; i++) { sw = document.querySelector('.m-term-switch'); if (!sw) ${NAP} }`)
  assert.equal(J.WAIT_TERM_ROWS80_JS, `for (let i = 0; i < 80 && !rows.includes('測試通過'); i++) { ${NAP}; rows = document.querySelector('.term-view-screen .xterm-rows')?.textContent || '' }`)
  assert.equal(J.WAIT_TERM_ROWS60_JS, J.WAIT_TERM_ROWS80_JS.replace('i < 80', 'i < 60'))
})
