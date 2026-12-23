import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

const SITES = [
  ['lib/roster/narrow-swipe.mjs', ["perf.switchSpan('滑動換頁', end, current)"]],
  ['pages/list/use-devices-voice.mjs', ['if (caps.perfTrace) perf.install({ core, narrowBack }, { perfLog: phoneShell?.perfLog, context:', 'perf.foreground(); narrowFourth.check()']],
  ['lib/chat/follow-latest.mjs', ["perf.timed('捲到最新一格'"]],
]

for (const [file, needles] of SITES) {
  test(`#4954 ${file} 接上了量時間的出口`, () => {
    const text = read(file)
    assert.match(text, /import \{ perf \} from '[./]+\/perf\/perf-trace\.mjs'|import \{ perf \} from '[./]+\/lib\/perf\/perf-trace\.mjs'/)
    for (const n of needles) assert.ok(text.includes(n), `${file} 少了 ${n}`)
  })
}

test('#4954 只有手機啟用：只在一處 install，由能力表 perfTrace 決定，電腦與網頁是 false', () => {
  const installs = ['pages/list/use-devices-voice.mjs', 'pages/list/chat-open.mjs', 'lib/roster/narrow-swipe.mjs', 'lib/chat/follow-latest.mjs', 'lib/core/core.mjs']
    .filter(f => read(f).includes('perf.install('))
  assert.deepEqual(installs, ['pages/list/use-devices-voice.mjs'])
  assert.match(read('shells/caps-android.mjs'), /perfTrace: true/)
  assert.match(read('shells/caps-desktop.mjs'), /perfTrace: false/)
  assert.match(read('shells/caps-web.mjs'), /perfTrace: false/)
})

test('#4954 量時間的模組不記內容：沒有任何地方把訊息、夥伴名稱或路徑傳進去', () => {
  const src = read('lib/perf/perf-trace.mjs') + read('lib/perf/perf-observe.mjs')
  assert.doesNotMatch(src, /\.nick|\.text\b|friend|localStorage|invoke\(/)
})
