// 手機版語音輸入（lib/mobile/mobile-dictation.mjs）：權限、聽完放進輸入框（不自動送出）、錯誤中文說明、按鈕顯示條件、守門。
// 外殼用假的；不開麥克風。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMobileDictation, canDictate, appendDictation, DICT_NOTES, DICT_DENIED, DICT_STALL_MS, DICT_LEVELS, DICT_BUSY_TRIES } from '../../ui/lib/mobile/mobile-dictation.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { ENGLISH_BIAS_WORDS } from '../../ui/lib/voice/stt-text.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (...p) => fs.readFileSync(path.join(here, '../..', ...p), 'utf8')

function fakeNative({ available = true, mic = 'granted', grant = true } = {}) {
  let handler = null
  const n = {
    calls: [], names: [], continuous: [], ended: 0,
    available: () => available,
    micState: () => mic,
    requestMic() { n.calls.push('requestMic'); queueMicrotask(() => n.emit({ t: 'perm', granted: grant })) },
    listen(names, continuous) { n.calls.push('listen'); n.names.push(names); n.continuous.push(continuous === true) },
    stopListen() { n.calls.push('stopListen') },
    end() { n.ended++ },
    onEvent(fn) { handler = fn; return () => { handler = null } },
    emit(e) { handler?.(e) },
    get subscribed() { return handler !== null },
  }
  return n
}
function make(nativeOpts = {}) {
  const native = fakeNative(nativeOpts)
  const timers = new Map(); let seq = 0
  const texts = []
  const d = createMobileDictation({
    native, onText: t => texts.push(t), hints: () => ['正見'],
    setTimer: (f, ms) => { const id = ++seq; timers.set(id, { f, ms }); return id }, clearTimer: id => timers.delete(id),
  })
  return { native, d, texts, timers }
}

test('按鈕條件：有外殼且有語音辨識服務才顯示；沒外殼、沒服務、外殼丟例外都不顯示', () => {
  assert.equal(canDictate(fakeNative()), true)
  assert.equal(canDictate(fakeNative({ available: false })), false)
  assert.equal(canDictate(null), false)
  assert.equal(canDictate({ available() { throw new Error('x') } }), false)
})

test('接在輸入框後面：空的直接放；中文之間不補空格；英數字相接補一個', () => {
  assert.equal(appendDictation('', '你好'), '你好')
  assert.equal(appendDictation('今天', '天氣好'), '今天天氣好')
  assert.equal(appendDictation('open', 'file'), 'open file')
  assert.equal(appendDictation('已有的字', ''), '已有的字')
  assert.equal(appendDictation(undefined, ' 嗨 '), '嗨')
})

test('#3778 安靜多久都不自己結束：聽 → 字放進 onText → 接著聽到沒聲音仍在聽；名字提示有帶給外殼', async () => {
  const { native, d, texts, timers } = make()
  assert.equal(await d.start(), true)
  assert.equal(d.state.phase, 'listening')
  assert.deepEqual(JSON.parse(native.names[0]), ['正見', ...ENGLISH_BIAS_WORDS])
  native.emit({ t: 'partial', text: '請找正' })
  assert.equal(d.state.heard, '請找正')
  native.emit({ t: 'result', text: '請找正見' })
  assert.equal(texts.at(-1), '請找正見')
  const relisten = () => { for (const [id, t] of [...timers]) if (t.ms !== DICT_STALL_MS) { timers.delete(id); t.f() } }
  relisten()
  assert.deepEqual(native.names.map(x => JSON.parse(x)), [['正見', ...ENGLISH_BIAS_WORDS], ['正見', ...ENGLISH_BIAS_WORDS]])
  for (let i = 0; i < 40; i++) {
    native.emit(i % 2 ? { t: 'error', kind: 'silence' } : { t: 'result', text: '' })
    assert.equal(d.state.phase, 'listening', `第 ${i + 1} 次沒聲音`)
    relisten()
  }
  assert.equal(native.calls.filter(c => c === 'listen').length, 42)
  assert.equal(native.ended, 0)
  assert.equal(d.state.note, '')
  assert.deepEqual(texts, ['請找正', '請找正見'])
})

