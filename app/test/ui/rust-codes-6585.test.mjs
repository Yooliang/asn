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
  'shot:no_monitor': '找不到這個螢幕',
  'shot:not_running': '沒有進行中的截圖',
  'shot:unsupported': '這個系統還不支援截圖',
  'shot:empty_area': '框選範圍是空的',
  'shot:small_area': '框選範圍太小',
  'shot:no_size': '讀不到螢幕大小',
  'shot:no_access': '無法存取螢幕',
  'shot:no_bitmap': '無法建立擷取用的點陣圖',
  'shot:capture_failed': '擷取螢幕失敗',
  'shot:read_failed': '讀取擷取結果失敗',
  'shot:busy': '正在截圖中',
  'voice:bad_voice': '聲音代號格式不對',
  'tts:no_text': '沒有可以念的文字',
  'tts:too_long': '一次最多念 {max} 字',
  'tts:disabled': '維護者還沒有在後台啟用念出訊息。',
  'tts:rate_limited': '念得太頻繁了，請稍後再試。',
  'tts:text_too_long': '一次最多念 {max} 字。',
  'tts:voice_failed': '語音合成暫時失敗，請稍後再試。',
  'tts:offline': '連不上 ASN。',
  'tts:failed': '念出訊息失敗。',
  'tts:not_connected': '尚未連上 ASN',
  'voice:bad_lang': '語音輸入的語言不認得',
  'voice:bad_model': '語音輸入的模型不認得',
  'avatar:bad_type': '大頭貼只接受 png 或 webp 圖片',
  'avatar:too_big': '大頭貼太大了',
  'avatar:bad_data': '大頭貼的內容不是有效的圖片資料',
  'avatar:over_limit': '大頭貼不能超過 {kb} KB',
  'avatar:type_mismatch': '圖片內容跟格式對不上',
  'quota:offline': '連線失敗',
  'quota:timed_out': '逾時',
  'quota:cannot_run': '無法執行',
  'quota:not_saved': '寫入失敗',
  'quota:no_login': '沒有登入資料',
  'quota:no_key': '找不到 key',
  'quota:no_data': '沒有回傳額度資料',
  'quota:bad_reply': '回應格式不對',
  'quota:claude_offline': 'Claude（{name}）：連線失敗',
  'quota:claude_renewing': 'Claude（{name}）：另一個程式正在換新',
  'quota:claude_no_account': 'Claude（{name}）：查不到帳號',
  'quota:claude_unclear': 'Claude（{name}）：回應看不懂',
  'quota:grok_expired': 'Grok 登入已過期，請在這台開一次 Grok 或重新登入',
  'quota:gemini_expired': 'Gemini 登入已過期，請在這台開一次 agy 或重新登入',
  'quota:minimax_expired': 'MiniMax 登入已過期，請重新輸入 key',
  'quota:claude_expired': 'Claude（{name}）登入已過期，請重新登入這個帳號',
  'quota:later': '暫時讀不到額度，稍後會自動重試',
  'quota:claude_later': 'Claude（{name}）：暫時讀不到額度，稍後會自動重試',
  'quota:renewing': '另一個程式正在換新',
  'quota:no_account': '查不到帳號',
  'quota:unclear': '回應看不懂',
}
afterEach(() => setLang(DEFAULT_LANG))

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (x.name === 'tests' ? [] : walk(path.join(d, x.name))) : x.name.endsWith('.rs') && !isRustTestFile(x.name) ? [path.join(d, x.name)] : []))
const sources = walk(path.join(ROOT, 'app/src-tauri/src')).map(f => [f, fs.readFileSync(f, 'utf8')])
const made = new Set(sources.flatMap(([, s]) => codedCalls(s).filter(c => c.literal).map(c => c.domain + ':' + c.word)))

test('#6585 搬進字串表的句子，繁中跟搬之前逐字相同', () => {
  for (const [code, said] of Object.entries(BEFORE)) assert.equal(ZH['err.' + code.replace(':', '.')], said, code)
})

const PARAMS = { max: 2000, kb: 32, name: 'work' }

test('#6585 每一句都說得出英文；顯示錯誤的三個出口都照語言', () => {
  setLang('en')
  for (const [code, said] of Object.entries(BEFORE)) {
    const thrown = Object.assign(new Error(said), { code, params: PARAMS })
    for (const show of [plainMessage, onboardErrorText, renameErrorText]) {
      assert.ok(!hasCjk(show(thrown)), `${show.name} ${code}：${show(thrown)}`)
      assert.equal(show(`[${code}]${JSON.stringify(PARAMS)} ${said}`), show(thrown))
      assert.doesNotMatch(show(thrown), /[{}]/)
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
