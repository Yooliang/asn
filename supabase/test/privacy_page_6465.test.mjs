import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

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
  for (const s of ['手機系統內建的語音辨識服務', '可能會送到該服務提供者的雲端', '不保存錄音', '夥伴的名稱一起交給該辨識服務', '直接寄給通話對象']) assert.ok(text.includes(s), `少了「${s}」`)
})

test('#6465 手機的本人驗證由系統做，ASN 只拿到結果，政策要寫明', () => {
  const confirm = kotlin('ViewerConfirm')
  assert.match(confirm, /BIOMETRIC_STRONG or DEVICE_CREDENTIAL/)
  assert.deepEqual([...new Set([...confirm.matchAll(/(?:reply\(activity, \w+|finish\(activity), "([a-z_]+)"/g)].map(m => m[1]))].sort(), ['cancel', 'no_lock', 'ok'])
  const text = block('手機的本人驗證')
  for (const s of ['指紋、臉或螢幕鎖', '驗證由手機系統進行', '拿不到、也不會保存']) assert.ok(text.includes(s), `少了「${s}」`)
})