test('#3778 音量事件：聽的時候記最近幾筆、夾在 0 到 1；停了就清掉；沒在聽不收', async () => {
  const { native, d } = make(); await d.start()
  for (let i = 0; i < DICT_LEVELS + 5; i++) native.emit({ t: 'level', v: i / 100 })
  assert.equal(d.state.levels.length, DICT_LEVELS)
  assert.equal(d.state.levels.at(-1), (DICT_LEVELS + 4) / 100)
  native.emit({ t: 'level', v: 9 }); native.emit({ t: 'level', v: -1 })
  assert.deepEqual(d.state.levels.slice(-2), [1, 0])
  d.stop()
  assert.deepEqual(d.state.levels, [])
  native.emit({ t: 'level', v: 0.5 })
  assert.deepEqual(d.state.levels, [])
})

test('#3778 忙碌：還沒聽到字也會重試，試滿次數才說忙碌', async () => {
  const { native, d, timers } = make(); await d.start()
  const relisten = () => { for (const [id, t] of [...timers]) if (t.ms !== DICT_STALL_MS) { timers.delete(id); t.f() } }
  for (let i = 0; i < DICT_BUSY_TRIES; i++) {
    native.emit({ t: 'error', kind: 'busy' })
    assert.equal(d.state.phase, 'listening')
    relisten()
  }
  native.emit({ t: 'error', kind: 'busy' })
  assert.equal(d.state.phase, 'idle')
  assert.equal(d.state.note, DICT_NOTES.busy)
})

test('再按一次停：已聽到的字照樣放進去；一個字都沒有就單純取消', async () => {
  const a = make(); await a.d.start()
  a.native.emit({ t: 'partial', text: '講到一半' })
  await a.d.toggle()
  assert.deepEqual(a.texts, ['講到一半'])
  assert.equal(a.d.state.phase, 'idle')
  const b = make(); await b.d.start()
  await b.d.toggle()
  assert.deepEqual(b.texts, [])
  assert.equal(b.d.state.phase, 'idle')
  assert.equal(b.d.state.note, '')
  assert.ok(b.native.calls.includes('stopListen'))
})

test('權限：沒有就先問，允許後開始聽；拒絕顯示怎麼開；已有就不再問', async () => {
  const ok = make({ mic: 'ask', grant: true })
  const p = ok.d.start()
  assert.equal(ok.d.state.phase, 'starting')
  assert.equal(await p, true)
  assert.deepEqual(ok.native.calls, ['requestMic', 'listen'])
  const no = make({ mic: 'ask', grant: false })
  assert.equal(await no.d.start(), false)
  assert.equal(no.d.state.phase, 'idle')
  assert.equal(no.d.state.note, DICT_DENIED)
  assert.ok(!no.native.calls.includes('listen'))
  const has = make({ mic: 'granted' }); await has.d.start()
  assert.ok(!has.native.calls.includes('requestMic'))
})

test('出錯顯示中文原因：沒權限、沒網路、不支援中文、其他；沒有語音辨識服務也說明', async () => {
  for (const kind of ['denied', 'network', 'language', 'other']) {
    const { native, d, texts } = make(); await d.start()
    native.emit({ t: 'error', kind })
    assert.equal(d.state.phase, 'idle', kind)
    assert.equal(d.state.note, DICT_NOTES[kind], kind)
    assert.equal(d.state.noteFail, kind === 'denied' || kind === 'language', kind)
    assert.match(d.state.note, /[一-鿿]/)
    assert.deepEqual(texts, [])
  }
  const unk = make(); await unk.d.start(); unk.native.emit({ t: 'error', kind: '怪怪的' })
  assert.equal(unk.d.state.note, DICT_NOTES.other)
  const none = make({ available: false })
  assert.equal(await none.d.start(), false)
  assert.match(none.d.state.note, /沒有內建的語音辨識服務/)
})

