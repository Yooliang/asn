import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

const SITES = [
  ['pages/list/chat-open.mjs', ["perf.step('標已讀'", "perf.step('切到對話窗格'", "perf.step('換對話訊息陣列'", "perf.step('換整份夥伴名單'", "perf.step('換分頁清單'", "perf.step('補歷史（同步段）'", "perf.step('裁掉舊訊息'"]],
  ['lib/roster/narrow-swipe.mjs', ["perf.switchSpan('滑動換頁', end, current)"]],
  ['pages/list/use-devices-voice.mjs', ["perf.switchSpan('點選換頁'", 'if (isPhone) perf.install()']],
  ['lib/chat/follow-latest.mjs', ["perf.timed('捲到最新一格'"]],
  ['lib/core/core.mjs', ["perf.step('存檔（含整份記錄轉字串）'"]],
]

for (const [file, needles] of SITES) {
  test(`#4954 ${file} 接上了量時間的出口`, () => {
    const text = read(file)
    assert.match(text, /import \{ perf \} from '[./]+\/perf\/perf-trace\.mjs'|import \{ perf \} from '[./]+\/lib\/perf\/perf-trace\.mjs'/)
    for (const n of needles) assert.ok(text.includes(n), `${file} 少了 ${n}`)
  })
}

test('#4954 只有手機啟用；電腦版不呼叫 install，量時間的函式原樣執行', () => {
  const installs = ['pages/list/use-devices-voice.mjs', 'pages/list/chat-open.mjs', 'lib/roster/narrow-swipe.mjs', 'lib/chat/follow-latest.mjs', 'lib/core/core.mjs']
    .filter(f => read(f).includes('perf.install('))
  assert.deepEqual(installs, ['pages/list/use-devices-voice.mjs'])
})

test('#4954 量時間的模組不記內容：沒有任何地方把訊息、夥伴名稱或路徑傳進去', () => {
  const src = read('lib/perf/perf-trace.mjs') + read('lib/perf/perf-observe.mjs')
  assert.doesNotMatch(src, /\.nick|\.text\b|friend|localStorage|invoke\(/)
})
