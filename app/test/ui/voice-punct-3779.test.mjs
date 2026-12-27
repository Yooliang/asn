import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createMobileDictation, joinSegments, closeSentence, isAsking, DICT_PERIOD_MIN } from '../../ui/lib/mobile/mobile-dictation.mjs'
import { RELISTEN_MS } from '../../ui/lib/mobile/mobile-call.mjs'

function make() {
  let fn = null
  const texts = []
  const native = {
    available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {}, end() {},
    onEvent(f) { fn = f; return () => { fn = null } },
  }
  const d = createMobileDictation({ native, onText: t => { texts.push(t) }, setTimer: (f, ms) => { if (ms === RELISTEN_MS) queueMicrotask(f); return 0 }, clearTimer: () => {} })
  const emit = async e => { fn?.(e); await Promise.resolve() }
  return { d, emit, last: () => texts.at(-1) }
}

test('#3779 段落接起來：中文之間補逗號，已有標點不補，英數相接仍是空格', () => {
  assert.equal(joinSegments('明天開會', '記得帶資料'), '明天開會，記得帶資料')
  assert.equal(joinSegments('明天開會。', '記得帶資料'), '明天開會。記得帶資料')
  assert.equal(joinSegments('明天開會', '？'), '明天開會？')
  assert.equal(joinSegments('please merge', 'PR 3792'), 'please merge PR 3792')
  assert.equal(joinSegments('OK,', 'thanks'), 'OK, thanks')
  assert.equal(joinSegments('請幫我 merge', '然後發版'), '請幫我 merge，然後發版')
  assert.equal(joinSegments('', '第一段'), '第一段')
  assert.equal(joinSegments('第一段', ''), '第一段')
})

test('#3779 句尾句號：夠長的中文才補；很短的、已有標點、純英文都不補', () => {
  assert.equal(closeSentence('明天下午開會'), '明天下午開會。')
  assert.equal(closeSentence('我到了'), '我到了')
  assert.equal(closeSentence('好，收到了'), '好，收到了')
  assert.equal(closeSentence('明天下午開會嗎？'), '明天下午開會嗎？')
  assert.equal(closeSentence('see you tomorrow'), 'see you tomorrow')
  assert.equal([...'明天下午開會'].length, DICT_PERIOD_MIN)
})

test('#3779 聽寫：兩段之間有逗號、停下來時結尾補句號', async () => {
  const { d, emit, last } = make(); await d.start()
  await emit({ t: 'result', text: '我大概十分鐘後到' })
  await emit({ t: 'partial', text: '你們先開始' })
  assert.equal(last(), '我大概十分鐘後到，你們先開始')
  d.stop()
  assert.equal(last(), '我大概十分鐘後到，你們先開始。')
})

test('#3779 切到背景收掉時一樣補句號', async () => {
  const { d, emit, last } = make(); await d.start()
  await emit({ t: 'partial', text: '這句話講到一半就切走' })
  await emit({ t: 'background' })
  assert.equal(last(), '這句話講到一半就切走。')
})

test('#3779 安卓 13 以上向系統要自動標點，舊版不帶', () => {
  const kt = fs.readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt', import.meta.url), 'utf8')
  assert.match(kt, /if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.TIRAMISU\) \{\s*putExtra\(RecognizerIntent\.EXTRA_ENABLE_FORMATTING, RecognizerIntent\.FORMATTING_OPTIMIZE_QUALITY\)/)
})

import { namesJsonOf, ENGLISH_BIAS_WORDS, NAME_HINT_MAX_NAMES } from '../../ui/lib/voice/stt-text.mjs'

test('#3779 英文偏向詞：名字在前、英文詞在後，名字優先', () => {
  assert.deepEqual(JSON.parse(namesJsonOf(() => ['芋圓', '湯圓'])), ['芋圓', '湯圓', ...ENGLISH_BIAS_WORDS])
  assert.ok(ENGLISH_BIAS_WORDS.includes('issue'))
})

test('#3779 英文偏向詞：與名字共用上限，名字滿了就不擠掉名字', () => {
  const names = Array.from({ length: NAME_HINT_MAX_NAMES }, (_, i) => `夥伴${i}`)
  assert.deepEqual(JSON.parse(namesJsonOf(() => names)), names)
  const almost = names.slice(0, NAME_HINT_MAX_NAMES - 2)
  assert.deepEqual(JSON.parse(namesJsonOf(() => almost)), [...almost, ...ENGLISH_BIAS_WORDS.slice(0, 2)])
})

test('#3779 英文偏向詞：名字已有同詞不重複，壞輸入仍有英文詞', () => {
  const got = JSON.parse(namesJsonOf(() => ['Issue', '芋圓']))
  assert.equal(got.filter(x => x.toLowerCase() === 'issue').length, 1)
  assert.equal(got[0], 'Issue')
  assert.deepEqual(JSON.parse(namesJsonOf(() => { throw new Error('壞了') })), ENGLISH_BIAS_WORDS)
  assert.deepEqual(JSON.parse(namesJsonOf(() => '不是陣列')), ENGLISH_BIAS_WORDS)
})

test('#7608 問句用問號收尾，中間停頓也是；其他照舊用句號、逗號', () => {
  for (const s of ['你明天下午會來嗎', '這樣改可不可以', '好，那報價單寄了嗎', '他什麼時候會到呢', '東西壞掉了怎麼辦', '你知道他會來嗎']) {
    assert.equal(closeSentence(s), `${s}？`)
    assert.equal(joinSegments(s, '我先準備一下'), `${s}？我先準備一下`)
  }
  for (const s of ['我還在公司忙著呢', '我不知道他是不是', '幫我確認他會不會', '不管他要不要', '明天下午三點開會', '你吃飽了嗎，我先過去', '那個什麼時候都可以']) assert.equal(isAsking(s), false, s)
  for (const s of ['你吃饱了吗', '你在做什么呢', '这样对不对', '他会不会', '现在怎么办']) assert.equal(isAsking(s), true, s)
  for (const s of ['我不确定他会不会', '帮我确认他要不要', '他还在忙着呢']) assert.equal(isAsking(s), false, s)
  assert.equal(closeSentence('你要來嗎？好，我等你過來'), '你要來嗎？好，我等你過來。')
})