test('切到背景會停並標成被打斷；外殼一直沒回報就重新開始聽；聽的時候再 start 不重複開', async () => {
  const a = make(); await a.d.start()
  assert.equal(await a.d.start(), false)
  assert.equal(a.native.calls.filter(c => c === 'listen').length, 1)
  a.native.emit({ t: 'background' })
  assert.equal(a.d.state.phase, 'idle')
  assert.equal(a.d.state.interrupted, true)
  await a.d.start()
  assert.equal(a.d.state.interrupted, false)
  const b = make(); await b.d.start()
  b.native.emit({ t: 'partial', text: '講到這裡' })
  const dog = [...b.timers.values()].find(t => t.ms === DICT_STALL_MS)
  assert.ok(dog)
  dog.f()
  assert.equal(b.d.state.phase, 'listening')
  assert.equal(b.d.state.done, '講到這裡')
  for (const t of [...b.timers.values()]) if (t.ms !== DICT_STALL_MS) t.f()
  assert.equal(b.native.calls.filter(c => c === 'listen').length, 2)
})

test('守門：不自動送出（模組沒有寄信、畫面只有「直接送出」那一顆能送）；權限沿用錄音權限；按鈕條件、44px、中文標籤', () => {
  const mod = read('ui', 'lib', 'mobile/mobile-dictation.mjs')
  assert.doesNotMatch(mod.replace(/^\s*\/\/.*$/gm, ''), /\bsend\b|emit\(|fetch\(|invoke\(/, '語音輸入模組不寄信、不連網')
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  const block = pane.slice(pane.indexOf('語音輸入（手機）'), pane.indexOf('const voiceNote'))
  assert.match(block, /dictShown = appendDictation\(dictBase\.value, text\)\s*drafts\.write\(dictKey, dictShown\)[\s\S]*onText: text => dictShow\(text\)/, '結果只放進輸入框')
  assert.doesNotMatch(block, /emit\('send'/, '不自己發事件寄信')
  assert.equal(block.match(/\bsend\(/g)?.length, 1, '整段只有一個寄出口')
  assert.match(block, /const voiceSend = \(\) => \{\s*if \(!voiceOpen\.value\) return\s*closeVoice\(\)\s*send\(\)\s*\}/, '寄出口只在使用者按的「直接送出」，畫面已收就不再送')
  assert.match(pane, /v-if="showDictBtn"[^>]*aria-label="語音輸入"/, '中文標籤')
  assert.match(pane, /const showDictBtn = computed\(\(\) => !!dict\)/)
  assert.match(read('ui', 'themes/base/mobile.css'), /\.m-chat \.tool\.icon\.dict\{min-width:44px/, '至少 44px（高度沿用 .tool.icon 的 44px）')
  assert.match(jsSource('ui/pages/m/m.js'), /const dictApi = canDictate\(bridge\?\.call\) \?/, '沒有語音辨識服務不給 dictApi')
  assert.match(read('ui', 'pages/m/m.html'), /<chat-pane[^>]*:dict-api="dictApi"/)
  for (const f of ['pages/list/list.html', 'pages/chat/chat.html']) assert.doesNotMatch(read('ui', f), /dict-api/, `${f} 是電腦版，不用`)
})

const listens = native => native.calls.filter(c => c === 'listen').length
const relistenNow = timers => { for (const [id, t] of [...timers]) if (t.ms !== DICT_STALL_MS) { timers.delete(id); t.f() } }

test('#3826 開始聽時告訴外殼要連續聽；一段一段的結果接在一起、不重開聽', async () => {
  const { native, d, texts, timers } = make()
  await d.start()
  assert.deepEqual(native.continuous, [true])
  native.emit({ t: 'segment', text: '第一段' })
  relistenNow(timers)
  native.emit({ t: 'segment', text: '第二段' })
  relistenNow(timers)
  native.emit({ t: 'segment', text: '第三段' })
  relistenNow(timers)
  assert.equal(listens(native), 1)
  assert.equal(d.state.phase, 'listening')
  assert.equal(texts.at(-1), '第一段，第二段，第三段')
})

test('#3826 連續聽整段結束（外殼回 session-end）或這支手機只回一句一句的 result：照舊重新開始聽', async () => {
  const { native, d, timers } = make()
  await d.start()
  native.emit({ t: 'segment', text: '一段' })
  native.emit({ t: 'session-end' })
  relistenNow(timers)
  assert.equal(listens(native), 2)
  native.emit({ t: 'result', text: '一句' })
  relistenNow(timers)
  assert.equal(listens(native), 3)
  assert.equal(d.state.phase, 'listening')
})

test('#3826 沒在聽的時候收到 segment 或 session-end 不動作', async () => {
  const { native, d, texts, timers } = make()
  await d.start()
  d.stop()
  native.emit({ t: 'segment', text: '遲到的字' })
  native.emit({ t: 'session-end' })
  relistenNow(timers)
  assert.equal(listens(native), 1)
  assert.deepEqual(texts.filter(t => t.includes('遲到')), [])
})

test('#3826 守門：外殼有連續聽的入口，網頁在外殼支援時走它、不支援時退回一句一句', () => {
  const kt = read('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt')
  assert.match(kt, /EXTRA_SEGMENTED_SESSION/)
  assert.match(kt, /onSegmentResults/)
  assert.match(kt, /onEndOfSegmentedSession/)
  const bridge = read('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt')
  assert.match(bridge, /fun callListenSegmented\(/)
  const web = read('ui/lib/mobile/mobile.mjs')
  assert.match(web, /typeof b\.callListenSegmented === 'function'/)
})

test('#3826 守門：連續聽旗標只在安卓 13 以上加；通話入口不連續；兩邊的事件名一致', () => {
  const kt = read('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt')
  const flag = kt.split('\n').filter(l => l.includes('EXTRA_SEGMENTED_SESSION'))
  assert.equal(flag.length, 1)
  const guarded = kt.match(/if \(segmented && Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.TIRAMISU\) \{[^}]*\}/)
  assert.ok(guarded?.[0].includes(flag[0].trim()))
  assert.match(kt, /fun listen\(names: String\? = null\) = listenWith\(names, false\)/)
  assert.match(kt, /fun listenSegmented\(names: String\? = null\) = listenWith\(names, true\)/)
  const bridge = read('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt')
  assert.match(bridge, /fun callListen\(names: String\) = activity\.callVoice\.listen\(names\)/)
  assert.match(bridge, /fun callListenSegmented\(names: String\) = activity\.callVoice\.listenSegmented\(names\)/)
  const call = read('ui/lib/mobile/mobile-call.mjs')
  assert.match(call, /native\.listen\(namesJsonOf\(hints\)\)/)
  assert.doesNotMatch(call, /native\.listen\([^)]*,/)
  const seg = kt.match(/override fun onSegmentResults[\s\S]*?ev\("([^"]+)"\)/)
  const end = kt.match(/override fun onEndOfSegmentedSession\(\) \{ ev\("([^"]+)"\) \}/)
  assert.equal(seg?.[1], 'segment')
  assert.equal(end?.[1], 'session-end')
  const web = read('ui/lib/mobile/mobile-dictation.mjs')
  assert.match(web, new RegExp(`case '${seg[1]}': if \\(listening\\) onSegment\\(e\\.text\\)`))
  assert.match(web, new RegExp(`case '${end[1]}': if \\(listening\\) onSessionEnd\\(\\)`))
})

test('#3826 守門：連續聽旗標的值要是官方允許的參數名，且同一意圖有設該參數；不准布林、不准字串 true', () => {
  const kt = read('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt')
  const m = kt.match(/putExtra\(RecognizerIntent\.EXTRA_SEGMENTED_SESSION, (RecognizerIntent\.\w+)\)/)
  assert.ok(m)
  const allowed = ['EXTRA_AUDIO_SOURCE', 'EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS', 'EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS']
  const name = m[1].replace('RecognizerIntent.', '')
  assert.ok(allowed.includes(name))
  assert.ok(kt.includes('putExtra(RecognizerIntent.' + name + ','))
  assert.doesNotMatch(kt, /EXTRA_SEGMENTED_SESSION, (true|false|"true")\)/)
})

test('#3826 守門：停頓長度傳整數（不是 Long），而且只在連續聽時帶；通話照舊不帶', () => {
  const kt = read('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt')
  const lines = kt.split('\n').filter(l => l.includes('putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS,'))
  assert.equal(lines.length, 1)
  assert.match(lines[0], /EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, [1-9][0-9]*\)/)
  const block = kt.match(/if \(segmented && Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.TIRAMISU\) \{[^}]*\}/)
  assert.ok(block)
  assert.ok(block[0].includes(lines[0].trim()))
})
