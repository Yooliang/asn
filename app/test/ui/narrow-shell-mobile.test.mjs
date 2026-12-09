// 手機端不自己判斷窄版（#3180 階段 1 第二張，總單 #3179）。
// 窄版的判斷只有一處：lib/roster/merge.mjs 的 isNarrow（singlePane 也叫它），狀態在 lib/roster/narrow-shell.mjs 的 narrowShell。
// 手機端（pages/m、lib/mobile）要是自己讀視窗寬度去比門檻、自己寫 matchMedia、或抄一份 520，之後門檻改了、
// 或階段 5 換成合併根畫面，手機和電腦就會各說各話。要判斷窄版，一律走 isNarrow／narrowShell。
//
// 守門讀原始碼。白名單只有一處：左右滑手勢的共用控制器（lib/core/swipe-pager.mjs，#3248 起手機與電腦窄版共用）讀螢幕寬度（量邊緣、換算滑了幾分之幾），那不是判斷窄版；
// 手機端自己一處都不讀；
// 白名單用固定字樣比對，不用行號（行號一動就誤報）；每一條在指定的檔案裡必須剛好出現一次。
// 最後一組是還原驗證：把各種「手機端自己判斷窄版」的寫法丟給掃描器，確認每一種都抓得到，正常的手勢計算不會被誤抓。
//
// resizeState（寬度跨過門檻時只留選中的夥伴）：電腦名單頁已在階段 3a 接上（narrow-shell.test.mjs 守著）；
// 手機端還沒接，要到階段 5（手機根畫面）才有呼叫端，追蹤單 #3206；接的時候這支守門要一起改成新的行為。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const MOBILE_DIRS = ['pages/m', 'lib/mobile']
const SOURCE_EXT = /\.(?:m?js|html)$/

/** 資料夾底下所有原始碼檔（含子資料夾），回相對 ui 的路徑（用斜線） */
function sourcesIn(rel) {
  const out = []
  for (const e of fs.readdirSync(path.join(UI, rel), { withFileTypes: true })) {
    const sub = `${rel}/${e.name}`
    if (e.isDirectory()) out.push(...sourcesIn(sub))
    else if (SOURCE_EXT.test(e.name)) out.push(sub)
  }
  return out
}
const mobileFiles = () => MOBILE_DIRS.flatMap(sourcesIn).sort()
const read = rel => fs.readFileSync(path.join(UI, rel), 'utf8').replaceAll('\r\n', '\n')

/** 拿掉註解再掃（註解裡可以提到 window.innerWidth、520）：區塊註解、HTML 註解、前面是行首或空白的 // 行尾註解（'https://' 不算） */
function stripComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(l => l.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n')
}

// 窄版判斷的各種寫法。手勢計算（x <= width - edge、dx >= width * 比例、scrollWidth > clientWidth + 1）一個都不該被抓到
const RULES = [
  { name: 'matchMedia', re: /\bmatchMedia\b/ },
  { name: '讀視窗寬度', re: /\b(?:innerWidth|outerWidth|visualViewport|screen\.(?:avail)?[wW]idth|documentElement\.clientWidth)\b/ },
  { name: '拿寬度跟門檻比', re: /\b\w*[wW]idth\s*[<>]=?\s*(?:\d{3,4}\b|[A-Z][A-Z0-9_]{3,}\b)|(?:\b\d{3,4}|\b[A-Z][A-Z0-9_]{3,})\s*[<>]=?\s*\w*[wW]idth\b/ },
  { name: '抄了門檻 520', re: /\b520\b/ },
  { name: '窄版門檻或判斷的名字', re: /\b(?:SINGLE_PANE_BELOW|singlePane)\b/ },
]

/** 掃一段原始碼，回抓到的寫法（每條規則最多回一次） */
function narrowJudgeHits(text) {
  const code = stripComments(text)
  return RULES.filter(r => r.re.test(code)).map(r => r.name)
}

// 白名單：讀螢幕寬度的只有左右滑手勢的共用控制器（#3248 起手勢本體搬到 lib/core/swipe-pager.mjs，手機與電腦窄版共用；
// 量起點有沒有避開邊緣、換算滑了幾分之幾）。手機端（pages/m、lib/mobile）自己一處都不讀。每條的 re 都要帶 g，在該檔必須剛好出現一次
const ALLOWED = [
  { file: 'lib/core/swipe-pager.mjs', why: '左右滑手勢的共用控制器讀螢幕寬度（起點避開邊緣、換算滑了幾分之幾）', re: /width: \(\) => window\.innerWidth\b/g },
]
const countOf = (text, re) => [...stripComments(text).matchAll(re)].length
const withoutAllowed = (file, text) => ALLOWED.filter(a => a.file === file).reduce((t, a) => t.replace(a.re, ''), stripComments(text))

