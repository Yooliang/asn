import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SPEAK_MAX, TtsPlayer, speakableText } from '../../ui/lib/voice/tts-player.mjs'

test('念出前整理文字：程式碼區塊、網址、表情代碼、排版符號都拿掉', () => {
  assert.equal(speakableText('你好 :) 世界'), '你好 世界')
  assert.equal(speakableText('看這個 https://example.com/a?b=1 就好'), '看這個 就好')
  assert.equal(speakableText('先這樣：\n```js\nconsole.log(1)\n```\n然後呢'), '先這樣： 然後呢')
  assert.equal(speakableText('## 標題\n- 項目一\n- **項目二**'), '標題，項目一，項目二')
  assert.equal(speakableText('   \n '), '')
  assert.equal(speakableText(null), '')
})

test('太長就截斷，優先在句子邊界；不超過上限', () => {
  const long = '這是一句話。'.repeat(400)
  const out = speakableText(long)
  assert.ok([...out].length <= SPEAK_MAX)
  assert.ok(out.endsWith('。'))
  const noStop = '字'.repeat(SPEAK_MAX + 500)
  assert.equal([...speakableText(noStop)].length, SPEAK_MAX)
  // 表情符號以字元算，不會被切成亂碼
  assert.equal([...speakableText('😀'.repeat(SPEAK_MAX + 5))].length, SPEAK_MAX)
})

function rig() {
  const r = { fetched: [], audios: [], changes: [], failFetch: null }
  r.p = new TtsPlayer({
    fetchAudio: async text => { r.fetched.push(text); if (r.failFetch) throw new Error(r.failFetch); return { mime: 'audio/mpeg', audio: 'QUJD' } },
    createAudio: () => {
      const a = { plays: 0, stops: 0, onended: null, play: async () => { a.plays++ }, stop: () => { a.stops++ } }
      r.audios.push(a)
      return a
    },
    onChange: p => r.changes.push(`${p.phase}:${p.key}`),
  })
  return r
}

test('播放：loading → playing → 播完回 idle', async () => {
  const r = rig()
  await r.p.toggle('m1', '你好')
  assert.deepEqual(r.fetched, ['你好'])
  assert.equal(r.p.phase, 'playing')
  assert.equal(r.p.key, 'm1')
  r.audios[0].onended()
  assert.equal(r.p.phase, 'idle')
  assert.deepEqual(r.changes, ['loading:m1', 'playing:m1', 'idle:'])
})

test('再按同一則＝停止；按另一則＝換過去（舊的被停掉）', async () => {
  const r = rig()
  await r.p.toggle('m1', 'a')
  await r.p.toggle('m1', 'a')
  assert.equal(r.p.phase, 'idle')
  assert.equal(r.audios[0].stops, 1)
  await r.p.toggle('m1', 'a')
  await r.p.toggle('m2', 'b')
  assert.equal(r.audios[1].stops, 1)
  assert.equal(r.p.key, 'm2')
  assert.equal(r.p.phase, 'playing')
})

test('取音檔失敗：回 idle，帶白話原因；沒有可念的文字不呼叫後台', async () => {
  const r = rig()
  r.failFetch = '維護者還沒有在後台啟用念出訊息。'
  await r.p.toggle('m1', '你好')
  assert.equal(r.p.phase, 'idle')
  assert.equal(r.p.error, '維護者還沒有在後台啟用念出訊息。')
  r.failFetch = null
  r.fetched.length = 0
  await r.p.toggle('m2', '```\ncode only\n```')
  assert.equal(r.fetched.length, 0)
  assert.match(r.p.error, /沒有可以念的文字/)
})

test('取音檔途中被停止：晚到的音檔不會播出來', async () => {
  let release
  const audios = []
  const p = new TtsPlayer({ fetchAudio: () => new Promise(res => { release = res }), createAudio: () => { const a = { play: async () => {}, stop() {}, onended: null }; audios.push(a); return a } })
  const pending = p.toggle('m1', '你好')
  await new Promise(res => setImmediate(res))
  assert.equal(p.phase, 'loading')
  p.stop()
  release({ mime: 'audio/mpeg', audio: 'QUJD' })
  await pending
  assert.equal(audios.length, 0)
  assert.equal(p.phase, 'idle')
})

