import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { emo, plain } from '../../ui/lib/chat/text.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

test('冒號後面接括號說明不是哭臉：「時間:(待定)」照原樣', () => {
  for (const s of ['時間:(待定)', '備註:(選填)、電話:(見附件)', '地點:(公司 3 樓)', '費用:(未稅):(每月)']) {
    assert.equal(plain(s), s)
    assert.equal(emo(s), s)
    assert.equal(renderMarkdown(s), `<p>${s}</p>`)
  }
})

test('真的哭臉照舊換：後面沒有括號收尾、隔著空格、換行後或笑臉才有括號', () => {
  assert.equal(plain('今天加班:('), '今天加班🙁')
  assert.equal(plain(':( 好累)'), '🙁 好累)')
  assert.equal(plain(':(好累\n(明天再說)'), '🙁好累\n(明天再說)')
  assert.equal(plain(':(好累\n1) 先睡'), '🙁好累\n1) 先睡')
  assert.equal(plain(':(剛剛難過，現在好了:)'), '🙁剛剛難過，現在好了🙂')
  assert.equal(plain(':(先這樣(晚點說)'), '🙁先這樣(晚點說)')
})

test('括號字母緊接著排也算選項：「尺寸(S)(M)(L)」照原樣，全是表情的照舊換', () => {
  for (const s of ['尺寸(S)(M)(L)', '(S)(M)', '(C)(D)']) { assert.equal(plain(s), s); assert.equal(renderMarkdown(s), `<p>${s}</p>`) }
  assert.equal(plain('讚(Y)(Y)(F)'), '讚👍👍🌹')
  assert.equal(plain('f(x) 很好(Y)'), 'f(x) 很好👍')
})

test('價錢隔著空格也照原樣：「單價 :$50」「總計:$ 1,200」', () => {
  for (const s of ['單價 :$50', '總計:$ 1,200', '總計:$　800', ':$5']) { assert.equal(plain(s), s); assert.equal(emo(s), s) }
  assert.equal(plain('好害羞:$'), '好害羞😳')
  assert.equal(plain('害羞:$ 你別看，我才 5 歲'), '害羞😳 你別看，我才 5 歲')
  assert.equal(plain(':$  3 點見'), '😳  3 點見')
})

test('iOS 16.4 以前的 Safari 讀得進來：不用往前看的寫法', () => {
  assert.doesNotMatch(fs.readFileSync(new URL('../../ui/lib/chat/text.mjs', import.meta.url), 'utf8'), /\(\?<[=!]/)
})

test('一長串冒號加括號不會變慢', () => {
  const t = performance.now()
  plain(':(甲'.repeat(15000))
  assert.ok(performance.now() - t < 1000)
})