test('守門：手機端（pages/m、lib/mobile）不自己判斷窄版——不寫 matchMedia、不讀視窗寬度去比門檻、不抄 520 或窄版判斷', () => {
  const files = mobileFiles()
  assert.ok(files.length > 20, `掃到的檔案太少（${files.length}）：資料夾改名了？守門會變成什麼都沒掃`)
  assert.ok(files.includes('pages/m/m.js') && files.includes('lib/mobile/mobile.mjs'), '主要的手機檔不在掃描範圍內')
  const hits = files.flatMap(f => narrowJudgeHits(withoutAllowed(f, read(f))).map(h => `${f}：${h}`))
  assert.deepEqual(hits, [], `手機端不該自己判斷窄版（${hits.join('；')}）。要判斷窄版就用 lib/roster/merge.mjs 的 isNarrow 或 lib/roster/narrow-shell.mjs 的 narrowShell，不要另寫一份。`)
  // 手勢的共用控制器讀寬度只為了量邊緣與滑動比例：它自己也不准判斷窄版（白名單那一行之外不能有任何窄版判斷的寫法）
  const swipeHits = narrowJudgeHits(withoutAllowed('lib/core/swipe-pager.mjs', read('lib/core/swipe-pager.mjs')))
  assert.deepEqual(swipeHits, [], `左右滑手勢的共用控制器不該判斷窄版（${swipeHits.join('；')}）`)
})

test('守門：讀視窗寬度只有左右滑手勢的共用控制器一處，手機端自己一處都不讀', () => {
  assert.equal(ALLOWED.length, 1)
  for (const a of ALLOWED) {
    assert.equal(countOf(read(a.file), a.re), 1, `${a.file} 裡「${a.why}」那一行的固定字樣要剛好一個（0＝字樣過期要改白名單，2 以上＝有人抄了一份）`)
  }
  const readsIn = files => files.reduce((n, f) => n + (stripComments(read(f)).match(/\binnerWidth\b/g) ?? []).length, 0)
  assert.equal(readsIn(mobileFiles()), 0, '手機端自己不讀視窗寬度（手勢的邊緣與寬度由共用控制器讀）')
  assert.equal(readsIn(['lib/core/swipe-pager.mjs']), ALLOWED.length, '共用控制器讀視窗寬度的總次數就是白名單這一處')
})

test('還原驗證：各種「手機端自己判斷窄版」的寫法掃描器都抓得到', () => {
  const bad = [
    ["const narrow = window.matchMedia('(max-width: 520px)').matches", 'matchMedia'],
    ['if (window.innerWidth < 520) return', '讀視窗寬度'],
    ['const w = document.documentElement.clientWidth', '讀視窗寬度'],
    ['const w = window.visualViewport.width', '讀視窗寬度'],
    ['const narrow = width < 520', '拿寬度跟門檻比'],
    ['const small = win.width <= 600', '拿寬度跟門檻比'],
    ['if (520 > width) wide = false', '拿寬度跟門檻比'],
    ['const narrow = width < NARROW_BELOW', '拿寬度跟門檻比'],
    ['const BELOW = 520', '抄了門檻 520'],
    ["import { singlePane } from '../roster/merge.mjs'", '窄版門檻或判斷的名字'],
    ['if (w < SINGLE_PANE_BELOW) {}', '窄版門檻或判斷的名字'],
  ]
  for (const [src, want] of bad) assert.ok(narrowJudgeHits(src).includes(want), `${src} 應該抓到「${want}」，實際：${narrowJudgeHits(src).join('、') || '沒抓到'}`)
})

test('還原驗證：正常的手勢計算、元素可不可橫向捲動、註解裡提到寬度，都不會被誤抓', () => {
  const good = [
    'export const swipeStartOk = (x, width, edge = EDGE_PX) => x >= edge && x <= width - edge',
    'const far = Math.abs(dx) >= width * COMMIT_FRAC || (v >= COMMIT_VELOCITY && Math.abs(dx) >= 30)',
    'export const indicatorPos = (index, shift, width, count) => Math.max(0, Math.min(count - 1, index - (width > 0 ? shift / width : 0)))',
    'return !!el && Number(el.scrollWidth) > Number(el.clientWidth) + 1',
    "const url = 'https://example.com/a'",
    '// 以前這裡寫 window.innerWidth < 520，現在走 isNarrow',
    '/* 區塊註解也可以提 matchMedia 與 520 */',
    '<!-- 說明：不要在這裡寫 window.innerWidth -->',
    'const t = width > 0 ? 1 : 0   // width < 520 才窄的舊寫法已拿掉',
  ]
  for (const src of good) assert.deepEqual(narrowJudgeHits(src), [], src)
})
