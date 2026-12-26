import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createMobileCall } from '../../app/ui/lib/mobile/mobile-call.mjs'
import { DICT_STALL_MS } from '../../app/ui/lib/mobile/mobile-dictation.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => readFileSync(path.join(root, p), 'utf8')
const page = read('site_official/public/privacy.html')
const kotlin = name => read(`app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/${name}.kt`)

const block = title => {
  const at = page.indexOf(`<strong>${title}</strong>：`)
  assert.ok(at >= 0, `隱私權政策少了「${title}」這一段`)
  const ends = ['</p>', '</li>'].map(t => page.indexOf(t, at)).filter(i => i >= 0)
  return page.slice(at, Math.min(...ends))
}

test('#6465 手機的語音輸入與通話用系統的語音辨識，政策要寫明聲音交給手機系統、名稱一起交出去、通話直接寄出', () => {
  const voice = kotlin('CallVoice')
  assert.match(voice, /SpeechRecognizer\.createSpeechRecognizer\(/)
  assert.match(voice, /EXTRA_BIASING_STRINGS/)
  assert.match(voice, /onBufferReceived\(buffer: ByteArray\?\) \{\}/)
  const text = block('手機版的語音輸入與通話')
  for (const s of ['手機系統內建的語音辨識服務', '可能會送到該服務提供者的雲端', '不保存錄音', '夥伴的名稱一起交給該辨識服務', '由你按傳送才寄出', '直接寄給通話對象']) assert.ok(text.includes(s), `少了「${s}」`)
})

test('#6465 通話時辨識停住會把聽到一半的字寄出、對方的回覆由手機系統念出來，政策兩件都要寫', () => {
  const sent = [], timers = new Map()
  let nextId = 0, onEvent = () => {}
  const spoken = []
  const native = {
    available: () => true, micState: () => 'granted', onEvent: fn => { onEvent = fn; return () => {} },
    listen() {}, stopListen() {}, stopSpeak() {}, end() {}, speak: (id, text) => spoken.push(text),
  }
  const call = createMobileCall({
    native, send: async text => { sent.push(text) }, now: () => 1000, setTick: () => 0, clearTick() {},
    setTimer: (fn, ms) => { timers.set(++nextId, { fn, ms }); return nextId }, clearTimer: id => timers.delete(id),
  })
  void call.start([])
  onEvent({ t: 'partial', text: '幫我看一下' })
  const stall = [...timers].find(([, t]) => t.ms === DICT_STALL_MS)
  timers.delete(stall[0]); stall[1].fn()
  assert.equal(sent.length, 1)
  assert.match(sent[0], /幫我看一下/)
  call.onLog([{ k: 'them', id: 'r1', text: '好，我去看', ts: 2 }])
  assert.match(spoken.join(''), /我去看/)
  assert.match(kotlin('CallVoice'), /TextToSpeech\(activity\)/)
  const text = block('手機版的語音輸入與通話')
  for (const s of ['說到一半辨識停住時', '對方的回覆由手機系統的語音合成念出來', '有的語音需要連網']) assert.ok(text.includes(s), `少了「${s}」`)
})

test('#6465 手機的本人驗證由系統做，ASN 只拿到結果，政策要寫明', () => {
  const confirm = kotlin('ViewerConfirm')
  assert.match(confirm, /BIOMETRIC_STRONG or DEVICE_CREDENTIAL/)
  assert.deepEqual([...new Set([...confirm.matchAll(/(?:reply\(activity, \w+|finish\(activity), "([a-z_]+)"/g)].map(m => m[1]))].sort(), ['cancel', 'no_lock', 'ok'])
  const actions = /pub enum Action \{([^}]*)\}/.exec(read('app/src-tauri/src/device/consent.rs'))[1].match(/^\s*[A-Z]\w+(?=,)/gm).map(s => s.trim())
  const says = { Screen: '查看電腦的終端畫面', Input: '在那裡打字', Confirm: '記住', Forget: '忘記', Restore: '重新認得一台電腦' }
  assert.deepEqual(actions.sort(), Object.keys(says).sort(), '會請本人驗證的動作變了，政策要跟著看')
  const text = block('手機的本人驗證')
  for (const s of Object.values(says)) assert.ok(text.includes(s), `少了「${s}」`)
  for (const s of ['指紋、臉或螢幕鎖', '驗證由手機系統進行', '拿不到、也不會保存']) assert.ok(text.includes(s), `少了「${s}」`)
})