test('自動念：忙碌中排隊，播完接著念；最多排 3 則，滿了丟最舊的', async () => {
  const r = rig()
  r.p.enqueue('a', '第一則')
  await new Promise(res => setImmediate(res))
  assert.equal(r.p.phase, 'playing')
  for (const t of ['二', '三', '四', '五']) r.p.enqueue('k' + t, t)
  assert.deepEqual(r.p.queue.map(q => q.text), ['三', '四', '五'])
  r.audios[0].onended()
  await new Promise(res => setImmediate(res))
  assert.deepEqual(r.fetched, ['第一則', '三'])
})

test('#3145：念訊息拿掉網址時，緊接在後面的中文要留下', async () => {
  const { speakableText: clean } = await import('../../ui/lib/voice/tts-player.mjs')
  assert.match(clean('看 https://a.dev（胡某的機器）'), /胡某的機器/)
})

test('#7885：數字中間的 ~ 念「到」、* 念「乘」；語氣的 ~ 照舊拿掉', () => {
  assert.equal(speakableText('大概要 3~5 天，20 ～ 25 度'), '大概要 3到5 天，20到25 度')
  assert.equal(speakableText('8:00~10:00，3天~5天，$1,000~$2,000'), '8:00到10:00，3天到5天，$1,000到$2,000')
  assert.equal(speakableText('2*3=6，3 * 4'), '2乘3=6，3乘4')
  assert.equal(speakableText('好喔~ 明天見~謝謝，我要 5~ 個'), '好喔 明天見 謝謝，我要 5 個')
})

test('#7885：換行前沒有標點就補逗號，有標點、最後一行不補', () => {
  assert.equal(speakableText('今天做的事：\n- 修好登入\n- 補測試（全過）\n\n接下來 80%\n收工。\n明天見\n'), '今天做的事： 修好登入，補測試（全過），接下來 80%，收工。 明天見')
  assert.equal(speakableText('| 蘋果 | 3 |\n| 橘子 | 5 |'), '蘋果 3，橘子 5')
})

test('#7885：<br> 當換行，<b> 這類排版標記不念', () => {
  assert.equal(speakableText('第一行<br>第二行<BR/>第三行'), '第一行，第二行，第三行')
  assert.equal(speakableText('這是 <b>重點</b>'), '這是 重點')
})

const spokenAs = pairs => { for (const [raw, want] of pairs) assert.equal(speakableText(raw), want, raw) }

test('#7885 條列結尾是單位符號、表情、全形百分號、彎引號時，每項之間也有停頓', () => {
  spokenAs([
    ['- 台北 25℃\n- 台中 28℃\n- 高雄 30℃', '台北 25℃，台中 28℃，高雄 30℃'],
    ['- 買蛋 🥚\n- 買奶 🥛\n- 買米 🍚', '買蛋 🥚，買奶 🥛，買米 🍚'],
    ['- 記得 ❤️\n- 出門', '記得 ❤️，出門'],
    ['- 蘋果 80％\n- 梨 20％', '蘋果 80％，梨 20％'],
    ['- 他說“好”\n- 走吧', '他說“好”，走吧'],
  ])
})

test('#7885 範圍的「~」中間隔著空格、單位，或後面的數字前面有字，都念成「到」', () => {
  spokenAs([
    ['大概 3 天 ~ 5 天', '大概 3 天到5 天'],
    ['預算 100 元~200 元', '預算 100 元到200 元'],
    ['上午9點~下午3點', '上午9點到下午3點'],
    ['NT$100~NT$200', 'NT$100到NT$200'],
    ['氣溫 -5~-1 度', '氣溫 -5到-1 度'],
    ['第 3 頁~第 5 頁', '第 3 頁到第 5 頁'],
    ['週一~週五', '週一到週五'],
  ])
})

test('#7885 語氣的「~」不念成「到」；算式的「**」不當成粗體', () => {
  spokenAs([
    ['好~5分鐘後到', '好 5分鐘後到'],
    ['等 3 天喔~5點見', '等 3 天喔 5點見'],
    ['只要 100 元~ 3 天到貨', '只要 100 元 3 天到貨'],
    ['2**3 和 4**5', '2 3 和 4 5'],
    ['共 2 **大** 3 小', '共 2 大 3 小'],
  ])
})
