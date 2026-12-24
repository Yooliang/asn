import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { cannotSpeakText, createMobileSpeaker } from '../../ui/lib/mobile/mobile-speak.mjs'
import { parseExportResult } from '../../ui/lib/mobile/mobile-saved.mjs'

const kt = name => fs.readFileSync(new URL(`../../src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/${name}.kt`, import.meta.url), 'utf8')
afterEach(() => setLang('zh-Hant'))

test('#6447 #6450 外殼給的代碼都查得到兩種語言；外殼另外帶的中文跟字串表同一句', () => {
  const codes = [...kt('VoiceCodes').matchAll(/const val (\w+) = "([^"]+)"/g)].map(m => [m[1], `err.${m[2].replace(':', '.')}`])
  assert.equal(codes.length, 3)
  const source = kt('CallVoice') + kt('ReadAloud')
  for (const [name, key] of codes) {
    assert.ok(CATALOG[key]?.en && CATALOG[key]['zh-Hant'], key)
    assert.ok(source.includes(`put("code", ${name})`), name)
    assert.ok(source.includes(`"${CATALOG[key]['zh-Hant']}"`), CATALOG[key]['zh-Hant'])
  }
  for (const line of source.split('\n').filter(l => /ev\("(tts|read)-error"\)/.test(l))) assert.match(line, /put\("code", CODE_\w+\)/, line.trim())
})

test('#6447 #6450 有代碼照語言說；只有中文句的舊外殼，中文照原樣、英文說通用的那句', () => {
  const coded = { code: 'phone_voice:engine_off', message: '手機的語音合成引擎沒有啟動' }, old = { message: '手機的語音合成引擎沒有啟動' }
  assert.equal(cannotSpeakText(coded), '念不出來：手機的語音合成引擎沒有啟動')
  assert.equal(cannotSpeakText(old), '念不出來：手機的語音合成引擎沒有啟動')
  setLang('en')
  assert.equal(cannotSpeakText(coded), 'Couldn’t read it aloud: The phone’s text-to-speech engine didn’t start')
  assert.equal(cannotSpeakText(old), 'Couldn’t read it aloud: Something went wrong with text-to-speech')
})

test('#6450 念出失敗時，喇叭鈕旁的那句照語言', () => {
  let emit = null
  const speaker = createMobileSpeaker({ native: { speak() {}, stop() {}, onEvent: fn => { emit = fn; return () => {} } }, setTimer: () => 1, clearTimer() {} })
  setLang('en')
  speaker.speak('k', '你好')
  emit({ t: 'read-error', id: 's1', code: 'phone_voice:synth_failed', message: '語音合成失敗' })
  assert.equal(speaker.state.tts.error, 'Couldn’t read it aloud: Something went wrong with text-to-speech')
})

test('#6455 匯出位置照語言組；舊外殼只回位置，照原樣顯示', () => {
  const now = JSON.stringify({ label: '下載/ASN/報告.pdf', name: '報告.pdf', uri: 'content://x' })
  assert.equal(parseExportResult(now).label, '下載/ASN/報告.pdf')
  setLang('en')
  assert.deepEqual(parseExportResult(now), { label: 'Downloads/ASN/報告.pdf', uri: 'content://x' })
  assert.equal(parseExportResult('{"label":"下載/ASN/報告.pdf"}').label, '下載/ASN/報告.pdf')
})
