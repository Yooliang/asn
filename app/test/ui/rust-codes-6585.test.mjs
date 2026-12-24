import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { codedCalls } from '../helpers/coded-calls.mjs'
import { isRustTestFile, rustShown } from '../helpers/rust-source-scan.mjs'
import { DEFAULT_LANG, setLang } from '../../ui/lib/i18n/lang.mjs'
import { hasCjk, onboardErrorText, plainMessage, renameErrorText } from '../../ui/lib/notice/plain-errors.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared/i18n/zh-Hant.json'), 'utf8'))
const BEFORE = {
  'settings:io': '設定檔讀寫失敗，這次沒有存，稍後再試',
  'settings:unreadable': '設定檔暫時讀不到（可能被其他程式占用），這次沒有存，稍後再試',
  'settings:backup': '設定檔寫入前的備份存不下來，這次沒有存，稍後再試',
  'settings:write': '設定檔寫入失敗，這次沒有存，稍後再試',
  'settings:dir': '設定資料夾還沒決定',
  'settings:to_text': '設定內容無法轉成文字，這次沒有存',
  'settings:shape': '設定的最上層必須是物件',
  'settings:name': '存檔名稱不合格',
  'settings:too_big': '存檔太大',
  'settings:merge': '設定檔內容無法合併，這次沒有存',
  'rename:unsigned': '要先登入 ASN 帳號才能改設備名稱',
  'rename:invalid_name': '名字不合規則：1～40 字，不能含「指紋」兩個字，也不能像指紋（8 個英數字連在一起，或 4 碼＋空白＋4 碼），也不能是系統保留的名字',
  'rename:login_expired': '登入過期了，請重新登入後再改',
  'rename:unsupported': '目前不能改名，請稍後再試，或把各台 ASN 更新到最新版',
  'rename:rate_limited': '改名太頻繁，請過一分鐘再試',
  'rename:failed': '改名沒成功，請稍後再試',
  'stt:not_downloaded': '還沒下載語音辨識',
}
afterEach(() => setLang(DEFAULT_LANG))

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (x.name === 'tests' ? [] : walk(path.join(d, x.name))) : x.name.endsWith('.rs') && !isRustTestFile(x.name) ? [path.join(d, x.name)] : []))
const sources = walk(path.join(ROOT, 'app/src-tauri/src')).map(f => [f, fs.readFileSync(f, 'utf8')])
const made = new Set(sources.flatMap(([, s]) => codedCalls(s).filter(c => c.literal).map(c => c.domain + ':' + c.word)))

test('#6585 搬進字串表的句子，繁中跟搬之前逐字相同', () => {
  for (const [code, said] of Object.entries(BEFORE)) assert.equal(ZH['err.' + code.replace(':', '.')], said, code)
})

test('#6585 每一句都說得出英文；顯示錯誤的三個出口都照語言', () => {
  setLang('en')
  for (const [code, said] of Object.entries(BEFORE)) {
    const thrown = Object.assign(new Error(said), { code })
    for (const show of [plainMessage, onboardErrorText, renameErrorText]) {
      assert.ok(!hasCjk(show(thrown)), `${show.name} ${code}：${show(thrown)}`)
      assert.equal(show(`[${code}] ${said}`), show(thrown))
    }
  }
})

test('#6588 字串表裡電腦版的錯誤句，程式都還在用；代碼不直接寫在句子前面', () => {
  const domains = new Set([...made].map(c => c.split(':')[0]))
  const kept = Object.keys(ZH).filter(k => k.startsWith('err.') && domains.has(k.split('.')[1])).map(k => k.slice(4).replace(/_(one|other)$/, '').replace('.', ':'))
  assert.deepEqual(kept.filter(c => !made.has(c)), [])
  assert.deepEqual(Object.keys(BEFORE).filter(c => !made.has(c)), [])
  const byHand = sources.flatMap(([f, s]) => [...rustShown(s).matchAll(/"\[([a-z][a-z0-9_]*:[a-z][a-z0-9_]*)\]/g)].map(m => `${path.basename(f)} ${m[1]}`))
  assert.deepEqual(byHand, ['err_code.rs auth:signed_out'], '改用 coded(…)；尚未登入那句在 #6582')
})
