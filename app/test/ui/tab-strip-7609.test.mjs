import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createTabStrip, revealTab, wheelTabs } from '../../ui/lib/roster/tab-strip.mjs'

const strip = ({ on, scrollLeft = 0, width = 780, tabW = 100, n = 12 }) => {
  const bar = {
    scrollLeft, clientWidth: width, scrollWidth: n * tabW,
    getBoundingClientRect: () => ({ left: 300, right: 300 + width }),
    querySelector: sel => (sel === '.ctab.on' && on != null ? { getBoundingClientRect: () => ({ left: 300 + on * tabW - bar.scrollLeft, right: 300 + (on + 1) * tabW - bar.scrollLeft }) } : null),
  }
  return bar
}
const after = o => { const bar = strip(o); revealTab(bar); return bar.scrollLeft }

test('#7609 選到的分頁在右邊畫面外：捲到剛好看得到；在左邊畫面外：捲回來', () => {
  assert.equal(after({ on: 10 }), 320)
  assert.equal(after({ on: 1, scrollLeft: 320 }), 100)
})

test('#7609 看得到的分頁不動；沒有選中的、還沒有分頁列也不出錯', () => {
  assert.equal(after({ on: 3 }), 0)
  assert.equal(after({ on: 5, scrollLeft: 250 }), 250)
  assert.equal(after({ on: null, scrollLeft: 50 }), 50)
  assert.doesNotThrow(() => revealTab(null))
})

test('#7609 分頁比整列還寬：從分頁的開頭看起', () => {
  assert.equal(after({ on: 1, width: 80 }), 100)
})

const wheel = (o, e) => { const bar = strip(o); let stopped = false; wheelTabs({ currentTarget: bar, deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, preventDefault: () => { stopped = true }, ...e }); return [bar.scrollLeft, stopped] }

test('#7609 分頁列上轉滾輪：左右捲；以行計算的滾輪換成像素', () => {
  assert.deepEqual(wheel({}, { deltaY: 120 }), [120, true])
  assert.deepEqual(wheel({ scrollLeft: 200 }, { deltaY: -120 }), [80, true])
  assert.deepEqual(wheel({}, { deltaY: 3, deltaMode: 1 }), [96, true])
})

test('#7609 放得下、本來就是左右捲、按著 Ctrl 放大縮小：都不插手', () => {
  assert.deepEqual(wheel({ n: 3 }, { deltaY: 120 }), [0, false])
  assert.deepEqual(wheel({}, { deltaX: 120, deltaY: 10 }), [0, false])
  assert.deepEqual(wheel({}, { deltaY: 120, ctrlKey: true }), [0, false])
})

test('#7609 換分頁、分頁變多、視窗變窄、分頁列剛出現：畫好之後都會捲到選中的那個', () => {
  let get, run, opts
  const s = createTabStrip({ ref: v => ({ value: v }), watch: (g, cb, o) => { get = g; run = cb; opts = o }, shown: () => ['a', 12] })
  assert.deepEqual(get(), [null, 'a', 12]); assert.equal(opts.flush, 'post')
  let was = get()
  s.tabBar.value = strip({ on: 10 }); run(get(), was)
  assert.equal(s.tabBar.value.scrollLeft, 320)
  was = get(); s.tabBar.value.scrollLeft = 0
  run(get(), was)
  assert.equal(s.tabBar.value.scrollLeft, 0, '名單更新、分頁沒變：自己捲開的位置不拉回去')
  const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  assert.match(read('use-devices-voice.mjs'), /createTabStrip\(\{ ref, watch, shown: \(\) => \[ui\.active, view\.value, tabItems\.value\.length, win\.width\] \}\)/)
  assert.match(read('list.html'), /<div class="tabbar" [^\n]* ref="tabBar" @wheel="wheelTabs">/)
})
