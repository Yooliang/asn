import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { styleCss } from '../helpers/ui-css.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const read = f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n')
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]))
const trackRule = css => css.match(/\.shell\.narrow-frame \.nsw-pager\{[^}]*\}/)?.[0] ?? ''

test('#4516 滑動途中不寫沒人讀的 --nsw-x：最外層的樣式變數每次手指移動都變，會讓四張卡片全部重算樣式', () => {
  const hits = walk(UI).filter(f => /\.(mjs|css|html)$/.test(f) && read(path.relative(UI, f)).includes('--nsw-x'))
  assert.deepEqual(hits.map(f => path.relative(UI, f)), [])
  const voice = read('pages/list/use-devices-voice.mjs')
  assert.match(voice, /const swipeStyle = \{ '--nsw-pages': swipeOrder\.length \}/, '只留不會變的張數，不是 computed')
  assert.doesNotMatch(voice, /swipeStyle = computed/)
})

test('#4516 窄版滑動軌道告訴瀏覽器只讓垂直捲動交給它，橫向手勢留給我們（和手機頁 .m-pager-wrap 一樣）', () => {
  assert.match(trackRule(styleCss()), /touch-action:pan-y/)
  assert.match(read('themes/base/mobile.css'), /\.m-pager-wrap\{[^}]*touch-action:pan-y/)
})

test('#4516 手指一落下就先準備滑動用的繪圖層（armed），平常不開（#1565：一直開著字會糊）', () => {
  const css = styleCss()
  assert.doesNotMatch(trackRule(css), /will-change/, '軌道平常沒有 will-change')
  assert.match(css, /\.shell\.narrow-frame \.nsw-pager\.armed,\.shell\.narrow-frame \.nsw-pager\.dragging,\.shell\.narrow-frame \.nsw-pager\.moving\{will-change:transform\}/)
  assert.match(read('pages/list/list.html'), /class="content nsw-pager" :class="\{ dragging: swipe\.dragging \|\| swipe\.snap, moving: swipe\.moving, armed: swipe\.mode !== '' \}"/)
})
