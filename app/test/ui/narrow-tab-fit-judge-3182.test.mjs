import assert from 'node:assert/strict'
import test from 'node:test'
import probe from '../smoke/probes/narrowTabFit.mjs'
import { judgeTabFit } from '../smoke/lib/narrow-tab-fit-judge.mjs'

const good = () => ({
  full: '提醒與聲音', title: '提醒與聲音', spanH: 18, lineMax: 24, scrollW: 90, clientW: 90, expectIcon: true, inset: 0,
  icon: { display: 'inline-block', width: 18, height: 18, left: 12, right: 30 },
  bLeft: 0, bRight: 90, sLeft: 34, sRight: 86, W: 360,
})
const judge = patch => judgeTabFit({ ...good(), ...patch })

test('#3182 量測正常時放行', () => {
  assert.equal(judge({}), '')
})

test('#3182 經典外觀把圖示藏起來（display 為 none、量到 0×0）不量圖示', () => {
  assert.equal(judge({ icon: { display: 'none', width: 0, height: 0, left: 0, right: 0 } }), '')
})

test('#3182 第 4 格沒有圖示要失敗', () => {
  assert.match(judge({ icon: null }), /找不到第 4 格的圖示/)
})

test('#3182 字超出膠囊要失敗；沒有膠囊的外觀（inset 0）貼到按鈕邊放行', () => {
  assert.match(judge({ inset: 8, sLeft: 2, sRight: 86 }), /字超出膠囊/)
  assert.match(judge({ inset: 8, sLeft: 34, sRight: 88 }), /字超出膠囊/)
  assert.equal(judge({ inset: 8, sLeft: 8, sRight: 82 }), '')
  assert.equal(judge({ sLeft: 0, sRight: 90 }), '')
})

test('#3182 有圖示的場景：圖示被擠扁或跑出按鈕要失敗', () => {
  assert.match(judge({ icon: { display: 'inline-block', width: 0, height: 0, left: 12, right: 12 } }), /圖示被擠扁（0×0）/)
  assert.match(judge({ icon: { display: 'inline-block', width: 18, height: 12, left: 12, right: 30 } }), /圖示被擠扁/)
  assert.match(judge({ icon: { display: 'inline-block', width: 18, height: 18, left: -10, right: 8 } }), /圖示跑出按鈕/)
})

test('#3182 折行、內容撐出按鈕、字跑出按鈕、按鈕超出視窗、缺全名都要失敗', () => {
  assert.match(judge({ spanH: 40 }), /折行了/)
  assert.match(judge({ scrollW: 120 }), /按鈕內容超出按鈕/)
  assert.match(judge({ sRight: 100 }), /字跑出按鈕/)
  assert.match(judge({ bRight: 400 }), /按鈕超出視窗/)
  assert.match(judge({ title: null }), /按鈕應帶全名/)
  assert.match(judge({ full: '通知', title: '通知' }), /應是內頁標題/)
})

test('#3182 沒有圖示的分頁照樣檢查折行與全名', () => {
  assert.match(judge({ icon: null, expectIcon: false, spanH: 40 }), /折行了/)
  assert.match(judge({ icon: null, expectIcon: false, title: '' }), /按鈕應帶全名/)
})

test('#3182 探測原始碼內嵌這支判斷，且語法可解析', () => {
  const src = probe.source()
  assert.ok(src.includes(judgeTabFit.toString()))
  assert.doesNotThrow(() => new Function('return ' + src))
  assert.equal(probe.scenarios.length, 9)
})
