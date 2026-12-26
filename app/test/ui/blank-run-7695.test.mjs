import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CALL_END_MARKER, splitCallEnd } from '../../ui/lib/call/call-end.mjs'
import { splitDupMark } from '../../ui/lib/partner/dup-windows.mjs'
import { speakableText } from '../../ui/lib/voice/tts-player.mjs'

const quick = (what, run) => {
  let best = Infinity
  for (let i = 0; i < 3; i++) { const t = performance.now(); run(); best = Math.min(best, performance.now() - t) }
  assert.ok(best < 100, `${what}：${Math.round(best)} 毫秒`)
}

test('兩萬個空白或空白行不會卡住畫面、也不會卡住念出來', () => {
  for (const gap of [' ', '\n', '\u3000', '\r\n']) {
    const text = `開頭${gap.repeat(20000)}結尾`
    quick('通話記號', () => assert.equal(splitCallEnd(text).text, text))
    quick('重複視窗記號', () => assert.equal(splitDupMark(text).text, text))
    quick('念出來', () => assert.equal(speakableText(text), text.includes('\n') ? '開頭，結尾' : '開頭 結尾'))
  }
})

test('去掉的東西跟以前一樣', () => {
  assert.deepEqual(splitCallEnd(`再見 \n\n${CALL_END_MARKER} \n\u3000`), { text: '再見', ends: true })
  assert.deepEqual(splitDupMark('你選一個\u3000\n〔重複視窗 1=11 2=22〕\n\n'), { text: '你選一個', wins: [{ n: 1, pid: 11 }, { n: 2, pid: 22 }] })
  assert.equal(speakableText('要買：\n\n  - 蛋\n + 奶\n3 - 1'), '要買： 蛋，奶，3 - 1')
})
