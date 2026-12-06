// 電腦版看終端：離開分頁後的寬限（term-grace.mjs）與它在畫面裡的接法
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { GRACE_ENDED_TEXT, TERM_GRACE_MS, TYPING_ENDED_TEXT, createGrace } from '../../ui/lib/term/term-grace.mjs'
import { remoteBarState } from '../../ui/lib/term/term-remote.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

// 假的時間與計時器：手動往前撥
function fakeClock() {
  let t = 1_000, nextId = 1
  const timers = new Map()
  return {
    now: () => t,
    set: (fn, ms) => { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id },
    clear: id => { timers.delete(id) },
    advance(ms, { fire = true } = {}) {
      t += ms
      if (!fire) return
      for (const [id, x] of [...timers]) if (x.at <= t) { timers.delete(id); x.fn() }
    },
    pending: () => timers.size,
  }
}

test('寬限是 5 分鐘，文字固定', () => {
  assert.equal(TERM_GRACE_MS, 300_000)
  assert.match(TYPING_ENDED_TEXT, /^已結束打字/)
  assert.equal(GRACE_ENDED_TEXT, '已結束觀看（離開超過 5 分鐘）')
})

test('寬限內切回來：不結束、回 kept', () => {
  const c = fakeClock(); let ended = 0
  const g = createGrace({ now: c.now, set: c.set, clear: c.clear, onExpire: () => { ended++ } })
  g.leave()
  c.advance(TERM_GRACE_MS - 1)
  assert.equal(ended, 0)
  assert.equal(g.back(), 'kept')
  assert.equal(ended, 0)
  assert.equal(c.pending(), 0, '切回來就收掉計時')
})

test('超過寬限：到期的那一刻就結束，不等切回來', () => {
  const c = fakeClock(); let ended = 0
  const g = createGrace({ now: c.now, set: c.set, clear: c.clear, onExpire: () => { ended++ } })
  g.leave()
  c.advance(TERM_GRACE_MS)
  assert.equal(ended, 1, '第 5 分鐘到的當下就呼叫')
  c.advance(10 * 60_000)
  assert.equal(ended, 1, '同一段離開只結束一次')
  assert.equal(g.back(), 'expired')
  assert.equal(ended, 1)
})

test('計時器被節流沒觸發：切回來時看時間補結束', () => {
  const c = fakeClock(); let ended = 0
  const g = createGrace({ now: c.now, set: c.set, clear: c.clear, onExpire: () => { ended++ } })
  g.leave()
  c.advance(TERM_GRACE_MS + 5, { fire: false })
  assert.equal(ended, 0)
  assert.equal(g.back(), 'expired')
  assert.equal(ended, 1)
})

test('重複離開不重新計時；沒離開就切回來回 none；cancel 收掉', () => {
  const c = fakeClock(); let ended = 0
  const g = createGrace({ now: c.now, set: c.set, clear: c.clear, onExpire: () => { ended++ } })
  assert.equal(g.back(), 'none')
  g.leave(); c.advance(200_000); g.leave()
  c.advance(100_000)
  assert.equal(ended, 1, '第二次 leave 沒有把起點往後挪')
  g.back()
  g.leave(); g.cancel()
  assert.equal(c.pending(), 0)
  c.advance(TERM_GRACE_MS * 2)
  assert.equal(ended, 1)
  assert.equal(g.away(), false)
})

test('預設的計時器每次呼叫時才去拿全域的 setTimeout（探測可以事後換掉）', () => {
  const real = globalThis.setTimeout
  const seen = []
  globalThis.setTimeout = (fn, ms) => { seen.push(ms); return real(() => {}, 0) }
  try {
    const g = createGrace({ onExpire() {} })
    g.leave(); g.cancel()
  } finally { globalThis.setTimeout = real }
  assert.deepEqual(seen, [TERM_GRACE_MS])
})

test('狀態列：結束的說明是 warn（條上沒有按鈕；要重新看，用「終端」切換關掉再打開）', () => {
  assert.deepEqual(remoteBarState({ phase: 'ended', soon: false, note: GRACE_ENDED_TEXT, warn: '', main: { waiting: '', active: '' }, danger: false }), { text: GRACE_ENDED_TEXT, level: 'warn' })
})

test('接線：只有電腦版（viewActive 沒給）走寬限，手機照舊離開就結束', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.match(pane, /if \(props\.viewActive !== null\) \{ if \(!a\) \{ remoteOn\.value = false; remoteTyping\.value = false \} return \}/, '手機：離開分頁就結束觀看與打字，回來不自動重新開始打字')
  assert.match(pane, /if \(remoteTyping\.value\) \{ typingEndedNote\.value = TYPING_ENDED_TEXT; remoteTyping\.value = false \} else if \(remoteShown\.value\) graceView\.leave\(\)/, '打字中離開馬上結束打字並留「已結束打字」，只看才開寬限')
  assert.match(pane, /:ended-note="typingEndedNote"/, '切回來停在已結束，不自動重新發起')
  assert.match(pane, /graceView\.back\(\) === 'kept'\) nextTick\(\(\) => rvEl\.value\?\.refit\?\.\(\)\)/, '寬限內切回來重畫一次')
  assert.match(pane, /<remote-view v-if="remoteShown && !typingShown" ref="rvEl"/)
  assert.match(pane, /<term-view v-if="termShown"[^>]*:keep="viewActive === null"/, '本機終端只有電腦版保留')
  assert.doesNotMatch(pane, /GRACE_AGAIN_LABEL|restartView|重新看<\/button>/, '條上不再有「重新看」鈕')
  assert.match(pane, /watch\(remoteShown, on => \{ if \(!on\) \{ remoteBar\.value = null; bar\.withdraw\('remote:view'\); bar\.withdraw\('remote:input'\); typingEndedNote\.value = ''; graceView\.cancel\(\) \} \}\)/, '觀看收掉時狀態列與計時一起清')
})

test('電腦版離開分頁而結束：終端區不放「再看一次」（也沒有「重新看」，用「終端」切換）；關掉分頁時寬限計時一起收掉', () => {
  const rd = read
  assert.match(rd('../../ui/lib/term/term-remote.mjs'), /v-if="barInline \|\| !expired" @click="again"/)
  assert.match(jsSource('ui/lib/chat/chatpane.mjs'), /onBeforeUnmount\(\(\) => graceView\.cancel\(\)\)/)
})
